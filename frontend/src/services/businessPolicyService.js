import apiClient from './api';

/**
 * [UC-15] Lấy toàn bộ danh sách chính sách kinh doanh của chuỗi VESTORA (kể cả bản ghi đang ẩn) cho Shop Owner.
 * - Gọi API: GET /api/shops/policies/my-policy
 */
export const getMyPolicies = async () => {
  const res = await apiClient.get('/shops/policies/my-policy');
  return res?.data ?? null;
};

/**
 * [UC-15] Tạo mới một chính sách kinh doanh cho chuỗi (BE tự sinh slug key duy nhất từ tiêu đề).
 * - Gọi API: POST /api/shops/policies
 */
export const createPolicy = async (policyData) => {
  const res = await apiClient.post('/shops/policies', policyData);
  return res?.data ?? null;
};

/**
 * [UC-15] Lưu hàng loạt toàn bộ danh sách chính sách kinh doanh sau khi chỉnh sửa trên giao diện Shop Owner.
 * - Gọi API: PUT /api/shops/policies/my-policy
 */
export const updateMyPolicies = async (policiesData) => {
  const res = await apiClient.put('/shops/policies/my-policy', policiesData);
  return res?.data ?? null;
};

/**
 * [UC-15] Cập nhật riêng một chính sách cụ thể theo ObjectId hoặc mã định danh slug key.
 * - Gọi API: PUT /api/shops/policies/:id
 */
export const updatePolicyByKey = async (id, policyData) => {
  const res = await apiClient.put(`/shops/policies/${id}`, policyData);
  return res?.data ?? null;
};

/**
 * [UC-15] Xóa vĩnh viễn một chính sách theo ObjectId hoặc key khỏi danh mục chính sách chuỗi.
 * - Gọi API: DELETE /api/shops/policies/:id
 */
export const deletePolicy = async (id) => {
  const res = await apiClient.delete(`/shops/policies/${id}`);
  return res?.data ?? null;
};

/**
 * [UC-71] Lấy danh sách chính sách kinh doanh công khai đang kích hoạt để hiển thị cho khách hàng.
 * - Gọi API: GET /api/shops/policies/public
 */
export const getPublicPolicies = async () => {
  const res = await apiClient.get('/shops/policies/public');
  return res?.data ?? null;
};

const businessPolicyService = {
  getMyPolicies,
  createPolicy,
  updateMyPolicies,
  updatePolicyByKey,
  deletePolicy,
  getPublicPolicies,
};

export default businessPolicyService;
