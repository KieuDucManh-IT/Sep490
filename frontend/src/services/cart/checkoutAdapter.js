/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-016
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-017
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-018
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-028
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032
 * @ears .sdd/features/shopping-cart/SPEC.md#NFR-SEC-01
 * Adapter to package client cart state into standardized CheckoutPayload and frozen rental-request payloads
 */

import { ORDER_TYPES, MAX_SALE_UNITS, SALE_LIMIT_MESSAGE, CART_ERROR_CODES } from './cartTypes';
import { calculateCartSubtotals } from './cartCalculations';

/**
 * Kiểm tra giá trị số có phải số nguyên không âm an toàn hay không
 */
const isSafeNonNegativeInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Kiểm tra tổng số lượng sản phẩm mua có vượt quá giới hạn tối đa cho một đơn hay không
 */
const exceedsSaleLimit = rows => rows.reduce((sum, row) => sum + row.quantity, 0) > MAX_SALE_UNITS;
/**
 * Kiểm tra giới hạn số lượng mua và tính các tổng tiền tạm tính cho danh sách sản phẩm thanh toán
 */
const checkoutTotals = (items, saleItems) => exceedsSaleLimit(saleItems)
  ? { ok: false, errorCode: CART_ERROR_CODES.ERR_INVALID_QUANTITY, errorMessage: SALE_LIMIT_MESSAGE }
  : calculateCartSubtotals(items);

/**
 * Tạo CheckoutPayload chuẩn hóa từ trạng thái giỏ hàng
 * @param {Object} cartState - Trạng thái từ useCartStore hoặc { items, ... }
 * @returns {Object} CheckoutPayload
 */
export function createCheckoutPayload(cartState = {}) {
  const items = Array.isArray(cartState.items) ? cartState.items : [];

  const rentalItems = items
    .filter((item) => item.orderType === ORDER_TYPES.RENTAL)
    .map((item) => ({
      cartItemId: item.cartItemId,
      productId: String(item.productId || ''),
      variantId: String(item.variantId || ''),
      sku: String(item.sku || ''),
      name: String(item.name || ''),
      size: String(item.size || ''),
      color: String(item.color || ''),
      thumbnailImage: String(item.thumbnailImage || ''),
      quantity: item.quantity,
      startDate: String(item.startDate || ''),
      dueDate: String(item.dueDate || ''),
      rentalDays: item.rentalDays,
      rentalPricePerDay: item.rentalPricePerDay,
      depositPerUnit: item.depositAmount,
    }));

  const saleItems = items
    .filter((item) => item.orderType === ORDER_TYPES.SALE)
    .map((item) => ({
      cartItemId: item.cartItemId,
      productId: String(item.productId || ''),
      variantId: String(item.variantId || ''),
      sku: String(item.sku || ''),
      name: String(item.name || ''),
      size: String(item.size || ''),
      color: String(item.color || ''),
      thumbnailImage: String(item.thumbnailImage || ''),
      quantity: item.quantity,
      salePrice: item.salePrice,
    }));

  const calculatedSubtotals = checkoutTotals(items, saleItems);

  return {
    ok: calculatedSubtotals.ok,
    errorCode: calculatedSubtotals.errorCode,
    errorMessage: calculatedSubtotals.errorMessage,
    contractVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    locationId: cartState.locationId || cartState.selectedBranch?.locationId || null,
    rentalItems,
    saleItems,
    summary: calculatedSubtotals.ok
      ? {
          rentalFeeSubtotal: calculatedSubtotals.rentalFeeSubtotal,
          depositSubtotal: calculatedSubtotals.depositSubtotal,
          saleSubtotal: calculatedSubtotals.saleSubtotal,
          grandTotal: calculatedSubtotals.grandTotal,
          totalItemCount: calculatedSubtotals.totalItemCount,
        }
      : {
          rentalFeeSubtotal: null,
          depositSubtotal: null,
          saleSubtotal: null,
          grandTotal: null,
          totalItemCount: null,
        },
  };
}

