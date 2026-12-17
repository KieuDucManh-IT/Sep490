import api from './api';

const base = '/rental-fulfillment';
export const getFulfillmentApi = id => api.get(`${base}/${encodeURIComponent(id)}`);
export const approveFulfillmentApi = (id, data) => api.post(`${base}/${encodeURIComponent(id)}/approve`, data);
export const rejectFulfillmentApi = (id, reason, assessmentFingerprint) => api.post(`${base}/${encodeURIComponent(id)}/reject`, { reason, assessmentFingerprint });
export const listConsolidationRequestsApi = () => api.get(`${base}/consolidation-requests`);
export const dispatchConsolidationRequestApi = (id, consolidationRequestId, allocations) => api.post(`${base}/${encodeURIComponent(id)}/dispatch`, { consolidationRequestId, allocations });
export const sendConsolidationRequestApi = (id, requestKey) => api.post(`${base}/${encodeURIComponent(id)}/consolidation-request`, { requestKey });
export const getPriorityAuditApi = params => api.get(`${base}/priority-audit`, { params });
