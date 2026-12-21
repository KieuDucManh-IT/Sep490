import api from '../api';

export default {
  /**
   * Lấy danh sách quản lý kho đang hoạt động trong hệ thống
   */
  list: async () => (await api.get('/users', { params: { role: 'warehouse_manager', status: 'active' } })).data || [],
};
