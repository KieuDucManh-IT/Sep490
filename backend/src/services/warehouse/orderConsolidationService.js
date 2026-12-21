import { loadCommittedRentalProtection, sellableQuantity } from '../sale&rental/rental-commitment-protection.js';
// Gom hàng cho đơn mua, đơn thuê online khi chi nhánh giao không đủ tồn
// Lúc đặt đơn: lập kế hoạch gợi ý và giữ hàng theo id đơn, chưa tạo phiếu, chờ quản lý kho điều phối
// Đơn đã duyệt xét lượng giữ tại đích; phiếu còn mở không thay thế điều kiện sẵn sàng.
// Chỉ nối kết quả qua quy tắc đáp ứng đơn, không gọi luồng điều chuyển.
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { activeApproval, readCoverage, refreshOrderReadiness, readyPhase } from '../sale&rental/order-readiness.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { Shop } from '../../models/shop/Shop.js';
import User from '../../models/system/User.js';
import { createNotification } from '../system/notificationService.js';
import { getAvailable, getBalances, sumAvailable } from './balanceQueryService.js';
import { buildConsolidationPlan } from './consolidationPlanRules.js';
import { adjustOrderReservation } from './itemStateService.js';
import { orderError, raiseRentalHold, releaseReserved } from './orderStockService.js';
import { assignSalesItems } from '../sale&rental/salesInventoryService.js';
import { checkRentalAvailability, checkSalesAvailability } from './productInventoryHelper.js';
import { RENTAL_TURNAROUND_DAYS } from './rentalScheduleRules.js';
import { heldForTransfersByVariant, supplierPendingOf } from './transferForwardService.js';
import { releaseAllHolds } from './transferHoldService.js';

// Đơn thuê cần gom hàng thì ngày bắt đầu phải cách hôm nay ít nhất từng này ngày
export const CONSOLIDATION_RENTAL_LEAD_DAYS = 3;

const ORDER_MODELS = { SalesOrder, RentalOrder };
const DONE_TRANSFER_STATUSES = ['shipped', 'completed'];
// Phiếu đã hủy hoặc bị chi nhánh lấy từ chối thì không còn tính cho đơn
import { applyDueRentalLock, orderInbound } from './rental-deadline-stock.js';

const LIVE_TRANSFER = { status: { $nin: ['cancelled', 'rejected'] } };
// Phiếu cha NCC của đơn (TASK-034) có dispatch.status, phiếu gom thường và phiếu con thì không
const SUPPLIER_PARENT = { 'dispatch.status': { $ne: null } };
const NOT_SUPPLIER_PARENT = { 'dispatch.status': null };

// Phần NCC của đơn chưa có phiếu chuyển tiếp, cộng mọi phiếu cha còn hiệu lực
const supplierPendingOfOrder = async (orderId, session = null) => {
  const query = StockTransfer.find({ sourceOrderId: orderId, ...LIVE_TRANSFER, ...SUPPLIER_PARENT })
    .select('_id dispatch')
    .lean();
  if (session) query.session(session);
  const pending = new Map();
  for (const parent of await query) {
    for (const [variantId, quantity] of await supplierPendingOf(parent, session)) addTo(pending, variantId, quantity);
  }
  return pending;
};
const ORDER_HOLD = { orderType: 'transfer', status: 'active' };
const WAREHOUSE_MANAGER_ROLE_PATTERN = /^warehouse[\s_-]?manager$/i;
/**
 * Chuyển đổi đối tượng bản ghi hoặc giá trị ID thành chuỗi định danh an toàn
 */
const idOf = (value) => String(value?._id ?? value ?? '');
// Cộng dồn số lượng vào Map theo id
export const addTo = (map, id, quantity) => map.set(idOf(id), (map.get(idOf(id)) || 0) + quantity);
/**
 * Nhận diện lỗi xung đột ghi hoặc lỗi giao dịch tạm thời từ MongoDB để xử lý thử lại
 */
