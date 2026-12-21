import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { RentalReturn } from '../../models/sale&rental/RentalReturn.js';
import { RentalReturnDetail } from '../../models/sale&rental/RentalReturnDetail.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';

import { REQUEST_STATUS } from '../../utils/rentalStatus.js';

const LABELS = {
  awaiting_stock: 'Đang gom hàng',
  [REQUEST_STATUS]: 'Đang chờ cửa hàng xác nhận',
  confirmed: 'Chờ giao hàng', processing: 'Đang chuẩn bị', shipped: 'Đang giao hàng',
  delivery_failed: 'Giao hàng chưa thành công', renting: 'Đang thuê', overdue: 'Quá hạn trả',
  returning: 'Đang trả hàng', partially_returned: 'Trả một phần', returned: 'Đã hoàn tất',
  completed: 'Đã nhận hàng', cancelled: 'Đã hủy',
};
const STATUSES = {
  rental: [REQUEST_STATUS, 'awaiting_stock', 'confirmed', 'shipped', 'delivery_failed', 'renting', 'overdue', 'returning', 'partially_returned', 'completed', 'cancelled'],
  sale: [REQUEST_STATUS, 'awaiting_stock', 'confirmed', 'processing', 'shipped', 'delivery_failed', 'completed', 'returning', 'returned', 'cancelled'],
};
const RENTAL_HISTORY_GROUPS = {
  awaiting_receipt: ['awaiting_stock', 'confirmed', 'shipped', 'delivery_failed'],
  in_use: ['renting', 'overdue'],
  returns: ['returning', 'partially_returned'],
};
const SALE_HISTORY_GROUPS = {
  awaiting_processing: [REQUEST_STATUS, 'awaiting_stock', 'confirmed', 'processing'],
  awaiting_receipt: ['shipped', 'delivery_failed'],
  returns: ['returning', 'returned'],
};

/**
 * Tổng hợp trạng thái hiển thị cho khách hàng từ trạng thái đơn, vận đơn giao trả và tiến độ trả đồ
 */
export function resolveCustomerOrderStatus(order, type, shipments = [], completedRentalStatus = null, rentalQuantity = 0) {
  let raw = type === 'rental' ? order.rentalStatus : order.orderStatus;
  // Approval and stock collection precede shipping, even with stale shipment records.
  if (raw === REQUEST_STATUS || (type === 'rental' && raw === 'awaiting_stock')) {
    return { id: raw, text: LABELS[raw], chipClass: raw };
  }
  // Completed orders stay terminal even when legacy receipt details are incomplete.
  if (type === 'rental' && !['cancelled', 'draft', 'returned', 'completed'].includes(raw) && completedRentalStatus) {
    raw = completedRentalStatus;
  }
  let id = raw;
  const latest = [...shipments].sort((a, b) =>
    new Date(b.createdAt || 0) - new Date(a.createdAt || 0) || String(b._id).localeCompare(String(a._id)));
  const returning = latest.find(s => s.shipmentType === 'return' && !s.settled
    && ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus));
  const outbound = latest.find(s => s.shipmentType !== 'return' && s.shipmentStatus !== 'cancelled');
  const returnItems = Array.isArray(returning?.items) ? returning.items : [];
  const requestedQuantity = returnItems.reduce((sum, item) => sum + Number(item.quantity ?? 1), 0);
  const isPartialReturnRequest = type === 'rental' && requestedQuantity > 0
    && requestedQuantity < rentalQuantity
    && returnItems.every(item => Number.isFinite(Number(item.quantity ?? 1)) && Number(item.quantity ?? 1) > 0);

  // Terminal lifecycle states outrank stale shipping records. Returns outrank outbound delivery.
  if (raw === 'cancelled' || raw === 'draft' || (type === 'rental' && ['returned', 'completed'].includes(raw))) {
    id = raw;
  } else if (type === 'sale' && order.returnStatus === 'completed') {
    id = 'returned';
  } else if (returning || (type === 'sale' && ['requested', 'returning', 'received'].includes(order.returnStatus))) {
    id = isPartialReturnRequest ? 'partially_returned' : 'returning';
  } else if (['overdue', 'partially_returned', 'completed'].includes(raw)) {
    id = raw;
  } else if (outbound?.shipmentStatus === 'shipped') {
    id = 'shipped';
  } else if (outbound?.shipmentStatus === 'failed') {
    id = 'delivery_failed';
  } else if (outbound?.shipmentStatus === 'delivered') {
    id = type === 'rental' ? 'renting' : 'completed';
  } else if (outbound?.shipmentStatus === 'preparing') {
    id = type === 'sale' && raw === 'processing' ? 'processing' : 'confirmed';
  }

  if (type === 'rental' && id === 'returned') id = 'completed';
  let text = LABELS[id] || id;
  if (type === 'rental' && id === 'completed') text = 'Đã hoàn tất';
  if (type === 'sale' && id === 'confirmed') text = 'Chờ đóng gói';
  if (type === 'sale' && id === 'returned') text = 'Đã trả hàng';
  if (type === 'rental' && id === 'returning') text = 'Đang trả đồ';
  const chipClass = { shipped: 'processing', delivery_failed: 'warning', returning: 'warning' }[id] || id;
  return { id, text, chipClass };
}

