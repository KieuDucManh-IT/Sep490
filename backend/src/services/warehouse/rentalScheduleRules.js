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
 * Compute effective inclusive blocked day interval [startDay, endDay] for a rental booking,
 * including KCS/cleaning turnaround buffer after dueDate and overdue extension while in-flight.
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

/**
 * Kiểm tra hai khoảng ngày thuê có giao nhau hay không
 */
export const intervalsOverlap = (a, b) => Boolean(a && b && a.startDay <= b.endDay && b.startDay <= a.endDay);

/**
 * Sweep-line maximum concurrent quantity across a list of intervals,
 * optionally restricted to days inside `windowRange` = { startDay, endDay }.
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
    events.push({ day: end + 1, delta: -interval.quantity });
  }
  if (!events.length) return 0;
  // Process exits (-delta) before entries (+delta) at the same day coordinate.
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
 * Compute how many units of currently on-hand stock at a branch must remain held in
 * `InventoryBalance.quantityReserved` for confirmed rental orders:
 *   holdOnHand = max(0, peakTotalRental - rentingCount)
 * Capped at `maxOnHandAvailable` (`onHand - unavailable - nonRentalReserved`) so the balance invariant
 * `onHand >= reserved + unavailable` is preserved even if an item returns damaged/lost.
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
  // Each locked unit is already on hand. Only legacy schedule holds share a peak.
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
