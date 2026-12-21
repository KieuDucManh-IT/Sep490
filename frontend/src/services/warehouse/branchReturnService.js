import api from '../api';

const branchReturnService = {
  /**
   * Lấy danh sách phiếu trả hàng từ chi nhánh về kho tổng
   */
  list: async () => (await api.get('/warehouse/returns')).data || [],
  /** Danh sách phân trang: params gồm page, limit, status, search → { items, total, page, limit }. */
  listPage: async (params = {}) => (await api.get('/warehouse/returns', { params })).data,
  /**
   * Lấy danh sách nhân viên kho xử lý phiếu trả hàng chi nhánh
   */
  listStaff: async () => (await api.get('/warehouse/returns/staff')).data || [],
  /**
   * Lấy chi tiết phiếu trả hàng chi nhánh theo mã phiếu
   */
  get: async (id) => (await api.get(`/warehouse/returns/${id}`)).data,
  /**
   * Tạo mới phiếu trả hàng từ chi nhánh về kho tổng
   */
  create: async (payload) => (await api.post('/warehouse/returns', payload)).data,
  /** TASK-019: chi nhánh báo một món đang sẵn sàng là cần xử lý (bắt buộc lý do). */
  markNeedsService: async (itemId, reason) => (await api.post(`/warehouse/returns/items/${itemId}/needs-service`, { reason })).data,
  /**
   * Gửi quyết định duyệt hoặc từ chối phiếu trả hàng chi nhánh
   */
  decide: async (id, payload) => (await api.post(`/warehouse/returns/${id}/decision`, payload)).data,
  /**
   * Xác nhận xuất hàng trả từ chi nhánh chuyển về kho tổng
   */
  dispatch: async (id) => (await api.post(`/warehouse/returns/${id}/dispatch`)).data,
  // TASK-016 D2: bắt buộc lý do; chỉ hủy được khi requested / approved.
  cancel: async (id, reason) => (await api.post(`/warehouse/returns/${id}/cancel`, { reason })).data,
  /**
   * Ghi nhận kết quả kiểm đếm và nhận hàng trả tại kho tổng
   */
  receive: async (id, payload) => (await api.post(`/warehouse/returns/${id}/receive`, payload)).data,
  /**
   * Gửi quyết định xử lý biên bản nhận hàng trả về kho tổng
   */
  decideReceipt: async (id, payload) => (await api.post(`/warehouse/returns/${id}/receipt-decision`, payload)).data,
  /**
   * Xác nhận cất hàng trả về từ chi nhánh vào kệ kho tổng
   */
  putaway: async (id, payload) => (await api.post(`/warehouse/returns/${id}/putaway`, payload)).data,
};

export default branchReturnService;
