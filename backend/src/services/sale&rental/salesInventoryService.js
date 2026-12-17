import { assertPreparationReady } from './order-readiness.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StockMovement } from '../../models/warehouse/inventory/StockMovement.js';
import { Shop } from '../../models/shop/Shop.js';
import { idOf } from '../warehouse/itemBalanceRules.js';
import { moveItems } from '../warehouse/itemStateService.js';
import { aggregateLines, closeReservations, orderError } from '../warehouse/orderStockService.js';

export const isSalesBranchManager = user =>
  String(user?.Role || user?.role || '').toLowerCase()
    .replace(/[\s_-]/g, '').replace('brandmanager', 'branchmanager') === 'branchmanager';

export async function assertSalesInventoryManager(user, order, session = null) {
  if (!user?._id || !isSalesBranchManager(user)) {
    throw orderError(403, 'Chỉ quản lý chi nhánh được xác nhận hiện vật và giao đơn bán.');
  }
  const location = await InventoryLocation.findById(idOf(order.locationId)).session(session);
  if (!location?.shopId || !await Shop.exists({
    _id: location.shopId, managerId: user._id, isDeleted: { $ne: true },
  }).session(session)) {
    throw orderError(403, 'Bạn không có quyền thao tác đơn bán của chi nhánh khác.');
  }
}

function assertDetails(details) {
  if (!details.length || details.some(row => !Number.isSafeInteger(row.quantity) || row.quantity < 1)) {
    throw orderError(409, 'Chi tiết hiện vật của đơn bán không hợp lệ.');
  }
}

export async function assertSalesReservations(order, details, session = null) {
  assertDetails(details);
  const reservations = await InventoryReservation.find({
    orderId: order._id, orderType: 'sale', status: 'active',
  }).session(session);
  const expected = aggregateLines(details);
  const actual = aggregateLines(reservations);
  if (reservations.some(row => idOf(row.locationId) !== idOf(order.locationId) ||
      !Number.isSafeInteger(row.quantity) || row.quantity < 1) ||
      actual.length !== expected.length || expected.some(line =>
        actual.find(row => idOf(row.variantId) === idOf(line.variantId))?.quantity !== line.quantity)) {
    throw orderError(409, 'Số giữ chỗ không khớp số hiện vật của đơn bán; cần đối soát tồn kho.');
  }
}

