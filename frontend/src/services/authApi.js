const rawApiUrl = (
  process.env.REACT_APP_API_URL || "http://localhost:5000/api"
).replace(/\/+$/, "");
const API_URL = rawApiUrl.endsWith("/api") ? rawApiUrl : `${rawApiUrl}/api`;

/**
 * Tạo header yêu cầu xác thực kèm Bearer token đọc an toàn từ localStorage
 */
function getAuthHeaders(baseHeaders = {}) {
  const headers = { ...baseHeaders };
  try {
    const token = localStorage.getItem("token");
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Trình duyệt có thể chặn localStorage ở chế độ riêng tư nghiêm ngặt.
  }
  return headers;
}

/**
 * Gửi yêu cầu fetch tới API xác thực với cookie phiên và chuẩn hóa lỗi kết nối hoặc HTTP
 */
async function request(path, { method = "GET", body } = {}) {
  let response;

  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      credentials: "include",
      cache: "no-store",
      headers: getAuthHeaders(
        body === undefined ? {} : { "Content-Type": "application/json" }
      ),
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(
      "Không kết nối được backend. Kiểm tra server và cấu hình CORS."
    );
  }

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      "Backend trả về dữ liệu không hợp lệ. Kiểm tra địa chỉ API."
    );
  }

  if (!response.ok) {
    const error = new Error(
      data.message || "Yêu cầu không thành công"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Gửi yêu cầu POST kèm dữ liệu JSON tới đường dẫn API xác thực
 */
function post(path, body) {
  return request(path, {
    method: "POST",
    body,
  });
}

// Giữ chức năng đăng ký.
export async function requestRegisterOtp(formData) {
  const data = await post("/auth/register", formData);

  if (!data.email || !data.challengeId) {
    throw new Error(
      "Backend chưa trả về thông tin xác minh OTP"
    );
  }

  return data;
}

/**
 * Gửi mã OTP xác thực đăng ký tài khoản và kiểm tra dữ liệu người dùng trả về từ máy chủ
 */
export async function verifyRegisterOtp(payload) {
  const data = await post("/auth/register/verify-otp", payload);

  if (!data.user?.id) {
    throw new Error(
      "Chưa nhận được xác nhận tạo tài khoản từ backend"
    );
  }

  return data;
}

// Đăng nhập không OTP.
export async function loginApi(email, password) {
  const data = await post("/auth/login", {
    email,
    password,
  });

  if (!data.user?.id) {
    throw new Error(
      "Backend chưa trả về thông tin tài khoản"
    );
  }

  return data;
}

/**
 * Gọi API lấy thông tin tài khoản đang đăng nhập kèm cookie phiên và token xác thực
 */
export async function getMeApi() {
  const response = await fetch(`${API_URL}/auth/me`, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    headers: getAuthHeaders(),
  });

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(
      data.message || "Không lấy được thông tin đăng nhập"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Gửi yêu cầu đăng xuất tài khoản khỏi phiên làm việc hiện tại
 */
export function logoutApi() {
  return post("/auth/logout", {});
}

/**
 * Gửi credential đăng nhập Google lên máy chủ để xác thực và tổng hợp thông báo lỗi nếu thất bại
 */
export async function loginGoogleApi(credential) {
  const response = await fetch(`${API_URL}/auth/google`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ credential }),
  });

  const data = await response.json();

  if (!response.ok) {
    const details = Array.isArray(data.errors)
      ? data.errors
        .map((item) => `${item.field}: ${item.message}`)
        .join("; ")
      : "";

    const error = new Error(
      details ||
      data.message ||
      "Đăng nhập Google thất bại"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Gửi yêu cầu POST phục vụ quy trình khôi phục mật khẩu và tổng hợp chi tiết lỗi xác thực
 */
async function passwordRecoveryRequest(path, body) {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await response.json();

  if (!response.ok) {
    const details = Array.isArray(data.errors)
      ? data.errors.map((item) => item.message).join("; ")
      : "";

    const error = new Error(
      details || data.message || "Không thực hiện được yêu cầu"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Gửi email yêu cầu cấp mã OTP khôi phục mật khẩu quên
 */
export function forgotPasswordApi(email) {
  return passwordRecoveryRequest("/auth/forgot-password", {
    email,
  });
}

/**
 * Gửi email, mã phiên thử thách và mã OTP để xác minh yêu cầu đặt lại mật khẩu
 */
export function verifyForgotPasswordOtpApi(
  email,
  challengeId,
  otp
) {
  return passwordRecoveryRequest(
    "/auth/forgot-password/verify-otp",
    {
      email,
      challengeId,
      otp,
    }
  );
}

/**
 * Gửi email, token đặt lại và mật khẩu mới để hoàn tất đặt lại mật khẩu
 */
export function resetPasswordApi(
  email,
  resetToken,
  password,
  confirmPassword
) {
  return passwordRecoveryRequest("/auth/reset-password", {
    email,
    resetToken,
    password,
    confirmPassword,
  });
}

/**
 * Gửi mật khẩu hiện tại và mật khẩu mới để đổi mật khẩu cho tài khoản đang đăng nhập
 */
export async function changePasswordApi(
  currentPassword,
  newPassword,
  confirmNewPassword
) {
  const response = await fetch(`${API_URL}/auth/change-password`, {
    method: "POST",
    credentials: "include",
    headers: getAuthHeaders({
      "Content-Type": "application/json",
    }),
    body: JSON.stringify({
      currentPassword,
      newPassword,
      confirmNewPassword,
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    const details = Array.isArray(data.errors)
      ? data.errors.map((item) => item.message).join("; ")
      : "";

    const error = new Error(
      details || data.message || "Không thể đổi mật khẩu"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Tải tệp ảnh đại diện mới lên máy chủ qua FormData bằng yêu cầu PATCH
 */
export async function updateAvatarApi(file) {
  const formData = new FormData();
  formData.append("avatar", file);

  const response = await fetch(`${API_URL}/auth/avatar`, {
    method: "PATCH",
    credentials: "include",
    headers: getAuthHeaders(),
    body: formData,
  });

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(
      data.message || "Không cập nhật được ảnh đại diện"
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * Gửi dữ liệu cập nhật thông tin hồ sơ cá nhân qua yêu cầu PATCH
 */
export function updateProfileApi(payload) {
  return request("/auth/profile", {
    method: "PATCH",
    body: payload,
  });
}