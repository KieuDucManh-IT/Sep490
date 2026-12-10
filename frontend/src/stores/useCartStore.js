/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-001
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-002
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-003
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-006
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-007
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-009
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-010
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-011
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-014
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-015
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-017
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-026
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-027
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-028
 * Zustand Shopping Cart Store for Vestora Fashion Rental & Resale
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import {
  MAX_CART_ITEMS,
  ORDER_TYPES,
  CART_STORAGE_KEY,
  CART_ERROR_CODES,
  CART_ERROR_MESSAGES,
  getCartMergeKey,
  normalizeCartItems,
  stripLegacyRentalBranch,
} from '../services/cart/cartTypes';
import {
  calculateRentalDays,
  validateRentalDates,
  calculateRentalLineTotals,
  calculateSaleLineTotals,
  calculateCartSubtotals,
  parseDateOnly,
} from '../services/cart/cartCalculations';

/**
 * Check whether a string is a valid 24-character hexadecimal MongoDB ObjectId
 */
export function isValidObjectId(id) {
  if (!id) return false;
  return /^[0-9a-fA-F]{24}$/.test(String(id).trim());
}

/**
 * Recalculate line totals for a single cart item
 */
function refreshItemTotals(item) {
  const qty = item.quantity;
  const isRental = item.orderType === ORDER_TYPES.RENTAL;
  const days = isRental ? (item.rentalDays || calculateRentalDays(item.startDate, item.dueDate)) : 1;
  const totals = isRental
    ? calculateRentalLineTotals(item.rentalPricePerDay, item.depositAmount, days, qty)
    : calculateSaleLineTotals(item.salePrice, qty);
  if (!totals.ok) return { ok: false, item, errorCode: totals.errorCode, errorMessage: totals.errorMessage };

  return {
    ok: true,
    item: {
      ...item,
      rentalDays: isRental ? days : item.rentalDays,
      lineRentalFee: isRental ? totals.lineRentalFee : 0,
      lineDeposit: isRental ? totals.lineDeposit : 0,
      lineTotal: totals.lineTotal,
    },
    errorCode: null,
    errorMessage: null,
  };
}

const calculationFailure = (result) => ({
  success: false,
  errorCode: result.errorCode,
  errorMessage: result.errorMessage,
});
const invalidQuantityResult = () => ({
  success: false,
  errorCode: CART_ERROR_CODES.ERR_INVALID_QUANTITY,
  errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_QUANTITY],
});
const safeItemTotals = (items) => {
  const normalizedItems = items.map(stripLegacyRentalBranch);
  const next = normalizedItems.map(refreshItemTotals);
  const failed = next.find((result) => !result.ok);
  if (failed) return { ok: false, errorCode: failed.errorCode, errorMessage: failed.errorMessage };
  const refreshedItems = next.map((result) => result.item);
  const subtotals = calculateCartSubtotals(refreshedItems);
  if (!subtotals.ok) return { ok: false, errorCode: subtotals.errorCode, errorMessage: subtotals.errorMessage };
  return { ok: true, items: refreshedItems, subtotals };
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-030 */
const decrementSnapshotItems = (items, snapshotItems) => {
  const submitted = new Map();
  for (const row of snapshotItems || []) {
    const prior = submitted.get(row.cartItemId) || 0;
    const next = prior + Number(row.quantity);
    if (!Number.isSafeInteger(next) || next < 1) return { ok: false, errorCode: CART_ERROR_CODES.ERR_INVALID_QUANTITY, errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_INVALID_QUANTITY] };
    submitted.set(row.cartItemId, next);
  }
  const output = [];
  for (const item of items) {
    const amount = submitted.get(item.cartItemId);
    if (!amount) {
      output.push(item);
      continue;
    }
    const remainder = item.quantity - amount;
    if (!Number.isSafeInteger(remainder)) return { ok: false, errorCode: CART_ERROR_CODES.ERR_UNSAFE_TOTAL, errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_UNSAFE_TOTAL] };
    if (remainder > 0) output.push({ ...item, quantity: remainder });
    submitted.delete(item.cartItemId);
  }
  const safeResult = safeItemTotals(output);
  return safeResult.ok ? safeResult : { ok: false, errorCode: safeResult.errorCode, errorMessage: safeResult.errorMessage };
};

