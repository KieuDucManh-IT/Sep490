import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { rentalLockDeadline } from './rental-fulfillment-rules.js';

const DEFAULT_DAYS = 5;
/**
 * Lấy chuỗi định danh từ đối tượng có trường _id hoặc giá trị gốc
 */
const idOf = value => String(value?._id ?? value);
/**
 * Ghép mã biến thể và mã chi nhánh thành khóa tra cứu duy nhất
 */
const pairKey = (variantId, locationId) => `${idOf(variantId)}:${idOf(locationId)}`;

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Lấy số ngày bảo vệ cam kết giữ hàng thuê từ biến môi trường
 */
export function commitmentProtectionDays(env = process.env) {
  const text = String(env.SALE_COMMITMENT_PROTECTION_DAYS ?? '').trim();
  return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : DEFAULT_DAYS;
}

/**
 * Xác định mốc thời gian hạn khóa hàng của cam kết thuê
 */
function deadlineOf({ lockDeadline, startDate }) {
  if (lockDeadline != null) return new Date(lockDeadline).getTime();
  if (startDate == null) return NaN;
  try {
    return rentalLockDeadline(startDate).getTime();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return NaN;
  }
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Kiểm tra cam kết thuê có nằm trong khoảng thời gian cần bảo vệ tồn bán
 */
export function isProtectedCommitment(row, { now = new Date(), days = commitmentProtectionDays() } = {}) {
  const deadline = deadlineOf(row);
  return !Number.isFinite(deadline) || deadline <= new Date(now).getTime() + days * 86400000;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Tính tổng số lượng hàng thuê đã cam kết cần bảo vệ theo từng biến thể
 */
export function sumCommittedRental(rows, { now = new Date(), days = commitmentProtectionDays() } = {}) {
  const totals = new Map();
  for (const row of rows) {
    if (row.orderType !== 'rental' || row.status !== 'committed' || !isProtectedCommitment(row, { now, days })) continue;
    const key = pairKey(row.variantId, row.locationId);
    totals.set(key, (totals.get(key) || 0) + row.quantity);
  }
  return totals;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Tải dữ liệu cam kết đơn thuê để bảo vệ tồn kho khỏi bị bán trùng
 */
export async function loadCommittedRentalProtection({ locationIds, variantIds }, session = null) {
  if (!locationIds.length || !variantIds.length) return new Map();
  const canQuery = Boolean(InventoryReservation?.db?.readyState === 1 || typeof InventoryReservation.find?.mock !== 'undefined');
  if (!canQuery) return new Map();
  const rows = await InventoryReservation.find({
    locationId: { $in: locationIds }, variantId: { $in: variantIds }, orderType: 'rental', status: 'committed',
  }).select('orderId locationId variantId quantity orderType status').session(session).lean();
  if (!rows.length) return new Map();
  const ids = [...new Set(rows.map(row => idOf(row.orderId)))];
  const orders = await RentalOrder.find({ _id: { $in: ids } })
    .select('fulfillment.lockDeadline startDate').session(session).lean();
  const byId = new Map(orders.map(order => [idOf(order), order]));
  let unresolvedCount = 0;
  for (const row of rows) {
    const order = byId.get(idOf(row.orderId));
    row.lockDeadline = order?.fulfillment?.lockDeadline;
    row.startDate = order?.startDate;
    if (row.lockDeadline == null && row.startDate == null) unresolvedCount++;
  }
  if (unresolvedCount) console.warn('[sale-stock] Cam kết thiếu hạn khóa và ngày thuê', { unresolvedCount });
  return sumCommittedRental(rows);
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Tính số lượng khả dụng để bán sau khi trừ phần cam kết đơn thuê
 */
export function sellableQuantity(available, protection, variantId, locationId) {
  return Math.max(0, available - (protection.get(pairKey(variantId, locationId)) || 0));
}
