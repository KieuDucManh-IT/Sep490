/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-001
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-026
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-029
 * Cart Types, Constants, Merge Keys & Legacy Normalization for Vestora Shopping Cart
 */

export const MAX_CART_ITEMS = 50;
export const MAX_SALE_UNITS = 1000;
export const SALE_LIMIT_MESSAGE = `Số lượng mua tối đa ${MAX_SALE_UNITS} sản phẩm cho một đơn.`;
export const MAX_RENTAL_UNITS = 1000;
export const RENTAL_LIMIT_MESSAGE = `Số lượng thuê tối đa ${MAX_RENTAL_UNITS} sản phẩm cho một đơn.`;
export const MAX_RENTAL_DAYS = 30;
export const MIN_RENTAL_DAYS = 1;
export const CART_STORAGE_KEY = 'vestora_cart_state';

export const ORDER_TYPES = {
  RENTAL: 'rental',
  SALE: 'sale',
};
/**
 * Tính tổng số lượng đơn vị sản phẩm thuộc loại mua trong danh sách giỏ hàng
 */
export const saleUnitCount = items => items.reduce((sum, item) =>
  item.orderType === ORDER_TYPES.SALE ? sum + item.quantity : sum, 0);
/**
 * Tính tổng số lượng đơn vị sản phẩm thuộc loại thuê trong danh sách giỏ hàng
 */
export const rentalUnitCount = items => items.reduce((sum, item) =>
  item.orderType === ORDER_TYPES.RENTAL ? sum + item.quantity : sum, 0);

export const CART_ERROR_CODES = {
  ERR_CART_CAPACITY: 'ERR_CART_CAPACITY',
  ERR_INVALID_DATES: 'ERR_INVALID_DATES',
  ERR_RENTAL_TOO_LONG: 'ERR_RENTAL_TOO_LONG',
  ERR_INVALID_QUANTITY: 'ERR_INVALID_QUANTITY',
  ERR_INVALID_AMOUNT: 'ERR_INVALID_AMOUNT',
  ERR_UNSAFE_TOTAL: 'ERR_UNSAFE_TOTAL',
  ERR_STORAGE_CORRUPT: 'ERR_STORAGE_CORRUPT',
  ERR_STORAGE_FAILED: 'ERR_STORAGE_FAILED',
};

export const CART_ERROR_MESSAGES = {
  [CART_ERROR_CODES.ERR_CART_CAPACITY]: 'Giỏ hàng của quý khách đã đạt giới hạn tối đa 50 món đồ.',
  [CART_ERROR_CODES.ERR_INVALID_DATES]: 'Khoảng thời gian thuê không hợp lệ. Vui lòng chọn ngày nhận từ hôm nay và ngày trả sau ngày nhận.',
  [CART_ERROR_CODES.ERR_RENTAL_TOO_LONG]: 'Vestora hiện hỗ trợ thuê trực tuyến tối đa 30 ngày. Quý khách vui lòng liên hệ tư vấn viên cho nhu cầu thuê dài hạn.',
  [CART_ERROR_CODES.ERR_INVALID_QUANTITY]: 'Số lượng sản phẩm không hợp lệ (tối thiểu là 1).',
  [CART_ERROR_CODES.ERR_INVALID_AMOUNT]: 'Giá hoặc số tiền không hợp lệ.',
  [CART_ERROR_CODES.ERR_UNSAFE_TOTAL]: 'Số lượng hoặc tổng tiền vượt giới hạn an toàn.',
  [CART_ERROR_CODES.ERR_STORAGE_CORRUPT]: 'Một phần dữ liệu giỏ hàng bị lỗi hoặc không hợp lệ. Dữ liệu gốc đã được giữ lại để kiểm tra.',
  [CART_ERROR_CODES.ERR_STORAGE_FAILED]: 'Không thể lưu thay đổi giỏ hàng vào bộ nhớ trình duyệt.',
};

/**
 * Kiểm tra chuỗi có đúng định dạng ObjectId 24 ký tự thập lục phân hay không
 */
const isValidHexObjectId = (id) => Boolean(id) && /^[0-9a-fA-F]{24}$/.test(String(id).trim());
/**
 * Kiểm tra giá trị có phải số nguyên dương an toàn lớn hơn hoặc bằng 1
 */
const isSafePosInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-026 */
/**
 * Tạo khóa gộp dòng giỏ hàng theo biến thể và ngày thuê hoặc theo biến thể đơn mua
 */
