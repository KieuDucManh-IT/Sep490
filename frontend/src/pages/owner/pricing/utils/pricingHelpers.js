/**
 * [UC-14] Bộ hàm tiện ích tính toán tỷ lệ %, định dạng tiền tệ/ngày và tổng hợp KPI cho màn hình Cấu hình Bảng Giá & Tiền Cọc.
 */

/**
 * [UC-14] Tính số tiền (giá thuê/ngày hoặc tiền cọc) theo tỷ lệ % trên Giá mặt hàng / Giá bán:
 * Công thức: Math.round((Giá mặt hàng * %) / 100); trả về 0 nếu giá hoặc % <= 0.
 * - Được gọi từ: usePricingData (handleOpenEdit, handleSalePriceChange, handleRentalPercentChange, handleDepositPercentChange).
 */
export const calculateAmountByPercent = (itemPrice, percent) => {
  const price = Number(itemPrice) || 0;
  const pct = Number(percent) || 0;
  if (price <= 0 || pct <= 0) return 0;
  return Math.round((price * pct) / 100);
};

// Tên gọi riêng cho công thức tính tiền cọc và giá thuê theo % giúp dễ đọc theo ngữ cảnh nghiệp vụ.
export const calculateDeposit = calculateAmountByPercent;
export const calculateRentalPrice = calculateAmountByPercent;

/**
 * [UC-14] Định dạng số tiền sang chuẩn tiền tệ VND (ví dụ: "1.500.000 VND"; trả "0 VND" nếu rỗng/không hợp lệ).
 */
export const fmtCurrency = (num) => {
  if (num === null || num === undefined || isNaN(Number(num))) return '0 VND';
  const val = Number(num);
  return val ? `${val.toLocaleString('vi-VN')} VND` : '0 VND';
};

/**
 * [UC-14] Định dạng ngày cập nhật bảng giá theo chuẩn Việt Nam (DD/MM/YYYY; trả "Mặc định" nếu không có ngày).
 */
export const formatDate = (dateStr) => {
  if (!dateStr) return 'Mặc định';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return 'Mặc định';
    return d.toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return 'Mặc định';
  }
};

/**
 * TASK-008: giá bắt buộc theo hình thức sản phẩm (khớp backend productPricing.missingRequiredPrices).
 * @param {string} tag - 'rental' | 'sale' | 'both'
 * @returns {string}
 */
export const requiredPriceText = (tag) => {
  const value = String(tag || '').toLowerCase();
  if (value === 'rental') return 'Sản phẩm cho thuê: bắt buộc giá thuê mỗi ngày > 0, tiền cọc ≥ 0.';
  if (value === 'sale') return 'Sản phẩm bán: bắt buộc giá bán > 0.';
  if (value === 'both') return 'Sản phẩm vừa thuê vừa bán: bắt buộc giá thuê mỗi ngày > 0 và giá bán > 0.';
  return 'Sản phẩm chưa có hình thức: cần ít nhất giá thuê mỗi ngày hoặc giá bán > 0.';
};

/**
 * [UC-14] Kiểm tra sản phẩm đã có cả giá thuê mỗi ngày và tiền cọc (> 0) hay chưa.
 */
export const isRentalConfigured = (item) => {
  if (!item) return false;
  const rent = Number(item.rentalPricePerDay || 0);
  const deposit = Number(item.deposit || 0);
  return rent > 0 && deposit > 0;
};

export const PRODUCT_NAME_MAX_LENGTH = 40;
export const PRODUCT_CODE_MAX_LENGTH = 22;

/**
 * [UC-14] Cắt gọn chuỗi tên/mã trang phục dài kèm dấu '...' để hiển thị vừa khung cột trong PricingTable.
 */
export const truncateText = (text, maxLength = PRODUCT_NAME_MAX_LENGTH) => {
  if (!text) return '';
  const str = String(text).trim();
  if (str.length <= maxLength) return str;
  return `${str.slice(0, Math.max(1, maxLength)).trimEnd()}...`;
};

/**
 * [UC-14] Ánh xạ trường tag ('rental' | 'sale' | 'both') sang nhãn hiển thị và lớp CSS màu sắc tương ứng trong bảng/modal.
 */
export const getProductTagMeta = (tag) => {
  const normalized = String(tag || '').trim().toLowerCase();
  if (normalized === 'rental') {
    return { key: 'rental', label: 'Đồ thuê', toneClass: 'type-rental' };
  }
  if (normalized === 'sale') {
    return { key: 'sale', label: 'Đồ mua', toneClass: 'type-sale' };
  }
  if (normalized === 'both') {
    return { key: 'both', label: 'Thuê & Mua', toneClass: 'type-both' };
  }
  return { key: 'unknown', label: 'Chưa phân loại', toneClass: 'type-unknown' };
};

/**
 * [UC-14] Kiểm tra sản phẩm có khớp bộ lọc loại hình ('ALL' | 'rental' | 'sale' | 'both' | 'unknown').
 * Phân tách rõ nhóm 'unknown' để tổng số đếm từng loại hình cộng lại khớp tổng số trang phục.
 */
export const matchesProductTagFilter = (itemTag, filterValue = 'ALL') => {
  const filter = String(filterValue || 'ALL').trim().toLowerCase();
  if (!filter || filter === 'all') return true;
  const normalized = String(itemTag || '').trim().toLowerCase();
  if (filter === 'unknown') return !['rental', 'sale', 'both'].includes(normalized);
  return normalized === filter;
};

/**
 * [UC-14] Tính bộ chỉ số KPI trên OwnerPricingPage:
 * Tổng số trang phục, số mẫu có giá thuê/cọc và mức trung bình (chỉ chia trên các mẫu có giá > 0).
 */
export const computePricingKpis = (items = []) => {
  const total = items.length;
  const rentalItems = items.filter((i) => Number(i.rentalPricePerDay || 0) > 0);
  const depositItems = items.filter((i) => Number(i.deposit || 0) > 0);
  const avgRental = rentalItems.length
    ? Math.round(rentalItems.reduce((s, i) => s + Number(i.rentalPricePerDay || 0), 0) / rentalItems.length)
    : 0;
  const avgDeposit = depositItems.length
    ? Math.round(depositItems.reduce((s, i) => s + Number(i.deposit || 0), 0) / depositItems.length)
    : 0;
  return {
    total,
    rentalCount: rentalItems.length,
    depositCount: depositItems.length,
    avgRental,
    avgDeposit,
  };
};

