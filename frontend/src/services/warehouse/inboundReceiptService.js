import api from '../api';

const inboundReceiptService = {
  /**
   * Lấy danh sách toàn bộ phiếu nhập kho tổng
   */
  list: async () => (await api.get('/warehouse/inbound-receipts')).data || [],
  /** Danh sách phân trang: params gồm page, limit, status, search → { items, total, page, limit }. */
  listPage: async (params = {}) => (await api.get('/warehouse/inbound-receipts', { params })).data,
  /**
   * Lấy danh sách nhân viên phụ trách xử lý phiếu nhập kho
   */
  listStaff: async () => (await api.get('/warehouse/inbound-receipts/staff')).data || [],
  /**
   * Lấy thông tin chi tiết của một phiếu nhập kho theo mã phiếu
   */
  get: async (id) => (await api.get('/warehouse/inbound-receipts/' + id)).data,
  /**
   * Tạo mới phiếu nhập kho từ dữ liệu đầu vào
   */
  create: async (payload) => (await api.post('/warehouse/inbound-receipts', payload)).data,
  /**
   * Ghi nhận số lượng hàng thực nhận cho phiếu nhập kho
   */
  receive: async (id, payload) => (await api.post('/warehouse/inbound-receipts/' + id + '/receive', payload)).data,
  /**
   * Phê duyệt hoặc từ chối phiếu nhập kho kèm ghi chú
   */
  approve: async (id, decision, note) => (await api.post('/warehouse/inbound-receipts/' + id + '/approve', { decision, note })).data,
  /**
   * Xác nhận xếp hàng từ phiếu nhập kho vào vị trí kệ lưu trữ
   */
  putaway: async (id, payload) => (await api.post('/warehouse/inbound-receipts/' + id + '/putaway', payload)).data,
  /**
   * Hủy phiếu nhập kho kèm lý do hủy
   */
  cancel: async (id, reason) => (await api.post('/warehouse/inbound-receipts/' + id + '/cancel', { reason })).data,
};

export default inboundReceiptService;
