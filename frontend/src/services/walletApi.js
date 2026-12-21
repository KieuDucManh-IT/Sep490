const rawApiUrl = (
  process.env.REACT_APP_API_URL || "http://localhost:5001/api"
).trim().replace(/\/+$/, "");
const API_URL = rawApiUrl.endsWith("/api") ? rawApiUrl : `${rawApiUrl}/api`;

/**
 * Tạo tiêu đề HTTP kèm mã xác thực Bearer cho yêu cầu API ví
 */
function getWalletHeaders(method) {
  const headers = method === "GET" ? {} : { "Content-Type": "application/json" };
  try {
    const token = localStorage.getItem("token");
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Ignore storage access errors.
  }
  return headers;
}

/**
 * Thực hiện yêu cầu HTTP tới API ví với giới hạn thời gian và chuẩn hóa lỗi
 */
export async function walletRequest(path = "", options = {}) {
  const { method = "GET", body } = options;

  const controller = new AbortController();
  const timeout = path.endsWith("/send-otp") ? 65000 : 30000;
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(`${API_URL}/wallet${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
      headers: getWalletHeaders(method),
      ...(method === "GET"
        ? {}
        : { body: JSON.stringify(body || {}) }),
    });

    const data = await response.json().catch(() => null);

    if (!response.ok || !data) {
      throw Object.assign(
        new Error(
          data?.message || "Phản hồi từ hệ thống không hợp lệ."
        ),
        {
          status: response.status,
        }
      );
    }

    return data;
  } catch (error) {
    if (error.status) throw error;

    const hint = method === "GET"
      ? "Vui lòng tải lại sau."
      : "Kiểm tra email và lịch sử giao dịch trước khi thực hiện lại.";

    throw new Error(
      (controller.signal.aborted
        ? "Hệ thống phản hồi quá lâu. "
        : "Không kết nối được tới hệ thống. ") + hint
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gửi yêu cầu POST kèm dữ liệu tới API ví qua walletRequest
 */
export function walletPost(path, body = {}) {
  return walletRequest(path, {
    method: "POST",
    body,
  });
}