// Chỉ đọc đúng các mã đã lưu; không chọn thay thế theo FIFO.
export async function getSelectedSalesInventory(order, { session = null, requireComplete = true } = {}) {
  const details = await SalesOrderDetail.find({ salesOrderId: order._id }).session(session);
  assertDetails(details);
  const ids = details.flatMap(detail => detail.reservedItemIds || []).map(idOf);
  if (new Set(ids).size !== ids.length || details.some(detail =>
    (detail.reservedItemIds?.length || 0) > detail.quantity ||
    (requireComplete && detail.reservedItemIds?.length !== detail.quantity))) {
    throw orderError(409, 'Chưa chọn đủ hiện vật hoặc mã bị trùng; xác nhận đúng hiện vật ở mục 5.');
  }
  const items = ids.length
    ? await InventoryItem.find({ _id: { $in: ids } }).session(session)
    : [];
  const byId = new Map(items.map(item => [idOf(item), item]));
  for (const detail of details) {
    for (const id of detail.reservedItemIds || []) {
      const item = byId.get(idOf(id));
      if (!item || idOf(item.locationId) !== idOf(order.locationId) || item.storageId ||
          idOf(item.variantId) !== idOf(detail.variantId) || item.status !== 'reserved') {
        throw orderError(409, 'Hiện vật đã chọn không còn đúng chi nhánh, biến thể hoặc trạng thái giữ chỗ.');
      }
    }
  }
  return { details, items };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
export async function assertSalesInventoryReady(order, session = null) {
  if (order.orderStatus !== 'shipped') await assertPreparationReady(order, session);
  const selected = await getSelectedSalesInventory(order, { session });
  await assertSalesReservations(order, selected.details, session);
  return selected;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
export async function selectSalesInventory(user, order, assignments, session) {
  if (!session) throw new Error('Chọn hiện vật phải chạy trong transaction.');
  await assertSalesInventoryManager(user, order, session);
  await assertPreparationReady(order, session);
  if (!['draft', 'confirmed', 'processing'].includes(order.orderStatus) || order.outboundCreationPending) {
    throw orderError(409, 'Chỉ chọn hiện vật khi đơn đang chuẩn bị và chưa xử lý vận đơn.');
  }
  if (await OrderShipment.exists({
    orderId: order._id, orderType: 'sale', shipmentType: 'outbound',
    shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
  }).session(session)) {
    throw orderError(409, 'Đơn đã có vận đơn đang xử lý, không thể thay đổi hiện vật.');
  }
  const details = await SalesOrderDetail.find({ salesOrderId: order._id }).session(session);
  assertDetails(details);
  if (!Array.isArray(assignments) || assignments.length !== details.length) {
    throw orderError(400, 'Cần nhập đủ hiện vật cho từng dòng sản phẩm.');
  }
  const detailMap = new Map(details.map(row => [idOf(row), row]));
  const seenDetails = new Set();
  const seenCodes = new Set();
  const rows = assignments.map(row => {
    const detail = detailMap.get(idOf(row?.detailId));
    if (!detail || seenDetails.has(idOf(detail)) || !Array.isArray(row.itemCodes) ||
        row.itemCodes.length !== detail.quantity) {
      throw orderError(400, 'Dòng sản phẩm bị trùng, không thuộc đơn hoặc thiếu số lượng hiện vật.');
    }
    seenDetails.add(idOf(detail));
    const codes = row.itemCodes.map(code => {
      if (typeof code !== 'string' || !code.trim() || seenCodes.has(code.trim())) {
        throw orderError(400, 'Mã hiện vật không hợp lệ hoặc bị trùng trong đơn.');
      }
      seenCodes.add(code.trim());
      return code.trim();
    });
    return { detail, codes };
  });
  await assertSalesReservations(order, details, session);
  if (details.some(row => row.itemIds?.length) || await StockMovement.exists({
    referenceType: 'sales_order', referenceId: order._id, movementType: 'sale',
  }).session(session)) {
    throw orderError(409, 'Đơn đã có dữ liệu xuất kho, cần đối soát trước.');
  }
  const items = await InventoryItem.find({ itemCode: { $in: [...seenCodes] } }).session(session);
  const byCode = new Map(items.map(item => [item.itemCode, item]));
  const oldIds = new Set(details.flatMap(row => row.reservedItemIds || []).map(idOf));

  for (const { detail, codes } of rows) {
    for (const code of codes) {
      const item = byCode.get(code);
      if (!item || idOf(item.locationId) !== idOf(order.locationId) || item.storageId ||
          idOf(item.variantId) !== idOf(detail.variantId)) {
        throw orderError(400, `Mã ${code} không tồn tại hoặc sai chi nhánh/biến thể.`);
      }
      const isKept = oldIds.has(idOf(item));
      if (isKept) {
        if (item.status !== 'reserved') {
          throw orderError(409, `Hiện vật ${code} không còn ở trạng thái giữ chỗ.`);
        }
      } else if (item.status !== 'available') {
        throw orderError(409, `Hiện vật ${code} không khả dụng trong kho.`);
      }
    }
  }

  const newIds = new Set(items.map(item => idOf(item)));
  const removedIds = [...oldIds].filter(id => !newIds.has(id));
  const addedItems = items.filter(item => !oldIds.has(idOf(item)));

  if (!removedIds.length && !addedItems.length && oldIds.size === newIds.size &&
      rows.every(({ detail, codes }) =>
        (detail.reservedItemIds || []).length === codes.length &&
        codes.every((code, idx) => idOf(detail.reservedItemIds[idx]) === idOf(byCode.get(code)))
      )) {
    return { alreadySelected: true };
  }

  // Ghi cùng document với hủy/giao/tạo vận đơn để MongoDB phát hiện xung đột.
  const claim = await SalesOrder.updateOne({
    _id: order._id, orderStatus: order.orderStatus, outboundCreationPending: { $ne: true },
  }, { $inc: { inventorySelectionVersion: 1 } }, { session });
  if (claim.matchedCount !== 1) throw orderError(409, 'Đơn vừa thay đổi, vui lòng tải lại.');

  if (removedIds.length) {
    const removedItems = await InventoryItem.find({ _id: { $in: removedIds } }).session(session);
    if (removedItems.length !== removedIds.length || removedItems.some(item => item.status !== 'reserved')) {
      throw orderError(409, 'Có hiện vật cũ không còn ở trạng thái giữ chỗ; cần đối soát.');
    }
    await moveItems(removedItems, { status: 'available' }, session);
  }
  if (addedItems.length) {
    // available -> reserved không đổi quantityReserved: số lượng đã giữ lúc tạo đơn.
    await moveItems(addedItems, { status: 'reserved' }, session);
  }
  for (const { detail, codes } of rows) {
    await SalesOrderDetail.updateOne({ _id: detail._id }, {
      $set: { reservedItemIds: codes.map(code => byCode.get(code)._id) },
    }, { session });
  }
  return { alreadySelected: false, updated: oldIds.size > 0 };
}

export async function commitSalesStock(order, actorId, session) {
  if (!session) throw new Error('Xuất kho phải chạy trong transaction.');
  const { details, items } = await assertSalesInventoryReady(order, session);
  if (details.some(row => row.itemIds?.length) || await StockMovement.exists({
    referenceType: 'sales_order', referenceId: order._id, movementType: 'sale',
  }).session(session)) {
    throw orderError(409, 'Đơn đã có dữ liệu xuất kho; cần đối soát trước.');
  }
  const reserved = await closeReservations({ orderId: order._id, orderType: 'sale' }, 'consumed', session);
  await moveItems(items, { status: 'sold' }, session, {
    adjustments: [...reserved].map(([variantId, quantity]) => ({
      locationId: order.locationId, storageId: null, variantId, quantityReserved: -quantity,
    })),
  });
  await StockMovement.insertMany(items.map(item => ({
    variantId: item.variantId, itemId: item._id, locationId: order.locationId,
    storageId: item.storageId ?? null, movementType: 'sale', quantityChange: -1,
    referenceType: 'sales_order', referenceId: order._id, createdBy: actorId,
  })), { session });
  for (const detail of details) {
    await SalesOrderDetail.updateOne({ _id: detail._id }, {
      $set: { itemIds: detail.reservedItemIds, reservedItemIds: [] },
    }, { session });
  }
}

export async function releaseSalesInventory(order, session) {
  if (!session) throw new Error('Nhả hiện vật phải chạy trong transaction.');
  const { details, items } = await getSelectedSalesInventory(order, { session, requireComplete: false });
  await assertSalesReservations(order, details, session);
  if (details.some(detail => detail.itemIds?.length)) {
    throw orderError(409, 'Đơn đã có dữ liệu xuất kho, không thể nhả hiện vật.');
  }
  await moveItems(items, { status: 'available' }, session);
  await SalesOrderDetail.updateMany({ salesOrderId: order._id }, {
    $set: { reservedItemIds: [] },
  }, { session });
}
