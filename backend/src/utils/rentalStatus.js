export const REQUEST_STATUS = 'requested';

export const REVENUE_STATUSES = Object.freeze(['awaiting_stock', 'confirmed', 'renting', 'partially_returned', 'returned', 'overdue']);
export const OPERATIONAL_STATUSES = Object.freeze(['draft', 'awaiting_stock', 'confirmed', 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue']);
export const HISTORY_STATUSES = Object.freeze([REQUEST_STATUS, 'awaiting_stock', 'confirmed', 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue']);
export const MANAGER_CONFIRMED_STATUSES = Object.freeze(['confirmed', 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue']);
export const IN_RETURN_STATUSES = Object.freeze(['partially_returned', 'returned']);
export const ACTIVE_RENTAL_STATUSES = Object.freeze(['renting', 'partially_returned', 'overdue']);
export const ALL_RENTAL_STATUSES = Object.freeze(['draft', 'awaiting_stock', 'confirmed', REQUEST_STATUS, 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue']);

/**
 * Lọc và chuẩn hóa danh sách trạng thái đơn thuê vận hành hợp lệ từ tham số truy vấn
 */
export function sanitizeOperationalRentalStatuses(value) {
  const requested = value === undefined || value === null || value === ''
    ? [...OPERATIONAL_STATUSES]
    : (Array.isArray(value) ? value : String(value).split(',')).map(status => String(status).trim());
  return requested.filter(status => OPERATIONAL_STATUSES.includes(status));
}

/**
 * Tạo bộ lọc MongoDB theo danh sách trạng thái đơn thuê vận hành đã chuẩn hóa
 */
export function operationalRentalFilter(value) {
  return { $in: sanitizeOperationalRentalStatuses(value) };
}

/**
 * Tạo bộ lọc MongoDB lấy các đơn thuê được tính vào doanh thu kèm điều kiện bổ sung
 */
export function revenueRentalFilter(extra = {}) {
  return { ...extra, rentalStatus: { $in: [...REVENUE_STATUSES] } };
}
