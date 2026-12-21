const apiBase = () => {
  const raw = (process.env.REACT_APP_API_URL || 'http://localhost:5001/api').trim().replace(/\/+$/, '');
  return raw.endsWith('/api') ? raw : `${raw}/api`;
};

function authHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  try { const token = localStorage.getItem('token'); if (token) headers.Authorization = `Bearer ${token}`; } catch { /* browser storage may be unavailable */ }
  return headers;
}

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

// Cả hai thao tác đều dùng POST nhưng /check chỉ đánh giá; tạo yêu cầu mới là bước ghi đơn và xử lý ví.
export const createRentalRequestApi = payload => request('', { method: 'POST', body: payload });
export const checkRentalRequestApi = payload => request('/check', { method: 'POST', body: payload });
export const getRentalRequestByKeyApi = requestKey => request(`?${new URLSearchParams({ requestKey })}`);
export const getMyRentalRequestsApi = ({ page = 1, limit = 20 } = {}) => request(`?${new URLSearchParams({ page: String(page), limit: String(limit) })}`);
export const getRentalRequestByIdApi = id => request(`/${encodeURIComponent(id)}`);

const rentalRequestApi = {
  createRentalRequestApi,
  checkRentalRequestApi,
  getRentalRequestByKeyApi,
  getMyRentalRequestsApi,
  getRentalRequestByIdApi,
};

export default rentalRequestApi;
