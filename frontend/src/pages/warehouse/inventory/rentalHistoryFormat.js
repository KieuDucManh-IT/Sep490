// Nhãn và định dạng số của tab lịch sử thuê trong chi tiết mã hàng (UC-58)

export const ITEM_PERFORMANCE_LABELS = {
  insufficient_data: 'Chưa đủ dữ liệu',
  dispose_suggested: 'Gợi ý thanh lý',
  costly: 'Tốn chi phí',
  low_demand: 'Ít người thuê',
  efficient: 'Hiệu quả',
  normal: 'Bình thường',
};

// Màu nhãn dùng lại các class trạng thái có sẵn
export const ITEM_PERFORMANCE_CLASS = {
  insufficient_data: 'status-draft',
  dispose_suggested: 'status-cancelled',
  costly: 'status-rejected',
  low_demand: 'status-pending',
  efficient: 'status-completed',
  normal: 'status-approved',
};

export const INSPECTION_LABELS = { ok: 'Nguyên vẹn', needs_service: 'Cần giặt / sửa', missing: 'Mất' };

export const money = (value) => (value == null ? '—' : `${Math.round(value).toLocaleString('vi-VN')} đ`);
export const days = (value) => (value == null ? '—' : Number(value).toLocaleString('vi-VN', { maximumFractionDigits: 1 }));
export const percent = (value) => (value == null
  ? '—'
  : `${(value * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`);
export const dateText = (value) => (value ? new Date(value).toLocaleDateString('vi-VN') : '—');
