import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { sumAvailable, sumByVariantLocation } from './balanceQueryService.js';
import { getCustomerStock } from './customer-stock-query.js';
import { canQueryRentalSchedule, getRentalDateAvailability, loadRentalBookingsByPair } from './rentalDateAvailabilityService.js';
import { RENTAL_TURNAROUND_DAYS, computeRentalHoldOnHand } from './rentalScheduleRules.js';
import { formatLocalDateString, validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
import { loadCommittedRentalProtection, sellableQuantity } from '../sale&rental/rental-commitment-protection.js';

/**
 * Định dạng địa chỉ hiển thị của kho từ địa chỉ trực tiếp hoặc thông tin chi nhánh
 */
export const formatLocationAddress = (loc) => {
  if (!loc) return '';
  if (loc.address && loc.address.trim()) {
    return loc.address.trim();
  }
  const shop = loc.shopId;
  if (shop && typeof shop === 'object') {
    const shopParts = [shop.address, shop.ward, shop.city].filter(Boolean);
    if (shopParts.length > 0) return shopParts.join(', ');
    if (shop.name) return shop.name;
  }
  return loc.name || '';
};


/**
 * Trích xuất chuỗi định danh từ đối tượng địa điểm hoặc giá trị ID
 */
const idOf = (value) => String(value?._id || value || '');
/** TASK-011: nhận diện kho tổng chỉ theo `type` (bỏ đoán theo tên "kho tổng"/"kho trung tâm"). */
export const isWarehouseLocation = (loc) => String(loc?.type || '').toLowerCase() === 'warehouse';
/** Màn khách chỉ tính chi nhánh: InventoryLocation `type: 'store'`, `status: 'active'`, shop (nếu có) còn hoạt động. */
export const isActiveStoreLocation = (loc) => Boolean(loc && loc.type === 'store' && loc.status === 'active' && !loc.isDeleted &&
  (!loc.shopId || !loc.shopId._id ||
    (!loc.shopId.isDeleted && (!loc.shopId.status || String(loc.shopId.status).toLowerCase() === 'active'))));
/** Màn hiển thị khách tính cả kho tổng (`type: 'warehouse'`) lẫn chi nhánh (`type: 'store'`) đang hoạt động. */
export const isActiveCustomerInventoryLocation = (loc) => {
  if (!loc || loc.status !== 'active' || loc.isDeleted) return false;
  if (isWarehouseLocation(loc)) return true;
  return isActiveStoreLocation(loc);
};
/**
 * Tải danh sách các kho chi nhánh đang hoạt động hợp lệ để hiển thị cho khách hàng
 */
export const loadCustomerStoreLocations = async () =>
  (await InventoryLocation.find({ type: 'store', status: 'active' }).populate('shopId').lean()).filter(isActiveStoreLocation);
/**
 * Tải danh sách kho tổng và kho chi nhánh đang hoạt động hợp lệ cho màn hình khách hàng
 */
export const loadCustomerInventoryLocations = async () =>
  (await InventoryLocation.find({ type: { $in: ['store', 'warehouse'] }, status: 'active', isDeleted: { $ne: true } })
    .populate('shopId').lean()).filter(isActiveCustomerInventoryLocation);
/**
 * Kiểm tra địa điểm tiếp nhận đơn có phải là kho chi nhánh đang hoạt động hợp lệ
 */
export const validateActiveStoreLocation = async (locationId, session = null) => {
  const query = locationId ? InventoryLocation.findById(locationId) : null;
  if (query && session) query.session(session);
  const location = query ? await query.lean() : null;
  return isActiveStoreLocation(location)
    ? { valid: true, location, code: null }
    : { valid: false, location, code: 'ERR_BRANCH_UNAVAILABLE', message: 'Chi nhánh không tồn tại, ngừng hoạt động hoặc là kho tổng.' };
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-025
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-021
 * Customer snapshot: Balance ưu tiên, Item fallback chỉ khi thiếu Balance; chỉ chi nhánh `store` + `active`.
 * Trả thêm `variantAvailability: { [variantId]: { total, byLocation } }`; giữ nguyên các field cũ cho giao diện. */
export const enrichProductsWithInventory = async (products = [], variants = [], { startDate = null, dueDate = null, stores: suppliedStores = null, summary = false, compact = false } = {}) => {
  if (!products.length) return [];
  const variantIds = variants.map(v => v._id);
  const stores = suppliedStores
    ? suppliedStores.filter(isActiveCustomerInventoryLocation)
    : variantIds.length ? await loadCustomerInventoryLocations() : [];
  const storeById = new Map(stores.map(loc => [idOf(loc), loc]));
  const hasDateRange = Boolean(startDate && dueDate);
  const storeIds = stores.map(loc => loc._id);
  const balancesPromise = stores.length
    ? (hasDateRange
        ? getRentalDateAvailability({ locationIds: storeIds, variantIds, startDate, dueDate }).then(result => result.rows)
        : getCustomerStock({ locationIds: storeIds, variantIds }))
    : [];
  const bookingsPromise = !hasDateRange && stores.length && variantIds.length && canQueryRentalSchedule()
    ? loadRentalBookingsByPair({ locationIds: storeIds, variantIds }) : null;
  const [balances, bookingsData] = await Promise.all([balancesPromise, bookingsPromise]);
  const protection = !hasDateRange && variants.length
    ? await loadCommittedRentalProtection({ locationIds: storeIds, variantIds }, null)
    : new Map();
  const availabilityRows = hasDateRange ? balances : balances.map(row => ({
    ...row,
    quantityReserved: Number(row.quantityReserved || 0)
      + (protection.get(`${idOf(row.variantId)}:${idOf(row.locationId)}`) || 0),
  }));
  const availability = sumByVariantLocation(availabilityRows);
  const now = new Date();
  const variantsByProduct = new Map();
  for (const variant of variants) {
    const key = idOf(variant.productId);
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(variant);
  }
  return products.map(product => {
    const pVariants = variantsByProduct.get(idOf(product)) || [];
    const variantAvailability = {};
    const locations = new Map();
    let rentalPoolQuantity = 0;
    let totalAvailable = 0;
    for (const v of pVariants) {
      const vid = idOf(v);
      const entry = availability[vid] || { total: 0, byLocation: {} };
      if (!compact && !summary) variantAvailability[vid] = entry;
      for (const [lid, cell] of Object.entries(entry.byLocation)) {
        const loc = storeById.get(lid);
        if (!loc) continue;
        totalAvailable += cell.available;
        if (!hasDateRange) {
          if (bookingsData) {
            const pairBookings = bookingsData.byPair.get(`${vid}:${lid}`) || [];
            const saleQty = bookingsData.activeSaleByPair.get(`${vid}:${lid}`) || 0;
            const rentalHold = computeRentalHoldOnHand({
              bookings: pairBookings,
              rentingCount: cell.renting,
              maxOnHandAvailable: Math.max(0, cell.onHand - cell.unavailable),
              turnaroundDays: RENTAL_TURNAROUND_DAYS,
              now,
            });
            const nonRentalReserved = Math.max(saleQty, Math.max(0, cell.reserved - rentalHold));
            rentalPoolQuantity += Math.max(0, cell.onHand - cell.unavailable - nonRentalReserved + cell.renting);
          } else {
            rentalPoolQuantity += cell.available + cell.renting;
          }
        }
        if (summary) continue;
        if (!locations.has(lid)) locations.set(lid, {
          locationId: lid, shopId: loc.shopId?._id || loc.shopId || null, name: loc.name,
          type: loc.type, status: loc.status, address: formatLocationAddress(loc),
          city: loc.shopId?.city || loc.city || '', latitude: loc.shopId?.latitude ?? loc.latitude ?? null,
          longitude: loc.shopId?.longitude ?? loc.longitude ?? null,
          quantityOnHand: 0, quantityAvailable: 0, quantity: 0, variantQuantities: {},
        });
        const branch = locations.get(lid);
        branch.quantityOnHand += cell.onHand;
        branch.quantityAvailable += cell.available;
        branch.quantity += cell.available;
        if (!compact) branch.variantQuantities[vid] = cell.available;
      }
    }
    if (summary) return { ...product, quantityAvailable: totalAvailable,
      inStock: totalAvailable > 0 || (String(product.tag).toLowerCase() !== 'sale' && rentalPoolQuantity > 0) };
    const branches = [...locations.values()];
    if (!compact) for (const branch of branches) for (const v of pVariants) branch.variantQuantities[idOf(v)] ??= 0;
    const quantity = branches.reduce((sum, b) => sum + b.quantity, 0);
    const effectiveRentalPool = hasDateRange ? quantity : rentalPoolQuantity;
    const firstStore = branches.find(b => String(b.type || '').toLowerCase() === 'store');
    return { ...product, branches, variantAvailability, inventoryKnown: true, quantity, quantityAvailable: quantity,
      rentalPoolQuantity: effectiveRentalPool,
      quantityOnHand: branches.reduce((sum, b) => sum + b.quantityOnHand, 0), inStock: quantity > 0 || (String(product.tag).toLowerCase() !== 'sale' && effectiveRentalPool > 0),
      branchAddress: firstStore?.address || branches[0]?.address || 'Chưa có hàng tại chi nhánh', branchName: firstStore?.name || branches[0]?.name || '',
    };
  });
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-021
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-023
 * Kiểm tra snapshot Balance-first/Item fallback. Nhận `session` để đọc trong transaction tạo đơn.
 * Đây chỉ là kiểm tra sớm để báo lỗi đẹp; chốt chặn thật là lệnh giữ chỗ nguyên tử (orderStockService.reserveStock). */
const checkAvailability = async (variantId, locationId, requestedQty, session = null) => {
  const branch = await validateActiveStoreLocation(locationId, session);
  if (!variantId || !branch.valid) return { available: false, availableQty: 0, code: branch.code || 'ERR_INVALID_VARIANT', message: branch.message || 'Thiếu biến thể.' };
  const balanceRows = await getCustomerStock({ locationIds: [locationId], variantIds: [variantId] }, session);
  const protection = await loadCommittedRentalProtection({ locationIds: [locationId], variantIds: [variantId] }, session);
  const availableQty = sellableQuantity(
    sumAvailable(balanceRows), protection, variantId, locationId,
  );
  const available = Number.isInteger(requestedQty) && requestedQty > 0 && availableQty >= requestedQty;
  return { available, availableQty, code: available ? null : 'ERR_OUT_OF_STOCK',
    message: available ? 'Còn hàng khả dụng' : 'Chi nhánh chỉ còn ' + availableQty + ' sản phẩm khả dụng.' };
};
/**
 * Kiểm tra số lượng khả dụng của biến thể cho thuê tại chi nhánh theo khoảng ngày chọn
 */
export const checkRentalAvailability = async (variantId, locationId, requestedQty = 1, startDate = null, dueDate = null, session = null) => {
  if (!startDate || !dueDate) {
    return checkAvailability(variantId, locationId, requestedQty, session);
  }
  const branch = await validateActiveStoreLocation(locationId, session);
  if (!variantId || !branch.valid) {
    return { available: false, availableQty: 0, code: branch.code || 'ERR_INVALID_VARIANT', message: branch.message || 'Thiếu biến thể.' };
  }
  const normStart = startDate instanceof Date ? formatLocalDateString(startDate) : String(startDate);
  const normDue = dueDate instanceof Date ? formatLocalDateString(dueDate) : String(dueDate);
  const range = validateCalendarRentalRange(normStart, normDue);
  if (!range.valid) {
    return { available: false, availableQty: 0, code: range.code, message: range.message };
  }
  const { rows } = await getRentalDateAvailability({
    locationIds: [locationId],
    variantIds: [variantId],
    startDate: normStart,
    dueDate: normDue,
  }, session);
  const availableQty = sumAvailable(rows);
  const available = Number.isInteger(requestedQty) && requestedQty > 0 && availableQty >= requestedQty;
  return {
    available,
    availableQty,
    code: available ? null : 'ERR_OUT_OF_STOCK',
    message: available
      ? 'Còn hàng khả dụng cho kỳ thuê đã chọn'
      : `Chi nhánh chỉ còn ${availableQty} sản phẩm khả dụng trong khoảng ngày đã chọn.`,
  };
};
/**
 * Kiểm tra số lượng tồn khả dụng để bán của biến thể tại một chi nhánh cụ thể
 */
export const checkSalesAvailability = (variantId, locationId, requestedQty = 1, session = null) => checkAvailability(variantId, locationId, requestedQty, session);