const countPreservedItems = (items) => items.reduce((sum, item) => {
  const next = sum + Number(item?.quantity || 0);
  return Number.isSafeInteger(next) && next >= 0 ? next : sum;
}, 0);

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-033 */
const parseStorageEvent = (raw) => {
  if (typeof raw !== 'string') return { corruptJson: true, ok: false, errorCode: CART_ERROR_CODES.ERR_STORAGE_CORRUPT, errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT] };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.state?.items)) throw new Error('Invalid cart payload');
    return { corruptJson: false, ...normalizeCartItems(parsed.state.items),
      appliedRequestKeys: Array.isArray(parsed.state.appliedRequestKeys) ? parsed.state.appliedRequestKeys.filter(key => typeof key === 'string') : [] };
  } catch (_err) {
    return { corruptJson: true, ok: false, errorCode: CART_ERROR_CODES.ERR_STORAGE_CORRUPT, errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT] };
  }
};

const syncCartFromStorageEvent = (event, set, get) => {
  if (!event || event.key !== CART_STORAGE_KEY || (event.storageArea && event.storageArea !== localStorage)) return;
  if (event.newValue !== undefined && event.newValue === event.oldValue) return;
  const raw = event.newValue !== undefined ? event.newValue : (() => { try { return localStorage.getItem(CART_STORAGE_KEY); } catch (_) { return null; } })();
  suppressPersistence = true;
  try {
    if (raw === null) {
      pendingCorruptPayload = null;
      set({ items: [], ...initialSubtotals, cartError: null, hasInvalidCalculation: false, hasCorruptStorage: false });
      return;
    }
    const parsed = parseStorageEvent(raw);
    if (parsed.corruptJson) {
      pendingCorruptPayload = raw;
      set({
        cartError: parsed.errorMessage,
        hasCorruptStorage: true,
        hasInvalidCalculation: false,
        ...nullMonetaryTotals,
        totalItemCount: 0,
      });
      return;
    }
    pendingCorruptPayload = null;
    const refreshed = safeItemTotals(parsed.items);
    if (!refreshed.ok) {
      set({
        items: parsed.items,
        cartError: !parsed.ok ? parsed.errorMessage : refreshed.errorMessage,
        hasInvalidCalculation: true,
        hasCorruptStorage: false,
        ...nullMonetaryTotals,
        totalItemCount: countPreservedItems(parsed.items),
      });
      return;
    }
    const currentById = new Map(get().items.map((item) => [item.cartItemId, item]));
    const merged = refreshed.items.map((item) => {
      const existing = currentById.get(item.cartItemId);
      return existing ? { ...item, cartItemId: existing.cartItemId } : item;
    });
    set({
      items: merged,
      // Receipts describe the quantities in this exact saved snapshot. Keeping
      // local receipts on a newer remote cart would skip its pending decrement.
      appliedRequestKeys: parsed.appliedRequestKeys,
      ...refreshed.subtotals,
      cartError: parsed.ok ? null : parsed.errorMessage,
      hasInvalidCalculation: false,
      hasCorruptStorage: false,
    });
  } finally {
    suppressPersistence = false;
  }
};

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => syncCartFromStorageEvent(event, useCartStore.setState, useCartStore.getState));
}
const itemQuantityIsValid = (item, quantity) => item?.orderType === ORDER_TYPES.RENTAL
  ? Number.isSafeInteger(quantity) && quantity >= 1
  : Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 99;

/**
 * Generate a deterministic or random client unique ID for cart line items
 */
function generateCartItemId(item) {
  const randomSuffix = Math.random().toString(36).substring(2, 8);
  const prefix = item.orderType === ORDER_TYPES.RENTAL ? 'rent' : 'sale';
  return `cart-${prefix}-${item.variantId}-${Date.now()}-${randomSuffix}`;
}

const RENTAL_TURNAROUND_DAYS = 5;
const DAY_MS = 86400000;
const rentalPeriodsOverlap = (a, b) => {
  const sA = parseDateOnly(a?.startDate);
  const eA = parseDateOnly(a?.dueDate);
  const sB = parseDateOnly(b?.startDate);
  const eB = parseDateOnly(b?.dueDate);
  if (!sA || !eA || !sB || !eB) return true;
  const endA = eA.getTime() + RENTAL_TURNAROUND_DAYS * DAY_MS;
  const endB = eB.getTime() + RENTAL_TURNAROUND_DAYS * DAY_MS;
  return sA.getTime() <= endB && sB.getTime() <= endA;
};

