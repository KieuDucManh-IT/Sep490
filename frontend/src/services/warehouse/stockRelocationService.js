import api from '../api';
/**
 * Trích xuất dữ liệu phản hồi từ yêu cầu API di dời vị trí kho
 */
const unwrap = (promise) => promise.then((response) => response.data?.data ?? response.data);
const stockRelocationService = {
  /**
   * Lấy danh sách phiếu di dời kệ kho theo loại nghiệp vụ
   */
  list: (operationType = '') => unwrap(api.get('/warehouse/relocations', { params: operationType ? { operationType } : {} })),
  /** Danh sách phân trang: params gồm page, limit, status, search, operationType → { items, total, page, limit }. */
  listPage: (params = {}) => unwrap(api.get('/warehouse/relocations', { params })),
  /**
   * Lấy thông tin chi tiết phiếu di dời vị trí kho theo mã phiếu
   */
  get: (id) => unwrap(api.get(`/warehouse/relocations/${id}`)),
  /**
   * Lấy danh sách nhân viên phụ trách thực hiện phiếu di dời kho
   */
  listStaff: () => unwrap(api.get('/warehouse/relocations/staff')),
  /**
   * Tạo mới phiếu di dời vị trí lưu trữ trong kho
   */
  create: (payload) => unwrap(api.post('/warehouse/relocations', payload)),
  /**
   * Bắt đầu thực hiện phiếu di dời vị trí hàng trong kho
   */
  start: (id) => unwrap(api.post(`/warehouse/relocations/${id}/start`)),
  /**
   * Xác nhận hoàn tất phiếu di dời vị trí hàng trong kho
   */
  complete: (id, payload) => unwrap(api.post(`/warehouse/relocations/${id}/complete`, payload)),
  /**
   * Hủy phiếu di dời vị trí hàng trong kho theo mã phiếu
   */
  cancel: (id) => unwrap(api.post(`/warehouse/relocations/${id}/cancel`)),
};

export default stockRelocationService;
