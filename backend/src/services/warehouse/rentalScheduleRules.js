/**
 * Pure calendar-schedule availability & peak-concurrency rules for rental inventory.
 * No Mongoose/DB imports so unit tests run purely offline.
 *
 * @ears .sdd/features/rental-orders/SPEC.md#REQ-RENT-002
 * @ears .sdd/features/rental-orders/SPEC.md#REQ-RENT-003
 */

export const RENTAL_TURNAROUND_DAYS = 5;
const MS_PER_DAY = 86400000;
const ALWAYS_START = -8640000000;
const ALWAYS_END = 8640000000;

/**
 * Convert a Date or date string ('YYYY-MM-DD' or ISO) into an integer calendar-day index
 * matching local calendar dates used in rentalOrderValidation.js.
 */
export const toCalendarDayIndex = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [year, month, day] = value.trim().split('-').map(Number);
    const probe = new Date(year, month - 1, day);
    if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null;
    return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / MS_PER_DAY);
};

/**
 * Khoảng chiếm dụng tính cả ngày bắt đầu và kết thúc. Sau ngày trả có thể còn thời gian xử lý.
 * Nếu khách quá hạn và chưa trả, không coi món đang thuê là đã trống theo lịch cũ.
 */
export const effectiveBookingInterval = (
  booking,
  { turnaroundDays = RENTAL_TURNAROUND_DAYS, now = new Date() } = {},
) => {
  const quantity = Math.max(0, Number(booking?.quantity) || 0);
  if (!quantity) return null;
  const startDay = toCalendarDayIndex(booking?.startDate);
  const dueDay = toCalendarDayIndex(booking?.dueDate);
  if (startDay === null || dueDay === null) {
    return { startDay: ALWAYS_START, endDay: ALWAYS_END, quantity, unbounded: true };
  }
  const buffer = Number.isFinite(Number(booking?.turnaroundDays))
    ? Math.max(0, Number(booking.turnaroundDays))
    : Math.max(0, Number(turnaroundDays) || 0);
  const effectiveStart = Math.min(startDay, dueDay);
  let effectiveDue = Math.max(startDay, dueDay);
  if (booking?.isInFlight) {
    const todayDay = toCalendarDayIndex(now);
    if (todayDay !== null && todayDay > effectiveDue) {
      effectiveDue = todayDay;
    }
  }
  return {
    startDay: effectiveStart,
    endDay: effectiveDue + buffer,
    quantity,
    unbounded: false,
  };
};

export const intervalsOverlap = (a, b) => Boolean(a && b && a.startDay <= b.endDay && b.startDay <= a.endDay);

/**
 * Tính số bộ cần nhiều nhất cùng lúc, không cộng tất cả đơn trong kỳ.
 * Ví dụ: hai đơn mỗi đơn 3 bộ, lịch không giao nhau thì chỉ cần 3 bộ, không phải 6.
 */
export const maxConcurrentQuantity = (intervals = [], windowRange = null) => {
  const events = [];
  for (const interval of intervals) {
    if (!interval || interval.quantity <= 0) continue;
    let start = interval.startDay;
    let end = interval.endDay;
    if (windowRange) {
      if (end < windowRange.startDay || start > windowRange.endDay) continue;
      start = Math.max(start, windowRange.startDay);
      end = Math.min(end, windowRange.endDay);
    }
    events.push({ day: start, delta: interval.quantity });
    // Chỉ giải phóng từ ngày kế tiếp vì ngày cuối vẫn thuộc khoảng chiếm dụng.
    events.push({ day: end + 1, delta: -interval.quantity });
  }
  if (!events.length) return 0;
  // Cùng mốc ngày, trừ lượng đã hết hạn trước khi cộng lượng bắt đầu để tránh tạo đỉnh nhu cầu giả.
  events.sort((a, b) => (a.day - b.day) || (a.delta - b.delta));
  let current = 0;
  let peak = 0;
  for (const ev of events) {
    current += ev.delta;
    if (current > peak) peak = current;
  }
  return peak;
};