/**
 * Chuẩn hóa tham số trang và giới hạn bản ghi lịch sử đơn hàng tối đa 100 dòng mỗi trang
 */
export function normalizeHistoryPagination(page, limit) {
  /**
   * Chuyển đổi giá trị sang số nguyên dương từ 1 trở lên hoặc trả về giá trị mặc định
   */
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) >= 1
    ? Math.floor(Number(value)) : fallback;
  return { page: positive(page, 1), limit: Math.min(100, positive(limit, 20)) };
}

/**
 * Tính tổng số lượng đã đặt và trạng thái hoàn trả thực tế cho danh sách đơn thuê của khách hàng
 */
async function loadRentalReturnProgress(returns, pendingOrderIds = []) {
  const statuses = new Map();
  const quantities = new Map();
  if (!returns.length && !pendingOrderIds.length) return { statuses, quantities };

  const receiptOrders = new Map(returns.map(receipt => [String(receipt._id), String(receipt.rentalOrderId)]));
  const completedOrderIds = new Set(returns.map(receipt => String(receipt.rentalOrderId)));
  const orderIds = [...new Map([...returns.map(receipt => receipt.rentalOrderId), ...pendingOrderIds].map(id => [String(id), id])).values()];
  const [details, returnedDetails] = await Promise.all([
    RentalOrderDetail.find({ rentalOrderId: { $in: orderIds } }).select('_id rentalOrderId quantity').lean(),
    returns.length ? RentalReturnDetail.find({ rentalReturnId: { $in: returns.map(receipt => receipt._id) } })
      .select('rentalReturnId rentalOrderDetailId quantityReturned').lean() : [],
  ]);
  const detailsById = new Map(details.map(detail => [String(detail._id), detail]));
  const returnedByDetail = new Map();
  for (const returned of returnedDetails) {
    const key = String(returned.rentalOrderDetailId);
    const detail = detailsById.get(key);
    if (!detail || String(detail.rentalOrderId) !== receiptOrders.get(String(returned.rentalReturnId))) continue;
    returnedByDetail.set(key, (returnedByDetail.get(key) || 0) + Number(returned.quantityReturned || 1));
  }

  // Match getRentalReturnProgress: old receipts may only be linked through physical order items.
  const legacyDetailIds = details.filter(detail => completedOrderIds.has(String(detail.rentalOrderId))
    && !returnedByDetail.has(String(detail._id))).map(detail => detail._id);
  const legacyItems = legacyDetailIds.length
    ? await RentalOrderItem.find({ rentalOrderDetailId: { $in: legacyDetailIds }, status: { $in: ['returned', 'missing'] } })
      .select('rentalOrderDetailId').lean()
    : [];
  for (const item of legacyItems) {
    const key = String(item.rentalOrderDetailId);
    returnedByDetail.set(key, (returnedByDetail.get(key) || 0) + 1);
  }

  const progressByOrder = new Map();
  for (const detail of details) {
    const key = String(detail.rentalOrderId);
    if (!progressByOrder.has(key)) progressByOrder.set(key, { quantity: 0, returned: 0 });
    const progress = progressByOrder.get(key);
    const quantity = Number(detail.quantity || 1);
    progress.quantity += quantity;
    progress.returned += Math.min(quantity, Math.max(0, returnedByDetail.get(String(detail._id)) || 0));
  }
  for (const [key, progress] of progressByOrder) {
    quantities.set(key, progress.quantity);
    if (progress.returned > 0) {
      statuses.set(key, progress.returned >= progress.quantity ? 'completed' : 'partially_returned');
    }
  }
  return { statuses, quantities };
}