const branchId = (item) => String(item?.selectedBranch?.locationId || '');
const sameBranch = (a, b) => {
  const bA = branchId(a);
  const bB = branchId(b);
  if (!bA && !bB) return true;
  return isValidObjectId(bA) && bA === bB;
};
const stockError = (items, input, newQuantity, replacingId = null) => {
  if (input.orderType === ORDER_TYPES.RENTAL) return null;
  const stock = input.availableStock;
  const isRentalInput = input.orderType === ORDER_TYPES.RENTAL && input.startDate && input.dueDate;
  const total = items
    .filter((it) => {
      if (it.cartItemId === replacingId || it.variantId !== input.variantId || !sameBranch(it, input)) return false;
      if (isRentalInput && it.orderType === ORDER_TYPES.RENTAL) {
        return rentalPeriodsOverlap(it, input);
      }
      return true;
    })
    .reduce((sum, it) => sum + it.quantity, newQuantity);
  if (typeof stock === 'number' && Number.isFinite(stock) && total > stock) return {
    success: false, errorCode: 'ERR_INSUFFICIENT_STOCK', errorMessage: 'Tổng số lượng trong giỏ vượt tồn khả dụng (' + stock + ' sản phẩm).',
  };
  return null;
};
const initialSubtotals = calculateCartSubtotals([]);
const nullMonetaryTotals = {
  rentalFeeSubtotal: null,
  depositSubtotal: null,
  saleSubtotal: null,
  grandTotal: null,
};
let pendingCorruptPayload = null;
/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-015 */
const corruptStorageFailure = (state) => pendingCorruptPayload !== null || state.hasCorruptStorage
  ? {
    success: false,
    errorCode: CART_ERROR_CODES.ERR_STORAGE_CORRUPT,
    errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT],
  }
  : null;
let onStorageFailure = null;
let suppressPersistence = false;
const reportStorageFailure = () => {
  if (suppressPersistence || typeof onStorageFailure !== 'function') return;
  suppressPersistence = true;
  try {
    onStorageFailure(CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_FAILED]);
  } finally {
    suppressPersistence = false;
  }
};
const safeCartStorage = {
  getItem: (name) => {
    let raw;
    try {
      raw = localStorage.getItem(name);
    } catch (_err) {
      reportStorageFailure();
      return null;
    }
    if (raw === null) {
      pendingCorruptPayload = null;
      return null;
    }
    try {
      JSON.parse(raw);
      pendingCorruptPayload = null;
      return raw;
    } catch (_err) {
      pendingCorruptPayload = raw;
      return null;
    }
  },
  setItem: (name, value) => {
    if (suppressPersistence || pendingCorruptPayload !== null) return;
    try {
      localStorage.setItem(name, value);
    } catch (_err) {
      reportStorageFailure();
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name);
    } catch (_err) {
      reportStorageFailure();
    }
  },
};

