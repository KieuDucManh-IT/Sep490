/**
 * Shipper API Client (`/api/shipper`)
 * Gom toàn bộ endpoint của role `shipper` về một service riêng, tách khỏi `shippingApi`, `rentalReturnApi`, `salesOrderApi`.
 */

import api from './api';

/** Lấy danh sách vận đơn toàn hệ thống dành riêng cho Shipper (hỗ trợ lọc `direction`, `status`, `orderType`, `search`, `page`, `limit`). */
export const getShipperShipmentsApi = async (params = {}) =>
  await api.get('/shipper/shipments', { params });

/** Gửi chuyển trạng thái vận đơn GHN (`delivering`, `delivered`, `delivery_fail`, `cancel`). */
export const simulateGhnApi = async (payload) =>
  await api.post('/shipper/ghn/simulate', payload);

/** Tải ảnh minh chứng giao/nhận hàng lên Cloudinary trước khi xác nhận hoàn tất giao hàng. */
export const uploadShipmentProofApi = async (file) => {
  const formData = new FormData();
  formData.append('image', file);
  return await api.post('/shipper/upload-proof', formData);
};

/** Chuyển trạng thái vận đơn thu hồi đồ thuê nội bộ (`preparing -> shipped -> delivered`). */
export const advanceRentalReturnApi = (id, newStatus) =>
  api.post(`/shipper/rental-returns/${id}/simulate`, { newStatus });

/** Chuyển trạng thái vận đơn hoàn hàng mua nội bộ (`preparing -> shipped -> delivered`). */
export const advanceSalesReturnApi = (id, newStatus) =>
  api.post(`/shipper/sales-orders/${id}/return-simulate`, { newStatus });

const shipperApi = {
  getShipperShipmentsApi,
  simulateGhnApi,
  uploadShipmentProofApi,
  advanceRentalReturnApi,
  advanceSalesReturnApi,
};

export default shipperApi;

