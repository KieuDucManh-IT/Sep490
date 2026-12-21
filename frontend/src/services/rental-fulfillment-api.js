import api from './api';

const base = '/rental-fulfillment';
/**
 * Gọi API lấy thông tin điều phối và kiểm tra tồn kho của một yêu cầu thuê
 */
export const getFulfillmentApi = id => api.get(`${base}/${encodeURIComponent(id)}`);
/**
 * Gửi yêu cầu phê duyệt điều phối đơn thuê với phương án phân bổ đã chọn
 */
export const approveFulfillmentApi = (id, data) => api.post(`${base}/${encodeURIComponent(id)}/approve`, data);
/**
 * Gửi yêu cầu từ chối điều phối đơn thuê kèm lý do và dấu vân tay đánh giá
 */
export const rejectFulfillmentApi = (id, reason, assessmentFingerprint) => api.post(`${base}/${encodeURIComponent(id)}/reject`, { reason, assessmentFingerprint });
/**
 * Gọi API lấy danh sách các yêu cầu gom hàng đang chờ điều phối cho đơn thuê
 */
export const listConsolidationRequestsApi = () => api.get(`${base}/consolidation-requests`);
/**
 * Gửi phân bổ nguồn hàng từ kho tổng để thực hiện gom hàng cho yêu cầu thuê
 */
export const dispatchConsolidationRequestApi = (id, consolidationRequestId, allocations) => api.post(`${base}/${encodeURIComponent(id)}/dispatch`, { consolidationRequestId, allocations });
/**
 * Gửi yêu cầu gom hàng lên kho tổng cho đơn thuê kèm mã khóa chống trùng lặp
 */
export const sendConsolidationRequestApi = (id, requestKey) => api.post(`${base}/${encodeURIComponent(id)}/consolidation-request`, { requestKey });
/**
 * Gọi API lấy nhật ký kiểm tra ưu tiên điều phối đơn thuê theo bộ lọc
 */
export const getPriorityAuditApi = params => api.get(`${base}/priority-audit`, { params });
