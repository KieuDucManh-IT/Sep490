import api from './api';

const base = '/rental-fulfillment';
export const getFulfillmentApi = id => api.get(`${base}/${encodeURIComponent(id)}`);
export const approveFulfillmentApi = (id, data) => api.post(`${base}/${encodeURIComponent(id)}/approve`, data);
export const rejectFulfillmentApi = (id, reason) => api.post(`${base}/${encodeURIComponent(id)}/reject`, { reason });
export const listConsolidationRequestsApi = () => api.get(`${base}/consolidation-requests`);
export const dispatchConsolidationRequestApi = id => api.post(`${base}/${encodeURIComponent(id)}/dispatch`);
export const sendConsolidationRequestApi = id => api.post(`${base}/${encodeURIComponent(id)}/consolidation-request`);
export const getPriorityAuditApi = params => api.get(`${base}/priority-audit`, { params });
