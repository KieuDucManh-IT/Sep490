import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { destinationCoverage, readyPhase } from '../sale&rental/order-readiness.js';
import { workingMinutesBetween } from '../sale&rental/rental-fulfillment-rules.js';
import { appError } from '../warehouse/shared/errors.js';

/**
 * Quy đổi mốc thời gian sang chỉ số ngày theo múi giờ Việt Nam để so sánh lịch giao trả
 */
const day = date => date ? Math.floor((new Date(date).getTime() + 7 * 3600000) / 86400000) : NaN;
/**
 * Trích xuất chuỗi định danh từ một đối tượng tài liệu hoặc giá trị ID trực tiếp
 */
const id = value => String(value?._id ?? value);
const priority = ['missed', 'lateDelivery', 'overdue', 'expired', 'deadline', 'reminder', 'shortToday',
  'deliveryToday', 'receipt', 'review', 'noSource', 'send', 'reconcile', 'returnToday', 'tomorrow', 'prepare'];
const open = ['draft', 'requested', 'awaiting_stock', 'confirmed', 'processing'];
/**
 * Nhóm danh sách bản ghi thành Map theo chuỗi định danh của một khóa chỉ định
 */
const group = (rows, key) => {
  const result = new Map();
  for (const row of rows) {
    const value = id(row[key]);
    if (!result.has(value)) result.set(value, []);
    result.get(value).push(row);
  }
  return result;
};

/**
 * Xác định giai đoạn điều phối và gom hàng hiện tại của đơn dựa trên đơn và phiếu chuyển kho
 */
