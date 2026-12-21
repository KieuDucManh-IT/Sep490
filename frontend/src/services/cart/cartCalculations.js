/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-005
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012
 * Pure Calculation Functions for Vestora Shopping Cart
 */

import {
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

/**
 * Định dạng đối tượng Date thành chuỗi ngày địa phương theo chuẩn YYYY-MM-DD
 */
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

/**
 * Xác thực khoảng ngày thuê hợp lệ
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-005
 */
export function validateRentalDates(startDate, dueDate) {
  const start = parseDateOnly(startDate);
  const due = parseDateOnly(dueDate);
  const today = parseDateOnly(new Date());

  if (!start || !due) {
    return {
      isValid: false,
      errorCode: CART_ERROR_CODES.ERR_INVALID_DATES,
      errorMessage: 'Vui lòng chọn ngày nhận và ngày trả trang phục.',
      rentalDays: 0,
    };
  }

  // Ngày nhận không được trong quá khứ
  if (start < today) {
    return {
      isValid: false,
      errorCode: CART_ERROR_CODES.ERR_INVALID_DATES,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_DATES],
      rentalDays: 0,
    };
  }

  // Ngày trả phải lớn hơn hoặc bằng ngày nhận
  if (due < start) {
    return {
      isValid: false,
      errorCode: CART_ERROR_CODES.ERR_INVALID_DATES,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_DATES],
      rentalDays: 0,
    };
  }

  const rentalDays = calculateRentalDays(start, due);

  // Không vượt quá 30 ngày
  if (rentalDays > MAX_RENTAL_DAYS) {
    return {
      isValid: false,
      errorCode: CART_ERROR_CODES.ERR_RENTAL_TOO_LONG,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_RENTAL_TOO_LONG],
      rentalDays,
    };
  }

  return {
    isValid: true,
    rentalDays,
  };
}

/**
 * Kiểm tra giá trị có phải số nguyên an toàn không âm hay không
 */
const isSafeNonNegativeInteger = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/**
 * Đóng gói kết quả tính toán hợp lệ kèm cờ thành công và không có mã lỗi
 */
const calculationSuccess = (values) => ({ ...values, ok: true, errorCode: null, errorMessage: null });
/**
 * Trả về đối tượng lỗi tính toán với các trường tiền bị đặt về null và mã lỗi tương ứng
 */
const calculationFailure = (fields, errorCode, errorMessage) => ({
  ...Object.fromEntries(fields.map((field) => [field, null])),
  ok: false,
  errorCode,
  errorMessage,
});
const lineFields = ['lineRentalFee', 'lineDeposit', 'lineTotal'];
const subtotalFields = ['rentalFeeSubtotal', 'depositSubtotal', 'saleSubtotal', 'grandTotal', 'totalItemCount'];
/**
 * Tạo kết quả lỗi số lượng sản phẩm không hợp lệ cho danh sách trường tính toán
 */
const invalidQuantity = (fields) => calculationFailure(fields, CART_ERROR_CODES.ERR_INVALID_QUANTITY, CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_QUANTITY]);
/**
 * Tạo kết quả lỗi giá hoặc số tiền không hợp lệ cho danh sách trường tính toán
 */
const invalidAmount = (fields) => calculationFailure(fields, 'ERR_INVALID_AMOUNT', 'Giá hoặc số tiền không hợp lệ.');
/**
 * Tạo kết quả lỗi khi tổng tiền vượt quá giới hạn số nguyên an toàn
 */
const unsafeTotal = (fields) => calculationFailure(fields, 'ERR_UNSAFE_TOTAL', 'Tổng tiền vượt giới hạn an toàn.');

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004 */
/**
 * Tính tổng tiền thuê và tiền cọc cho một dòng sản phẩm thuê kèm kiểm tra tính hợp lệ
 */
export function calculateRentalLineTotals(rentalPricePerDay = 0, depositAmount = 0, rentalDays = 1, quantity = 1) {
  if (!isSafeNonNegativeInteger(quantity) || quantity < 1) return invalidQuantity(lineFields);
  if (!isSafeNonNegativeInteger(rentalDays) || rentalDays < MIN_RENTAL_DAYS || rentalDays > MAX_RENTAL_DAYS) {
    return calculationFailure(lineFields, CART_ERROR_CODES.ERR_INVALID_DATES, CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_DATES]);
  }
  if (!isSafeNonNegativeInteger(rentalPricePerDay) || !isSafeNonNegativeInteger(depositAmount)) return invalidAmount(lineFields);
  const periodFee = rentalPricePerDay * rentalDays;
  if (!isSafeNonNegativeInteger(periodFee)) return unsafeTotal(lineFields);
  const lineRentalFee = periodFee * quantity;
  const lineDeposit = depositAmount * quantity;
  if (![lineRentalFee, lineDeposit, lineRentalFee + lineDeposit].every(isSafeNonNegativeInteger)) return unsafeTotal(lineFields);
  return calculationSuccess({ lineRentalFee, lineDeposit, lineTotal: lineRentalFee });
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-002 */
/**
 * Tính tổng thành tiền cho một dòng sản phẩm mua kèm kiểm tra số lượng và giá an toàn
 */
export function calculateSaleLineTotals(salePrice = 0, quantity = 1) {
  if (!isSafeNonNegativeInteger(quantity) || quantity < 1) return invalidQuantity(lineFields);
  if (!isSafeNonNegativeInteger(salePrice)) return invalidAmount(lineFields);
  const lineTotal = salePrice * quantity;
  if (!isSafeNonNegativeInteger(lineTotal)) return unsafeTotal(lineFields);
  return calculationSuccess({ lineTotal, lineRentalFee: 0, lineDeposit: 0 });
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012 */
/**
 * Tính tổng tiền thuê, tiền cọc, tiền mua, tổng cộng và tổng số lượng sản phẩm trong giỏ hàng
 */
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
/**
 * Định dạng số nguyên không âm thành chuỗi tiền tệ Việt Nam đồng kèm hậu tố đ
 */
export function formatCurrencyVND(amount = 0) {
  if (amount === null) return 'Không hợp lệ';
  const numericAmount = typeof amount === 'number'
    ? amount
    : (typeof amount === 'string' && amount.trim() !== '' ? Number(amount.trim()) : NaN);
  if (!isSafeNonNegativeInteger(numericAmount)) return 'Không hợp lệ';
  return new Intl.NumberFormat('vi-VN').format(numericAmount) + 'đ';
}
