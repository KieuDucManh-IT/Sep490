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
import {
  aggregateLines, assignItemsToOrder, closeReservations, orderError, refillOrderHolds, reopenOrderHold, takeOrderHold,
} from '../warehouse/orderStockService.js';

/**
 * Kiểm tra người dùng có quyền quản lý chi nhánh cho nghiệp vụ tồn kho đơn bán
 */
export const isSalesBranchManager = user =>
  String(user?.Role || user?.role || '').toLowerCase()
    .replace(/[\s_-]/g, '').replace('brandmanager', 'branchmanager') === 'branchmanager';

/**
 * Xác thực quản lý chi nhánh hiện tại có quyền thao tác hiện vật thuộc chi nhánh của đơn bán
 */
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

/**
 * Kiểm tra danh sách dòng chi tiết đơn bán phải tồn tại và có số lượng nguyên dương hợp lệ
 */
function assertDetails(details) {
  if (!details.length || details.some(row => !Number.isSafeInteger(row.quantity) || row.quantity < 1)) {
    throw orderError(409, 'Chi tiết hiện vật của đơn bán không hợp lệ.');
  }
}

// Mỗi mẫu của đơn: phần giữ theo số còn active cộng số món đã gán phải bằng số lượng đặt
export async function assertSalesReservations(order, details, session = null) {
  assertDetails(details);
  const reservations = await InventoryReservation.find({
    orderId: order._id, orderType: 'sale', status: 'active',
  }).session(session);
  const expected = aggregateLines(details);
  const actual = aggregateLines([
    ...reservations,
    ...details.map(detail => ({ variantId: detail.variantId, quantity: detail.reservedItemIds?.length || 0 })),
  ]);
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
/**
 * Xác nhận đơn bán đã sẵn sàng chuẩn bị và đủ hiện vật cùng giữ chỗ trước khi xuất kho
 */
export async function assertSalesInventoryReady(order, session = null) {
  if (order.orderStatus !== 'shipped') await assertPreparationReady(order, session);
  const selected = await getSelectedSalesInventory(order, { session });
  await assertSalesReservations(order, selected.details, session);
  return selected;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
/**
 * Gán hoặc cập nhật danh sách mã hiện vật cụ thể cho từng dòng đơn bán trong transaction
 */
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

  // Mỗi món giữ cộng 1 vào quantityReserved; đổi món thì món cũ trừ 1, món mới cộng 1
  // Chọn thêm món so với trước thì phần giữ theo số tương ứng chuyển sang món nên tổng không đổi
  const countByVariant = (list) => list.reduce((map, item) => {
    map.set(idOf(item.variantId), (map.get(idOf(item.variantId)) || 0) + 1);
    return map;
  }, new Map());
  const hold = { orderType: 'sale', orderId: order._id, locationId: order.locationId };
  /**
   * Tạo bản ghi điều chỉnh số lượng giữ chỗ tồn kho theo biến thể tại chi nhánh của đơn bán
   */
  const balanceRow = (variantId, quantityReserved) => ({
    locationId: order.locationId, storageId: null, variantId, quantityReserved,
  });
  let removedItems = [];
  if (removedIds.length) {
    removedItems = await InventoryItem.find({ _id: { $in: removedIds } }).session(session);
    if (removedItems.length !== removedIds.length || removedItems.some(item => item.status !== 'reserved')) {
      throw orderError(409, 'Có hiện vật cũ không còn ở trạng thái giữ chỗ; cần đối soát.');
    }
  }
  const removedCount = countByVariant(removedItems);
  const addedCount = countByVariant(addedItems);
  const reopen = [];
  for (const [variantId, removed] of removedCount) {
    const extra = removed - (addedCount.get(variantId) || 0);
    if (extra > 0) {
      const reopened = await reopenOrderHold({ ...hold, variantId, quantity: extra }, session);
      if (reopened) reopen.push(balanceRow(variantId, reopened));
    }
  }
  if (removedItems.length) {
    await moveItems(removedItems, { status: 'available', hold: -1 }, session, { adjustments: reopen });
  }
  if (addedItems.length) {
    const taken = [];
    for (const [variantId, added] of addedCount) {
      const extra = added - (removedCount.get(variantId) || 0);
      if (extra > 0) {
        const count = await takeOrderHold({ ...hold, variantId, quantity: extra }, session);
        if (count) taken.push(balanceRow(variantId, -count));
      }
    }
    await moveItems(addedItems, {
      status: 'reserved', hold: 1, heldBy: { type: 'sale', id: order._id },
    }, session, { adjustments: taken });
  }
  for (const { detail, codes } of rows) {
    await SalesOrderDetail.updateOne({ _id: detail._id }, {
      $set: { reservedItemIds: codes.map(code => byCode.get(code)._id) },
    }, { session });
  }
  return { alreadySelected: false, updated: oldIds.size > 0 };
}

/**
 * Xuất kho chính thức các hiện vật đã chọn, đóng giữ chỗ và ghi sổ biến động kho cho đơn bán
 */
export async function commitSalesStock(order, actorId, session) {
  if (!session) throw new Error('Xuất kho phải chạy trong transaction.');
  const { details, items } = await assertSalesInventoryReady(order, session);
  if (details.some(row => row.itemIds?.length) || await StockMovement.exists({
    referenceType: 'sales_order', referenceId: order._id, movementType: 'sale',
  }).session(session)) {
    throw orderError(409, 'Đơn đã có dữ liệu xuất kho; cần đối soát trước.');
  }
  const reserved = await closeReservations({ orderId: order._id, orderType: 'sale' }, 'consumed', session);
  await moveItems(items, { status: 'sold', hold: -1 }, session, {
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

// Đơn đang gom hàng thì phần chưa về chưa có giữ ở chi nhánh giao nên không so số giữ (strict = false)
export async function releaseSalesInventory(order, session, { strict = true } = {}) {
  if (!session) throw new Error('Nhả hiện vật phải chạy trong transaction.');
  const { details, items } = await getSelectedSalesInventory(order, { session, requireComplete: false });
  if (strict) await assertSalesReservations(order, details, session);
  if (details.some(detail => detail.itemIds?.length)) {
    throw orderError(409, 'Đơn đã có dữ liệu xuất kho, không thể nhả hiện vật.');
  }
  // Món về available và trừ phần giữ của từng món; phần giữ theo số đã chuyển sang món thì đóng lại
  await moveItems(items, { status: 'available', hold: -1 }, session);
  await InventoryReservation.updateMany(
    { orderId: order._id, orderType: 'sale', status: 'consumed' },
    { $set: { status: 'released' } },
    { session },
  );
  await SalesOrderDetail.updateMany({ salesOrderId: order._id }, {
    $set: { reservedItemIds: [] },
  }, { session });
  await refillOrderHolds({
    locationId: order.locationId, variantIds: [...new Set(items.map(item => idOf(item.variantId)))],
  }, session);
}

// Gán món cho đơn bán theo từng mẫu (Map variantId → số lượng), chia lần lượt vào các dòng còn thiếu hiện vật
// Dùng khi tạo đơn (phần có sẵn ở chi nhánh) và khi hàng gom về tới chi nhánh
export async function assignSalesItems(order, quantities, session) {
  if (!session) throw new Error('Gán hiện vật phải chạy trong transaction.');
  const details = await SalesOrderDetail.find({ salesOrderId: order._id }).sort({ _id: 1 }).session(session);
  for (const [variantId, quantity] of quantities) {
    if (!(quantity > 0)) continue;
    const items = await assignItemsToOrder({
      orderType: 'sale', orderId: order._id, locationId: order.locationId, variantId, quantity,
    }, session);
    const queue = [...items];
    for (const detail of details.filter(row => idOf(row.variantId) === idOf(variantId))) {
      const room = detail.quantity - (detail.reservedItemIds?.length || 0) - (detail.itemIds?.length || 0);
      const take = queue.splice(0, Math.max(0, room));
      if (!take.length) continue;
      await SalesOrderDetail.updateOne(
        { _id: detail._id },
        { $push: { reservedItemIds: { $each: take.map(item => item._id) } } },
        { session },
      );
      detail.reservedItemIds = [...(detail.reservedItemIds || []), ...take.map(item => item._id)];
    }
    if (queue.length) throw orderError(409, 'Số hiện vật gán vượt số lượng của đơn bán; cần đối soát.');
  }
}