export function getCartMergeKey(item) {
  if (!item || !item.variantId) return '';
  if (item.orderType === ORDER_TYPES.RENTAL) {
    return `${ORDER_TYPES.RENTAL}:${String(item.variantId)}:${String(item.startDate || '')}:${String(item.dueDate || '')}`;
  }
  return `sale:${String(item.variantId)}`;
}

/**
 * Kiểm tra dòng giỏ hàng có khớp cartItemId trực tiếp hoặc nằm trong danh sách ID đã gộp của dòng mua
 */
export const matchesCartItemId = (item, id) => item.cartItemId === id ||
  (item.orderType === ORDER_TYPES.SALE && Array.isArray(item.mergedCartItemIds) && item.mergedCartItemIds.includes(id));

/**
 * Loại bỏ thông tin chi nhánh và tồn kho tạm thời khỏi một mục giỏ hàng
 */
export function stripCartBranch(item) {
  const { selectedBranch, locationId, availableStock, ...rest } = item;
  return rest;
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-029 */
/**
 * Xóa thông tin chi nhánh gắn cũ khỏi mục giỏ hàng nếu mục đó thuộc loại thuê
 */
export function stripLegacyRentalBranch(item) {
  if (!item || item.orderType !== ORDER_TYPES.RENTAL) return item;
  return stripCartBranch(item);
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-029 */
/**
 * Chuẩn hóa, xác thực và gộp trùng danh sách sản phẩm giỏ hàng đọc từ bộ nhớ trình duyệt
 */
export function normalizeCartItems(rawItems) {
  if (!Array.isArray(rawItems)) {
    return {
      ok: false,
      items: [],
      skippedCount: 0,
      hasUnsafeItem: false,
      errorCode: CART_ERROR_CODES.ERR_STORAGE_CORRUPT,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT],
    };
  }

  const normalized = [];
  const keyToIndex = new Map();
  let skippedCount = 0;
  let hasUnsafeItem = false;
  let unsafeError = null;

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object' || !isValidHexObjectId(raw.variantId)) {
      skippedCount += 1;
      continue;
    }
    const isRental = raw.orderType === ORDER_TYPES.RENTAL;
    const isSale = raw.orderType === ORDER_TYPES.SALE;
    if (!isRental && !isSale) {
      skippedCount += 1;
      continue;
    }

    const baseItem = stripCartBranch(raw);
    const qtyValid = isSafePosInt(baseItem.quantity);

    if (!qtyValid) {
      hasUnsafeItem = true;
      unsafeError = unsafeError || {
        errorCode: CART_ERROR_CODES.ERR_UNSAFE_TOTAL,
        errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_UNSAFE_TOTAL],
      };
      normalized.push(baseItem);
      continue;
    }

    const key = getCartMergeKey(baseItem);
    const existingIdx = key ? keyToIndex.get(key) : undefined;
    if (existingIdx !== undefined) {
      const target = normalized[existingIdx];
      const mergedQty = target.quantity + baseItem.quantity;
      const mergedValid = isSafePosInt(mergedQty);
      if (!mergedValid) {
        hasUnsafeItem = true;
        unsafeError = unsafeError || {
          errorCode: CART_ERROR_CODES.ERR_UNSAFE_TOTAL,
          errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_UNSAFE_TOTAL],
        };
        normalized.push(baseItem);
      } else {
        const merged = { ...target, quantity: mergedQty };
        if (isSale && baseItem.cartItemId && baseItem.cartItemId !== target.cartItemId) {
          // Legacy attempts refer to the original line IDs, not just the variant.
          merged.mergedCartItemIds = [...new Set([
            ...(target.mergedCartItemIds || []), baseItem.cartItemId, ...(baseItem.mergedCartItemIds || []),
          ])];
        }
        normalized[existingIdx] = merged;
      }
      continue;
    }

    keyToIndex.set(key, normalized.length);
    normalized.push(baseItem);
  }

  if (hasUnsafeItem) {
    return {
      ok: false,
      items: normalized,
      skippedCount,
      hasUnsafeItem: true,
      errorCode: unsafeError.errorCode,
      errorMessage: unsafeError.errorMessage,
    };
  }
  if (skippedCount > 0) {
    return {
      ok: false,
      items: normalized,
      skippedCount,
      hasUnsafeItem: false,
      errorCode: CART_ERROR_CODES.ERR_STORAGE_CORRUPT,
      errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT],
    };
  }
  return {
    ok: true,
    items: normalized,
    skippedCount: 0,
    hasUnsafeItem: false,
    errorCode: null,
    errorMessage: null,
  };
}
