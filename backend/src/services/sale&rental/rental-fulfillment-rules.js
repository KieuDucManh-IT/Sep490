import { createHash } from 'node:crypto';
import { computePeriodAvailability, toCalendarDayIndex } from '../warehouse/rentalScheduleRules.js';

const DAY = 86400000;
const MINUTE = 60000;
const VN_OFFSET = 7 * 60 * MINUTE;

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-015 */
/**
 * Tính số phút làm việc thực tế trong khung giờ hành chính giữa hai mốc thời gian
 */
export function workingMinutesBetween(start, end = new Date()) {
  const from = new Date(start).getTime() + VN_OFFSET;
  const to = new Date(end).getTime() + VN_OFFSET;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  let milliseconds = 0;
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    for (const [open, close] of [[8, 12], [13, 17]]) {
      milliseconds += Math.max(0, Math.min(to, day + close * 60 * MINUTE) - Math.max(from, day + open * 60 * MINUTE));
    }
  }
  return milliseconds / MINUTE;
}

/**
 * Tính số ngày theo lịch từ hôm nay đến ngày bắt đầu thuê
 */
export const calendarDaysFromToday = (startDate, now = new Date()) =>
  toCalendarDayIndex(startDate) - Math.floor((new Date(now).getTime() + VN_OFFSET) / DAY);

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-033 */
/**
 * Tính mốc thời gian hạn chót phải khóa hàng trước ngày bắt đầu thuê
 */
export function rentalLockDeadline(startDate, lockDaysBefore = Number(process.env.RENTAL_LOCK_DAYS_BEFORE || 5)) {
  if (!Number.isSafeInteger(lockDaysBefore) || lockDaysBefore < 0) throw new RangeError('Invalid lockDaysBefore');
  // Rental dates can be stored as instants or supplied as calendar-only strings.
  const calendarOnly = typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate);
  const day = calendarOnly ? toCalendarDayIndex(startDate)
    : Math.floor((new Date(startDate).getTime() + VN_OFFSET) / DAY);
  if (startDate == null || !Number.isFinite(day)) throw new RangeError('Invalid rental start date');
  return new Date((day - lockDaysBefore) * DAY - VN_OFFSET);
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010 */
/**
 * Đánh giá số lượng khả dụng trong kỳ thuê và các đơn trả sát hạn liên quan
 */
export function assessPeriod({ pool, bookings = [], quantity, startDate, dueDate, now = new Date() }) {
  const calendarBookings = bookings.map(booking => ({ ...booking, turnaroundDays: 0 }));
  const available = computePeriodAvailability({ pool, bookings: calendarBookings, startDate, dueDate, turnaroundDays: 0, now });
  const start = toCalendarDayIndex(startDate);
  const preceding = calendarBookings.filter(booking => {
    const gap = start - toCalendarDayIndex(booking.dueDate);
    return gap > 0 && gap < 5;
  });
  // Only warn when the requested quantity actually needs units from a preceding rental.
  let needed = Math.max(0, quantity - Math.max(0, available - preceding.reduce((sum, booking) => sum + booking.quantity, 0)));
  const dependencies = [];
  for (const booking of preceding.sort((a, b) => new Date(b.dueDate) - new Date(a.dueDate))) {
    const used = Math.min(needed, booking.quantity);
    if (used > 0) dependencies.push({ orderId: booking.orderId, quantity: used, startDate: booking.startDate, dueDate: booking.dueDate });
    needed -= used;
  }
  return { available, dependencies };
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012 */
/**
 * Tạo mã băm SHA-256 đại diện cho kết quả đánh giá khả năng đáp ứng đơn thuê
 */
export function fulfillmentAssessmentFingerprint(assessment) {
  const rows = (assessment?.lines || []).map(line => [
    String(line.variantId), line.quantity, line.branchAvailable, line.systemAvailable,
    line.branchMissing, line.missing, line.readyAtBranch, line.outstandingInbound,
    (line.dependencies || []).map(row => [String(row.orderId), row.quantity, row.startDate, row.dueDate]).sort(),
  ]).sort((a, b) => a[0].localeCompare(b[0]));
  return createHash('sha256').update(JSON.stringify({
    branchEnough: Boolean(assessment?.branchEnough), systemEnough: Boolean(assessment?.systemEnough), rows,
  })).digest('hex');
}

/**
 * Kiểm tra xác nhận chấp nhận rủi ro khi đơn phụ thuộc lịch trả đơn khác
 */
export function validateApproval({ dependencies, riskAccepted }) {
  if (dependencies.length && riskAccepted !== true) {
    throw Object.assign(new Error('Cần xác nhận đã đọc cảnh báo phụ thuộc lịch thuê.'), { status: 422, code: 'ERR_BUFFER_RISK_REQUIRED' });
  }
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-013 */
/**
 * Tổng hợp số tiền phí thuê và tiền cọc đã thu để hoàn trả cho khách
 */
export function paidRequestRefund(transactions) {
  let rental = 0;
  let deposit = 0;
  for (const transaction of transactions) {
    if (transaction.status !== 'success' || transaction.direction !== 'debit') continue;
    if (!Number.isSafeInteger(transaction.amount) || transaction.amount < 0) throw new Error('Invalid payment ledger amount');
    if (transaction.transactionType === 'rental_payment') rental += transaction.amount;
    if (transaction.transactionType === 'rental_deposit') deposit += transaction.amount;
  }
  if (!Number.isSafeInteger(rental + deposit)) throw new Error('Invalid payment ledger total');
  return { rental, deposit, total: rental + deposit };
}
