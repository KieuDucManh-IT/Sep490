import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { sumAvailable } from '../warehouse/balanceQueryService.js';
import { getCustomerStock } from '../warehouse/customer-stock-query.js';
import { isActiveStoreLocation, formatLocationAddress } from '../warehouse/productInventoryHelper.js';
import { resolveProductPricing, isActiveProduct, isActiveVariant } from '../masterdata/productPricing.js';
import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
const idOf = (v) => String(v?._id || v || '');
const isSafeNonNegativeInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Read-only quote; no reservations or business data writes.
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-019
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-020
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-021
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-023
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
  const siblings = saleItems.length ? await ProductVariant.find({ productId: { $in: variants.filter(v => saleItems.some(item => String(item.variantId) === idOf(v))).map(v => v.productId?._id).filter(Boolean) }, status: 'active', isDeleted: { $ne: true } }).lean() : [];
  const ids = [...new Set([...variants, ...siblings].map(v => idOf(v)))];
  // Shared customer snapshot, scoped to active stores; Balance existence wins even at zero.
  const balances = saleItems.length ? await getCustomerStock({ locationIds: activeLocations.map(loc => loc._id), variantIds: ids }) : [];
  const stock = (vid, lid) => sumAvailable(balances.filter(row => idOf(row.variantId) === vid && idOf(row.locationId) === lid));

  const saleTotals = new Map();
  for (const row of saleItems) saleTotals.set(String(row.variantId), (saleTotals.get(String(row.variantId)) || 0) + row.quantity);
  const stockForItem = (_item, vid, lid) => stock(vid, lid);

  const summary = { rentalFeeSubtotal: 0, depositSubtotal: 0, saleSubtotal: 0, grandTotal: 0 };
  let summaryOverflow = false;
  const resultItems = input.map(it => {
    const variant = variants.find(v => idOf(v) === String(it.variantId));
    const product = variant?.productId;
    const errors = []; const warnings = [];
    const addItemError = (code, message) => errors.push({ code, message });
    const isRental = it.orderType === 'rental';
    const total = isRental ? it.quantity : (saleTotals.get(String(it.variantId)) || it.quantity);
    const availableQty = isRental ? null : locationId ? (location?.active ? stockForItem(it, String(it.variantId), String(locationId)) : 0)
      : activeLocations.reduce((sum, loc) => sum + stockForItem(it, String(it.variantId), idOf(loc)), 0);
    if (!variant || !product?._id) addItemError('ERR_ITEM_NOT_FOUND', 'Sản phẩm không còn tồn tại.');
    else if (!isActiveVariant(variant) || !isActiveProduct(product)) addItemError('ERR_ITEM_INACTIVE', 'Sản phẩm đã ngừng kinh doanh.');
    else if (product.isSetPrice !== true) addItemError('ERR_ITEM_NOT_PRICED', `Sản phẩm [${product.name || variant.sku}] chưa được mở bán.`);
    if (product && (isRental ? String(product.tag).toLowerCase() === 'sale' : String(product.tag).toLowerCase() === 'rental')) addItemError('ERR_ITEM_TYPE_MISMATCH', 'Sản phẩm không hỗ trợ hình thức giao dịch này.');
    if (location && !location.active) addItemError('ERR_BRANCH_UNAVAILABLE', 'Chi nhánh không khả dụng.');
    if (!isRental && availableQty < total) addItemError('ERR_INSUFFICIENT_STOCK', `Chỉ còn ${availableQty} sản phẩm, giỏ đang yêu cầu ${total}.`);
    const prices = resolveProductPricing(product, variant);
    let authoritative = null;
    let priceChanged = false;
    if (variant && product?._id) {
      if (!isRental) {
        if (!isSafeNonNegativeInt(prices.salePrice) || prices.salePrice <= 0) addItemError('ERR_INVALID_PRICE', 'Giá bán chưa hợp lệ.');
        else {
          const lineTotal = prices.salePrice * it.quantity;
          if (!isSafeNonNegativeInt(lineTotal)) addItemError('ERR_INVALID_PRICE', 'Tổng tiền sản phẩm vượt giới hạn an toàn.');
          else {
            authoritative = { salePrice: prices.salePrice, lineTotal, lineDeposit: 0 };
            priceChanged = it.clientSalePrice !== undefined && it.clientSalePrice !== prices.salePrice;
            const nextSale = summary.saleSubtotal + lineTotal;
            const nextGrand = summary.rentalFeeSubtotal + summary.depositSubtotal + nextSale;
            if (!isSafeNonNegativeInt(nextSale) || !isSafeNonNegativeInt(nextGrand)) {
              summaryOverflow = true;
              addItemError('ERR_INVALID_PRICE', 'Tổng tiền giỏ hàng vượt giới hạn an toàn.');
            } else {
              summary.saleSubtotal = nextSale;
              summary.grandTotal = nextGrand;
            }
          }
        }
      } else {
        const range = validateCalendarRentalRange(it.startDate, it.dueDate);
        if (!range.valid) addItemError(range.code, range.message);
        if (!isSafeNonNegativeInt(prices.rentalPricePerDay) || prices.rentalPricePerDay <= 0 || !isSafeNonNegativeInt(prices.deposit) || prices.deposit < 0) addItemError('ERR_INVALID_PRICE', 'Giá thuê hoặc tiền cọc chưa hợp lệ.');
        else if (range.valid) {
          const periodFee = prices.rentalPricePerDay * range.rentalDays;
          const lineTotal = periodFee * it.quantity;
          const lineDeposit = prices.deposit * it.quantity;
          if (![periodFee, lineTotal, lineDeposit, lineTotal + lineDeposit].every(isSafeNonNegativeInt)) {
            addItemError('ERR_INVALID_PRICE', 'Tổng tiền thuê vượt giới hạn an toàn.');
          } else {
            authoritative = { rentalPricePerDay: prices.rentalPricePerDay, depositPerUnit: prices.deposit, rentalDays: range.rentalDays, lineTotal, lineDeposit };
            priceChanged = (it.clientRentalPricePerDay !== undefined && it.clientRentalPricePerDay !== prices.rentalPricePerDay) ||
              (it.clientDepositPerUnit !== undefined && it.clientDepositPerUnit !== prices.deposit);
            const nextRental = summary.rentalFeeSubtotal + lineTotal;
            const nextDeposit = summary.depositSubtotal + lineDeposit;
            const nextGrand = nextRental + nextDeposit + summary.saleSubtotal;
            if (![nextRental, nextDeposit, nextRental + nextDeposit, nextGrand].every(isSafeNonNegativeInt)) {
              summaryOverflow = true;
              addItemError('ERR_INVALID_PRICE', 'Tổng tiền giỏ hàng vượt giới hạn an toàn.');
            } else {
              summary.rentalFeeSubtotal = nextRental;
              summary.depositSubtotal = nextDeposit;
              summary.grandTotal = nextGrand;
            }
          }
        }
      }
    }
    if (priceChanged) warnings.push({ code: 'ERR_INVALID_PRICE', message: 'Giá đã thay đổi. Vui lòng xác nhận tổng tiền mới.' });
    const alternativeBranches = !isRental
      ? activeLocations.filter(loc => idOf(loc) !== String(locationId) && stockForItem(it, String(it.variantId), idOf(loc)) >= total)
        .map(loc => ({ locationId: idOf(loc), name: loc.name, address: formatLocationAddress(loc), availableQty: stockForItem(it, String(it.variantId), idOf(loc)) }))
      : [];
    const alternativeVariants = (!isRental && errors.length)
      ? siblings.filter(v => idOf(v) !== String(it.variantId) && idOf(v.productId) === idOf(product) && isActiveVariant(v))
        .flatMap(v => activeLocations.filter(loc => (!locationId || idOf(loc) === String(locationId)) && stockForItem(it, idOf(v), idOf(loc)) >= total)
          .map(loc => ({ variantId: idOf(v), sku: v.sku, size: v.size, color: v.color, availableQty: stockForItem(it, idOf(v), idOf(loc)), locationId: idOf(loc), locationName: loc.name })))
      : [];
    return { cartItemId: it.cartItemId, orderType: it.orderType, productId: product?._id ? idOf(product) : null,
      variantId: String(it.variantId), sku: variant?.sku || null, name: product?.name || null, size: variant?.size || null, color: variant?.color || null,
      requestedQuantity: it.quantity, aggregatedRequestedQuantity: total, availableQty, valid: !errors.length, priceChanged,
      errors, warnings, authoritative, alternativeBranches, alternativeVariants };
  });
  if (summaryOverflow) {
    summary.rentalFeeSubtotal = null;
    summary.depositSubtotal = null;
    summary.saleSubtotal = null;
    summary.grandTotal = null;
  }
  const flatten = (key) => resultItems.flatMap(it => it[key].map(e => ({ ...e, cartItemId: it.cartItemId, variantId: it.variantId, orderType: it.orderType })));
  return { valid: !summaryOverflow && resultItems.every(it => it.valid), hasPriceChanges: resultItems.some(it => it.priceChanged), checkedAt: new Date().toISOString(), location, items: resultItems, summary, errors: flatten('errors'), warnings: flatten('warnings') };
};