const isWriteConflict = (error) => error?.code === 112 || error?.codeName === 'WriteConflict'
  || (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'));

// Ngày sớm nhất được bắt đầu thuê khi đơn cần gom hàng, dạng yyyy-mm-dd theo giờ máy chủ
export const earliestConsolidationStart = (now = new Date()) => {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + CONSOLIDATION_RENTAL_LEAD_DAYS);
  /**
   * Đệm số 0 vào trước giá trị ngày tháng để đạt đủ hai chữ số
   */
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// Kho tổng và các chi nhánh đang hoạt động, kèm tọa độ của chi nhánh để so khoảng cách
export const loadActiveLocations = async (session = null) => {
  const rows = await InventoryLocation.find({ status: 'active', type: { $in: ['warehouse', 'store'] } })
    .populate('shopId', 'latitude longitude status isDeleted')
    .session(session)
    .lean();
  return rows
    .filter((row) => row.type === 'warehouse' || (row.shopId?.status === 'ACTIVE' && !row.shopId?.isDeleted))
    .map((row) => ({
      locationId: idOf(row._id),
      type: row.type,
      latitude: row.shopId?.latitude ?? null,
      longitude: row.shopId?.longitude ?? null,
    }));
};

// Khả dụng của chi nhánh giao, đơn thuê tính theo kỳ thuê như lúc đặt đơn thường
const deliveryAvailable = async ({ variantId, deliveryLocationId, startDate, dueDate }, session) => {
  const check = startDate && dueDate
    ? await checkRentalAvailability(variantId, deliveryLocationId, 1, startDate, dueDate, session)
    : await checkSalesAvailability(variantId, deliveryLocationId, 1, session);
  return Math.max(0, Number(check.availableQty) || 0);
};

// Khả dụng của kho tổng, đã trừ hàng đang giữ cho các phiếu chuyển tiếp
const centralAvailable = async (locationId, variantId, session) => {
  const available = await getAvailable({ locationId, variantId }, session);
  const held = await heldForTransfersByVariant({ locationId, variantIds: [variantId] }, session);
  return Math.max(0, available - (held.get(idOf(variantId)) || 0));
};

// Khả dụng của từng nơi cho các biến thể của đơn
// Chi nhánh lấy chỉ cho đi phần balance còn trống, phần này đã trừ lịch thuê sắp tới và hàng đang giữ
/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Tổng hợp số lượng tồn khả dụng theo từng biến thể tại các kho và chi nhánh đang hoạt động
 */
export const loadSystemStock = async ({
  variantIds,
  deliveryLocationId,
  protectSaleSources = false,
  startDate,
  dueDate,
}, session = null) => {
  const locations = await loadActiveLocations(session);
  const deliveryId = idOf(deliveryLocationId);
  if (!locations.some((place) => place.locationId === deliveryId)) {
    locations.push({ locationId: deliveryId, type: 'store', latitude: null, longitude: null });
  }
  const otherStores = locations.filter((place) => place.type === 'store' && place.locationId !== deliveryId);
  const balances = otherStores.length && variantIds.length
    ? await getBalances({ locationIds: otherStores.map((place) => place.locationId), variantIds }, session)
    : [];
  const stock = {};
  for (const variantId of variantIds.map(idOf)) {
    const row = {};
    row[deliveryId] = await deliveryAvailable({ variantId, deliveryLocationId, startDate, dueDate }, session);
    for (const place of locations.filter((item) => item.type === 'warehouse')) {
      row[place.locationId] = await centralAvailable(place.locationId, variantId, session);
    }
    for (const place of otherStores) {
      row[place.locationId] = sumAvailable(balances.filter((balance) =>
        idOf(balance.locationId) === place.locationId && idOf(balance.variantId) === variantId));
    }
    stock[variantId] = row;
  }
  if (protectSaleSources) {
    const sourceIds = locations.map(place => place.locationId).filter(key => key !== deliveryId);
    const protection = await loadCommittedRentalProtection({ locationIds: sourceIds, variantIds }, session);
    for (const [variantId, row] of Object.entries(stock)) {
      for (const key of sourceIds) row[key] = sellableQuantity(row[key], protection, variantId, key);
    }
  }
  return { stock, locations };
};

// Tồn của biến thể tại chi nhánh giao và trên toàn hệ thống, dùng cho trang chi tiết và xem trước
const summarizeStock = (stock, deliveryId) => Object.fromEntries(
  Object.entries(stock).map(([variantId, row]) => [
    variantId,
    {
      branchAvailable: row[deliveryId] || 0,
      systemAvailable: Object.values(row).reduce((total, value) => total + (Number(value) || 0), 0),
    },
  ]),
);

// Xem trước, chỉ đọc: có cần gom hàng không, đặt tối đa được bao nhiêu, ngày thuê sớm nhất
export const previewConsolidation = async ({ locationId, items = [], startDate = null, dueDate = null }) => {
  const lines = items.map((item) => ({
    variantId: idOf(item.variantId),
    quantity: Number(item.quantity) || 0,
  }));
  const variantIds = [...new Set(lines.map((line) => line.variantId))];
  const {
    stock,
    locations,
  } = await loadSystemStock({ variantIds, deliveryLocationId: locationId, startDate, dueDate });
  const plan = buildConsolidationPlan({ lines, deliveryLocationId: locationId, stock, locations });
  const summary = summarizeStock(stock, idOf(locationId));
  return {
    needsConsolidation: plan.needsConsolidation,
    lines: plan.lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      ...summary[line.variantId],
    })),
    shortage: plan.shortage,
    sourceCount: plan.transfers.length,
    earliestRentalStartDate: earliestConsolidationStart(),
  };
};

