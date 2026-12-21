import apiClient from './api';
/**
 * Sales Order API Service (100% Native Fetch - Zero Axios)
 * Quản lý các cuộc gọi API đơn mua trang phục Vestora
 */

const getApiBaseUrl = () => {
  const raw = (process.env.REACT_APP_API_URL || 'http://localhost:5001/api').trim().replace(/\/+$/, '');
  return raw.endsWith('/api') ? raw : `${raw}/api`;
};

const getAuthHeaders = () => {
  const headers = {
    'Content-Type': 'application/json',
  };
  try {
    const token = localStorage.getItem('token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch (_) { }
  return headers;
};

/**
 * Universal Native Fetch Wrapper for Sales Order API
 */
export async function salesRequest(path = '', options = {}) {
  const { method = 'GET', body, headers: customHeaders = {} } = options;
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}/sales-orders${path}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await fetch(url, {
      method,
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        ...getAuthHeaders(),
        ...customHeaders,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const error = new Error(
        data?.message || data?.error || `Yêu cầu thất bại với mã lỗi ${response.status}`
      );
      error.status = response.status;
      error.code = data?.code || data?.error_code;
      error.data = data;
      throw error;
    }

    return data;
  } catch (error) {
    if (error.status) throw error;
    if (controller.signal.aborted) {
      const timeoutErr = new Error('Thời gian chờ phản hồi quá 30 giây, vui lòng thử lại.');
      timeoutErr.status = 408;
      throw timeoutErr;
    }
    const networkErr = new Error(
      error.message || 'Không thể kết nối đến máy chủ Vestora. Vui lòng kiểm tra đường truyền.'
    );
    networkErr.status = 503;
    throw networkErr;
  } finally {
    clearTimeout(timer);
  }
}

export const getSalesFulfillment = id => salesRequest(`/${encodeURIComponent(id)}/fulfillment`);
export const approveSalesOrder = (id, body) => salesRequest(`/${encodeURIComponent(id)}/approve`, { method: 'POST', body });
export const rejectSalesOrder = (id, body) => salesRequest(`/${encodeURIComponent(id)}/reject`, { method: 'POST', body });
export const cancelApprovedSalesOrder = (id, body) => salesRequest(`/${encodeURIComponent(id)}/cancel-approved`, { method: 'POST', body });

/**
 * Tạo đơn mua sản phẩm mới
 */
export async function createSalesOrder(orderPayload) {
  return salesRequest('', {
    method: 'POST',
    body: orderPayload,
  });
}

/**
 * Tra cứu lần gửi trước khi thử lại
 */
export async function getSalesOrderByRequestKey(requestKey) {
  return salesRequest(`/by-request-key?${new URLSearchParams({ requestKey })}`, { method: 'GET' });
}

// Danh sách chỉ để gợi ý. Bước xem trước kiểm tra đúng chi nhánh khách chọn, chưa tạo đơn hoặc giữ hàng.
export const getSaleCheckoutBranches = body => salesRequest('/branches', { method: 'POST', body });
export const previewSaleCheckout = body => salesRequest('/preview', { method: 'POST', body });

export async function getMySalesOrders(queryParams = {}) {
  const searchParams = new URLSearchParams();
  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      searchParams.append(key, String(value));
    }
  });
  const queryString = searchParams.toString();
  return salesRequest(`/my-orders${queryString ? `?${queryString}` : ''}`, {
    method: 'GET',
  });
}

/**
 * Xem chi tiết đơn mua theo ID
 */
export async function getSalesOrderById(orderId) {
  return salesRequest(`/${orderId}`, {
    method: 'GET',
  });
}

export async function cancelSalesOrder(orderId, cancelReason = '') {
  return salesRequest(`/${orderId}/cancel`, { method: 'POST', body: { cancelReason } });
}

/**
 * Lấy danh sách đơn mua tại một chi nhánh cho quản lý / nhân viên
 */
export async function getBranchSalesOrders(locationId, queryParams = {}) {
  const searchParams = new URLSearchParams();
  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      searchParams.append(key, String(value));
    }
  });
  const queryString = searchParams.toString();
  const loc = locationId || 'all';
  return salesRequest(`/branch/${loc}${queryString ? `?${queryString}` : ''}`, {
    method: 'GET',
  });
}

/**
 * Cập nhật trạng thái đơn mua hàng
 */
export async function updateSalesOrderStatus(orderId, { orderStatus, note }) {
  return salesRequest(`/${orderId}/status`, {
    method: 'PATCH',
    body: { orderStatus, note },
  });
}

/* ---------------- Trả hàng bán theo món (TASK-015/016) ---------------- */

/** Món còn trả được của đơn, theo dòng đơn (BM chi nhánh của đơn / admin). */
export async function getSalesReturnableItems(orderId) {
  return salesRequest(`/${orderId}/returnable-items`, { method: 'GET' });
}

/** Danh sách phiếu trả hàng của đơn. */
export async function getSalesReturns(orderId) {
  return salesRequest(`/${orderId}/returns`, { method: 'GET' });
}

/** Tạo phiếu trả hàng theo món: `{ returnReason, items: [{ salesOrderDetailId, itemIds, inspectionResults: [{ itemId, result }], note }] }`. */
export async function createSalesReturn(orderId, payload) {
  return salesRequest(`/${orderId}/returns`, { method: 'POST', body: payload });
}

/* ---------------- Luồng trả hàng mua có video (main2) ---------------- */

export const getSalesReturnFlow = id =>
  apiClient.get(`/sales-orders/${id}/return-flow`);

export const requestSalesReturn = (id, reason = '') =>
  apiClient.post('/sales-orders/' + id + '/return/request', {
    reason,
  });

export const linkSalesInventory = (id, assignments) =>
  apiClient.post(`/sales-orders/${id}/inventory`, { assignments });

export const completeSalesReturn = (id, payload = {}) =>
  apiClient.post(
    `/sales-orders/${id}/return/complete`,
    {
      ...payload,
      confirmed: true,
    }
  );

export const uploadSalesEvidence = (id, kind, file) => {
  const form = new FormData();
  form.append('video', file);

  return apiClient.post(
    `/sales-orders/${id}/evidence/${kind}`,
    form
  );
};