function collectionStage(order, transfers) {
  const sent = transfers.filter(t => t.status === 'shipped');
  if (sent.some(t => t.received > 0)) return 'partialReceipt';
  if (order.consolidation?.shortage || order.consolidation?.dispatchStatus === 'no_source') return 'noSource';
  if (sent.length) return 'transit';
  if (transfers.some(t => t.direction === 'branch_to_branch' && t.status === 'requested')) return 'source';
  if (transfers.some(t => ['approved', 'preparing'].includes(t.status))) return 'preparingTransfer';
  if (order.fulfillment?.requestStatus === 'requested' || order.consolidation?.dispatchStatus === 'pending') return 'warehouse';
  if (order.rentalStatus && order.fulfillment?.approvedAt && !order.fulfillment.requestStatus) return 'send';
  return 'collecting';
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-047
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-048 */
/**
 * Phân tích trạng thái vận hành, cảnh báo ưu tiên, tồn kho giữ chỗ và chỉ số doanh thu cho từng đơn hàng
 */
export function describeWork(order, { stock, transfers = [], outbound, assigned = false, activeHold = false } = {}, now = new Date()) {
  const rental = Boolean(order.rentalStatus);
  const status = order.rentalStatus || order.orderStatus;
  const pending = status === 'requested';
  const closed = ['cancelled', 'returned', 'completed'].includes(status);
  const sent = !closed && !pending && (['shipped', 'delivered'].includes(outbound) || status === 'shipped');
  const delivered = rental && !closed && !pending && (order.actualDeliveryDate || outbound === 'delivered' ||
    ['renting', 'overdue', 'partially_returned'].includes(status));
  const beforeDelivery = open.includes(status) && !sent && !delivered;
  const today = day(now);
  const start = day(order.startDate) - today;
  const due = day(order.dueDate) - today;
  const overdue = Boolean(delivered && (status === 'overdue' || due < 0));
  const deliveryToday = rental && beforeDelivery && start === 0;
  const returnToday = Boolean(delivered && !overdue && due === 0);
  const awaitingReceipt = !closed && transfers.some(t => t.status === 'shipped');
  const working = pending ? Math.floor(workingMinutesBetween(order.createdAt, now)) : 0;
  const deferred = order.fulfillment?.lockPhase === 'deferred' && new Date(order.fulfillment.lockDeadline) > now;
  let stage = null;
  if (overdue) stage = 'overdue';
  else if (pending) stage = 'review';
  else if (delivered) stage = status === 'partially_returned' ? 'partialReturn' : 'renting';
  else if (sent) stage = outbound === 'delivered' ? 'delivered' : 'shipping';
  else if (beforeDelivery) {
    if (stock?.ready && !stock.reconcile) stage = assigned ? 'handover' : 'ready';
    else if (outbound === 'preparing') stage = 'reconcile';
    else if (deferred) stage = 'deferred';
    else if (status === 'awaiting_stock' || order.consolidation?.required || order.fulfillment?.requestStatus) {
      stage = collectionStage(order, transfers);
    } else if (order.approvalDecision === 'accepted') stage = 'reconcile';
  }
  const warnings = [];
  if (rental && beforeDelivery && due < 0) warnings.push('missed');
  else if (rental && beforeDelivery && start < 0) warnings.push('lateDelivery');
  if (overdue) warnings.push('overdue');
  if (pending) {
    if (rental && working >= 180) warnings.push('expired');
    else if (rental && working >= 120) warnings.push('deadline');
    else if (working >= 90) warnings.push('reminder');
    else warnings.push('review');
  }
  if (deliveryToday) warnings.push(!pending && stock?.missing > 0 && !stock.reconcile ? 'shortToday' : 'deliveryToday');
  if (awaitingReceipt) warnings.push('receipt');
  if (returnToday) warnings.push('returnToday');
  if (rental && beforeDelivery && start === 1) warnings.push('tomorrow');
  if (stage === 'send' || stage === 'noSource') warnings.push(stage);
  if ((beforeDelivery && (stock?.reconcile || stage === 'reconcile')) || (activeHold && (closed || delivered || pending))) warnings.push('reconcile');
  if (stage === 'ready' || stage === 'handover') warnings.push('prepare');
  const alert = priority.find(key => warnings.includes(key)) || null;
  let tab = status === 'draft' ? 'confirmed' : status;
  if (overdue) tab = 'overdue';
  else if (delivered && status !== 'partially_returned') tab = 'renting';
  else if (!rental && sent && outbound !== 'delivered') tab = 'shipped';
  const workDay = rental ? (delivered || sent ? due : start) : day(order.createdAt) - today;
  // A partial fulfilment already reduced totalAmount before delivery.
  const priorRefund = order.consolidation?.shortageResolution === 'partial' && order.returnStatus !== 'completed'
    ? order.consolidation.shortageCustomerConsent?.refundAmount || 0 : 0;
  const metrics = rental ? {
    fee: !pending && !['cancelled', 'draft'].includes(status) ? order.rentalFee || 0 : 0,
    deposit: !closed && ['held', 'partially_refunded', 'partially_deducted'].includes(order.depositStatus)
      ? Math.max(0, (order.depositAmount || 0) - (order.refundedDepositAmount || 0) - (order.deductedDepositAmount || 0)) : 0,
  } : { revenue: status === 'completed' ? Math.max(0, (order.totalAmount || 0) - Math.max(0, (order.refundedAmount || 0) - priorRefund)) : 0 };
  return { _id: order._id, orderCode: order.orderCode, createdAt: order.createdAt, tab, stage, alert, warnings,
    daysLate: alert === 'lateDelivery' ? -start : ['missed', 'overdue'].includes(alert) && due < 0 ? -due : 0, working, workDay, deliveryToday, returnToday,
    awaitingReceipt, stock: beforeDelivery ? stock : null, metrics };
}

/**
 * Trả về thứ hạng độ ưu tiên của cảnh báo chính trên dòng công việc để phục vụ sắp xếp
 */
const rank = row => row.alert ? priority.indexOf(row.alert) : priority.length;
/**
 * So sánh hai dòng công việc theo thời gian tạo tăng dần và mã đơn để phá thế hòa
 */
const oldest = (a, b) => a.createdAt - b.createdAt || id(a).localeCompare(id(b));
/**
 * Sắp xếp dòng công việc theo mức độ cảnh báo ưu tiên, số ngày trễ giảm dần và thời gian tạo
 */
const byPriority = (a, b) => rank(a) - rank(b) || b.daysLate - a.daysLate || oldest(a, b);
/**
 * Kiểm tra dòng công việc của đơn hàng có khớp với thẻ lọc trạng thái đang chọn hay không
 */
const matches = (row, key) => {
  switch (key) {
    case 'all': return true;
    case 'attention': return Boolean(row.alert);
    case 'deliveryToday': return row.deliveryToday;
    case 'returnToday': return row.returnToday;
    case 'receipt': return row.awaitingReceipt;
    case 'ready': return row.stage === 'ready';
    default: return row.tab === key;
  }
};

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-046 */
/**
 * Lọc, thống kê số lượng theo trạng thái, tổng hợp doanh thu cọc, trích xuất đơn khẩn và phân trang công việc
 */
export function summarizeWork(rows, { page = 1, limit = 10, status = 'all', warning = 'all', period = 'all', sort = 'priority' }, rental) {
  if (!['all', 'today', 'tomorrow', 'week'].includes(period) || !['priority', 'newest', 'oldest'].includes(sort) ||
      !['all', ...priority].includes(warning)) throw appError('Bộ lọc công việc không hợp lệ.', 400);
  const base = rows.filter(row => (warning === 'all' || row.warnings.includes(warning)) &&
    (period === 'all' || (period === 'week' ? row.workDay >= 0 && row.workDay < 7 : row.workDay === (period === 'today' ? 0 : 1))));
  const keys = ['all', 'attention', 'requested', 'awaiting_stock', 'confirmed', 'cancelled', 'receipt', 'ready',
    ...(rental ? ['deliveryToday', 'returnToday', 'overdue', 'renting', 'returned', 'partially_returned'] : ['processing', 'shipped', 'completed'])];
  if (!keys.includes(status)) throw appError('Trạng thái công việc không hợp lệ.', 400);
  const counts = Object.fromEntries(keys.map(key => [key, base.filter(row => matches(row, key)).length]));
  /**
   * Tính tổng giá trị của một chỉ số tài chính trên tập hợp các dòng công việc đã lọc
   */
  const sum = key => base.reduce((n, row) => n + row.metrics[key], 0);
  const totals = rental ? { fee: sum('fee'), deposit: sum('deposit') } : { revenue: sum('revenue') };
  const urgent = base.filter(row => row.alert).sort(byPriority).slice(0, 5);
  const filtered = base.filter(row => matches(row, status)).sort(sort === 'priority' ? byPriority : sort === 'oldest' ? oldest : (a,b) => oldest(b,a));
  const totalPages = Math.ceil(filtered.length / limit) || 1;
  const current = Math.min(page, totalPages);
  return { rows: filtered.slice((current - 1) * limit, current * limit), worklist: { counts, totals, urgent },
    pagination: { page: current, limit, totalPages, totalItems: filtered.length } };
}

// Load related rows in batches, never by calling the assessment API (which records a view).
async function describeBatch(orders, rental, now) {
  const Detail = rental ? RentalOrderDetail : SalesOrderDetail;
  const parent = rental ? 'rentalOrderId' : 'salesOrderId';
  const type = rental ? 'rental' : 'sale';
  const ids = orders.filter(order => open.includes(order.rentalStatus || order.orderStatus)).map(order => order._id);
  const holds = await InventoryReservation.find({ orderId: { $in: orders.map(o => o._id) }, orderType: type,
    status: 'active' }).select('orderId orderType status locationId variantId quantity holdMode').lean();
  const holdsByOrder = group(holds, 'orderId');
  /**
   * Lọc các bản ghi giữ chỗ tồn kho đang hoạt động thuộc đúng chi nhánh của đơn hàng
   */
  const localHolds = order => (holdsByOrder.get(id(order)) || []).filter(h => id(h.locationId) === id(order.locationId));
  if (!ids.length) return orders.map(order => describeWork(order, { activeHold: localHolds(order).length > 0 }, now));
  const [details, transfers, shipments] = await Promise.all([
    Detail.find({ [parent]: { $in: ids } }).select(`${parent} variantId quantity reservedItemIds`).lean(),
    StockTransfer.find({ sourceOrderId: { $in: ids }, sourceOrderType: rental ? 'RentalOrder' : 'SalesOrder',
      status: { $in: ['requested', 'approved', 'preparing', 'shipped'] } }).select('sourceOrderId toLocationId direction status').lean(),
    OrderShipment.find({ orderType: type, orderId: { $in: ids }, shipmentType: 'outbound', shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] } })
      .sort({ createdAt: -1 }).select('orderId shipmentStatus').lean(),
  ]);
  const itemIds = details.flatMap(d => d.reservedItemIds || []);
  const shipped = transfers.filter(t => t.status === 'shipped').map(t => t._id);
  const [balances, items, assignments, receipts] = await Promise.all([
    InventoryBalance.find({ locationId: { $in: orders.map(o => o.locationId) }, storageId: null,
      variantId: { $in: details.map(d => d.variantId) } }).select('locationId variantId quantityOnHand quantityReserved quantityUnavailable').lean(),
    itemIds.length ? InventoryItem.find({ _id: { $in: itemIds } }).select('variantId locationId storageId heldBy status').lean() : [],
    rental ? RentalOrderItem.find({ rentalOrderDetailId: { $in: details.map(d => d._id) }, status: 'assigned' }).select('rentalOrderDetailId').lean() : [],
    shipped.length ? StockTransferDetail.find({ transferId: { $in: shipped }, quantityReceived: { $gt: 0 } }).select('transferId').lean() : [],
  ]);
  const received = new Set(receipts.map(r => id(r.transferId)));
  const linesByOrder = group(details, parent);
  const transfersByOrder = group(transfers, 'sourceOrderId'), shipmentsByOrder = group(shipments, 'orderId');
  const assignmentsByLine = group(assignments, 'rentalOrderDetailId'), itemsById = new Map(items.map(item => [id(item), item]));
  const balanceByPair = new Map(balances.map(row => [`${row.locationId}:${row.variantId}`, row]));
  return orders.map(order => {
    const key = id(order), lines = linesByOrder.get(key) || [], ledger = localHolds(order);
    if (!open.includes(order.rentalStatus || order.orderStatus)) return describeWork(order, { activeHold: ledger.length > 0 }, now);
    const local = lines.map(d => balanceByPair.get(`${order.locationId}:${d.variantId}`)).filter(Boolean);
    const selected = lines.flatMap(d => (d.reservedItemIds || []).map(itemId => itemsById.get(id(itemId))).filter(Boolean));
    const coverage = destinationCoverage(order, lines, ledger, local, now, selected);
    const required = coverage.lines.reduce((n, line) => n + line.quantity, 0);
    const missing = coverage.lines.reduce((n, line) => n + line.branchMissing, 0);
    const legacyHeld = rental ? ledger.filter(h => h.holdMode !== 'physical').reduce((n, h) => n + h.quantity, 0) : 0;
    const reconcile = !required || legacyHeld > 0 || (ledger.length > 0 && (order.rentalStatus || order.orderStatus) === 'requested') ||
      coverage.lines.some(l => l.heldAtBranch > l.quantity || l.heldAtBranch + l.branchMissing > l.quantity);
    const stock = { required, held: required - missing, missing, reconcile, legacyHeld, ready: coverage.ready && order.fulfillmentPhase === readyPhase };
    const assigned = lines.length > 0 && lines.every(line => (rental ? assignmentsByLine.get(id(line))?.length : line.reservedItemIds?.length) === line.quantity);
    const incoming = (transfersByOrder.get(key) || []).filter(t => id(t.toLocationId) === id(order.locationId))
      .map(t => ({ ...t, received: received.has(id(t)) ? 1 : 0 }));
    return describeWork(order, { stock, assigned, activeHold: ledger.length > 0, transfers: incoming, outbound: shipmentsByOrder.get(key)?.[0]?.shipmentStatus }, now);
  });
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-046 */
/**
 * Truy vấn theo lô các đơn thuê hoặc đơn mua của chi nhánh và dựng bảng công việc kèm thống kê
 */