/**
 * Kiểm tra tính hợp lệ của CheckoutPayload trước khi gửi hoặc chuyển tiếp
 * @param {Object} payload - Đối tượng CheckoutPayload
 * @returns {{ isValid: boolean, errors: string[] }}
 */
export function validateCheckoutPayload(payload) {
  const errors = [];

  if (!payload || typeof payload !== 'object') {
    return { isValid: false, errors: ['Payload rỗng hoặc không đúng định dạng.'] };
  }

  if (payload.ok === false) {
    errors.push(payload.errorMessage || 'Dữ liệu tính toán không hợp lệ hoặc vượt giới hạn an toàn.');
  }

  const rentalItems = Array.isArray(payload.rentalItems) ? payload.rentalItems : [];
  const saleItems = Array.isArray(payload.saleItems) ? payload.saleItems : [];

  if (rentalItems.length === 0 && saleItems.length === 0) {
    errors.push('Giỏ hàng trống. Vui lòng chọn ít nhất một sản phẩm để thanh toán.');
  }

  for (let i = 0; i < rentalItems.length; i++) {
    const it = rentalItems[i];
    if (!it.variantId) errors.push(`Mục thuê thứ ${i + 1} thiếu thông tin biến thể sản phẩm (variantId).`);
    if (!it.startDate || !it.dueDate) errors.push(`Mục thuê thứ ${i + 1} chưa chọn đủ ngày nhận hoặc ngày trả.`);
    if (!isSafeNonNegativeInt(it.rentalDays) || it.rentalDays < 1) errors.push(`Mục thuê thứ ${i + 1} có số ngày thuê không hợp lệ.`);
    if (!isSafeNonNegativeInt(it.quantity) || it.quantity < 1) errors.push(`Mục thuê thứ ${i + 1} có số lượng nhỏ hơn 1.`);
  }

  if (exceedsSaleLimit(saleItems)) errors.push(SALE_LIMIT_MESSAGE);
  for (let i = 0; i < saleItems.length; i++) {
    const it = saleItems[i];
    if (!it.variantId) errors.push(`Mục mua thứ ${i + 1} thiếu thông tin biến thể sản phẩm (variantId).`);
    if (!isSafeNonNegativeInt(it.quantity) || it.quantity < 1) errors.push(`Mục mua thứ ${i + 1} có số lượng không hợp lệ.`);
    if (!isSafeNonNegativeInt(it.salePrice)) errors.push(`Mục mua thứ ${i + 1} có đơn giá không hợp lệ.`);
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Tạo Payload chuẩn hóa cho đơn mua hàng (SalesOrder) — giữ nguyên behavior mua
 * @param {Object} cartState - Trạng thái từ useCartStore hoặc { items, ... }
 * @returns {Object} SaleCheckoutPayload
 */
export function createSaleCheckoutPayload(cartState = {}) {
  const rawItems = Array.isArray(cartState.items) ? cartState.items : [];
  const saleSourceItems = rawItems.filter((item) => item.orderType === ORDER_TYPES.SALE);
  const saleItems = saleSourceItems.map((item) => ({
    cartItemId: item.cartItemId,
    productId: String(item.productId || ''),
    variantId: String(item.variantId || ''),
    sku: String(item.sku || ''),
    name: String(item.name || ''),
    size: String(item.size || ''),
    color: String(item.color || ''),
    thumbnailImage: String(item.thumbnailImage || ''),
    quantity: item.quantity,
    salePrice: item.salePrice,
    note: item.note || '',
  }));

  const calculatedSubtotals = checkoutTotals(saleSourceItems, saleItems);

  return {
    ok: calculatedSubtotals.ok,
    errorCode: calculatedSubtotals.errorCode,
    errorMessage: calculatedSubtotals.errorMessage,
    contractVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    saleItems,
    summary: calculatedSubtotals.ok
      ? {
          subtotal: calculatedSubtotals.saleSubtotal,
          shippingFee: 0,
          totalAmount: calculatedSubtotals.saleSubtotal,
          totalItemCount: calculatedSubtotals.totalItemCount,
        }
      : {
          subtotal: null,
          shippingFee: null,
          totalAmount: null,
          totalItemCount: null,
        },
  };
}

/**
 * Đóng gói payload gửi POST /api/rental-requests theo contract 4.0.0.
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-023
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-028
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032
 */
export function buildRentalRequestPayload({
  requestKey,
  expectedTotalAmount,
  paymentConfirmed,
  deliveryRiskAccepted = false,
  locationId,
  startDate,
  dueDate,
  items = [],
  shippingAddress = {},
  note = '',
} = {}) {
  if (paymentConfirmed !== true || typeof deliveryRiskAccepted !== 'boolean') {
    return { ok: false, errorCode: 'ERR_PAYMENT_NOT_CONFIRMED', errorMessage: 'Vui lòng xác nhận số tiền thanh toán.' };
  }
  if (!requestKey || typeof requestKey !== 'string' || !requestKey.trim()) {
    return { ok: false, errorCode: 'ERR_MISSING_REQUEST_KEY', errorMessage: 'Thiếu mã định danh yêu cầu thuê.' };
  }
  if (!isSafeNonNegativeInt(expectedTotalAmount)) {
    return { ok: false, errorCode: 'ERR_UNSAFE_TOTAL', errorMessage: 'Tổng tiền dự kiến không hợp lệ hoặc vượt giới hạn an toàn.' };
  }
  if (!locationId || !/^[0-9a-fA-F]{24}$/.test(String(locationId).trim())) {
    return { ok: false, errorCode: 'ERR_INVALID_LOCATION', errorMessage: 'Vui lòng chọn chi nhánh tiếp nhận hợp lệ.' };
  }
  const phone = String(shippingAddress?.phone || '').trim();
  if (!/^[0-9]{10}$/.test(phone)) {
    return { ok: false, errorCode: 'ERR_INVALID_PHONE', errorMessage: 'Số điện thoại người nhận phải gồm đúng 10 chữ số.' };
  }
  const receiverName = String(shippingAddress?.receiverName || '').trim();
  if (!receiverName) {
    return { ok: false, errorCode: 'ERR_INVALID_RECEIVER', errorMessage: 'Vui lòng nhập họ và tên người nhận trang phục.' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, errorCode: 'ERR_EMPTY_ITEMS', errorMessage: 'Nhóm yêu cầu thuê không có sản phẩm.' };
  }
  const normalizedItems = [];
  for (const it of items) {
    if (!it?.variantId || !isSafeNonNegativeInt(it.quantity) || it.quantity < 1) {
      return { ok: false, errorCode: 'ERR_INVALID_QUANTITY', errorMessage: 'Số lượng hoặc biến thể thuê không hợp lệ.' };
    }
    normalizedItems.push({ variantId: String(it.variantId), quantity: it.quantity });
  }
  const trimmedNote = typeof note === 'string' ? note.trim() : '';

  return {
    ok: true,
    errorCode: null,
    errorMessage: null,
    payload: {
      requestKey: requestKey.trim(),
      expectedTotalAmount,
      paymentConfirmed,
      deliveryRiskAccepted,
      locationId: String(locationId).trim(),
      startDate: String(startDate),
      dueDate: String(dueDate),
      items: normalizedItems,
      shippingAddress: {
        receiverName,
        phone,
        street: String(shippingAddress?.street || '').trim(),
        ward: String(shippingAddress?.ward || '').trim(),
        district: String(shippingAddress?.district || '').trim(),
        city: String(shippingAddress?.city || '').trim(),
        provinceId: shippingAddress?.provinceId ? Number(shippingAddress.provinceId) : null,
        districtId: shippingAddress?.districtId ? Number(shippingAddress.districtId) : null,
        wardCode: shippingAddress?.wardCode ? String(shippingAddress.wardCode).trim() : null,
        isNewAddress: shippingAddress?.isNewAddress !== false,
      },
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
  };
}
