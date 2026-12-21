import api from '../api';
const unwrap = (promise) => promise.then((response) => response.data?.data ?? response.data);
const stocktakeService = {
  list: (params = {}) => unwrap(api.get('/warehouse/stocktakes', { params })),
  get: (id) => unwrap(api.get(`/warehouse/stocktakes/${id}`)),
  listStaff: () => unwrap(api.get('/warehouse/stocktakes/staff')),
  create: (payload) => unwrap(api.post('/warehouse/stocktakes', payload)),
  // Chỉ đọc: các cặp (biến thể, vị trí) sẽ có trong phiếu theo phạm vi.
  preview: (scope) => unwrap(api.post('/warehouse/stocktakes/preview', scope)),
  start: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/start`)),
  saveCounts: (id, payload) => unwrap(api.post(`/warehouse/stocktakes/${id}/counts`, payload)),
  submit: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/submit`)),
  approve: (id) => unwrap(api.post(`/warehouse/stocktakes/${id}/approve`)),
  cancel: (id, reason) => unwrap(api.post(`/warehouse/stocktakes/${id}/cancel`, { reason })),
};

export default stocktakeService;