export async function branchWorklist({ rental, filter, query, page, limit }) {
  const Model = rental ? RentalOrder : SalesOrder;
  const fields = 'orderCode locationId createdAt approvalDecision fulfillmentPhase consolidation.required consolidation.shortage consolidation.dispatchStatus ' +
    (rental ? 'rentalStatus startDate dueDate actualDeliveryDate depositAmount depositStatus refundedDepositAmount deductedDepositAmount rentalFee fulfillment.approvedAt fulfillment.requestStatus fulfillment.lockPhase fulfillment.lockDeadline'
      : 'orderStatus totalAmount refundedAmount returnStatus consolidation.shortageResolution consolidation.shortageCustomerConsent.refundAmount');
  const now = new Date(), rows = [];
  const cursor = Model.find(filter).select(fields).lean().cursor();
  await cursor.eachAsync(async orders => { rows.push(...await describeBatch(orders, rental, now)); }, { batchSize: 200 });
  const result = summarizeWork(rows, { page, limit, period: query.period, warning: query.warning, sort: query.sort,
    status: query.status || query.rentalStatus || query.orderStatus || 'all' }, rental);
  const pageOrders = result.rows;
  const list = await Model.find({ ...filter, _id: { $in: pageOrders.map(row => row._id) } })
    .select('orderCode createdAt customerId shippingAddress.receiverName shippingAddress.phone startDate dueDate rentalStatus orderStatus paymentStatus depositStatus rentalFee depositAmount totalAmount returnStatus').populate('customerId', 'FullName Information.Phone').lean();
  const byId = new Map(list.map(o => [id(o), o]));
  return { orders: pageOrders.filter(row => byId.has(id(row))).map(row => ({ ...byId.get(id(row)), work: row })),
    pagination: result.pagination, worklist: result.worklist };
}
