// Quy tắc dựng SKU dùng chung cho sản phẩm và biến thể
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { appError } from '../warehouse/shared/errors.js';

// Đổi một phần chữ thành dạng SKU: bỏ dấu, viết hoa, ký tự lạ thành gạch nối
// đ / Đ không tách được bằng NFD nên phải đổi tay trước
export const skuPart = (value) => String(value || '')
  .replace(/đ/g, 'd')
  .replace(/Đ/g, 'D')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .toUpperCase()
  .replace(/[^A-Z0-9]+/g, '-')
  .replace(/^-|-$/g, '');

// SKU = mã sản phẩm + màu + size + thuộc tính, trùng thì thêm hậu tố -2, -3...
export const buildVariantSku = async (productCode, variant, excludeId = null) => {
  const attributes = variant.attributes && typeof variant.attributes === 'object'
    ? Object.entries(variant.attributes).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}-${value}`)
    : [];
  const descriptor = [variant.color, variant.size, ...attributes].map(skuPart).filter(Boolean).join('-');
  if (!descriptor) throw appError('Biến thể cần có màu sắc, kích thước hoặc thuộc tính để tạo SKU.');
  const base = `${skuPart(productCode)}-${descriptor}`.slice(0, 90).replace(/-+$/g, '');
  let candidate = base;
  let suffix = 2;
  while (await ProductVariant.exists({ sku: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) {
    candidate = `${base.slice(0, 94 - String(suffix).length)}-${suffix++}`;
  }
  return candidate;
};