// Lập kế hoạch lúc đặt đơn, chạy trong transaction tạo đơn
// Trả phần lấy ở chi nhánh giao và kế hoạch gom; thiếu toàn hệ thống hoặc khách chưa đồng ý thì báo lỗi
export const planOrderStock = async ({
  locationId, lines, startDate = null, dueDate = null, acceptConsolidation = false,
}, session) => {
  const variantIds = [...new Set(lines.map((line) => idOf(line.variantId)))];
  const {
    stock,
    locations,
  } = await loadSystemStock({ variantIds, deliveryLocationId: locationId, startDate, dueDate }, session);
  const plan = buildConsolidationPlan({ lines, deliveryLocationId: locationId, stock, locations });
  const skuOf = new Map(lines.map((line) => [idOf(line.variantId), line.sku || idOf(line.variantId)]));
  if (plan.shortage.length) {
    const [first] = plan.shortage;
    throw orderError(
      409,
      `Sản phẩm ${skuOf.get(first.variantId)} chỉ còn tối đa ${first.maxQuantity} trên toàn hệ thống.`,
      'ERR_OUT_OF_STOCK',
      { shortage: plan.shortage },
    );
  }
  if (plan.needsConsolidation && startDate) {
    const earliest = earliestConsolidationStart();
    if (String(startDate).slice(0, 10) < earliest) {
      throw orderError(
        400,
        `Đơn cần gom hàng từ nơi khác nên ngày bắt đầu thuê sớm nhất là ${earliest}.`,
        'ERR_CONSOLIDATION_LEAD_TIME',
        { earliestRentalStartDate: earliest },
      );
    }
  }
  if (plan.needsConsolidation && !acceptConsolidation) {
    throw orderError(
      409,
      'Cần gom hàng từ nơi khác, đơn có thể giao muộn 1–2 ngày. Vui lòng xác nhận để tiếp tục đặt.',
      'ERR_NEEDS_CONSOLIDATION',
      { sourceCount: plan.transfers.length, lines: plan.lines },
    );
  }
  const deliveryId = idOf(locationId);
  const localLines = plan.lines
    .map((line) => ({
      variantId: line.variantId,
      sku: skuOf.get(line.variantId),
      quantity: line.sources.filter((source) => source.locationId === deliveryId)
        .reduce((total, source) => total + source.quantity, 0),
    }))
    .filter((line) => line.quantity > 0);
  return { plan, localLines, locations };
};

