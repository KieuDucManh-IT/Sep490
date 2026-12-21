import api from '../api';
/**
 * Trích xuất dữ liệu phản hồi từ yêu cầu API điều chỉnh tồn kho
 */
const unwrap = (promise) => promise.then((response) => response.data?.data ?? response.data);
const stockAdjustmentService = {
  /**
   * Lấy danh sách phiếu điều chỉnh tồn kho theo bộ lọc
   */
  list: (params = {}) => unwrap(api.get('/warehouse/adjustments', { params })),
  /**
   * Lấy thông tin chi tiết phiếu điều chỉnh tồn kho theo mã phiếu
   */
  get: (id) => unwrap(api.get(`/warehouse/adjustments/${id}`)),
  /**
   * Phê duyệt hoặc từ chối phiếu điều chỉnh tồn kho kèm ghi chú
   */
  decide: (id, decision, note = '') => unwrap(api.post(`/warehouse/adjustments/${id}/decision`, { decision, note })),
  /**
   * Áp dụng kết quả phiếu điều chỉnh vào số liệu tồn kho
   */
  apply: (id) => unwrap(api.post(`/warehouse/adjustments/${id}/apply`)),
};

export default stockAdjustmentService;
