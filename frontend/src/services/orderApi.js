import api from './api';

/**
 * Gọi API lấy danh sách đơn thuê theo tham số truy vấn và cấu hình tùy chọn
 */
export const getRentalOrdersApi = async (params = {}, config = {}) => {
  return await api.get('/orders/rentals', { params, ...config });
};

/**
 * Gọi API lấy thông tin chi tiết của một đơn thuê theo mã định danh
 */
export const getRentalOrderDetailApi = async (id) => {
  return await api.get(`/orders/rentals/${id}`);
};

/**
 * Gọi API lấy danh sách đơn mua theo tham số truy vấn và cấu hình tùy chọn
 */
export const getSaleOrdersApi = async (params = {}, config = {}) => {
  return await api.get('/orders/sales', { params, ...config });
};

/**
 * Gọi API lấy thông tin chi tiết của một đơn mua theo mã định danh
 */
export const getSaleOrderDetailApi = async (id) => {
  return await api.get(`/orders/sales/${id}`);
};

/**
 * Gọi API lấy các chỉ số thống kê tổng hợp về đơn hàng theo bộ lọc
 */
export const getOrderMetricsApi = async (params = {}, config = {}) => {
  return await api.get('/orders/metrics', { params, ...config });
};

/**
 * Gọi API lấy danh sách đơn thuê của khách hàng đang đăng nhập
 */
export const getMyRentalOrdersApi = async (params = {}) => {
  return await api.get('/orders/my-rentals', { params });
};

/**
 * Gọi API lấy danh sách đơn mua của khách hàng đang đăng nhập
 */
export const getMySaleOrdersApi = async (params = {}) => {
  return await api.get('/orders/my-sales', { params });
};

/**
 * Gửi yêu cầu thanh toán giỏ hàng lên máy chủ để tạo đơn hàng
 */
export const checkoutCartApi = async (data = {}) => {
  return await api.post('/orders/checkout', data);
};

// Xem trước đơn có cần gom hàng từ nơi khác không
export const previewConsolidationApi = async (data = {}) => {
  return await api.post('/orders/consolidation-preview', data);
};

// Phiếu gom hàng và phần thiếu của một đơn, orderType là sale hoặc rental
export const getOrderConsolidationApi = async (orderType, id) => {
  return await api.get(`/orders/consolidation/${orderType}/${id}`);
};

// Quản lý chi nhánh giao chọn giao phần đang có (partial) hoặc hủy đơn (cancel)
export const settleConsolidationApi = async (orderType, id, decision, consent = {}) => {
  return await api.post(`/orders/consolidation/${orderType}/${id}/settle`, { decision, ...consent });
};

// Báo sidebar cập nhật số đơn chờ điều phối sau khi điều phối
export const DISPATCH_CHANGED_EVENT = 'vestora:consolidation-dispatch-changed';

// Quản lý kho: danh sách đơn chờ điều phối gom hàng
export const getDispatchQueueApi = async (params = {}) => {
  return await api.get('/orders/consolidation-dispatch', { params });
};

// Ma trận nơi lấy của một đơn chờ điều phối
export const getDispatchMatrixApi = async (orderType, id) => {
  return await api.get(`/orders/consolidation-dispatch/${orderType}/${id}`);
};

// Xác nhận nơi lấy, allocations là [{ variantId, fromLocationId, quantity }]
export const confirmDispatchApi = async (orderType, id, allocations) => {
  return await api.post(`/orders/consolidation-dispatch/${orderType}/${id}/confirm`, { allocations });
};

// Báo không còn nguồn cho phần còn thiếu
export const markNoSourceApi = async (orderType, id) => {
  return await api.post(`/orders/consolidation-dispatch/${orderType}/${id}/no-source`);
};

// Bỏ phần còn thiếu của yêu cầu bổ sung đang chờ điều phối lại, bắt buộc lý do
export const dropShortageApi = async (id, reason) => {
  return await api.post(`/orders/consolidation-dispatch/replenishment/${id}/drop`, { reason });
};

const orderApi = {
  getRentalOrdersApi,
  getRentalOrderDetailApi,
  getSaleOrdersApi,
  getSaleOrderDetailApi,
  getOrderMetricsApi,
  getMyRentalOrdersApi,
  getMySaleOrdersApi,
  checkoutCartApi,
  previewConsolidationApi,
  getOrderConsolidationApi,
  settleConsolidationApi,
  getDispatchQueueApi,
  getDispatchMatrixApi,
  confirmDispatchApi,
  markNoSourceApi,
  dropShortageApi,
};

export default orderApi;

