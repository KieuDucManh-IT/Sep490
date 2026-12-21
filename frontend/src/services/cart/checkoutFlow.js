import { validateCart } from './cartValidationApi';
import { previewConsolidationApi } from '../orderApi';
import {
  validateRentalDates,
  calculateRentalLineTotals,
  calculateSaleLineTotals,
} from './cartCalculations';
import { ORDER_TYPES, MAX_SALE_UNITS, SALE_LIMIT_MESSAGE, saleUnitCount, matchesCartItemId } from './cartTypes';

export const ERR_PRICE_CHANGED = 'ERR_PRICE_CHANGED';
export const uncertainMessage = 'Chưa xác định được kết quả đặt đơn. Vui lòng kiểm tra lịch sử đơn hàng trước khi đặt lại các sản phẩm này.';
const ATTEMPT_KEY = 'vestora_checkout_pending_v1';
const invalidatedRequestKeys = new Set();
const inMemoryAttempts = new Map();
const inFlightAttempts = new Set();
/**
 * Kiểm tra chuỗi đầu vào có khớp định dạng MongoDB ObjectId 24 ký tự hex hay không
 */
const isObjectId = value => /^[a-fA-F0-9]{24}$/.test(String(value || '').trim());
/**
 * Kiểm tra giá trị có phải số nguyên an toàn không âm trong luồng thanh toán
 */
const isSafeNonNegativeInt = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/**
 * Sinh mã khóa yêu cầu duy nhất bằng crypto.randomUUID hoặc chuỗi dự phòng theo thời gian
 */
