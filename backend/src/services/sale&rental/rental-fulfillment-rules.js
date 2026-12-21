import { createHash } from 'node:crypto';
import { computePeriodAvailability, toCalendarDayIndex } from '../warehouse/rentalScheduleRules.js';

const DAY = 86400000;
const MINUTE = 60000;
const VN_OFFSET = 7 * 60 * MINUTE;

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-015 */
export function workingMinutesBetween(start, end = new Date()) {
  const from = new Date(start).getTime() + VN_OFFSET;
  const to = new Date(end).getTime() + VN_OFFSET;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  let milliseconds = 0;
  // Chỉ cộng phần thời gian chờ nằm trong các ca làm việc theo giờ Việt Nam, bỏ khoảng nghỉ giữa hai ca.
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    for (const [open, close] of [[8, 12], [13, 17]]) {
      milliseconds += Math.max(0, Math.min(to, day + close * 60 * MINUTE) - Math.max(from, day + open * 60 * MINUTE));
    }
  }
  return milliseconds / MINUTE;
}

export const calendarDaysFromToday = (startDate, now = new Date()) =>
  toCalendarDayIndex(startDate) - Math.floor((new Date(now).getTime() + VN_OFFSET) / DAY);

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-033 */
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
export function assessPeriod({ pool, bookings = [], quantity, startDate, dueDate, now = new Date() }) {
  // Ở bước BM đánh giá, lịch sát nhau là rủi ro cần xác nhận, không tự động trừ thêm ngày đệm.
  const calendarBookings = bookings.map(booking => ({ ...booking, turnaroundDays: 0 }));
  const available = computePeriodAvailability({ pool, bookings: calendarBookings, startDate, dueDate, turnaroundDays: 0, now });
  const start = toCalendarDayIndex(startDate);
  const preceding = calendarBookings.filter(booking => {
    const gap = start - toCalendarDayIndex(booking.dueDate);
    return gap > 0 && gap < 5;
  });
  // Chỉ cảnh báo phụ thuộc đơn trước nếu không đủ bộ khác để đáp ứng số lượng đang xét.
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

export function validateApproval({ dependencies, riskAccepted }) {
  if (dependencies.length && riskAccepted !== true) {
    throw Object.assign(new Error('Cần xác nhận đã đọc cảnh báo phụ thuộc lịch thuê.'), { status: 422, code: 'ERR_BUFFER_RISK_REQUIRED' });
  }
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-013 */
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
