// [UC-53] Lấy URL cổng API GHN (mặc định Dev Sandbox; chặn tuyệt đối việc gọi nhầm cổng Production khi NODE_ENV !== 'production').
export const getApiUrl = () => {
  const url = process.env.GHN_API_URL || 'https://dev-online-gateway.ghn.vn';
  // Kiểm tra an toàn: Ngăn chặn tuyệt đối việc vô tình gọi vào cổng Production có tính phí khi đang ở dev/test
  if (process.env.NODE_ENV !== 'production' && !url.includes('dev-online-gateway.ghn.vn')) {
    throw new Error('[SECURITY ALERT] Chỉ được phép kết nối cổng GHN Dev Sandbox (dev-online-gateway.ghn.vn) trong môi trường phát triển!');
  }
  return url;
};

// [UC-53] Đọc token xác thực GHN từ biến môi trường GHN_API_TOKEN (ném lỗi nếu chưa cấu hình).
export const getToken = () => {
  const token = process.env.GHN_API_TOKEN;
  if (!token) {
    throw new Error('Chưa cấu hình GHN_API_TOKEN trong hệ thống môi trường.');
  }
  return token;
};

// [UC-53] Lấy ShopId mặc định của cửa hàng trên GHN từ biến môi trường GHN_SHOP_ID.
export const getShopId = () => process.env.GHN_SHOP_ID || '';

// [UC-53 / UC-72] Lấy chuỗi bí mật xác thực Webhook GHN gửi về hệ thống.
export const getWebhookSecret = () => process.env.GHN_WEBHOOK_SECRET;

// [UC-53] Gom getter cấu hình GHN động từ biến môi trường mỗi lần truy cập.
export const ghnConfig = {
  /**
   * Getter trả về URL cổng API GHN hiện hành theo cấu hình môi trường
   */
  get apiUrl() { return getApiUrl(); },
  /**
   * Getter đọc mã token xác thực API GHN từ biến môi trường
   */
  get token() { return getToken(); },
  /**
   * Getter lấy mã cửa hàng GHN dạng số nguyên từ biến môi trường
   */
  get shopId() { return parseInt(getShopId(), 10) || 0; },
  /**
   * Getter trả về chuỗi bí mật dùng xác thực webhook từ GHN
   */
  get webhookSecret() { return getWebhookSecret(); },
};

/**
 * [UC-53] HTTP client gọi trực tiếp API Giao Hàng Nhanh (GHN) dựa trên fetch gốc kèm giới hạn timeout.
 * - Được gọi từ: Các hàm trong ghnService (master data, tính cước, tạo đơn, hủy đơn, lấy token in phiếu A5...).
 * - Chức năng: Tự gắn Token/ShopId, áp dụng AbortSignal.timeout (mặc định 10s), chuẩn hóa lỗi timeout -> HTTP 504 (GHN_TIMEOUT)
 *   và ẩn thông báo lỗi xác thực/5xx từ GHN thành HTTP 502 (GHN_UPSTREAM_ERROR) trước khi trả về FE.
 * - Bước tiếp theo: Trả về toàn bộ JSON phản hồi từ GHN khi code === 200.
 */
export const ghnRequest = async (endpoint, { method = 'GET', data, params, headers: customHeaders, shopId, timeoutMs = 10000 } = {}) => {
  const apiUrl = getApiUrl();
  const token = getToken();
  const defaultShopId = getShopId();

  let url = `${apiUrl}${endpoint}`;
  if (params && Object.keys(params).length) {
    const searchParams = new URLSearchParams(params);
    url += (url.includes('?') ? '&' : '?') + searchParams.toString();
  }

  const effectiveShopId = shopId || customHeaders?.ShopId || defaultShopId || '';
  const parsedTimeout = Number(timeoutMs);
  const effectiveTimeoutMs =
    typeof timeoutMs !== 'boolean' && Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : 10000;

  const options = {
    method,
    signal: AbortSignal.timeout(effectiveTimeoutMs),
    headers: {
      'Content-Type': 'application/json',
      Token: token,
      ...(effectiveShopId ? { ShopId: String(effectiveShopId) } : {}),
      ...customHeaders,
    },
  };

  if (data && ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
    options.body = JSON.stringify(data);
  }

  let res;
  let responseData = {};
  try {
    res = await fetch(url, options);
    try {
      responseData = await res.json();
    } catch (parseErr) {
      if (parseErr?.name === 'TimeoutError' || parseErr?.name === 'AbortError') {
        throw parseErr;
      }
      responseData = {};
    }
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      const timeoutError = new Error('Cổng GHN phản hồi quá chậm (timeout), vui lòng đợi vài giây rồi kiểm tra/thử lại.');
      timeoutError.status = 504;
      timeoutError.statusCode = 504;
      timeoutError.code = 'GHN_TIMEOUT';
      throw timeoutError;
    }
    throw err;
  }

  if (!res.ok || (responseData && responseData.code && responseData.code !== 200)) {
    const ghnCode = Number(responseData?.code);
    const httpStatus = res.ok ? (ghnCode >= 400 && ghnCode <= 599 ? ghnCode : 400) : res.status;

    if (httpStatus === 401 || httpStatus === 403 || httpStatus >= 500) {
      const suppressServerLog =
        httpStatus >= 500 &&
        process.env.NODE_ENV !== 'production' &&
        String(process.env.GHN_FALLBACK_MOCK || '').trim().toLowerCase() === 'true';
      if (!suppressServerLog) {
        console.error('[GHN Upstream Error]', httpStatus, responseData?.code_message || responseData?.message || '');
      }
      const upstreamError = new Error('Cổng vận chuyển GHN đang gặp sự cố xác thực hoặc kết nối, vui lòng thử lại sau.');
      upstreamError.status = 502;
      upstreamError.statusCode = 502;
      upstreamError.upstreamStatus = httpStatus;
      upstreamError.code = 'GHN_UPSTREAM_ERROR';
      upstreamError.data = responseData;
      throw upstreamError;
    }

    const error = new Error(responseData?.message || `GHN API error: ${res.status}`);
    error.status = httpStatus;
    error.statusCode = httpStatus;
    error.data = responseData;
    throw error;
  }
  return responseData;
};
