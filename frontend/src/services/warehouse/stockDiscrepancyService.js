import api from '../api';

/** Tên sự kiện window phát ra khi số phiếu chênh lệch có thể đã thay đổi (sidebar nghe để đếm lại). */
export const DISCREPANCY_CHANGED_EVENT = 'vestora:discrepancy_changed';

/**
 * Trích xuất trường data từ phản hồi API xử lý chênh lệch kho
 */
const unwrap = (promise) => promise.then((response) => response?.data ?? response);

/**
 * Phát sự kiện tùy chỉnh thông báo số phiếu chênh lệch kho đã thay đổi
 */
function notifyDiscrepancyChanged() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(DISCREPANCY_CHANGED_EVENT));
}

/** Backend có thể trả `{ success, data: { count } }` hoặc `{ count }`; trả về số hoặc null nếu không đọc được. */
function readCount(response) {
  const body = response?.data ?? response;
  const count = Number(body?.count);
  if (Number.isFinite(count)) return count;
  return null;
}

const stockDiscrepancyService = {
  /**
   * Lấy danh sách phiếu chênh lệch tồn kho theo bộ lọc
   */
  list: (params = {}) => unwrap(api.get('/warehouse/discrepancies', { params })).then((rows) => rows || []),
  /**
   * Lấy thông tin chi tiết phiếu chênh lệch tồn kho theo mã phiếu
   */
  get: (id) => unwrap(api.get(`/warehouse/discrepancies/${id}`)),
  /** Đếm phiếu chênh lệch theo trạng thái (mặc định `open`), dùng cho viên đếm ở sidebar. */
  count: (status = 'open') => api.get('/warehouse/discrepancies/count', { params: { status } }).then(readCount),
  /**
   * Xử lý giải quyết phiếu chênh lệch kho và phát sự kiện cập nhật
   */
  resolve: async (id, payload) => {
    const result = await unwrap(api.post(`/warehouse/discrepancies/${id}/resolve`, payload));
    notifyDiscrepancyChanged();
    return result;
  },
};

export default stockDiscrepancyService;