/**
 * Compute maximum concurrent reserved quantity overlapping a requested [startDate, dueDate] range
 * (including KCS/cleaning turnaround buffer on both existing bookings and the requested range).
 */
export const overlappingReservedQty = (
  bookings = [],
  { startDate, dueDate },
  { turnaroundDays = RENTAL_TURNAROUND_DAYS, now = new Date() } = {},
) => {
  const target = effectiveBookingInterval({ startDate, dueDate, quantity: 1, turnaroundDays }, { turnaroundDays, now });
  if (!target || target.unbounded) {
    // Without target dates, fall back to peak concurrent demand across all bookings.
    const allIntervals = (bookings || []).map((b) => effectiveBookingInterval(b, { turnaroundDays, now })).filter(Boolean);
    return maxConcurrentQuantity(allIntervals);
  }
  const overlapping = [];
  for (const booking of bookings || []) {
    const interval = effectiveBookingInterval(booking, { turnaroundDays, now });
    if (interval && intervalsOverlap(interval, target)) {
      overlapping.push(interval);
    }
  }
  return maxConcurrentQuantity(overlapping, target);
};

/**
 * Peak concurrent rental demand across all provided rental bookings (confirmed + in-flight).
 */
export const peakConcurrentDemand = (
  bookings = [],
  { turnaroundDays = RENTAL_TURNAROUND_DAYS, now = new Date() } = {},
) => {
  const intervals = (bookings || []).map((b) => effectiveBookingInterval(b, { turnaroundDays, now })).filter(Boolean);
  return maxConcurrentQuantity(intervals);
};

/**
 * Tính lượng thuê phải giữ trong tồn tại chỗ. Cam kết chưa đến hạn chỉ chiếm lịch.
 * Hàng khóa thực tế tính từng bộ; phần giữ theo lịch cũ chỉ tính đỉnh nhu cầu chưa được hàng đang thuê đáp ứng.
 * Không trừ lại phần đang thuê thuộc nhóm đã khóa thực tế vào nhu cầu của lịch cũ.
 * Giới hạn theo lượng còn dùng được sau khi trừ hàng không khả dụng và phần giữ ngoài thuê,
 * kể cả khi hàng vừa nhận bị hỏng hoặc thiếu.
 */
export const computeRentalHoldOnHand = ({
  bookings = [],
  rentingCount = 0,
  maxOnHandAvailable = Infinity,
  turnaroundDays = RENTAL_TURNAROUND_DAYS,
  now = new Date(),
} = {}) => {
  const schedule = [];
  let physical = 0;
  let physicalRenting = 0;
  for (const booking of bookings || []) {
    if (booking.status === 'committed') continue;
    if (booking.holdMode !== 'physical') schedule.push(booking);
    else if (booking.isInFlight) physicalRenting += booking.quantity;
    else physical += booking.quantity;
  }
  // Chỉ các lượt giữ theo lịch mới có thể dùng chung một bộ ở hai kỳ không trùng nhau.
  const peak = schedule.some(booking => !booking.isInFlight)
    ? peakConcurrentDemand(schedule, { turnaroundDays, now }) : 0;
  const scheduleRenting = Math.max(0, Number(rentingCount) - physicalRenting);
  const neededFromOnHand = physical + Math.max(0, peak - scheduleRenting);
  const cap = Number.isFinite(Number(maxOnHandAvailable)) ? Math.max(0, Number(maxOnHandAvailable)) : Infinity;
  return Math.min(neededFromOnHand, cap);
};

/**
 * Compute date-aware available rental quantity for a variant at a branch.
 */
export const computePeriodAvailability = ({
  pool = 0,
  bookings = [],
  startDate,
  dueDate,
  turnaroundDays = RENTAL_TURNAROUND_DAYS,
  now = new Date(),
} = {}) => {
  const cleanPool = Math.max(0, Number(pool) || 0);
  if (!cleanPool) return 0;
  const used = overlappingReservedQty(bookings, { startDate, dueDate }, { turnaroundDays, now });
  return Math.max(0, cleanPool - used);
};
