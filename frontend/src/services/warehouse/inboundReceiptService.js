import api from '../api';

const inboundReceiptService = {
  list: async () => (await api.get('/warehouse/inbound-receipts')).data || [],
  /** Danh sách phân trang: params gồm page, limit, status, search → { items, total, page, limit }. */
  listPage: async (params = {}) => (await api.get('/warehouse/inbound-receipts', { params })).data,
  listStaff: async () => (await api.get('/warehouse/inbound-receipts/staff')).data || [],
  get: async (id) => (await api.get('/warehouse/inbound-receipts/' + id)).data,
  create: async (payload) => (await api.post('/warehouse/inbound-receipts', payload)).data,
  receive: async (id, payload) => (await api.post('/warehouse/inbound-receipts/' + id + '/receive', payload)).data,
  approve: async (id, decision, note) => (await api.post('/warehouse/inbound-receipts/' + id + '/approve', { decision, note })).data,
  putaway: async (id, payload) => (await api.post('/warehouse/inbound-receipts/' + id + '/putaway', payload)).data,
  cancel: async (id, reason) => (await api.post('/warehouse/inbound-receipts/' + id + '/cancel', { reason })).data,
};

export default inboundReceiptService;
