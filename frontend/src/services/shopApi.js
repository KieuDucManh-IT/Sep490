const rawApiUrl = (process.env.REACT_APP_API_URL || 'http://localhost:5000').trim();
const API_ROOT = rawApiUrl
  .replace(/\/api\/?$/, '')
  .replace(/\/+$/, '');

/**
 * Hàm dùng chung gửi HTTP request JSON tới backend Vestora (tự gắn Bearer JWT từ localStorage và cookie credentials).
 * - Bước tiếp theo: Parse JSON trả về; nếu response không OK thì ném Error kèm status và data để UI bắt lỗi.
 */
async function fetchJson(endpoint, options = {}) {
  const token = localStorage.getItem('token');
  const isJwt = typeof token === 'string' && token.split('.').length === 3;
  const headers = {
    'Content-Type': 'application/json',
    ...(isJwt ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  const url = `${API_ROOT}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
  let response;
  try {
    response = await fetch(url, {
      credentials: 'include',
      ...options,
      headers,
    });
  } catch (netErr) {
    if (netErr?.name === 'AbortError' || options?.signal?.aborted) {
      throw netErr;
    }
    throw new Error(
      netErr.message === 'Failed to fetch'
        ? 'Không thể kết nối đến máy chủ backend (ERR_CONNECTION_REFUSED).'
        : (netErr.message || 'Lỗi kết nối mạng.')
    );
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `Lỗi yêu cầu (mã ${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

/**
 * [UC-13] Lấy thông tin gian hàng mặc định gắn với tài khoản Shop Owner (hoặc chi nhánh đầu tiên).
 * - Gọi API: GET /api/shops/my-shop?ownerId=...
 * - Bước tiếp theo: Trả về { success, data } thông tin gian hàng mặc định gắn với tài khoản.
 */
export const getMyShopApi = async (ownerId) => {
  const query = ownerId ? `?ownerId=${encodeURIComponent(ownerId)}` : '';
  return fetchJson(`/api/shops/my-shop${query}`);
};

/**
 * [UC-12] Lấy thông tin chi nhánh được phân công cho Branch Manager hiện tại (ưu tiên branchId truyền vào hoặc từ localStorage).
 * - Gọi API: GET /api/shops/assigned-branch?branchId=...
 * - Bước tiếp theo: Trả về { data, assignedBranches } cho useBranchSettingsForm() nạp vào form.
 */
export const getAssignedBranchApi = async (branchId) => {
  const activeId = branchId || localStorage.getItem('vestora_active_branch_id') || '';
  const query = activeId ? `?branchId=${encodeURIComponent(activeId)}` : '';
  return fetchJson(`/api/shops/assigned-branch${query}`);
};

/**
 * Lấy báo cáo hiệu suất hoạt động của chi nhánh theo khoảng thời gian
 */
export const getBranchPerformanceReportApi = async (
  { branchId, timeRange = 'MONTH', startDate, endDate } = {},
  options = {}
) => {
  const activeId = branchId || localStorage.getItem('vestora_active_branch_id') || '';
  const params = new URLSearchParams();
  if (activeId) params.append('branchId', activeId);
  if (timeRange) params.append('timeRange', timeRange);
  if (startDate) params.append('startDate', startDate);
  if (endDate) params.append('endDate', endDate);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return fetchJson(
    `/api/shops/reports/branch-performance${qs}`,
    options.signal ? { signal: options.signal } : {}
  );
};

/**
 * [UC-12] Cập nhật riêng địa chỉ hành chính, tọa độ GPS và mã địa giới GHN của một chi nhánh.
 * - Gọi API: PUT /api/shops/:shopId/address
 */
export const updateShopAddressApi = async (shopId, addressData) => {
  return fetchJson(`/api/shops/${shopId}/address`, {
    method: 'PUT',
    body: JSON.stringify(addressData),
  });
};
 ///api/shops/reverse-geocode: dịch ngược
// [UC-12 / UC-74] Dịch ngược tọa độ GPS (latitude, longitude) sang tên Tỉnh/Thành, Phường/Xã, đường phố.
// - Gọi API: GET /api/shops/reverse-geocode?lat=...&lng=...
export const reverseGeocodeApi = async (latitude, longitude) => {
  return fetchJson(`/api/shops/reverse-geocode?lat=${latitude}&lng=${longitude}`);
};

//Xây dựng URL query string từ object
/**
 * [UC-13 / UC-43] Lấy danh sách cửa hàng / chi nhánh theo bộ lọc (status, city, ownerId, search, page, limit...).
 * - Gọi API: GET /api/shops?{queryString}
 * - Bước tiếp theo: Trả về { data, total, page, totalPages } cho useBranchesData() hoặc ShopMapPage.
 */
export const getShopsListApi = async (params = {}, options = {}) => {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([key, val]) => {
    if (val !== undefined && val !== null && val !== '') {
      qs.set(key, String(val));
    }
  });
  const queryString = qs.toString() ? `?${qs.toString()}` : '';
  return fetchJson(`/api/shops${queryString}`, options.signal ? { signal: options.signal } : {});
};

/**
 * [UC-13] Lấy thông tin chi tiết một chi nhánh theo ID.
 * - Gọi API: GET /api/shops/:shopId
 */
export const getShopByIdApi = async (shopId) => {
  return fetchJson(`/api/shops/${shopId}`);
};

/**
 * [UC-13] Bổ nhiệm Quản lý cho chi nhánh (chỉ Shop Owner sở hữu).
 * - Gọi API: PATCH /api/shops/:shopId/manager
 */
export const assignBranchManagerApi = async (shopId, managerId) => {
  return fetchJson(`/api/shops/${shopId}/manager`, {
    method: 'PATCH',
    body: JSON.stringify({ managerId }),
  });
};

/**
 * [UC-13] Tạm ngưng hoặc kích hoạt lại hoạt động của chi nhánh (ACTIVE <-> SUSPENDED).
 * - Gọi API: PUT /api/shops/:shopId/toggle-suspend
 */
export const toggleSuspendShopApi = async (shopId) => {
  return fetchJson(`/api/shops/${shopId}/toggle-suspend`, {
    method: 'PUT',
  });
};

/**
 * [UC-13] Xóa mềm chi nhánh khỏi hệ thống (bảo vệ tối thiểu 1 cơ sở).
 * - Gọi API: DELETE /api/shops/:shopId
 */
export const deleteBranchApi = async (shopId) => {
  return fetchJson(`/api/shops/${shopId}`, {
    method: 'DELETE',
  });
};

/**
 * [UC-12 / UC-13] Cập nhật hồ sơ thông tin chi nhánh (tên, SĐT, mô tả, giờ mở cửa, trạng thái, địa chỉ, ảnh, mã GHN...).
 * - Gọi API: PUT /api/shops/:shopId/info
 * - Bước tiếp theo: Trả về bản ghi Shop sau khi lưu để cập nhật state & localStorage ở FE.
 */
export const updateShopInfoApi = async (shopId, shopData) => {
  return fetchJson(`/api/shops/${shopId}/info`, {
    method: 'PUT',
    body: JSON.stringify(shopData),
  });
};

/**
 * [UC-13] Khởi tạo một chi nhánh mới trong mạng lưới cửa hàng (kèm bổ nhiệm Branch Manager và mã GHN nếu có).
 * - Gọi API: POST /api/shops
 * - Bước tiếp theo: Trả về { success, data: newBranch, message } để useBranchForm báo toast và tải lại danh sách.
 */
export const createBranchApi = async (branchData) => {
  return fetchJson('/api/shops', {
    method: 'POST',
    body: JSON.stringify(branchData),
  });
};

/**
 * [UC-13] Lấy danh sách tài khoản Quản lý chi nhánh (Branch Manager) đang khả dụng (chưa phụ trách chi nhánh nào).
 * - Gọi API: GET /api/shops/managers (gắn timestamp _t chống cache trình duyệt).
 * - Bước tiếp theo: Trả về mảng manager cho BranchFormModal hiển thị trong dropdown phân công quản lý.
 */
export const getBranchManagersApi = async () => {
  return fetchJson(`/api/shops/managers?_t=${Date.now()}`);
};

// [UC-13] Tên bí danh giữ tương thích cho module Quản lý chi nhánh (trỏ tới PUT /api/shops/:id/info và GET /api/shops).
export const updateBranchInfoApi = updateShopInfoApi;
export const getBranchesListApi = getShopsListApi;

/**
 * [UC-12 / UC-13] Tải file ảnh Logo ('avatar') hoặc Ảnh bìa ('banner') chi nhánh lên máy chủ dạng multipart/form-data.
 * - Gọi API: POST /api/shops/upload-image (kèm header Authorization Bearer token nếu có).
 * - Bước tiếp theo: Trả về { success, url } để hook gọi tiếp PUT /api/shops/:id/info lưu URL vào MongoDB.
 */
export const uploadShopImageApi = async (file, type = 'avatar') => {
  const token = localStorage.getItem('token');
  const formData = new FormData();
  formData.append('file', file);
  formData.append('type', type);

  const url = `${API_ROOT}/api/shops/upload-image`;
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: formData,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `Lỗi tải ảnh lên (mã ${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
};


