import api from '../api';
/**
 * Trích xuất dữ liệu phản hồi từ yêu cầu API kiểm kê kho
 */
const unwrap = (promise) => promise.then((response) => response.data?.data ?? response.data);
const stocktakeService = {
  /**
   * Lấy danh sách phiếu kiểm kê kho theo bộ lọc
   */
  list: (params = {}) => unwrap(api.get('/warehouse/stocktakes', { params })),
  /**
   * Lấy thông tin chi tiết phiếu kiểm kê kho theo mã phiếu
   */
  get: (id) => unwrap(api.get(`/warehouse/stocktakes/${id}`)),
  /**
   * Lấy danh sách nhân viên được phân công thực hiện kiểm kê kho
   */
  listStaff: () => unwrap(api.get('/warehouse/stocktakes/staff')),
  /**
   * Tạo mới phiếu kiểm kê tồn kho theo phạm vi đã chọn
   */
  create: (payload) => unwrap(api.post('/warehouse/stocktakes', payload)),
  // Chỉ đọc: các cặp (biến thể, vị trí) sẽ có trong phiếu theo phạm vi.
  preview: (scope) => unwrap(api.post('/warehouse/stocktakes/preview', scope)),
  /**
   * Bắt đầu tiến hành kiểm đếm thực tế cho phiếu kiểm kê
   */
  start: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/start`)),
  /**
   * Lưu kết quả số lượng kiểm đếm thực tế của phiếu kiểm kê
   */
  saveCounts: (id, payload) => unwrap(api.post(`/warehouse/stocktakes/${id}/counts`, payload)),
  /**
   * Gửi phiếu kiểm kê đã hoàn tất kiểm đếm để chờ phê duyệt
   */
  submit: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/submit`)),
  /**
   * Phê duyệt kết quả kiểm kê tồn kho theo mã phiếu
   */
  approve: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/approve`)),
  /**
   * Hủy phiếu kiểm kê kho kèm lý do hủy
   */
  cancel: (id, reason) => unwrap(api.post(`/warehouse/stocktakes/${id}/cancel`, { reason })),
};

export default stocktakeService;
