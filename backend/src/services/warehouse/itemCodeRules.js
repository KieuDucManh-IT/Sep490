// Quy tắc đặt mã món, gồm SKU và số thứ tự

export const ITEM_CODE_DIGITS = 4;

/**
 * Thoát các ký tự đặc biệt của biểu thức chính quy trong chuỗi đầu vào
 */
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Mẫu mã món của một SKU
export const itemCodePattern = (sku) => new RegExp(`^${escapeRegex(sku)}-(\\d+)$`);

// Ghép SKU với số thứ tự
export const formatItemCode = (sku, number) => `${sku}-${String(number).padStart(ITEM_CODE_DIGITS, '0')}`;

// Số lớn nhất đang dùng của SKU
export const maxItemCodeNumber = (sku, codes = []) => {
  const pattern = itemCodePattern(sku);
  let max = 0;
  for (const code of codes) {
    const match = pattern.exec(String(code || ''));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
};

// Sinh tiếp các mã sau số lớn nhất
export const nextItemCodesFrom = (sku, count, existingCodes = []) => {
  const start = maxItemCodeNumber(sku, existingCodes);
  return Array.from({ length: Math.max(0, count) }, (_, index) => formatItemCode(sku, start + index + 1));
};
