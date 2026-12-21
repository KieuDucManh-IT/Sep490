import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
import { isActiveProduct, isActiveVariant } from '../masterdata/productPricing.js';

const invalid = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const assertSafeMoney = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw invalid('ERR_INVALID_PRICE', `${label} vượt giới hạn số nguyên an toàn`);
  }
  return value;
};

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-003 */
export function assertSafeQuantity(quantity) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw invalid('ERR_INVALID_QUANTITY', 'Số lượng phải là số nguyên an toàn dương');
  }
  return quantity;
}

function authoritativeValue(variantValue, productValue, fallback = 0) {
  // Ưu tiên giá biến thể. Cọc bằng 0 là cấu hình hợp lệ, chỉ dùng giá sản phẩm khi biến thể chưa khai báo.
  const configured = variantValue !== undefined && variantValue !== null
    ? variantValue
    : productValue !== undefined && productValue !== null
      ? productValue
      : fallback;
  return Number(configured);
}

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-001 */
export function resolveRentalRequestPricing(product = {}, variant = {}) {
  if (!variant || !isActiveVariant(variant)) {
    throw invalid('ERR_ITEM_INACTIVE', 'Biến thể không tồn tại hoặc đã ngừng cung cấp', 422);
  }
  const resolvedProduct = variant.productId && typeof variant.productId === 'object'
    ? variant.productId
    : product;
  if (!resolvedProduct || !isActiveProduct(resolvedProduct) || resolvedProduct.isSetPrice !== true) {
    throw invalid('ERR_ITEM_INACTIVE', 'Sản phẩm không tồn tại, chưa được định giá hoặc đã ngừng cung cấp', 422);
  }
  if (String(resolvedProduct.tag || '').toLowerCase() === 'sale') {
    throw invalid('ERR_ITEM_TYPE_MISMATCH', 'Sản phẩm không hỗ trợ cho thuê');
  }

  const rentalPricePerDay = authoritativeValue(
    variant.attributes?.rentalPricePerDay,
    resolvedProduct.rentalPricePerDay,
  );
  const depositPerUnit = authoritativeValue(
    variant.attributes?.deposit,
    resolvedProduct.deposit,
    0,
  );
  if (!Number.isSafeInteger(rentalPricePerDay) || rentalPricePerDay <= 0) {
    throw invalid('ERR_INVALID_PRICE', 'Giá thuê mỗi ngày phải là số nguyên an toàn lớn hơn 0');
  }
  if (!Number.isSafeInteger(depositPerUnit) || depositPerUnit < 0) {
    throw invalid('ERR_INVALID_PRICE', 'Tiền cọc phải là số nguyên an toàn không âm');
  }
  return { rentalPricePerDay, depositPerUnit };
}

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-001 */
export function calculateRentalRequestPricing({ product, variant, quantity, startDate, dueDate }) {
  assertSafeQuantity(quantity);
  const range = validateCalendarRentalRange(startDate, dueDate);
  if (!range.valid) throw invalid('ERR_INVALID_DATES', range.message);
  const { rentalDays } = range;

  const pricing = resolveRentalRequestPricing(product, variant);
  // Tiền thuê phụ thuộc kỳ thuê, còn cọc tính một lần cho mỗi bộ. Kiểm tra từng phép nhân trước khi cộng.
  const dailyRentalAmount = assertSafeMoney(pricing.rentalPricePerDay * rentalDays, 'Phí thuê ngày');
  const lineRentalFee = assertSafeMoney(dailyRentalAmount * quantity, 'Phí thuê dòng');
  const lineDeposit = assertSafeMoney(pricing.depositPerUnit * quantity, 'Cọc dòng');
  const expectedTotalAmount = assertSafeMoney(lineRentalFee + lineDeposit, 'Tổng dự tính');
  return {
    rentalDays,
    rentalPricePerDay: pricing.rentalPricePerDay,
    depositPerUnit: pricing.depositPerUnit,
    lineRentalFee,
    lineDeposit,
    rentalFee: lineRentalFee,
    depositAmount: lineDeposit,
    expectedTotalAmount,
  };
}

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-001 */
export function calculateRentalRequestTotals(items, productByVariantId) {
  if (!Array.isArray(items) || items.length === 0) {
    throw invalid('ERR_VALIDATION_FAILED', 'Cần ít nhất một dòng yêu cầu thuê');
  }
  let rentalFee = 0;
  let depositAmount = 0;
  const lines = items.map((item) => {
    const variantId = String(item.variantId);
    const record = productByVariantId instanceof Map
      ? productByVariantId.get(variantId)
      : productByVariantId?.[variantId];
    if (!record) throw invalid('ERR_ITEM_NOT_FOUND', 'Không tìm thấy sản phẩm hoặc biến thể', 404);
    const line = calculateRentalRequestPricing({
      product: record.product || record.variant?.productId || {},
      variant: record.variant || record,
      quantity: item.quantity,
      startDate: item.startDate,
      dueDate: item.dueDate,
    });
    rentalFee = assertSafeMoney(rentalFee + line.rentalFee, 'Tổng phí thuê');
    depositAmount = assertSafeMoney(depositAmount + line.depositAmount, 'Tổng tiền cọc');
    return { ...line, variantId, quantity: item.quantity };
  });
  return {
    lines,
    rentalFee,
    depositAmount,
    expectedTotalAmount: assertSafeMoney(rentalFee + depositAmount, 'Tổng dự tính'),
  };
}

export const priceRentalRequest = calculateRentalRequestPricing;

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-001 */
export function validateRentalRequestPriceConfirmation(expectedTotalAmount, calculatedTotalAmount) {
  if (!Number.isSafeInteger(expectedTotalAmount) || expectedTotalAmount < 0) {
    throw invalid('ERR_VALIDATION_FAILED', 'Tổng đã xác nhận phải là số nguyên an toàn không âm');
  }
  if (!Number.isSafeInteger(calculatedTotalAmount) || calculatedTotalAmount < 0) {
    throw invalid('ERR_INVALID_PRICE', 'Tổng dự tính không hợp lệ');
  }
  if (expectedTotalAmount !== calculatedTotalAmount) {
    throw invalid('ERR_PRICE_CHANGED', 'Giá đã thay đổi; cần báo giá mới và khách xác nhận lại', 409);
  }
  return true;
}
