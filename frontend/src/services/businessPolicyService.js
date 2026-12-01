import apiClient from './api';

/**
 * [UC-15] Lấy toàn bộ danh sách chính sách kinh doanh của chuỗi VESTORA (kể cả bản ghi đang ẩn) cho Shop Owner.
 * - Gọi API: GET /api/shops/policies/my-policy
 * - Bước tiếp theo: Trả về mảng/dữ liệu chính sách cho OwnerPoliciesPage.fetchPoliciesData() nạp vào trình biên tập.
 */
export const getMyPolicies = async () => {
  try {
    const res = await apiClient.get('/shops/policies/my-policy');
    return res?.data || null;
  } catch (error) {
    throw error;
  }
};

/**
 * [UC-15] Tạo mới một chính sách kinh doanh cho chuỗi (BE tự sinh slug key duy nhất từ tiêu đề).
 * - Gọi API: POST /api/shops/policies (gửi { title, summary, content, isActive }).
 * - Bước tiếp theo: Trả về document chính sách vừa tạo để OwnerPoliciesPage.handleCreatePolicy() thêm vào danh sách và chọn làm tab hiện tại.
 */
export const createPolicy = async (policyData) => {
  try {
    const res = await apiClient.post('/shops/policies', policyData);
    return res?.data || null;
  } catch (error) {
    throw error;
  }
};

/**
 * [UC-15] Lưu hàng loạt toàn bộ danh sách chính sách kinh doanh sau khi chỉnh sửa trên giao diện Shop Owner.
 * - Gọi API: PUT /api/shops/policies/my-policy
 * - Bước tiếp theo: Trả về danh sách chính sách mới nhất từ MongoDB để OwnerPoliciesPage đồng bộ lại initialPolicies và tắt trạng thái isDirty.
 */
export const updateMyPolicies = async (policiesData) => {
  try {
    const res = await apiClient.put('/shops/policies/my-policy', policiesData);
    return res;
  } catch (error) {
    throw error;
  }
};

/**
 * [UC-15] Cập nhật riêng một chính sách cụ thể theo ObjectId hoặc mã định danh slug key.
 * - Gọi API: PUT /api/shops/policies/:id
 * - Bước tiếp theo: Trả về bản ghi chính sách đã cập nhật.
 */
export const updatePolicyByKey = async (id, policyData) => {
  try {
    const res = await apiClient.put(`/shops/policies/${id}`, policyData);
    return res?.data || null;
  } catch (error) {
    throw error;
  }
};

/**
 * [UC-15] Xóa vĩnh viễn một chính sách theo ObjectId hoặc key khỏi danh mục chính sách chuỗi.
 * - Gọi API: DELETE /api/shops/policies/:id
 * - Bước tiếp theo: Trả về danh sách chính sách còn lại để OwnerPoliciesPage.handleDeletePolicy() cập nhật UI và chuyển tab đang chọn.
 */
export const deletePolicy = async (id) => {
  try {
    const res = await apiClient.delete(`/shops/policies/${id}`);
    return res?.data || null;
  } catch (error) {
    throw error;
  }
};

/**
 * [UC-71] Lấy danh sách chính sách kinh doanh công khai đang kích hoạt để hiển thị cho khách hàng.
 * - Gọi API: GET /api/shops/policies/public (truyền kèm query `ownerId` nếu có).
 * - Bước tiếp theo: Trả về danh sách chính sách cho `PolicyPage` lọc/hiển thị các tab nội dung đang bật (`isActive !== false`).
 */
export const getPublicPolicies = async (ownerId) => {
  try {
    const params = ownerId ? { ownerId } : {};
    const res = await apiClient.get('/shops/policies/public', { params });
    return res?.data || null;
  } catch (error) {
    throw error;
  }
};

export default {
  getMyPolicies,
  createPolicy,
  updateMyPolicies,
  updatePolicyByKey,
  deletePolicy,
  getPublicPolicies,
};
