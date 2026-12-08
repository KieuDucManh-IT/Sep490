import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { sumAvailable } from '../warehouse/balanceQueryService.js';
import { getCustomerStock } from '../warehouse/customer-stock-query.js';
import { canQueryRentalSchedule, loadDateAvailabilityContext } from '../warehouse/rentalDateAvailabilityService.js';
import {
  RENTAL_TURNAROUND_DAYS,
  computePeriodAvailability,
  overlappingReservedQty,
} from '../warehouse/rentalScheduleRules.js';
import { isActiveStoreLocation, formatLocationAddress } from '../warehouse/productInventoryHelper.js';
import { resolveProductPricing, isActiveProduct, isActiveVariant } from '../masterdata/productPricing.js';
import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
const idOf = (v) => String(v?._id || v || '');
const pairKey = (vid, lid) => `${vid}:${lid}`;

/** Read-only quote; no reservations or business data writes.
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-019
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-021
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-028
 */
export const validateCartState = async ({ locationId = null, rentalItems = [], saleItems = [] }) => {
  const input = [...rentalItems.map(it => ({ ...it, orderType: 'rental' })), ...saleItems.map(it => ({ ...it, orderType: 'sale' }))];
  const [locations, variants] = await Promise.all([
    InventoryLocation.find({ status: 'active' }).populate('shopId').lean(),
    ProductVariant.find({ _id: { $in: input.map(it => it.variantId) } }).populate('productId').lean(),
  ]);
  const activeLocations = locations.filter(isActiveStoreLocation);
  const selected = locations.find(loc => idOf(loc) === String(locationId));
  const location = locationId ? { locationId: String(locationId), name: selected?.name || '', address: formatLocationAddress(selected), type: selected?.type || '', active: isActiveStoreLocation(selected) } : null;
  const siblings = await ProductVariant.find({ productId: { $in: variants.map(v => v.productId?._id).filter(Boolean) }, status: 'active', isDeleted: { $ne: true } }).lean();
  const ids = [...new Set([...variants, ...siblings].map(v => idOf(v)))];
  // Shared customer snapshot, scoped to active stores; Balance existence wins even at zero.
  const balances = await getCustomerStock({ locationIds: activeLocations.map(loc => loc._id), variantIds: ids });
  const stock = (vid, lid) => sumAvailable(balances.filter(row => idOf(row.variantId) === vid && idOf(row.locationId) === lid));

  const useDateSchedule = rentalItems.length > 0 && canQueryRentalSchedule();
  const dateContext = useDateSchedule
    ? await loadDateAvailabilityContext({ locationIds: activeLocations.map(loc => loc._id), variantIds: ids })
    : null;

  const saleTotals = new Map();
  for (const row of saleItems) saleTotals.set(String(row.variantId), (saleTotals.get(String(row.variantId)) || 0) + row.quantity);
  const allTotals = new Map();
  for (const row of input) allTotals.set(String(row.variantId), (allTotals.get(String(row.variantId)) || 0) + row.quantity);

  // For date-aware rental items, compute concurrent cart demand within each item's [startDate, dueDate + turnaround] window.
  const rentalCartDemandFor = (item) => {
    if (!useDateSchedule || !dateContext?.ready) return allTotals.get(String(item.variantId)) || item.quantity;
    const sameVariantRentals = rentalItems
      .filter((r) => String(r.variantId) === String(item.variantId))
      .map((r) => ({ quantity: r.quantity, startDate: r.startDate, dueDate: r.dueDate, turnaroundDays: RENTAL_TURNAROUND_DAYS }));
    const overlapPeak = overlappingReservedQty(sameVariantRentals, { startDate: item.startDate, dueDate: item.dueDate });
    return overlapPeak + (saleTotals.get(String(item.variantId)) || 0);
  };

  const stockForItem = (item, vid, lid) => {
    if (item.orderType === 'rental' && useDateSchedule && dateContext?.ready) {
      const key = pairKey(vid, lid);
      if (!dateContext.poolByPair.has(key)) return 0;
      const pool = dateContext.poolByPair.get(key) || 0;
      const bookings = dateContext.bookingsByPair.get(key) || [];
      return computePeriodAvailability({ pool, bookings, startDate: item.startDate, dueDate: item.dueDate });
    }
    return stock(vid, lid);
  };

  const summary = { rentalFeeSubtotal: 0, depositSubtotal: 0, saleSubtotal: 0, grandTotal: 0 };
  const resultItems = input.map(it => {
    const variant = variants.find(v => idOf(v) === String(it.variantId));
    const product = variant?.productId;
    const errors = []; const warnings = [];
    const addItemError = (code, message) => errors.push({ code, message });
    const total = it.orderType === 'rental' ? rentalCartDemandFor(it) : (allTotals.get(String(it.variantId)) || it.quantity);
    const availableQty = locationId ? (location?.active ? stockForItem(it, String(it.variantId), String(locationId)) : 0)
      : activeLocations.reduce((sum, loc) => sum + stockForItem(it, String(it.variantId), idOf(loc)), 0);
    if (!variant || !product?._id) addItemError('ERR_ITEM_NOT_FOUND', 'Sản phẩm không còn tồn tại.');
    else if (!isActiveVariant(variant) || !isActiveProduct(product)) addItemError('ERR_ITEM_INACTIVE', 'Sản phẩm đã ngừng kinh doanh.');
    else if (product.isSetPrice !== true) addItemError('ERR_ITEM_NOT_PRICED', `Sản phẩm [${product.name || variant.sku}] chưa được mở bán.`);
    if (product && (it.orderType === 'sale' ? String(product.tag).toLowerCase() === 'rental' : String(product.tag).toLowerCase() === 'sale')) addItemError('ERR_ITEM_TYPE_MISMATCH', 'Sản phẩm không hỗ trợ hình thức giao dịch này.');
    if (location && !location.active) addItemError('ERR_BRANCH_UNAVAILABLE', 'Chi nhánh không khả dụng.');
    if (availableQty < total) addItemError('ERR_INSUFFICIENT_STOCK', `Chỉ còn ${availableQty} sản phẩm, giỏ đang yêu cầu ${total}.`);
    const prices = resolveProductPricing(product, variant);
    let authoritative = null;
    let priceChanged = false;
    if (variant && product?._id) {
      if (it.orderType === 'sale') {
        if (!Number.isFinite(prices.salePrice) || prices.salePrice <= 0) addItemError('ERR_INVALID_PRICE', 'Giá bán chưa hợp lệ.');
        else {
          authoritative = { salePrice: prices.salePrice, lineTotal: prices.salePrice * it.quantity, lineDeposit: 0 };
          priceChanged = it.clientSalePrice !== undefined && it.clientSalePrice !== prices.salePrice;
          summary.saleSubtotal += authoritative.lineTotal;
        }
      } else {
        const range = validateCalendarRentalRange(it.startDate, it.dueDate);
        if (!range.valid) addItemError(range.code, range.message);
        if (!Number.isFinite(prices.rentalPricePerDay) || prices.rentalPricePerDay <= 0 || !Number.isFinite(prices.deposit) || prices.deposit < 0) addItemError('ERR_INVALID_PRICE', 'Giá thuê hoặc tiền cọc chưa hợp lệ.');
        else if (range.valid) {
          authoritative = { rentalPricePerDay: prices.rentalPricePerDay, depositPerUnit: prices.deposit, rentalDays: range.rentalDays,
            lineTotal: prices.rentalPricePerDay * range.rentalDays * it.quantity, lineDeposit: prices.deposit * it.quantity };
          priceChanged = (it.clientRentalPricePerDay !== undefined && it.clientRentalPricePerDay !== prices.rentalPricePerDay) ||
            (it.clientDepositPerUnit !== undefined && it.clientDepositPerUnit !== prices.deposit);
          summary.rentalFeeSubtotal += authoritative.lineTotal; summary.depositSubtotal += authoritative.lineDeposit;
        }
      }
    }
    if (priceChanged) warnings.push({ code: 'ERR_INVALID_PRICE', message: 'Giá đã thay đổi. Vui lòng xác nhận tổng tiền mới.' });
    const alternativeBranches = activeLocations.filter(loc => idOf(loc) !== String(locationId) && stockForItem(it, String(it.variantId), idOf(loc)) >= total)
      .map(loc => ({ locationId: idOf(loc), name: loc.name, address: formatLocationAddress(loc), availableQty: stockForItem(it, String(it.variantId), idOf(loc)) }));
    const alternativeVariants = errors.length ? siblings.filter(v => idOf(v) !== String(it.variantId) && idOf(v.productId) === idOf(product) && isActiveVariant(v))
      .flatMap(v => activeLocations.filter(loc => (!locationId || idOf(loc) === String(locationId)) && stockForItem(it, idOf(v), idOf(loc)) >= total)
        .map(loc => ({ variantId: idOf(v), sku: v.sku, size: v.size, color: v.color, availableQty: stockForItem(it, idOf(v), idOf(loc)), locationId: idOf(loc), locationName: loc.name }))) : [];
    return { cartItemId: it.cartItemId, orderType: it.orderType, productId: product?._id ? idOf(product) : null,
      variantId: String(it.variantId), sku: variant?.sku || null, name: product?.name || null, size: variant?.size || null, color: variant?.color || null,
      requestedQuantity: it.quantity, aggregatedRequestedQuantity: total, availableQty, valid: !errors.length, priceChanged,
      errors, warnings, authoritative, alternativeBranches, alternativeVariants };
  });
  summary.grandTotal = summary.rentalFeeSubtotal + summary.depositSubtotal + summary.saleSubtotal;
  const flatten = (key) => resultItems.flatMap(it => it[key].map(e => ({ ...e, cartItemId: it.cartItemId, variantId: it.variantId, orderType: it.orderType })));
  return { valid: resultItems.every(it => it.valid), hasPriceChanges: resultItems.some(it => it.priceChanged), checkedAt: new Date().toISOString(), location, items: resultItems, summary, errors: flatten('errors'), warnings: flatten('warnings') };
};
