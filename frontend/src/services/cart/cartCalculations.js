/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-005
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012
 * Pure Calculation Functions for Vestora Shopping Cart
 */

import {
  MAX_RENTAL_ADVANCE_DAYS,
  MAX_RENTAL_DAYS,
  MIN_RENTAL_DAYS,
  ORDER_TYPES,
  CART_ERROR_CODES,
  CART_ERROR_MESSAGES,
} from './cartTypes.js';

/**
 * Truncate date to YYYY-MM-DD string or parse to timestamp at 00:00:00
 */
export function parseDateOnly(dateInput) {
  if (!dateInput) return null;
  if (typeof dateInput === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(dateInput)) return null;
    const [year, month, day] = dateInput.slice(0, 10).split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function formatLocalDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Tính số ngày thuê giữa ngày nhận và ngày trả
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
 * @param {string|Date} startDate - Ngày nhận trang phục
 * @param {string|Date} dueDate - Ngày trả trang phục
 * @returns {number} Số ngày thuê (tối thiểu 1 ngày nếu cùng ngày)
 */
export function calculateRentalDays(startDate, dueDate) {
  const start = parseDateOnly(startDate);
  const due = parseDateOnly(dueDate);

  if (!start || !due) return 0;
  if (due < start) return 0;

  const diffMs = due.getTime() - start.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  // Nhận và trả trong cùng ngày tính là 1 ngày thuê
  return Math.max(MIN_RENTAL_DAYS, diffDays);
}

const vietnamCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
export const rentalToday = () => vietnamCalendar.format(new Date());

export function addCalendarDays(value, days) {
  const date = parseDateOnly(value);
  if (!date) return '';
  date.setDate(date.getDate() + days);
  return formatLocalDate(date);
}

// Mốc 60 ngày chỉ giới hạn ngày nhận trên giao diện. Hạn trả tính từ ngày nhận, có thể vượt mốc này.
export function rentalDateLimits(today = rentalToday()) {
  return {
    minStart: addCalendarDays(today, 1),
    maxStart: addCalendarDays(today, MAX_RENTAL_ADVANCE_DAYS),
  };
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-022 */
export function validateRentalDates(startDate, dueDate, limits = rentalDateLimits()) {
  const start = parseDateOnly(startDate);
  const due = parseDateOnly(dueDate);
  const invalid = (field, errorMessage) => ({
    isValid: false, field, errorMessage, errorCode: CART_ERROR_CODES.ERR_INVALID_DATES, rentalDays: 0,
  });
  if (!start) return invalid('startDate', 'Vui lòng chọn ngày nhận trang phục hợp lệ.');
  if (formatLocalDate(start) < limits.minStart) return invalid('startDate', 'Vui lòng chọn ngày nhận từ ngày mai.');
  if (formatLocalDate(start) > limits.maxStart) {
    return invalid('startDate', `Chỉ có thể đặt trước tối đa ${MAX_RENTAL_ADVANCE_DAYS} ngày.`);
  }
  if (!due) return invalid('dueDate', 'Vui lòng chọn ngày trả trang phục hợp lệ.');
  if (due < start) return invalid('dueDate', 'Ngày trả không được trước ngày nhận.');

  const rentalDays = calculateRentalDays(start, due);
  if (rentalDays > MAX_RENTAL_DAYS) {
    return {
      isValid: false, field: 'dueDate', rentalDays,
      errorCode: CART_ERROR_CODES.ERR_RENTAL_TOO_LONG,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_RENTAL_TOO_LONG],
    };
  }
  return { isValid: true, rentalDays };
}

const isSafeNonNegativeInteger = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const calculationSuccess = (values) => ({ ...values, ok: true, errorCode: null, errorMessage: null });
const calculationFailure = (fields, errorCode, errorMessage) => ({
  ...Object.fromEntries(fields.map((field) => [field, null])),
  ok: false,
  errorCode,
  errorMessage,
});
const lineFields = ['lineRentalFee', 'lineDeposit', 'lineTotal'];
const subtotalFields = ['rentalFeeSubtotal', 'depositSubtotal', 'saleSubtotal', 'grandTotal', 'totalItemCount'];
const invalidQuantity = (fields) => calculationFailure(fields, CART_ERROR_CODES.ERR_INVALID_QUANTITY, CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_QUANTITY]);
const invalidAmount = (fields) => calculationFailure(fields, 'ERR_INVALID_AMOUNT', 'Giá hoặc số tiền không hợp lệ.');
const unsafeTotal = (fields) => calculationFailure(fields, 'ERR_UNSAFE_TOTAL', 'Tổng tiền vượt giới hạn an toàn.');

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004 */
export function calculateRentalLineTotals(rentalPricePerDay = 0, depositAmount = 0, rentalDays = 1, quantity = 1) {
  if (!isSafeNonNegativeInteger(quantity) || quantity < 1) return invalidQuantity(lineFields);
  if (!isSafeNonNegativeInteger(rentalDays) || rentalDays < MIN_RENTAL_DAYS || rentalDays > MAX_RENTAL_DAYS) {
    return calculationFailure(lineFields, CART_ERROR_CODES.ERR_INVALID_DATES, CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_DATES]);
  }
  if (!isSafeNonNegativeInteger(rentalPricePerDay) || !isSafeNonNegativeInteger(depositAmount)) return invalidAmount(lineFields);
  // Phí thuê nhân cả số ngày và số bộ; tiền cọc chỉ nhân số bộ và được cộng riêng khi thanh toán.
  const periodFee = rentalPricePerDay * rentalDays;
  if (!isSafeNonNegativeInteger(periodFee)) return unsafeTotal(lineFields);
  const lineRentalFee = periodFee * quantity;
  const lineDeposit = depositAmount * quantity;
  if (![lineRentalFee, lineDeposit, lineRentalFee + lineDeposit].every(isSafeNonNegativeInteger)) return unsafeTotal(lineFields);
  return calculationSuccess({ lineRentalFee, lineDeposit, lineTotal: lineRentalFee });
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-002 */
export function calculateSaleLineTotals(salePrice = 0, quantity = 1) {
  if (!isSafeNonNegativeInteger(quantity) || quantity < 1) return invalidQuantity(lineFields);
  if (!isSafeNonNegativeInteger(salePrice)) return invalidAmount(lineFields);
  const lineTotal = salePrice * quantity;
  if (!isSafeNonNegativeInteger(lineTotal)) return unsafeTotal(lineFields);
  return calculationSuccess({ lineTotal, lineRentalFee: 0, lineDeposit: 0 });
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012 */
export function calculateCartSubtotals(items = []) {
  if (!Array.isArray(items)) return invalidQuantity(subtotalFields);
  const totals = { rentalFeeSubtotal: 0, depositSubtotal: 0, saleSubtotal: 0, grandTotal: 0, totalItemCount: 0 };
  for (const item of items) {
    if (!item || typeof item !== 'object' || !isSafeNonNegativeInteger(item.quantity) || item.quantity < 1) return invalidQuantity(subtotalFields);
    const rental = item.orderType === ORDER_TYPES.RENTAL;
    if (!rental && item.orderType !== ORDER_TYPES.SALE) return invalidQuantity(subtotalFields);
    const days = item.rentalDays === undefined ? calculateRentalDays(item.startDate, item.dueDate) : item.rentalDays;
    const line = rental
      ? calculateRentalLineTotals(item.rentalPricePerDay, item.depositAmount, days, item.quantity)
      : calculateSaleLineTotals(item.salePrice, item.quantity);
    if (!line.ok) return calculationFailure(subtotalFields, line.errorCode, line.errorMessage);
    totals.totalItemCount += item.quantity;
    totals.rentalFeeSubtotal += line.lineRentalFee;
    totals.depositSubtotal += line.lineDeposit;
    if (!rental) totals.saleSubtotal += line.lineTotal;
    const rentalTotal = totals.rentalFeeSubtotal + totals.depositSubtotal;
    if (![totals.totalItemCount, totals.rentalFeeSubtotal, totals.depositSubtotal, totals.saleSubtotal, rentalTotal].every(isSafeNonNegativeInteger)) return unsafeTotal(subtotalFields);
    totals.grandTotal = rentalTotal + totals.saleSubtotal;
    if (!isSafeNonNegativeInteger(totals.grandTotal)) return unsafeTotal(subtotalFields);
  }
  return calculationSuccess(totals);
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012 */
export function formatCurrencyVND(amount = 0) {
  if (amount === null) return 'Không hợp lệ';
  const numericAmount = typeof amount === 'number'
    ? amount
    : (typeof amount === 'string' && amount.trim() !== '' ? Number(amount.trim()) : NaN);
  if (!isSafeNonNegativeInteger(numericAmount)) return 'Không hợp lệ';
  return new Intl.NumberFormat('vi-VN').format(numericAmount) + 'đ';
}