export const useCartStore = create(
  persist(
    (set, get) => {
      onStorageFailure = (message) => set({ storageError: message });
      return {
      items: [],
      isOpen: false,
      cartError: null,
      storageError: null,
      hasInvalidCalculation: false,
      hasCorruptStorage: false,
      appliedRequestKeys: [],

      // Computed financial metrics & item count
      totalItemCount: initialSubtotals.totalItemCount,
      rentalFeeSubtotal: initialSubtotals.rentalFeeSubtotal,
      depositSubtotal: initialSubtotals.depositSubtotal,
      saleSubtotal: initialSubtotals.saleSubtotal,
      grandTotal: initialSubtotals.grandTotal,

      clearCartError: () => set({ cartError: null, storageError: null }),

      confirmResetCorruptStorage: () => {
        try {
          localStorage.removeItem(CART_STORAGE_KEY);
        } catch (_err) {
          set({ storageError: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_FAILED] });
          return { success: false, errorCode: CART_ERROR_CODES.ERR_STORAGE_FAILED, errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_FAILED] };
        }
        pendingCorruptPayload = null;
        const subtotals = calculateCartSubtotals([]);
        set({
          items: [],
          ...subtotals,
          cartError: null,
          storageError: null,
          hasInvalidCalculation: false,
          hasCorruptStorage: false,
        });
        return { success: true };
      },

      /**
       * Mở Cart Drawer
       */
      openCart: () => set({ isOpen: true }),

      /**
       * Đóng Cart Drawer
       */
      closeCart: () => set({ isOpen: false }),

      /**
       * Chuyển đổi trạng thái đóng/mở Cart Drawer
       */
      toggleCart: () => set((state) => ({ isOpen: !state.isOpen })),

      /**
       * Thêm món đồ vào giỏ (Thuê hoặc Mua)
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-002
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-003
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-004
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-006
       */
      addItem: (inputItem) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        if (!inputItem || !inputItem.variantId || !isValidObjectId(inputItem.variantId)) {
          return {
            success: false,
            errorCode: 'ERR_INVALID_VARIANT',
            errorMessage: 'Thông tin biến thể sản phẩm không hợp lệ.',
          };
        }

        const orderType = inputItem.orderType || ORDER_TYPES.SALE;
        const isRental = orderType === ORDER_TYPES.RENTAL;
        if (orderType !== ORDER_TYPES.RENTAL && orderType !== ORDER_TYPES.SALE) return invalidQuantityResult();

        if (
          !isRental && inputItem.selectedBranch?.locationId &&
          !isValidObjectId(inputItem.selectedBranch.locationId)
        ) {
          return {
            success: false,
            errorCode: 'ERR_INVALID_LOCATION',
            errorMessage: 'Thông tin chi nhánh không hợp lệ.',
          };
        }

        const rawQuantity = Number(inputItem.quantity !== undefined ? inputItem.quantity : 1);
        const quantityIsValid = isRental
          ? Number.isSafeInteger(rawQuantity) && rawQuantity >= 1
          : Number.isSafeInteger(rawQuantity) && rawQuantity >= 1 && rawQuantity <= 99;
        if (!quantityIsValid) return invalidQuantityResult();
        const quantityToAdd = rawQuantity;

        const state = get();
        const currentItems = [...state.items];
        if (isRental && (!inputItem.startDate || !inputItem.dueDate)) return invalidQuantityResult();
        // Nếu là đồ thuê: Validate ngày thuê trước
        let rentalDays = 1;
        if (isRental) {
          const dateValidation = validateRentalDates(inputItem.startDate, inputItem.dueDate);
          if (!dateValidation.isValid) {
            return {
              success: false,
              errorCode: dateValidation.errorCode,
              errorMessage: dateValidation.errorMessage,
            };
          }
          rentalDays = dateValidation.rentalDays;
        }

        // Rental merges by variant/date only; sale merges by variant/branch.
        const candidate = {
          ...inputItem,
          orderType,
          ...(isRental ? { selectedBranch: null, availableStock: null } : {}),
          quantity: quantityToAdd,
        };
        const mergeKey = getCartMergeKey(candidate);
        const existingIndex = currentItems.findIndex((it) => getCartMergeKey(it) === mergeKey);
        const existing = currentItems[existingIndex];
        const mergedQuantity = (existing?.quantity || 0) + quantityToAdd;
        if (!itemQuantityIsValid(candidate, mergedQuantity)) return invalidQuantityResult();
        const stockFailure = isRental ? null : stockError(currentItems, candidate, quantityToAdd);
        if (stockFailure) return stockFailure;
        let updatedItems;

        if (existingIndex > -1) {
          const existingItem = currentItems[existingIndex];
          const refreshed = refreshItemTotals({
            ...existingItem,
            quantity: mergedQuantity,
            availableStock: isRental ? null : (inputItem.availableStock ?? existingItem.availableStock ?? null),
          });
          if (!refreshed.ok) return calculationFailure(refreshed);
          updatedItems = [...currentItems];
          updatedItems[existingIndex] = refreshed.item;
        } else {
          // Kiểm tra giới hạn 50 món độc lập trong giỏ
          if (currentItems.length >= MAX_CART_ITEMS) {
            return {
              success: false,
              errorCode: CART_ERROR_CODES.ERR_CART_CAPACITY,
              errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_CART_CAPACITY],
            };
          }

          // Tạo item mới
          const newItem = refreshItemTotals({
            cartItemId: generateCartItemId(inputItem),
            productId: inputItem.productId,
            variantId: inputItem.variantId,
            productCode: inputItem.productCode || '',
            sku: inputItem.sku || '',
            name: inputItem.name || 'Trang phục Vestora',
            size: inputItem.size || '',
            color: inputItem.color || '',
            thumbnailImage: inputItem.thumbnailImage || '',
            orderType,
            quantity: quantityToAdd,
            availableStock: isRental ? null : (inputItem.availableStock ?? null),
            selectedBranch: isRental ? null : (inputItem.selectedBranch || null),
            salePrice: Number(inputItem.salePrice) || 0,
            rentalPricePerDay: Number(inputItem.rentalPricePerDay) || 0,
            depositAmount: Number(inputItem.depositAmount) || 0,
            startDate: inputItem.startDate || null,
            dueDate: inputItem.dueDate || null,
            rentalDays,
          });
          if (!newItem.ok) return calculationFailure(newItem);
          updatedItems = [...currentItems, newItem.item];
        }

        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);
        set({
          items: safeResult.items,
          ...safeResult.subtotals,
          cartError: null,
          storageError: null,
          hasInvalidCalculation: false,
          hasCorruptStorage: false,
        });

        return {
          success: true,
          itemCount: safeResult.subtotals.totalItemCount,
        };
      },

      /**
       * Cập nhật số lượng của một dòng sản phẩm
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-007
       */
      updateQuantity: (cartItemId, quantity) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const qty = Number(quantity);
        const state = get();
        const itemIndex = state.items.findIndex((it) => it.cartItemId === cartItemId);

        if (itemIndex === -1) {
          return {
            success: false,
            errorMessage: 'Không tìm thấy sản phẩm trong giỏ hàng.',
          };
        }

        const target = state.items[itemIndex];
        if (!itemQuantityIsValid(target, qty)) return invalidQuantityResult();
        const stockFailure = target.orderType === ORDER_TYPES.RENTAL
          ? null
          : stockError(state.items, target, qty, cartItemId);
        if (stockFailure) return stockFailure;
        const updatedItem = refreshItemTotals({ ...target, quantity: qty });
        if (!updatedItem.ok) return calculationFailure(updatedItem);

        const updatedItems = [...state.items];
        updatedItems[itemIndex] = updatedItem.item;
        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);

        set({ items: safeResult.items, ...safeResult.subtotals, cartError: null, hasInvalidCalculation: false });
        return { success: true };
      },

      /**
       * Cập nhật ngày thuê của một món đồ trong giỏ
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-009
       */
      updateRentalDates: (cartItemId, startDate, dueDate) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const state = get();
        const itemIndex = state.items.findIndex((it) => it.cartItemId === cartItemId);

        if (itemIndex === -1) {
          return {
            success: false,
            errorMessage: 'Không tìm thấy sản phẩm trong giỏ hàng.',
          };
        }

        const targetItem = state.items[itemIndex];
        if (targetItem.orderType !== ORDER_TYPES.RENTAL) {
          return {
            success: false,
            errorMessage: 'Chỉ có thể cập nhật ngày thuê cho trang phục thuê.',
          };
        }

        const validation = validateRentalDates(startDate, dueDate);
        if (!validation.isValid) {
          return {
            success: false,
            errorCode: validation.errorCode,
            errorMessage: validation.errorMessage,
          };
        }

        const updatedItem = refreshItemTotals({
          ...targetItem,
          startDate,
          dueDate,
          rentalDays: validation.rentalDays,
          availableStock: null,
        });
        if (!updatedItem.ok) return calculationFailure(updatedItem);

        const updatedItems = [...state.items];
        updatedItems[itemIndex] = updatedItem.item;
        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);

        set({ items: safeResult.items, ...safeResult.subtotals, cartError: null, hasInvalidCalculation: false });
        return { success: true };
      },

      /**
       * Cập nhật chi nhánh (và biến thể nếu cần sửa) cho một món đồ trong giỏ
       */
      updateItemBranch: (cartItemId, branchData) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const state = get();
        const itemIndex = state.items.findIndex((it) => it.cartItemId === cartItemId);
        if (itemIndex === -1) {
          return { success: false, errorMessage: 'Không tìm thấy sản phẩm trong giỏ hàng.' };
        }

        const target = state.items[itemIndex];
        if (target.orderType === ORDER_TYPES.RENTAL) {
          return { success: false, errorCode: CART_ERROR_CODES.ERR_INVALID_LOCATION, errorMessage: 'Trang phục thuê chọn chi nhánh chung tại bước Kiểm tra đơn.' };
        }
        const { variantId, ...branchInfo } = branchData || {};
        if (!isValidObjectId(branchInfo.locationId) || (variantId && !isValidObjectId(variantId))) return { success: false, errorMessage: 'Biến thể hoặc chi nhánh không hợp lệ.' };
        const updatedItems = [...state.items];
        updatedItems[itemIndex] = { ...target, availableStock: null, selectedBranch: branchInfo, ...(variantId ? { variantId } : {}) };
        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);
        set({ items: safeResult.items, ...safeResult.subtotals });
        return { success: true };
      },

      /**
       * Xóa nhiều món đồ khỏi giỏ hàng
       */
      // Only apply authoritative quote fields; never change variant/branch identity.
      applyQuote: (rows) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const quotes = new Map(rows.map(row => [row.cartItemId, row]));
        const state = get();
        const items = state.items.map(item => {
          const row = quotes.get(item.cartItemId);
          if (!row || row.variantId !== item.variantId || !row.authoritative) return item;
          const price = row.authoritative;
          const refreshed = refreshItemTotals({ ...item,
            availableStock: item.orderType === ORDER_TYPES.SALE ? row.availableQty : null,
            ...(item.orderType === ORDER_TYPES.SALE ? { salePrice: price.salePrice } : {
              rentalPricePerDay: price.rentalPricePerDay, depositAmount: price.depositPerUnit, rentalDays: price.rentalDays,
            }),
          });
          return refreshed.ok ? refreshed.item : item;
        });
        const safeResult = safeItemTotals(items);
        if (!safeResult.ok) return calculationFailure(safeResult);
        set({ items: safeResult.items, ...safeResult.subtotals });
        return { success: true };
      },

      removeItems: (cartItemIds = []) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const state = get();
        const idSet = new Set(cartItemIds);
        const updatedItems = state.items.filter((it) => !idSet.has(it.cartItemId));
        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);
        set({ items: safeResult.items, ...safeResult.subtotals, cartError: null, hasInvalidCalculation: false });
        return { success: true };
      },

      decrementSubmittedItems: (snapshotItems = [], requestKey = null) => {
        const verifySavedRequest = () => {
          try {
            const saved = JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || 'null');
            if (saved?.state?.appliedRequestKeys?.includes(requestKey)) return { success: true };
          } catch (_) { /* keep the checkout marker until persistence succeeds */ }
          return { success: false, errorCode: CART_ERROR_CODES.ERR_STORAGE_FAILED,
            errorMessage: CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_FAILED] };
        };
        if (requestKey) {
          if (get().appliedRequestKeys?.includes(requestKey)) {
            // Retry persistence of the in-memory decrement before reading an
            // older saved cart; applying the subtraction again would lose items.
            set({ storageError: null });
            return verifySavedRequest();
          }
          try {
            const raw = localStorage.getItem(CART_STORAGE_KEY);
            if (raw !== null) syncCartFromStorageEvent({ key: CART_STORAGE_KEY, newValue: raw }, set, get);
          } catch (_) { /* the store reports persistence failures separately */ }
          if (get().appliedRequestKeys?.includes(requestKey)) return verifySavedRequest();
        }
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const result = decrementSnapshotItems(get().items, snapshotItems);
        if (!result.ok) return calculationFailure(result);
        set({ items: result.items, ...result.subtotals, cartError: null, hasInvalidCalculation: false,
          ...(requestKey ? { appliedRequestKeys: [...(get().appliedRequestKeys || []), requestKey] } : {}) });
        return requestKey ? verifySavedRequest() : { success: true };
      },

      /**
       * Xóa một món đồ khỏi giỏ hàng
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-010
       */
      removeItem: (cartItemId) => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const state = get();
        const updatedItems = state.items.filter((it) => it.cartItemId !== cartItemId);
        const safeResult = safeItemTotals(updatedItems);
        if (!safeResult.ok) return calculationFailure(safeResult);
        set({ items: safeResult.items, ...safeResult.subtotals, cartError: null, hasInvalidCalculation: false });
        return { success: true };
      },

      /**
       * Xóa toàn bộ giỏ hàng
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-011
       */
      clearCart: () => {
        const storageFailure = corruptStorageFailure(get());
        if (storageFailure) return storageFailure;
        const subtotals = calculateCartSubtotals([]);
        if (!subtotals.ok) return calculationFailure(subtotals);
        set({
          items: [],
          ...subtotals,
          cartError: null,
          storageError: null,
          hasInvalidCalculation: false,
          hasCorruptStorage: false,
        });
        return { success: true };
      },

      /**
       * Đóng gói payload gửi sang trang Checkout
       * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-017
       */
      getCheckoutPayload: () => {
        const state = get();
        const rentalItems = state.items
          .filter((it) => it.orderType === ORDER_TYPES.RENTAL)
          .map((it) => ({
            cartItemId: it.cartItemId,
            selectedBranch: it.selectedBranch || null,
            locationId: it.selectedBranch?.locationId || null,
            productId: it.productId,
            variantId: it.variantId,
            sku: it.sku,
            name: it.name,
            size: it.size,
            color: it.color,
            quantity: it.quantity,
            startDate: it.startDate,
            dueDate: it.dueDate,
            rentalDays: it.rentalDays,
            rentalPricePerDay: it.rentalPricePerDay,
            depositPerUnit: it.depositAmount,
            lineRentalFee: it.lineRentalFee,
            lineDeposit: it.lineDeposit,
          }));

        const saleItems = state.items
          .filter((it) => it.orderType === ORDER_TYPES.SALE)
          .map((it) => ({
            cartItemId: it.cartItemId,
            selectedBranch: it.selectedBranch || null,
            locationId: it.selectedBranch?.locationId || null,
            productId: it.productId,
            variantId: it.variantId,
            sku: it.sku,
            name: it.name,
            size: it.size,
            color: it.color,
            quantity: it.quantity,
            salePrice: it.salePrice,
            lineTotal: it.lineTotal,
          }));

        return {
          rentalItems,
          saleItems,
          summary: {
            rentalFeeSubtotal: state.rentalFeeSubtotal,
            depositSubtotal: state.depositSubtotal,
            saleSubtotal: state.saleSubtotal,
            grandTotal: state.grandTotal,
            totalItemCount: state.totalItemCount,
          },
        };
      },
      };
    },
    {
      name: CART_STORAGE_KEY,
      storage: createJSONStorage(() => safeCartStorage),
      // Chỉ lưu trữ items vào LocalStorage; isOpen là UI state tạm thời
      partialize: (state) => ({ items: state.items, ...(state.appliedRequestKeys?.length ? { appliedRequestKeys: state.appliedRequestKeys } : {}) }),
      onRehydrateStorage: () => (state, error) => {
        if (pendingCorruptPayload !== null) {
          if (state) {
            state.cartError = CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT];
            state.hasCorruptStorage = true;
            state.hasInvalidCalculation = false;
            Object.assign(state, nullMonetaryTotals, { totalItemCount: 0 });
          }
          return;
        }
        if (error || !state) {
          console.warn('[useCartStore] Error during rehydration:', error);
          if (state) {
            state.cartError = CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT];
            state.hasCorruptStorage = true;
            state.hasInvalidCalculation = false;
            Object.assign(state, nullMonetaryTotals, { totalItemCount: 0 });
          }
          return;
        }

        try {
          const normalized = normalizeCartItems(state.items);
          const safeResult = safeItemTotals(normalized.items);
          state.items = normalized.items;
          state.hasCorruptStorage = false;
          if (safeResult.ok) {
            Object.assign(state, safeResult.subtotals);
            state.hasInvalidCalculation = false;
            state.cartError = normalized.ok ? null : normalized.errorMessage;
          } else {
            state.hasInvalidCalculation = true;
            state.cartError = !normalized.ok ? normalized.errorMessage : safeResult.errorMessage;
            const rawCount = normalized.items.reduce(
              (sum, it) => (Number.isSafeInteger(sum + Number(it?.quantity || 0)) ? sum + Number(it?.quantity || 0) : sum),
              0
            );
            Object.assign(state, nullMonetaryTotals, { totalItemCount: rawCount });
          }
        } catch (e) {
          console.warn('[useCartStore] Corrupted storage payload, preserving it for recovery:', e);
          state.cartError = CART_ERROR_MESSAGES[CART_ERROR_CODES.ERR_STORAGE_CORRUPT];
          state.hasInvalidCalculation = true;
          Object.assign(state, nullMonetaryTotals, { totalItemCount: 0 });
        }
      },
    }
  )
);
