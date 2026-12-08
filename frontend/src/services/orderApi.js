import api from './api';

export const getRentalOrdersApi = async (params = {}, config = {}) => {
  return await api.get('/orders/rentals', { params, ...config });
};

export const getRentalOrderDetailApi = async (id) => {
  return await api.get(`/orders/rentals/${id}`);
};

export const getSaleOrdersApi = async (params = {}, config = {}) => {
  return await api.get('/orders/sales', { params, ...config });
};

export const getSaleOrderDetailApi = async (id) => {
  return await api.get(`/orders/sales/${id}`);
};

export const getOrderMetricsApi = async (params = {}, config = {}) => {
  return await api.get('/orders/metrics', { params, ...config });
};

export const getMyRentalOrdersApi = async (params = {}) => {
  return await api.get('/orders/my-rentals', { params });
};

export const getMySaleOrdersApi = async (params = {}) => {
  return await api.get('/orders/my-sales', { params });
};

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
export const settleConsolidationApi = async (orderType, id, decision) => {
  return await api.post(`/orders/consolidation/${orderType}/${id}/settle`, { decision });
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
};

export default orderApi;

