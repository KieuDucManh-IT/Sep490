import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { sumAvailable } from '../warehouse/balanceQueryService.js';
import { getCustomerStock } from '../warehouse/customer-stock-query.js';
import { isActiveStoreLocation, formatLocationAddress } from '../warehouse/productInventoryHelper.js';
import { resolveProductPricing, isActiveProduct, isActiveVariant } from '../masterdata/productPricing.js';
import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
import { loadCommittedRentalProtection, sellableQuantity } from '../sale&rental/rental-commitment-protection.js';
/**
 * Trích xuất chuỗi ID chuẩn hóa từ đối tượng chứa _id hoặc giá trị định danh
 */
const idOf = (v) => String(v?._id || v || '');
/**
 * Kiểm tra giá trị có phải số nguyên an toàn không âm hay không
 */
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
  const ids = [...new Set(saleItems.map(item => String(item.variantId)))];
  // Shared customer snapshot, scoped to active stores; Balance existence wins even at zero.
  const balances = saleItems.length ? await getCustomerStock({ locationIds: activeLocations.map(loc => loc._id), variantIds: ids }) : [];
  const protection = saleItems.length
    ? await loadCommittedRentalProtection({ locationIds: activeLocations.map(loc => loc._id), variantIds: ids })
    : new Map();
  /**
   * Tính tồn kho có thể bán của biến thể tại chi nhánh sau khi trừ phần giữ chỗ đơn thuê
   */
  const stock = (vid, lid) => sellableQuantity(
    sumAvailable(balances.filter(row => idOf(row.variantId) === vid && idOf(row.locationId) === lid)),
    protection, vid, lid,
  );

  const saleTotals = new Map();
  for (const row of saleItems) saleTotals.set(String(row.variantId), (saleTotals.get(String(row.variantId)) || 0) + row.quantity);
  // Quote the chosen branch without reserving stock or assigning another store.
  const waitLevels = new Map();
  for (const [variantId, quantity] of saleTotals) {
    const network = activeLocations.reduce((sum, loc) => sum + stock(variantId, idOf(loc)), 0);
    const needsTransfer = location?.active && stock(variantId, String(locationId)) < quantity;
    waitLevels.set(variantId, network < quantity ? 'replenishment' : needsTransfer ? 'consolidation' : 'none');
  }

  const summary = { rentalFeeSubtotal: 0, depositSubtotal: 0, saleSubtotal: 0, grandTotal: 0 };
  let summaryOverflow = false;
  const resultItems = input.map(it => {
    const variant = variants.find(v => idOf(v) === String(it.variantId));
    const product = variant?.productId;
    const errors = []; const warnings = [];
    /**
     * Thêm một mã lỗi và thông điệp chi tiết vào danh sách lỗi của dòng sản phẩm trong giỏ
     */
    const addItemError = (code, message) => errors.push({ code, message });
    const isRental = it.orderType === 'rental';
    const total = isRental ? it.quantity : (saleTotals.get(String(it.variantId)) || it.quantity);
    if (!variant || !product?._id) addItemError('ERR_ITEM_NOT_FOUND', 'Sản phẩm không còn tồn tại.');
    else if (!isActiveVariant(variant) || !isActiveProduct(product)) addItemError('ERR_ITEM_INACTIVE', 'Sản phẩm đã ngừng kinh doanh.');
    else if (product.isSetPrice !== true) addItemError('ERR_ITEM_NOT_PRICED', `Sản phẩm [${product.name || variant.sku}] chưa được mở bán.`);
    if (product && (isRental ? String(product.tag).toLowerCase() === 'sale' : String(product.tag).toLowerCase() === 'rental')) addItemError('ERR_ITEM_TYPE_MISMATCH', 'Sản phẩm không hỗ trợ hình thức giao dịch này.');
    if (location && !location.active) addItemError('ERR_BRANCH_UNAVAILABLE', 'Chi nhánh không khả dụng.');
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
    return { cartItemId: it.cartItemId, orderType: it.orderType, productId: product?._id ? idOf(product) : null,
      variantId: String(it.variantId), sku: variant?.sku || null, name: product?.name || null, size: variant?.size || null, color: variant?.color || null,
      requestedQuantity: it.quantity, aggregatedRequestedQuantity: total, availableQty: null, valid: !errors.length, priceChanged,
      ...(!isRental && location?.active && !errors.length ? { waitLevel: waitLevels.get(String(it.variantId)) } : {}),
      errors, warnings, authoritative, alternativeBranches: [], alternativeVariants: [] };
  });
  if (summaryOverflow) {
    summary.rentalFeeSubtotal = null;
    summary.depositSubtotal = null;
    summary.saleSubtotal = null;
    summary.grandTotal = null;
  }
  /**
   * Làm phẳng danh sách lỗi hoặc cảnh báo từ các dòng giỏ hàng kèm thông tin định danh dòng
   */
  const flatten = (key) => resultItems.flatMap(it => it[key].map(e => ({ ...e, cartItemId: it.cartItemId, variantId: it.variantId, orderType: it.orderType })));
  return { valid: !summaryOverflow && resultItems.every(it => it.valid), hasPriceChanges: resultItems.some(it => it.priceChanged), checkedAt: new Date().toISOString(), location, items: resultItems, summary, errors: flatten('errors'), warnings: flatten('warnings') };
};