// Giữ hàng ở chi nhánh lấy bằng cách tăng quantityReserved, hết hàng hoặc bị khách khác giành thì báo 409
const holdAtStore = async ({ locationId, variantId, quantity }, session) => {
  let row = null;
  try {
    row = await adjustOrderReservation({ locationId, variantId, quantity }, session);
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  if (!row) {
    throw orderError(
      409,
      'Hàng ở chi nhánh khác vừa được khách khác đặt, vui lòng thử lại.',
      'ERR_OUT_OF_STOCK',
    );
  }
};

// Kiểm kho tổng còn đủ hàng, không đủ thì báo 409
const assertCentralHas = async ({ locationId, variantId, quantity }, session) => {
  if (await centralAvailable(locationId, variantId, session) < quantity) {
    throw orderError(
      409,
      'Hàng ở kho tổng vừa được dùng cho yêu cầu khác, vui lòng thử lại.',
      'ERR_OUT_OF_STOCK',
    );
  }
};

// Giữ hàng ở một nơi lấy cho orderId (id đơn lúc chờ điều phối, id phiếu sau khi điều phối)
// Chi nhánh thì tăng quantityReserved, kho tổng chỉ cần bản ghi giữ hàng
export const holdSource = async ({ orderId, fromLocationId, variantId, quantity, fromStore }, session) => {
  if (fromStore) await holdAtStore({ locationId: fromLocationId, variantId, quantity }, session);
  else await assertCentralHas({ locationId: fromLocationId, variantId, quantity }, session);
  await InventoryReservation.create([{
    variantId,
    locationId: fromLocationId,
    orderType: 'transfer',
    orderId,
    quantity,
    reservedAt: new Date(),
  }], { session });
};

// Giữ hàng theo id đơn cho từng dòng gợi ý { variantId, fromLocationId, quantity }
export const holdPlanForOrder = async ({ order, rows, locations }, session) => {
  const typeOf = new Map(locations.map((place) => [idOf(place.locationId), place.type]));
  for (const row of rows) {
    await holdSource({
      orderId: order._id,
      fromLocationId: row.fromLocationId,
      variantId: row.variantId,
      quantity: row.quantity,
      fromStore: typeOf.get(idOf(row.fromLocationId)) === 'store',
    }, session);
  }
};

// Đổi nhóm phiếu của kế hoạch thành từng dòng { variantId, fromLocationId, quantity }
export const planRows = (plan) => plan.transfers.flatMap((group) => group.items.map((item) => ({
  variantId: item.variantId,
  fromLocationId: group.fromLocationId,
  quantity: item.quantity,
})));

// Cộng số lượng theo biến thể
const totalsByVariant = (rows) => {
  const totals = new Map();
  for (const row of rows) addTo(totals, row.variantId, row.quantity);
  return totals;
};

// Lúc đặt đơn: giữ hàng theo gợi ý bằng id đơn, chưa tạo phiếu, đơn chờ quản lý kho điều phối
export const holdConsolidationSources = async ({ plan, locations, order, orderType, session }) => {
  const rows = planRows(plan);
  await holdPlanForOrder({ order, rows, locations }, session);
  const needed = [...totalsByVariant(rows)].map(([variantId, quantity]) => ({ variantId, quantity }));
  const fields = {
    'consolidation.dispatchStatus': 'pending',
    'consolidation.needed': needed,
    'consolidation.plan': rows,
    'consolidation.dispatchRequestedAt': new Date(),
  };
  await ORDER_MODELS[orderType].updateOne({ _id: order._id }, { $set: fields }, { session });
  if (typeof order.set === 'function') order.set(fields);
  return rows;
};

// Số đơn đang giữ ở từng nơi, khóa là "nơi|biến thể"
export const heldForOrder = async (orderId, session = null) => {
  const query = InventoryReservation.find({ ...ORDER_HOLD, orderId })
    .select('locationId variantId quantity')
    .lean();
  if (session) query.session(session);
  const held = new Map();
  for (const row of await query) {
    const key = `${idOf(row.locationId)}|${idOf(row.variantId)}`;
    held.set(key, (held.get(key) || 0) + (row.quantity || 0));
  }
  return held;
};

// Nhả mọi phần đang giữ theo id đơn, chi nhánh thì giảm lại quantityReserved
export const releaseOrderHolds = async (order, session) => {
  const holds = await InventoryReservation.find({ ...ORDER_HOLD, orderId: order._id })
    .session(session)
    .lean();
  if (!holds.length) return;
  const storeIds = await InventoryLocation.find({
    _id: { $in: holds.map((row) => row.locationId) },
    type: 'store',
  }).distinct('_id').session(session);
  const stores = new Set(storeIds.map(idOf));
  for (const hold of holds.filter((row) => stores.has(idOf(row.locationId)))) {
    const row = await adjustOrderReservation({
      locationId: hold.locationId, variantId: hold.variantId, quantity: -hold.quantity,
    }, session);
    if (!row) throw orderError(409, 'Số giữ hàng ở chi nhánh không khớp, vui lòng báo quản lý kho.');
  }
  await InventoryReservation.updateMany(
    { _id: { $in: holds.map((row) => row._id) } },
    { $set: { status: 'released' } },
    { session },
  );
};

// Phiếu lấy hàng do quản lý kho điều phối: phiếu gom của đơn hoặc phiếu con của yêu cầu bổ sung
export const isDispatchedSource = (transfer) => Boolean(transfer?.sourceOrderId)
  || transfer?.childKind === 'dispatch';

// Hủy các phiếu gom của đơn và nhả hàng đã giữ (cả phần giữ theo id đơn), đã có phiếu xuất thì không cho hủy
/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-014 */
/**
 * Hủy các yêu cầu, phiếu điều chuyển gom hàng chưa xuất và giải phóng hàng đang giữ cho đơn
 */
export const cancelOrderConsolidation = async (order, session) => {
  for (const request of order.fulfillment?.consolidationRequests || []) {
    if (request.requestStatus === 'requested') request.requestStatus = 'cancelled';
  }
  if (order.fulfillment?.requestStatus === 'requested' ||
      (!order.fulfillment?.requestStatus && order.fulfillment?.approvedAt && order.fulfillment?.sources?.length)) {
    const held = await InventoryReservation.find({ orderId: order._id, orderType: 'transfer', status: 'active' }).session(session);
    const locations = await InventoryLocation.find({ _id: { $in: held.map(row => row.locationId) } }).session(session).lean();
    for (const row of held) {
      if (locations.some(location => idOf(location) === idOf(row.locationId) && location.type === 'store')) {
        await adjustOrderReservation({ locationId: row.locationId, variantId: row.variantId, quantity: -row.quantity }, session);
      }
    }
    await InventoryReservation.updateMany({ orderId: order._id, orderType: 'transfer', status: 'active' },
      { $set: { status: 'released' } }, { session });
    order.fulfillment.requestStatus = 'cancelled';
  }
  const transfers = await StockTransfer.find({ sourceOrderId: order._id }).session(session);
  const keepInTransit = order.orderStatus && order.approvalDecision === 'accepted';
  if (!keepInTransit && transfers.some((transfer) => DONE_TRANSFER_STATUSES.includes(transfer.status))) {
    throw orderError(
      409,
      'Đơn đã có phiếu gom hàng xuất kho nên không thể hủy. Vui lòng liên hệ cửa hàng.',
      'ERR_CONSOLIDATION_SHIPPED',
    );
  }
  for (const transfer of transfers.filter((row) => !['cancelled', 'rejected', ...DONE_TRANSFER_STATUSES].includes(row.status))) {
    const details = await StockTransferDetail.find({ transferId: transfer._id }).session(session);
    await releaseAllHolds(transfer, details, session);
    transfer.status = 'cancelled';
    transfer.cancelledAt = new Date();
    transfer.cancelReason = `Hủy theo đơn ${order.orderCode}`;
    await transfer.save({ session });
  }
  await releaseOrderHolds(order, session);
};

// Số mỗi mẫu còn phải điều phối: số cần lấy từ nơi khác, trừ phần các phiếu còn hiệu lực đã nhận
// và phần đã báo không còn nguồn. Phiếu chờ chi nhánh xác nhận tính theo số yêu cầu
/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-038 */
/**
 * Tính số lượng còn thiếu cần điều phối theo từng biến thể của đơn hàng
 */
export const missingOfOrder = async (order, session = null) => {
  if (order.approvalDecision === 'accepted' && order.orderStatus) {
    const { lines } = await readCoverage(order, session);
    const { byVariant } = await orderInbound(order, session, 'SalesOrder');
    return new Map(lines.map(line => [line.variantId, line.branchMissing - (byVariant.get(line.variantId) || 0)])
      .filter(([, quantity]) => quantity > 0));
  }
  const transferQuery = StockTransfer.find({ sourceOrderId: order._id, ...LIVE_TRANSFER, ...NOT_SUPPLIER_PARENT })
    .select('_id status')
    .lean();
  if (session) transferQuery.session(session);
  const transfers = await transferQuery;
  const statusOf = new Map(transfers.map((row) => [idOf(row._id), row.status]));
  const detailQuery = StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .lean();
  if (session) detailQuery.session(session);
  const missing = new Map();
  /**
   * Cộng dồn số lượng cần điều phối hoặc đã phân bổ vào bản đồ thiếu hụt theo biến thể
   */
  const add = (variantId, quantity) => addTo(missing, variantId, quantity);
  for (const row of order.consolidation?.needed || []) add(row.variantId, row.quantity || 0);
  for (const detail of await detailQuery) {
    const status = statusOf.get(idOf(detail.transferId));
    const taken = status === 'requested' ? detail.quantityRequested : detail.quantityApproved;
    add(detail.variantId, -(taken || 0));
  }
  for (const row of order.consolidation?.unsourced || []) add(row.variantId, -(row.quantity || 0));
  // Phần đang chờ NCC chưa có phiếu con, phiếu con đã tính ở trên
  for (const [variantId, quantity] of await supplierPendingOfOrder(order._id, session)) add(variantId, -quantity);
  return new Map([...missing].filter(([, quantity]) => quantity > 0));
};

// Giữ hàng của đơn ở chi nhánh giao cho số món đạt vừa nhận qua phiếu gom
/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-044 */
/**
 * Tạo giữ hàng cho đơn thuê hoặc đơn bán đối với số lượng hàng đạt vừa nhập về chi nhánh
 */
const holdArrivedStock = async ({ order, orderType, detail, quantity, sourceTransferId }, session) => {
  const rental = orderType === 'RentalOrder';
  await InventoryReservation.create([{
    variantId: detail.variantId,
    locationId: order.locationId,
    orderType: rental ? 'rental' : 'sale',
    orderId: order._id,
    sourceTransferId,
    ...(rental && activeApproval(order) && { holdMode: 'physical' }),
    quantity,
    startDate: rental ? order.startDate : null,
    dueDate: rental ? order.dueDate : null,
    turnaroundDays: rental ? (order.fulfillment?.approvedAt ? 0 : RENTAL_TURNAROUND_DAYS) : undefined,
    reservedAt: new Date(),
  }], { session });
  if (rental && !activeApproval(order)) {
    await raiseRentalHold({ locationId: order.locationId, variantIds: [detail.variantId] }, session);
    return;
  }
  const row = await adjustOrderReservation(
    { locationId: order.locationId, variantId: detail.variantId, quantity },
    session,
  );
  if (!row) {
    throw orderError(409, 'Tồn chi nhánh giao không khớp với hàng vừa nhận, vui lòng báo quản lý kho.');
  }
  // Luồng cũ gán khi chốt phiếu; đơn online giữ theo số đến khi đủ điều kiện chuẩn bị.
  if (!rental && !activeApproval(order)) {
    await assignSalesItems(order, new Map([[idOf(detail.variantId), quantity]]), session);
  }
};

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-044
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-023 */
/**
 * Đối soát và điều chỉnh lại phần hàng đang giữ của đơn khi nhận phiếu điều chuyển gom hàng
 */
export const reconcileReceiptHolds = async (transfer, details, receipt, session) => {
  const Model = ORDER_MODELS[transfer.sourceOrderType];
  if (!Model) return;
  const order = await Model.findById(transfer.sourceOrderId).session(session);
  if (!order || idOf(order.locationId) !== idOf(transfer.toLocationId)) return;
  if (order.approvalDecision === 'accepted') {
    if (!activeApproval(order)) return;
    const rows = new Map(receipt.items.map(line => [line.detailId, line]));
    const usable = new Map();
    for (const detail of details) {
      const line = rows.get(idOf(detail));
      if (!line) return;
      addTo(usable, detail.variantId, Math.max(0, line.quantityReceived - line.quantityDamaged));
    }
    const held = await InventoryReservation.find({ orderId: order._id, locationId: order.locationId,
      sourceTransferId: transfer._id, orderType: order.rentalStatus ? 'rental' : 'sale', status: 'active' }).session(session);
    for (const hold of held) {
      const key = idOf(hold.variantId);
      const keep = Math.min(hold.quantity, usable.get(key) || 0);
      usable.set(key, (usable.get(key) || 0) - keep);
      const release = hold.quantity - keep;
      if (!release) continue;
      if (keep) hold.quantity = keep;
      else hold.status = 'released';
      await hold.save({ session });
      const pair = { locationId: order.locationId, variantId: hold.variantId };
      await releaseReserved({ locationId: order.locationId, reservedByVariant: new Map([[key, release]]) }, session);
      if (order.fulfillment?.lockPhase) {
        await InventoryReservation.create([{ ...pair, orderId: order._id, orderType: 'rental', quantity: release,
          startDate: order.startDate, dueDate: order.dueDate, status: 'committed', turnaroundDays: 0 }], { session });
      }
    }
    return;
  }
  if (transfer.sourceOrderType !== 'RentalOrder') return;
  const held = await InventoryReservation.find({ orderId: transfer.sourceOrderId, sourceTransferId: transfer._id,
    orderType: 'rental', status: 'active' }).session(session).lean();
  if (!held.length) return;
  const quantities = new Map();
  for (const row of held) quantities.set(idOf(row.variantId), (quantities.get(idOf(row.variantId)) || 0) + row.quantity);
  quantities.datedBookings = held;
  const physical = held.filter(row => row.holdMode === 'physical');
  if (physical.length) {
    if (!['confirmed', 'awaiting_stock'].includes(order.rentalStatus))
      throw orderError(409, 'Đơn đã đóng hoặc đã bàn giao, không thể sửa lượng giữ.');
    await InventoryReservation.insertMany(physical.map(row => ({ locationId: row.locationId, variantId: row.variantId,
      orderId: row.orderId, orderType: 'rental', quantity: row.quantity, startDate: row.startDate, dueDate: row.dueDate,
      status: 'committed', turnaroundDays: 0 })), { session });
    order.fulfillment.lockPhase = 'deferred';
    await order.save({ session });
  }
  await InventoryReservation.updateMany({ _id: { $in: held.map(row => row._id) } }, { $set: { status: 'released' } }, { session });
  await releaseReserved({ locationId: transfer.toLocationId, reservedByVariant: quantities }, session);
};

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-044
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-023 */
/**
 * Cập nhật giữ hàng và đánh giá lại tiến độ sẵn sàng của đơn khi phiếu gom hàng hoàn tất
 */
export const onOrderTransferCompleted = async ({ transfer, details, session }) => {
  const Model = ORDER_MODELS[transfer.sourceOrderType];
  if (!Model || !['shipped', 'completed'].includes(transfer.status)) return null;
  const order = await Model.findById(transfer.sourceOrderId).session(session);
  if (!order || idOf(transfer.toLocationId) !== idOf(order.locationId)
      || details.some(line => idOf(line.transferId) !== idOf(transfer))) return null;
  if (order.approvalDecision === 'accepted') {
    if (!activeApproval(order)) return null;
    const wasReady = order.fulfillmentPhase === readyPhase;
    // Cùng ghi đơn với thao tác hủy khi thay đổi lượng giữ từng phần.
    let addedHold = false;
    const quantities = new Map();
    for (const line of details) addTo(quantities, line.variantId, Math.max(0, line.quantityReceived - line.quantityDamaged));
    const held = await InventoryReservation.find({ orderId: order._id, locationId: order.locationId,
      orderType: order.rentalStatus ? 'rental' : 'sale', sourceTransferId: transfer._id, status: 'active' }).session(session).lean();
    for (const hold of held) addTo(quantities, hold.variantId, -hold.quantity);
    if (order.fulfillment?.lockPhase) {
      await applyDueRentalLock(order, session, new Date(), { id: transfer._id, quantities });
    } else {
      const { lines } = await readCoverage(order, session);
      for (const line of lines) {
        let quantity = Math.min(line.quantity - line.heldAtBranch, quantities.get(line.variantId) || 0);
        if (quantity > 0 && order.orderStatus) {
          const stock = await checkSalesAvailability(line.variantId, order.locationId, quantity, session);
          quantity = Math.min(quantity, stock.availableQty);
        }
        if (quantity > 0) {
          await holdArrivedStock({ order, orderType: transfer.sourceOrderType,
            detail: line, quantity, sourceTransferId: transfer._id }, session);
          addedHold = true;
        }
      }
    }
    const outcome = await evaluateOrderProgress(order, transfer.sourceOrderType, session);
    if (addedHold) order.increment();
    if (addedHold || order.isModified()) await order.save({ session });
    return { order, outcome: wasReady && outcome === 'ready' ? 'waiting' : outcome };
  }
  // Giữ luồng cũ: chỉ xử lý mua ngoài quy trình duyệt khi chốt phiếu.
  if (transfer.sourceOrderType === 'SalesOrder' && transfer.status !== 'completed') return null;
  if (order?.fulfillment?.lockPhase) {
    if (!['confirmed', 'awaiting_stock'].includes(order.rentalStatus)) return null;
    const quantities = new Map(details.map(line => [idOf(line.variantId),
      Math.max(0, (line.quantityReceived || 0) - (line.quantityDamaged || 0))]));
    const held = await InventoryReservation.find({ orderId: order._id, sourceTransferId: transfer._id, status: 'active',
      orderType: 'rental', holdMode: 'physical' }).session(session).lean();
    for (const row of held) quantities.set(idOf(row.variantId), Math.max(0, (quantities.get(idOf(row.variantId)) || 0) - row.quantity));
    const phase = order.fulfillment.lockPhase;
    await applyDueRentalLock(order, session, new Date(), { id: transfer._id, quantities });
    return { order, outcome: phase !== 'locked' && order.fulfillment.lockPhase === 'locked' ? 'ready' : 'waiting' };
  }
  const statusField = transfer.sourceOrderType === 'RentalOrder' ? 'rentalStatus' : 'orderStatus';
  if (order[statusField] !== 'awaiting_stock') return null;
  for (const detail of details) {
    const good = Math.max(0, (detail.quantityReceived || 0) - (detail.quantityDamaged || 0));
    // Phần đã giữ của phiếu này gồm cả phần đã chuyển sang món (consumed)
    const held = await InventoryReservation.find({ orderId: order._id, sourceTransferId: transfer._id,
      variantId: detail.variantId, status: { $in: ['active', 'consumed'] } }).session(session).lean();
    const additional = good - held.reduce((sum, row) => sum + row.quantity, 0);
    if (additional > 0) {
      await holdArrivedStock({ order, orderType: transfer.sourceOrderType, detail, quantity: additional, sourceTransferId: transfer._id }, session);
    }
  }
  const outcome = await evaluateOrderProgress(order, transfer.sourceOrderType, session);
  if (outcome !== 'waiting') await order.save({ session });
  return { order, outcome };
};

// Phiếu nhận thiếu có thể đã được bù từ nguồn khác. Chỉ tính lượng đơn còn thiếu tại đích.
const immediateRentalShortage = async (order, session) => {
  const details = await RentalOrderDetail.find({ rentalOrderId: order._id }).select('variantId quantity').session(session).lean();
  const held = await InventoryReservation.find({ orderType: 'rental', orderId: order._id,
    locationId: order.locationId, status: 'active' }).select('variantId quantity').session(session).lean();
  const remaining = new Map();
  for (const line of details) addTo(remaining, line.variantId, line.quantity);
  for (const row of held) addTo(remaining, row.variantId, -row.quantity);
  return new Map([...remaining].filter(([, quantity]) => quantity > 0));
};

// Còn chờ điều phối hoặc còn phiếu chưa nhận xong thì chờ
// Đơn cũ không có dispatchStatus coi như đã điều phối
// Nhận thiếu hoặc có phần không còn nguồn thì bật shortage, đủ thì đơn về confirmed
/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-021 */
/**
 * Đánh giá tiến độ gom hàng của đơn để chuyển sang trạng thái sẵn sàng, đang chờ hoặc thiếu hàng
 */
export const evaluateOrderProgress = async (order, orderType, session) => {
  if (order.approvalDecision === 'accepted') {
    if (!activeApproval(order)) return 'waiting';
    if (await refreshOrderReadiness(order, session)) return 'ready';
    if (order.fulfillment?.lockPhase || order.consolidation.dispatchStatus === 'pending') return 'waiting';
    if ((await orderInbound(order, session, orderType)).open) return 'waiting';
    order.consolidation.shortage = true;
    return 'shortage';
  }
  if (order.fulfillment?.lockPhase) {
    await applyDueRentalLock(order, session);
    return order.fulfillment.lockPhase === 'locked' ? 'ready' : 'waiting';
  }
  if (order.consolidation?.dispatchStatus === 'pending') return 'waiting';
  const transfers = await StockTransfer.find({ sourceOrderId: order._id, ...LIVE_TRANSFER, ...NOT_SUPPLIER_PARENT })
    .select('_id status')
    .session(session)
    .lean();
  if (transfers.some((row) => row.status !== 'completed')) return 'waiting';
  // Còn hàng NCC chưa về kho tổng thì chờ; phiếu cha không có số nhận nên không xét thiếu
  if ((await supplierPendingOfOrder(order._id, session)).size) return 'waiting';
  if (orderType === 'RentalOrder' && order.fulfillment?.approvedAt) {
    const missing = await immediateRentalShortage(order, session);
    order.consolidation.shortage = missing.size > 0;
    if (missing.size) return 'shortage';
    order.consolidation.required = false;
    order.rentalStatus = 'confirmed';
    return 'ready';
  }
  const allDetails = await StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .session(session)
    .lean();
  const short = allDetails.some((row) =>
    (row.quantityReceived || 0) - (row.quantityDamaged || 0) < (row.quantityApproved || 0))
    || (order.consolidation?.unsourced || []).some((row) => row.quantity > 0);
  if (short) {
    order.consolidation.shortage = true;
    return 'shortage';
  }
  order[orderType === 'RentalOrder' ? 'rentalStatus' : 'orderStatus'] = 'confirmed';
  if (orderType === 'SalesOrder') order.confirmedAt = new Date();
  return 'ready';
};

// Quản lý chi nhánh của một kho cửa hàng
export const branchManagerOf = async (locationId) => {
  const location = await InventoryLocation.findById(locationId).select('shopId').lean();
  const shop = location?.shopId ? await Shop.findById(location.shopId).select('managerId').lean() : null;
  return shop?.managerId || null;
};

// Gửi thông báo, lỗi chỉ ghi log
export const notify = async (payload) => {
  if (!payload.userId) return;
  try {
    await createNotification({ type: 'system', ...payload });
  } catch (error) {
    console.error('[orderConsolidation] Lỗi gửi thông báo:', error.message);
  }
};

// Báo mọi quản lý kho đang hoạt động
export const notifyWarehouseManagers = async (payload) => {
  const managers = await User.find({ Role: WAREHOUSE_MANAGER_ROLE_PATTERN, Status: /^active$/i })
    .select('_id')
    .lean();
  for (const manager of managers) await notify({ ...payload, userId: manager._id });
};

// Gọi sau khi đặt đơn xong: báo quản lý kho có đơn chờ điều phối, báo chi nhánh giao đơn đang gom hàng
export const notifyDispatchPending = async (order) => {
  const referenceType = order.rentalStatus ? 'RentalOrder' : 'SalesOrder';
  await notifyWarehouseManagers({
    title: 'Có đơn chờ điều phối gom hàng',
    message: `Đơn ${order.orderCode} cần gom hàng từ nơi khác, vui lòng xác nhận nơi lấy.`,
    link: '/warehousemanager/consolidation-dispatch',
    referenceType,
    referenceId: order._id,
  });
  const orderLink = order.rentalStatus ? '/branch/rental-orders' : '/branch/sale-orders';
  await notify({
    userId: await branchManagerOf(order.locationId),
    title: 'Đơn đang gom hàng',
    message: `Đơn ${order.orderCode} cần gom hàng từ nơi khác, đang chờ kho tổng điều phối.`,
    link: orderLink,
    referenceType,
    referenceId: order._id,
    metadata: { orderCode: order.orderCode },
  });
};

// Báo khách đơn đã gom đủ, hoặc báo chi nhánh giao đơn đang thiếu hàng, gọi sau khi chốt nhận phiếu
export const notifyConsolidationProgress = async (result) => {
  if (!result || result.outcome === 'waiting') return;
  const { order, outcome } = result;
  if (outcome === 'ready') {
    await notify({
      userId: order.customerId,
      title: 'Đơn đã gom đủ hàng',
      message: `Đơn ${order.orderCode} đã đủ hàng và đang được chuẩn bị giao.`,
      link: order.rentalStatus ? '/rental-orders' : '/rental-orders?tab=sale',
      referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
      referenceId: order._id,
      metadata: { orderCode: order.orderCode },
    });
    return;
  }
  await notify({
    userId: await branchManagerOf(order.locationId),
    title: 'Đơn gom hàng bị thiếu',
    message: `Đơn ${order.orderCode} không gom đủ hàng. Hãy chọn giao phần đang có hoặc hủy đơn.`,
    link: order.rentalStatus ? '/branch/rental-orders' : '/branch/sale-orders',
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
    metadata: { orderCode: order.orderCode },
  });
};

// Phần đơn đang chờ hàng NCC theo từng phiếu cha, để màn chi tiết đơn hiện "Chờ hàng NCC"
export const supplierWaitingOfOrder = async (orderId) => {
  const parents = await StockTransfer.find({ sourceOrderId: orderId, status: 'dispatched', ...SUPPLIER_PARENT })
    .select('_id transferCode dispatch')
    .lean();
  const rows = [];
  for (const parent of parents) {
    const pending = await supplierPendingOf(parent);
    const quantity = [...pending.values()].reduce((total, value) => total + value, 0);
    if (quantity > 0) rows.push({ transferId: parent._id, transferCode: parent.transferCode, quantity });
  }
  return rows;
};

// Các phiếu gom của một đơn, để màn chi tiết đơn hiện nơi lấy và trạng thái
export const findOrderTransfers = (orderId) => StockTransfer.find({ sourceOrderId: orderId })
  .select('transferCode status direction fromLocationId toLocationId consolidationRequestId shortShipReason sourceDecisionReason '
    + 'parentTransferId childKind dispatch.status dispatch.supplierPlanned')
  .populate('fromLocationId', 'code name type')
  .sort({ createdAt: 1 })
  .lean();

// Số món đạt còn thiếu theo từng biến thể: phần các phiếu nhận thiếu cộng phần đã báo không còn nguồn
export const shortageOfOrder = async (order, session) => {
  const transfers = await StockTransfer.find({ sourceOrderId: order._id, ...LIVE_TRANSFER, ...NOT_SUPPLIER_PARENT })
    .select('_id status')
    .session(session)
    .lean();
  if (activeApproval(order)) {
    const { lines } = await readCoverage(order, session);
    return { transfers, short: new Map(lines.filter(line => line.branchMissing > 0).map(line => [line.variantId, line.branchMissing])) };
  }
  if (order.fulfillment?.approvedAt && !order.fulfillment?.lockPhase) {
    return { transfers, short: await immediateRentalShortage(order, session) };
  }
  const details = await StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .session(session)
    .lean();
  const short = new Map();
  /**
   * Cộng dồn số lượng hàng còn thiếu vào bản đồ thiếu hụt theo từng biến thể của đơn
   */
  const add = (variantId, quantity) => addTo(short, variantId, quantity);
  for (const detail of details) {
    const missing = (detail.quantityApproved || 0)
      - Math.max(0, (detail.quantityReceived || 0) - (detail.quantityDamaged || 0));
    if (missing > 0) add(detail.variantId, missing);
  }
  for (const row of order.consolidation?.unsourced || []) {
    if (row.quantity > 0) add(row.variantId, row.quantity);
  }
  return { transfers, short };
};
