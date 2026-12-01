import api from './api';

/**
 * [UC-53] Tính trước cước phí vận chuyển dự kiến qua GHN cho đơn hàng hoặc địa chỉ nhập tay.
 * - Gọi API: POST /api/shipping/calculate-fee
 * - Bước tiếp theo: Trả về { total_fee, expected_delivery_time } cho ShipmentCreateModal / ShipmentReturnModal.
 */
export const calculateShippingFeeApi = async (payload) => {
  return await api.post('/shipping/calculate-fee', payload);
};

/**
 * [UC-53] Tạo vận đơn chiều giao hàng đi qua GHN (Branch Manager thao tác trên đơn bán / đơn thuê).
 * - Gọi API: POST /api/shipping/create-outbound
 * - Bước tiếp theo: BE tạo đơn GHN, lưu OrderShipment & cập nhật trạng thái đơn hàng rồi trả về shipment mới.
 */
export const createOutboundShipmentApi = async (payload) => {
  return await api.post('/shipping/create-outbound', payload);
};

/**
 * [UC-53] Tạo vận đơn thu hồi / hoàn trả hàng về showroom qua GHN (Khách hàng hoặc Branch Manager).
 * - Gọi API: POST /api/shipping/create-return
 * - Bước tiếp theo: Trả về vận đơn thu hồi vừa tạo cho ShipmentReturnModal.
 */
export const createReturnShipmentApi = async (payload) => {
  return await api.post('/shipping/create-return', payload);
};

/**
 * [UC-53] Hủy vận đơn đang ở trạng thái chờ lấy hàng (nếu có mã GHN thật sẽ gọi hủy sang GHN trước).
 * - Gọi API: PUT /api/shipping/:id/cancel
 * - Bước tiếp theo: Cập nhật trạng thái vận đơn thành cancelled và trả kết quả về màn hình theo dõi.
 */
export const cancelShipmentApi = async (id, reason) => {
  return await api.put(`/shipping/${id}/cancel`, { reason });
};

/**
 * [UC-53] Lấy danh sách vận đơn (chiều đi & chiều thu hồi) gắn với một đơn bán hoặc đơn thuê.
 * - Gọi API: GET /api/shipping/order/:orderType/:orderId
 */
export const getShipmentsByOrderApi = async (orderType, orderId) => {
  return await api.get(`/shipping/order/${orderType}/${orderId}`);
};

/**
 * [UC-53] Lấy mã token in phiếu gửi hàng khổ A5 chính thức từ GHN theo mã vận đơn.
 * - Gọi API: GET /api/shipping/print-token/:trackingCode
 * - Bước tiếp theo: Trả về printUrl / token để FE mở trang in A5 của GHN ở tab mới.
 */
export const getPrintTokenApi = async (trackingCode) => {
  return await api.get(`/shipping/print-token/${encodeURIComponent(trackingCode)}`);
};

/**
 * [UC-53] Lấy danh sách Tỉnh/Thành chuẩn GHN v2 (3 cấp).
 * - Gọi API: GET /api/shipping/master-data/provinces
 */
export const getGHNProvincesApi = async () => {
  return await api.get('/shipping/master-data/provinces');
};

// GHN v3 master data (mô hình địa chỉ 2 cấp sau 01/07/2025).
export const getGHNNewProvincesApi = async () => {
  return await api.get('/shipping/master-data/provinces-new');
};

export const getGHNNewWardsApi = async (provinceId) => {
  return await api.get(`/shipping/master-data/wards-new/${provinceId}`);
};

/**
 * [UC-53] Lấy danh sách Quận/Huyện GHN v2 theo mã Tỉnh/Thành (dùng ở Backend/tính cước v2).
 * - Gọi API: GET /api/shipping/master-data/districts/:provinceId
 */
export const getGHNDistrictsApi = async (provinceId) => {
  return await api.get(`/shipping/master-data/districts/${provinceId}`);
};

/**
 * [UC-53] Lấy danh sách Phường/Xã GHN v2 theo mã Quận/Huyện.
 * - Gọi API: GET /api/shipping/master-data/wards/:districtId
 */
export const getGHNWardsApi = async (districtId) => {
  return await api.get(`/shipping/master-data/wards/${districtId}`);
};

/**
 * [UC-53] Lấy danh sách Phường/Xã GHN v2 theo mã Tỉnh/Thành (tra cứu gộp cấp Tỉnh).
 * - Gọi API: GET /api/shipping/master-data/wards-by-province/:provinceId
 */
export const getGHNWardsByProvinceApi = async (provinceId) => {
  return await api.get(`/shipping/master-data/wards-by-province/${provinceId}`);
};

export const trackShipmentApi = async (trackingCode, options = {}) => {
  const params = options?.force ? { force: 'true' } : {};
  return await api.get(`/shipping/track/${encodeURIComponent(trackingCode)}`, { params });
};

export const trackPublicShipmentApi = trackShipmentApi;

export const updateManualShipmentStatusApi = async (id, payload) => {
  return await api.put(`/shipping/${id}/manual-status`, payload);
};

export const uploadShipmentProofApi = async (file) => {
  const formData = new FormData();
  formData.append('image', file);
  return await api.post('/shipping/upload-proof', formData);
};

export const simulateGhnApi = async (payload) => {
  return await api.post('/shipping/dev/simulate-ghn', payload);
};

const shippingApi = {
  calculateShippingFeeApi,
  createOutboundShipmentApi,
  createReturnShipmentApi,
  cancelShipmentApi,
  updateManualShipmentStatusApi,
  simulateGhnApi,
  uploadShipmentProofApi,
  getShipmentsByOrderApi,
  getPrintTokenApi,
  getGHNProvincesApi,
  getGHNNewProvincesApi,
  getGHNNewWardsApi,
  getGHNDistrictsApi,
  getGHNWardsApi,
  getGHNWardsByProvinceApi,
  trackShipmentApi,
  trackPublicShipmentApi,
};

export default shippingApi;