// Filter compact customer-scoped candidates before paging; enrich only the selected IDs later.
export async function selectCustomerHistoryPage({ Model, filter, type, historyStatus, page, limit }) {
  // Accept the former customer filter while exposing completed for fully settled rentals.
  if (type === 'rental' && historyStatus === 'returned') historyStatus = 'completed';
  const groups = type === 'rental' ? RENTAL_HISTORY_GROUPS : type === 'sale' ? SALE_HISTORY_GROUPS : {};
  const groupedStatuses = typeof historyStatus === 'string'
    && Object.hasOwn(groups, historyStatus) ? groups[historyStatus] : null;
  if (!filter.customerId || !STATUSES[type] || (historyStatus !== 'all' && !groupedStatuses && !STATUSES[type].includes(historyStatus))) {
    throw Object.assign(new Error('Bộ lọc trạng thái đơn hàng không hợp lệ.'), { status: 400 });
  }
  const candidates = await Model.find(filter)
    .select('_id createdAt rentalStatus orderStatus returnStatus')
    .sort({ createdAt: -1, _id: -1 }).lean();
  const ids = candidates.map(order => order._id);
  const [shipments, returns] = ids.length ? await Promise.all([
    OrderShipment.find({ orderId: { $in: ids }, orderType: type })
      .select('_id orderId shipmentType shipmentStatus createdAt items.quantity').lean(),
    type === 'rental' ? RentalReturn.find({ rentalOrderId: { $in: ids }, returnStatus: 'completed' })
      .select('_id rentalOrderId shipmentId').lean() : [],
  ]) : [[], []];
  const settled = new Set(returns.filter(r => r.shipmentId).map(r => String(r.shipmentId)));
  const pendingOrderIds = type === 'rental' ? shipments.filter(shipment => shipment.shipmentType === 'return'
    && ['preparing', 'shipped', 'delivered'].includes(shipment.shipmentStatus)
    && !settled.has(String(shipment._id)) && Array.isArray(shipment.items) && shipment.items.length)
    .map(shipment => shipment.orderId) : [];
  const { statuses: completedRentalStatuses, quantities } = await loadRentalReturnProgress(returns, pendingOrderIds);
  const byOrder = new Map();
  for (const shipment of shipments) {
    const key = String(shipment.orderId);
    if (!byOrder.has(key)) byOrder.set(key, []);
    byOrder.get(key).push({ ...shipment, settled: shipment.shipmentType === 'return' && settled.has(String(shipment._id)) });
  }
  const statuses = new Map();
  const matching = candidates.filter(order => {
    const key = String(order._id);
    const status = resolveCustomerOrderStatus(order, type, byOrder.get(key) || [], completedRentalStatuses.get(key), quantities.get(key));
    statuses.set(String(order._id), status);
    return status.id !== 'draft' && (historyStatus === 'all'
      || (groupedStatuses ? groupedStatuses.includes(status.id) : status.id === historyStatus));
  });
  return { ids: matching.slice((page - 1) * limit, page * limit).map(o => o._id), total: matching.length, statuses };
}
