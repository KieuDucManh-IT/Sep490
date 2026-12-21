import api from '../api';

export default {
  /**
   * Lấy danh sách các chi nhánh cửa hàng đang hoạt động
   */
  list: async () => (await api.get('/shops', { params: { status: 'ACTIVE', limit: 100 } })).data || [],
};
