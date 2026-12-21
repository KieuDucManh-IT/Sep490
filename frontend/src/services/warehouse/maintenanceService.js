import api from '../api';

/**
 * Trích xuất trường data từ phản hồi API bảo trì kho
 */
const unwrap = (promise) => promise.then((response) => response?.data ?? response);

const maintenanceService = {
  /**
   * Lấy danh sách sản phẩm đủ điều kiện đưa đi bảo trì
   */
  candidates: () => unwrap(api.get('/warehouse/maintenance/candidates')),
  /**
   * Lấy danh sách phiếu bảo trì kho theo tham số lọc
   */
  list: (params = {}) => unwrap(api.get('/warehouse/maintenance', { params })),
  /**
   * Lấy chi tiết phiếu bảo trì kho theo mã phiếu
   */
  get: (id) => unwrap(api.get(`/warehouse/maintenance/${id}`)),
  /**
   * Lấy danh sách nhân viên phụ trách thực hiện bảo trì
   */
  staff: () => unwrap(api.get('/warehouse/maintenance/staff')),
  /**
   * Tạo mới phiếu bảo trì sản phẩm trong kho
   */
  create: (payload) => unwrap(api.post('/warehouse/maintenance', payload)),
  /**
   * Bắt đầu thực hiện quy trình xử lý của phiếu bảo trì
   */
  start: (id) => unwrap(api.post(`/warehouse/maintenance/${id}/start`)),
  /**
   * Hoàn tất phiếu bảo trì và cập nhật kết quả xử lý
   */
  complete: (id, payload) => unwrap(api.post(`/warehouse/maintenance/${id}/complete`, payload)),
  /**
   * Hủy phiếu bảo trì kho theo mã phiếu
   */
  cancel: (id, payload = {}) => unwrap(api.post(`/warehouse/maintenance/${id}/cancel`, payload)),
  /**
   * Lấy danh sách phiếu thanh lý hoặc tiêu hủy sản phẩm
   */
  listDisposals: (params = {}) => unwrap(api.get('/warehouse/disposals', { params })),
  /**
   * Tạo mới phiếu đề xuất thanh lý hoặc tiêu hủy hàng kho
   */
  createDisposal: (payload) => unwrap(api.post('/warehouse/disposals', payload)),
  /**
   * Gửi quyết định phê duyệt hoặc từ chối phiếu thanh lý hàng kho
   */
  decideDisposal: (id, payload) => unwrap(api.post(`/warehouse/disposals/${id}/decision`, payload)),
};

export default maintenanceService;
