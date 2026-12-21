/**
 * Chuẩn hóa URL gốc của API kết thúc bằng hậu tố /api từ biến môi trường
 */
const apiBase = () => {
  const raw = (process.env.REACT_APP_API_URL || 'http://localhost:5001/api').trim().replace(/\/+$/, '');
  return raw.endsWith('/api') ? raw : `${raw}/api`;
};

/**
 * Tạo header yêu cầu JSON kèm Bearer token từ localStorage cho API yêu cầu thuê
 */
function authHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  try { const token = localStorage.getItem('token'); if (token) headers.Authorization = `Bearer ${token}`; } catch { /* browser storage may be unavailable */ }
  return headers;
}

/**
 * Thực hiện fetch tới endpoint /rental-requests với timeout 30 giây và chuẩn hóa lỗi mạng hoặc HTTP
 */
async function request(path = '', { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`${apiBase()}/rental-requests${path}`, {
      method, credentials: 'include', cache: 'no-store', signal: controller.signal,
      headers: authHeaders(), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(data?.message || `Yêu cầu thất bại (${response.status})`);
      error.status = response.status; error.code = data?.error_code || null; error.data = data;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.status) throw error;
    const wrapped = new Error(error.name === 'AbortError' ? 'Hết thời gian chờ phản hồi.' : 'Không thể kết nối máy chủ. Hãy thử lại với cùng mã yêu cầu.');
    wrapped.status = error.name === 'AbortError' ? 408 : 503;
    throw wrapped;
  } finally { clearTimeout(timeout); }
}

/**
 * Gửi yêu cầu POST tạo mới một yêu cầu thuê sản phẩm
 */
export const createRentalRequestApi = payload => request('', { method: 'POST', body: payload });
/**
 * Gửi yêu cầu POST kiểm tra khả dụng và báo giá trước khi tạo yêu cầu thuê
 */
export const checkRentalRequestApi = payload => request('/check', { method: 'POST', body: payload });
/**
 * Tra cứu yêu cầu thuê theo mã khóa requestKey để khôi phục trạng thái đặt đơn
 */
export const getRentalRequestByKeyApi = requestKey => request(`?${new URLSearchParams({ requestKey })}`);
/**
 * Lấy danh sách yêu cầu thuê của người dùng hiện tại có hỗ trợ phân trang
 */
export const getMyRentalRequestsApi = ({ page = 1, limit = 20 } = {}) => request(`?${new URLSearchParams({ page: String(page), limit: String(limit) })}`);
/**
 * Lấy thông tin chi tiết một yêu cầu thuê theo mã định danh
 */
export const getRentalRequestByIdApi = id => request(`/${encodeURIComponent(id)}`);

const rentalRequestApi = {
  createRentalRequestApi,
  checkRentalRequestApi,
  getRentalRequestByKeyApi,
  getMyRentalRequestsApi,
  getRentalRequestByIdApi,
};

export default rentalRequestApi;