const createRequestKey = () => window.crypto?.randomUUID?.() || `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
/**
 * Sao chép sâu dữ liệu đối tượng bằng cách tuần tự hóa và giải mã JSON
 */
const cloneValue = value => JSON.parse(JSON.stringify(value));
/**
 * Đóng băng đệ quy toàn bộ thuộc tính của đối tượng để ngăn chỉnh sửa ngoài ý muốn
 */
const freezeValue = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freezeValue);
  return Object.freeze(value);
};
/**
 * Đọc danh sách phiên gửi thanh toán đang chờ từ localStorage và trả về cờ unknown nếu lỗi phân tích
 */
const readAttempts = () => {
  try { const value = JSON.parse(localStorage.getItem(ATTEMPT_KEY) || '[]'); return Array.isArray(value) ? value : value ? [value] : []; }
  catch { return { unknown: true }; }
};
/**
 * Lưu danh sách phiên gửi thanh toán vào localStorage hoặc xóa khóa khi danh sách rỗng
 */
const writeAttempts = attempts => {
  try { if (attempts.length) localStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempts)); else localStorage.removeItem(ATTEMPT_KEY); return true; }
  catch { return false; }
};
/**
 * Trích xuất mã lỗi chuẩn hóa từ đối tượng lỗi trả về sau khi gọi API
 */
const extractErrorCode = error => error?.data?.error_code || error?.data?.code || error?.code || null;
/**
 * Kiểm tra lỗi phản hồi có phải xung đột 409 do giá sản phẩm đã thay đổi hay không
 */
const isPriceChangedError = error => Number(error?.status) === 409 && extractErrorCode(error) === ERR_PRICE_CHANGED;
/**
 * Xác định nhóm đơn hàng thanh toán có thuộc loại đơn thuê hay không
 */
const isRentalGroup = group => group?.orderType === ORDER_TYPES.RENTAL || (Array.isArray(group?.items) && group.items.length > 0 && group.items.every(item => item.orderType === ORDER_TYPES.RENTAL));
/**
 * Kiểm tra nhóm đơn thuê có mang trường tổng tiền dự kiến để gửi yêu cầu thuê hay không
 */
const isRentalRequestGroup = group => isRentalGroup(group) && group.expectedTotalAmount !== undefined;
/**
 * Xác định lỗi API có chắc chắn chưa ghi dữ liệu xuống máy chủ để cho phép xóa phiên chờ hay không
 */
const isDefiniteNoWriteError = (error, group) => {
  const status = Number(error?.status), code = extractErrorCode(error);
  if (error?.data?.noWrite === true || isPriceChangedError(error)) return true;
  if (!isRentalGroup(group)) return status >= 400 && status < 500 && status !== 408 && code !== 'ERR_IDEMPOTENCY_CONFLICT';
  return (status === 400 && code === 'ERR_VALIDATION_FAILED') ||
    (status === 422 && ['ERR_BRANCH_UNAVAILABLE', 'ERR_DELIVERY_RISK_NOT_ACCEPTED'].includes(code)) ||
    (status === 409 && ['ERR_WALLET_UNAVAILABLE', 'ERR_INSUFFICIENT_WALLET_BALANCE'].includes(code)) ||
    (status === 503 && code === 'ERR_ASSESSMENT_UNAVAILABLE');
};

/**
 * Đóng gói payload tạo yêu cầu thuê gồm khóa định danh, tổng tiền dự kiến, chi nhánh và danh sách món thuê
 */
export const buildRequestPayload = (group, requestKey) => ({
  requestKey,
  expectedTotalAmount: group.expectedTotalAmount,
  paymentConfirmed: group.paymentConfirmed === true,
  deliveryRiskAccepted: group.deliveryRiskAccepted === true,
  locationId: group.locationId,
  startDate: group.startDate,
  dueDate: group.dueDate,
  items: (group.items || []).map(item => ({ variantId: String(item.variantId), quantity: item.quantity, ...(item.note ? { note: item.note } : {}) })),
  ...(group.shippingAddress ? { shippingAddress: cloneValue(group.shippingAddress) } : {}),
  ...(group.note ? { note: group.note } : {}),
});
/**
 * Đóng gói payload tạo đơn mua gồm khóa yêu cầu, chi nhánh, phương thức thanh toán và sản phẩm
 */
export const buildSalePayload = (group, requestKey = group.requestKey) => ({
  requestKey, locationId: group.locationId, expectedTotalAmount: group.expectedTotalAmount,
  paymentMethod: group.paymentMethod, shippingAddress: group.shippingAddress, waitConsent: group.waitConsent,
  note: group.note, items: group.items.map(({ variantId, quantity, note }) => ({ variantId, quantity, note })),
});
/**
 * Tạo lại payload chuẩn theo loại đơn mua hoặc đơn thuê để đối chiếu khi thử lại
 */
const retryPayloadForAttempt = (group, key) => group.orderType === ORDER_TYPES.SALE
  ? buildSalePayload(group, key) : buildRequestPayload(group, key);

/** Group rental periods under their common branch; route all purchases together after quoting. */
export function groupCheckoutItems(items, includeDates = true, options = {}) {
  const commonLocationId = options?.locationId ? String(options.locationId).trim() : null;
  if (saleUnitCount(items || []) > MAX_SALE_UNITS) throw new Error(SALE_LIMIT_MESSAGE);
  const groups = new Map();
  for (const item of items || []) {
    const rental = item.orderType === ORDER_TYPES.RENTAL;
    const locationId = commonLocationId || (rental ? item.selectedBranch?.locationId : null);
    if ((rental && !isObjectId(locationId)) || !isObjectId(item.variantId)) throw new Error(`Vui lòng chọn lại biến thể và chi nhánh cho ${item.name || 'sản phẩm'}.`);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error(`Số lượng của ${item.name || 'sản phẩm'} không hợp lệ.`);
    if (rental) {
      const dates = validateRentalDates(item.startDate, item.dueDate);
      if (!dates.isValid) throw new Error(dates.errorMessage);
      const totals = calculateRentalLineTotals(item.rentalPricePerDay ?? 0, item.depositAmount ?? 0, dates.rentalDays, item.quantity);
      if (!totals.ok) throw new Error(totals.errorMessage);
    } else {
      const totals = calculateSaleLineTotals(item.salePrice ?? 0, item.quantity);
      if (!totals.ok) throw new Error(totals.errorMessage);
    }
    const key = rental ? `rental|${locationId}|${includeDates ? `${item.startDate}|${item.dueDate}` : 'all'}` : 'sale';
    if (!groups.has(key)) groups.set(key, { orderType: item.orderType, locationId, startDate: rental ? item.startDate : undefined, dueDate: rental ? item.dueDate : undefined, items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()];
}

/**
 * Chuyển đổi các nhóm đơn thuê thành cấu trúc ngày và biến thể phục vụ đánh giá khả dụng
 */
export function rentalAssessmentGroups(groups) {
  return groups.map(({ startDate, dueDate, items }) => ({
    startDate, dueDate, items: items.map(({ variantId, quantity }) => ({ variantId, quantity })),
  }));
}

/**
 * Gọi API xác thực giỏ hàng để lấy báo giá mới, kiểm tra khả dụng và phát hiện thay đổi giá
 */
export async function quoteCheckout(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { rows: [], valid: true, errors: [], changed: false, summary: null };
  const rows = [], errors = [];
  const locationId = options?.locationId ? String(options.locationId).trim() : null;
  if (list.every(item => item.orderType === ORDER_TYPES.RENTAL) && !locationId) {
    const rentalItems = list.map(item => {
      const dates = validateRentalDates(item.startDate, item.dueDate);
      if (!dates.isValid) throw new Error(dates.errorMessage);
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new Error(`Số lượng của ${item.name || 'sản phẩm'} không hợp lệ.`);
      return { cartItemId: item.cartItemId, variantId: item.variantId, quantity: item.quantity, startDate: item.startDate, dueDate: item.dueDate, clientRentalPricePerDay: item.rentalPricePerDay, clientDepositPerUnit: item.depositAmount };
    });
    const response = await validateCart({ locationId: null, rentalItems, saleItems: [] });
    if (!response?.success || !Array.isArray(response.data?.items) || response.data.items.length !== list.length) throw new Error('Không thể xác minh báo giá. Vui lòng thử lại.');
    rows.push(...response.data.items); errors.push(...(response.data.errors || []).map(error => error.message));
    if (!response.data.valid && !response.data.errors?.length) errors.push('Một số sản phẩm không còn khả dụng.');
    return { rows, valid: !errors.length && response.data.summary?.grandTotal !== null, errors, changed: rows.some(row => row.priceChanged), summary: response.data.summary || null };
  }
  let summary = null;
  for (const group of groupCheckoutItems(list, false, options)) {
    const payload = { locationId: group.locationId, rentalItems: [], saleItems: [] };
    for (const item of group.items) {
      const row = { cartItemId: item.cartItemId, variantId: item.variantId, quantity: item.quantity };
      if (item.orderType === ORDER_TYPES.RENTAL) payload.rentalItems.push({ ...row, startDate: item.startDate, dueDate: item.dueDate, clientRentalPricePerDay: item.rentalPricePerDay, clientDepositPerUnit: item.depositAmount });
      else payload.saleItems.push({ ...row, clientSalePrice: item.salePrice });
    }
    const response = await validateCart(payload);
    if (!response?.success || !Array.isArray(response.data?.items) || response.data.items.length !== group.items.length) throw new Error('Không thể xác minh báo giá. Vui lòng thử lại.');
    summary = response.data.summary || null;
    rows.push(...response.data.items);
    const itemErrors = (response.data.errors || []).filter(error =>
      !(options.allowConsolidation && group.orderType === ORDER_TYPES.SALE && error.code === 'ERR_INSUFFICIENT_STOCK'));
    errors.push(...itemErrors.map(error => error.message));
    if (!response.data.valid && !response.data.errors?.length) errors.push('Một số sản phẩm không còn khả dụng.');
  }
  return { rows, valid: !errors.length && summary?.grandTotal !== null, errors, changed: rows.some(row => row.priceChanged), summary };
}

/**
 * Chuyển chuỗi ngày dạng YYYY-MM-DD sang định dạng hiển thị DD/MM/YYYY
 */
const formatDay = (value) => {
  const [year, month, day] = String(value || '').slice(0, 10).split('-');
  return day ? `${day}/${month}/${year}` : String(value || '');
};

// Hỏi backend từng nhóm đơn có cần gom hàng không
// Trả needsConsolidation và các lỗi chặn đặt: thiếu trên toàn hệ thống, ngày thuê quá sớm
export async function previewCheckoutGroups(groups, orderType) {
  const result = { needsConsolidation: false, errors: [] };
  for (const group of groups) {
    const res = await previewConsolidationApi({
      orderType,
      locationId: String(group.locationId),
      items: group.items.map(it => ({ variantId: String(it.variantId), quantity: Number(it.quantity) || 1 })),
      ...(orderType === 'rental' ? { startDate: String(group.startDate), dueDate: String(group.dueDate) } : {}),
    });
    const data = res?.data || {};
    for (const row of data.shortage || []) {
      const item = group.items.find(it => String(it.variantId) === String(row.variantId));
      result.errors.push(`${item?.name || 'Sản phẩm'} chỉ còn tối đa ${row.maxQuantity} trên toàn hệ thống.`);
    }
    if (!data.needsConsolidation) continue;
    result.needsConsolidation = true;
    const earliest = data.earliestRentalStartDate;
    if (orderType === 'rental' && earliest && String(group.startDate).slice(0, 10) < earliest) {
      result.errors.push(`Đơn cần gom hàng từ nơi khác nên ngày nhận sớm nhất là ${formatDay(earliest)}. Vui lòng chọn lại ngày thuê.`);
    }
  }
  return result;
}

/**
 * Tạo chuỗi dấu vân tay JSON của giỏ hàng và xác nhận để phát hiện thay đổi trước khi đặt đơn
 */
export const checkoutFingerprint = (items, extra = {}) => JSON.stringify({ items: (items || []).map(item => [item.cartItemId, item.variantId, item.quantity, item.orderType === ORDER_TYPES.RENTAL ? (extra.locationId || null) : (item.selectedBranch?.locationId || null), item.startDate, item.dueDate, item.salePrice, item.rentalPricePerDay, item.depositAmount]), expectedTotalAmount: extra.expectedTotalAmount ?? null, paymentConfirmed: extra.paymentConfirmed === true, deliveryRiskAccepted: extra.deliveryRiskAccepted === true });
/**
 * Tìm phiên thanh toán đang chờ xử lý trong bộ nhớ tạm khớp với danh sách sản phẩm hiện tại
 */
export function pendingCheckout(items) {
  const attempts = readAttempts();
  if (attempts?.unknown) return attempts;
  return attempts.find(attempt => attempt.cartItemIds?.some(id => items.some(item => matchesCartItemId(item, id)))) || null;
}
/**
 * Xóa lịch sử phiên thanh toán đang chờ khỏi localStorage và dọn bộ nhớ tạm cho các sản phẩm đã chọn
 */
export function acknowledgeCheckoutHistory(items) {
  const attempts = readAttempts();
  if (attempts?.unknown) return;
  writeAttempts(attempts.filter(attempt => !attempt.cartItemIds?.some(id => items.some(item => item.cartItemId === id))));
  for (const [key] of inMemoryAttempts) if (!attempts.some(attempt => (attempt.attemptId || attempt.requestKey) === key)) inMemoryAttempts.delete(key);
}
/**
 * Xác thực tổng tiền thuê mới sau báo giá và tạo bản sao nhóm đơn với requestKey mới
 */
export function confirmUpdatedRentalTotal(group, amount) {
  if (!isSafeNonNegativeInt(amount)) return { ok: false, errorCode: 'ERR_UNSAFE_TOTAL', errorMessage: 'Tổng tiền mới không hợp lệ hoặc vượt giới hạn an toàn.' };
  return { ok: true, errorCode: null, errorMessage: null, group: { ...cloneValue(group), expectedTotalAmount: amount, requestKey: createRequestKey() } };
}
/**
 * Tạo đối tượng lỗi 409 kèm thông tin chênh lệch giá để buộc người dùng lấy báo giá và xác nhận lại
 */
const createPriceChangedError = (error, group) => {
  const result = new Error(error?.message || 'Giá đã thay đổi. Vui lòng lấy báo giá mới và xác nhận lại.');
  result.status = 409; result.code = ERR_PRICE_CHANGED; result.data = error?.data; result.priceChanged = true; result.requiresRequote = true; result.requiresConfirmation = true; result.autoSubmit = false;
  result.priceChange = { ok: false, priceChanged: true, requiresConfirmation: true, errorCode: ERR_PRICE_CHANGED, errorMessage: result.message, oldExpectedTotalAmount: group?.expectedTotalAmount ?? null, authoritativeTotalAmount: error?.data?.authoritativeTotalAmount ?? null, newQuoteRequired: true, autoSubmit: false };
  return result;
};

/**
 * Gửi từng nhóm đơn thanh toán với cơ chế khóa payload, lưu phiên khôi phục và xử lý lỗi chưa rõ kết quả
 */
export async function submitCheckoutGroups(groups, createOrder, onCreated, options = {}) {
  const allItems = groups.flatMap(group => group.items || []), pending = pendingCheckout(allItems);
  if (pending) {
    const original = inMemoryAttempts.get(pending.attemptId || pending.requestKey);
    if (!options.retryPending || groups.length !== 1 || !original || groups[0].requestKey !== pending.requestKey) throw new Error(uncertainMessage);
  } else if (options.retryPending) throw new Error(uncertainMessage);
  const orders = [];
  for (const rawGroup of groups) {
    const group = cloneValue(rawGroup);
    if (isRentalRequestGroup(group) && !isSafeNonNegativeInt(group.expectedTotalAmount)) throw new Error('Tổng tiền dự kiến của yêu cầu thuê không hợp lệ hoặc vượt giới hạn an toàn.');
    const requestKey = group.requestKey || createRequestKey();
    if (invalidatedRequestKeys.has(requestKey)) throw new Error('Báo giá cho mã yêu cầu này đã hết hiệu lực. Vui lòng lấy báo giá mới và xác nhận lại.');
    const attemptId = group.attemptId || requestKey;
    if (inFlightAttempts.has(attemptId)) throw new Error('Yêu cầu này đang được gửi. Vui lòng không gửi lặp lại.');
    const frozenGroup = freezeValue({ ...group, requestKey }), frozenPayload = retryPayloadForAttempt(frozenGroup, requestKey), existingMem = inMemoryAttempts.get(attemptId);
    if (existingMem && JSON.stringify(existingMem.payload) !== JSON.stringify(frozenPayload)) throw new Error('Payload đã được đóng băng cho lần gửi này; vui lòng tạo requestKey mới sau khi xác nhận lại.');
    if (existingMem && Object.hasOwn(options, 'ownerId') && existingMem.ownerId !== options.ownerId) throw new Error('Tài khoản đã thay đổi. Vui lòng đăng nhập lại tài khoản đã xác nhận yêu cầu.');
    if (!existingMem) inMemoryAttempts.set(attemptId, { group: frozenGroup, payload: freezeValue(cloneValue(frozenPayload)), ownerId: options.ownerId });
    const groupToSend = inMemoryAttempts.get(attemptId);
    const attempt = { attemptId, requestKey, orderType: group.orderType, locationId: groupToSend.group.locationId || null, startDate: groupToSend.group.startDate || null, dueDate: groupToSend.group.dueDate || null, expectedTotalAmount: isRentalRequestGroup(groupToSend.group) ? groupToSend.group.expectedTotalAmount : null, cartItemIds: groupToSend.group.items.map(item => item.cartItemId), quantities: groupToSend.group.items.map(item => ({ cartItemId: item.cartItemId, variantId: item.variantId, quantity: item.quantity, startDate: item.startDate, dueDate: item.dueDate })), startedAt: new Date().toISOString() };
    /**
     * Xóa bản ghi phiên thanh toán hiện tại khỏi localStorage và bộ nhớ tạm sau khi xử lý xong
     */
    const clearAttempt = () => {
      const rows = readAttempts();
      if (!rows.unknown) writeAttempts(rows.filter(row => row.attemptId !== attemptId && row.requestKey !== requestKey));
      inMemoryAttempts.delete(attemptId);
    };
    const stored = readAttempts();
    if (stored.unknown) throw new Error(uncertainMessage);
    if (!stored.some(row => row.attemptId === attemptId || row.requestKey === requestKey) && !writeAttempts([...stored, attempt])) {
      inMemoryAttempts.delete(attemptId);
      throw new Error('Không thể lưu mã khôi phục. Vui lòng cho phép lưu trữ trước khi thanh toán.');
    }
    inFlightAttempts.add(attemptId);
    try {
      const response = await createOrder(groupToSend.group);
      const order = response?.data;
      if (response?.success === false || (!order?._id && !order?.requestCode)) { const error = new Error(uncertainMessage); error.uncertain = true; error.orders = orders; throw error; }
      orders.push(order); onCreated(groupToSend.group, order); clearAttempt();
    } catch (error) {
      if (error?.uncertain && error.message === uncertainMessage) throw error;
      const code = extractErrorCode(error), priceMismatch = isPriceChangedError(error), definiteNoWrite = isDefiniteNoWriteError(error, groupToSend.group);
      if (definiteNoWrite) { clearAttempt(); if (priceMismatch) invalidatedRequestKeys.add(requestKey); }
      if (priceMismatch) { const failure = createPriceChangedError(error, groupToSend.group); failure.orders = orders; failure.uncertain = false; failure.requestKey = requestKey; throw failure; }
      const failure = new Error(definiteNoWrite ? error.message : uncertainMessage);
      failure.orders = orders; failure.uncertain = !definiteNoWrite; failure.code = definiteNoWrite ? code : null; failure.data = definiteNoWrite ? error.data : undefined; failure.requestKey = requestKey; throw failure;
    } finally { inFlightAttempts.delete(attemptId); }
  }
  return orders;
}

/** Resolve a committed attempt after reload without persisting contact details. */
export async function recoverPendingCheckout(items, lookup, onCreated) {
  const marker = pendingCheckout(items);
  if (!marker || marker.unknown) throw new Error(uncertainMessage);
  if (inFlightAttempts.has(marker.attemptId || marker.requestKey)) throw new Error('Yêu cầu đang được gửi.');
  const response = await lookup(marker.requestKey);
  const sale = marker.orderType === ORDER_TYPES.SALE;
  const order = sale ? response?.data : Array.isArray(response?.data) ? response.data[0] : null;
  if (!response?.success || !order?._id || (sale ? !order.orderCode || order.requestKey !== marker.requestKey : !order.requestCode)) {
    throw new Error(uncertainMessage);
  }
  const snapshot = (marker.quantities || []).filter(line => items.some(item => matchesCartItemId(item, line.cartItemId) &&
    (!line.variantId || item.variantId === line.variantId) && (!line.startDate || item.startDate === line.startDate) &&
    (!line.dueDate || item.dueDate === line.dueDate)));
  onCreated({ items: snapshot, requestKey: marker.requestKey }, order);
  const rows = readAttempts();
  if (!rows.unknown) writeAttempts(rows.filter(row => row.requestKey !== marker.requestKey));
  inMemoryAttempts.delete(marker.attemptId || marker.requestKey);
  return order;
}

/**
 * Thử gửi lại nhóm đơn thanh toán đang treo bằng payload đóng băng và kiểm tra đúng tài khoản sở hữu
 */
export async function retryPendingGroup(items, createOrder, onCreated, options = {}) {
  const marker = pendingCheckout(items);
  if (!marker || marker.unknown) { const error = new Error(uncertainMessage); error.uncertain = true; throw error; }
  const attempt = inMemoryAttempts.get(marker.attemptId || marker.requestKey);
  if (!attempt) { const error = new Error(uncertainMessage); error.uncertain = true; throw error; }
  if (Object.hasOwn(options, 'ownerId') && (!options.ownerId || options.ownerId !== attempt.ownerId)) throw new Error('Vui lòng đăng nhập lại tài khoản đã xác nhận yêu cầu để thử lại.');
  return submitCheckoutGroups([{ ...attempt.group, attemptId: marker.attemptId || marker.requestKey, requestKey: attempt.group.requestKey }], createOrder, onCreated, { ...options, retryPending: true });
}

export const __checkoutFlowTestUtils = { /* Xóa sạch tập khóa vô hiệu, phiên bộ nhớ tạm và phiên đang gửi phục vụ kiểm thử đơn vị */ clearForTests: () => { invalidatedRequestKeys.clear(); inMemoryAttempts.clear(); inFlightAttempts.clear(); } };
