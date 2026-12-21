import api from '../services/api';

/**
 * Khởi tạo bộ phương thức CRUD chuẩn gọi API GET, POST, PATCH và DELETE theo đường dẫn tài nguyên.
 */
export const createCrudService = (path) => ({
  /**
   * Gọi API GET để lấy danh sách bản ghi tại đường dẫn cấu hình hoặc trả về mảng rỗng.
   */
  list: async () => (await api.get(path)).data || [],
  /**
   * Gọi API POST gửi payload tạo mới bản ghi và trả về dữ liệu phản hồi.
   */
  create: async (payload) => (await api.post(path, payload)).data,
  /**
   * Gọi API PATCH cập nhật bản ghi theo mã định danh với dữ liệu payload mới.
   */
  update: async (id, payload) => (await api.patch(`${path}/${id}`, payload)).data,
  /**
   * Gọi API DELETE xóa bản ghi theo mã định danh và trả về kết quả từ máy chủ.
   */
  remove: async (id) => (await api.delete(`${path}/${id}`)).data,
});
