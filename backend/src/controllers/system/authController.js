import {
  register as registerAccount,
  verifyRegisterOtp as verifyRegistration,
  login as loginAccount,
  loginGoogle as loginGoogleAccount,
  toPublicUser,
  forgotPassword as requestPasswordReset,
  verifyForgotPasswordOtp as verifyPasswordResetOtp,
  resetPassword as resetAccountPassword,
  changePassword as changeAccountPassword,
  updateAvatar as updateAccountAvatar,
  updateProfile as updateAccountProfile,
} from "../../services/authService.js";

const COOKIE_NAME = "vestora_token";
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60 * 1000;

/**
 * Tạo cấu hình bảo mật cookie httpOnly, secure và sameSite phù hợp với môi trường kết nối
 */
function cookieOptions(req) {
  const isSecure =
    process.env.NODE_ENV === "production" ||
    Boolean(req?.secure) ||
    req?.get?.("x-forwarded-proto") === "https";

  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? "none" : "lax",
    path: "/",
  };
}

/**
 * Tiếp nhận yêu cầu đăng ký tài khoản mới và gửi mã xác thực OTP
 */
export async function register(req, res, next) {
  try {
    const result = await registerAccount(req.body);
    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Xác thực mã OTP đăng ký để hoàn tất tạo tài khoản người dùng mới
 */
export async function verifyRegisterOtp(req, res, next) {
  try {
    const result = await verifyRegistration(req.body);
    return res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Xác thực đăng nhập tài khoản, thiết lập cookie phiên và trả về token cùng thông tin người dùng
 */
export async function login(req, res, next) {
  try {
    const result = await loginAccount(req.body);

    res.cookie(COOKIE_NAME, result.token, {
      ...cookieOptions(req),
      maxAge: COOKIE_MAX_AGE,
    });

    res.set("Cache-Control", "no-store");

    return res.status(200).json({
      message: "Đăng nhập thành công",
      token: result.token,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Xác thực đăng nhập bằng Google, thiết lập cookie phiên và trả về token cùng thông tin người dùng
 */
export async function loginGoogle(req, res, next) {
  try {
    const result = await loginGoogleAccount(req.body);

    res.cookie(COOKIE_NAME, result.token, {
      ...cookieOptions(req),
      maxAge: COOKIE_MAX_AGE,
    });

    res.set("Cache-Control", "no-store");

    return res.status(200).json({
      message: "Đăng nhập Google thành công",
      token: result.token,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Gia hạn cookie phiên nếu có và trả về thông tin công khai của người dùng đang đăng nhập
 */
export function getMe(req, res) {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (cookieToken) {
    res.cookie(COOKIE_NAME, cookieToken, {
      ...cookieOptions(req),
      maxAge: COOKIE_MAX_AGE,
    });
  }

  res.set("Cache-Control", "no-store");

  return res.status(200).json({
    user: toPublicUser(req.user),
  });
}

/**
 * Xóa cookie phiên đăng nhập trên trình duyệt và tắt bộ nhớ đệm phản hồi
 */
export function logout(req, res) {
  res.clearCookie(COOKIE_NAME, cookieOptions(req));

  res.set("Cache-Control", "no-store");

  return res.status(200).json({
    message: "Đăng xuất thành công",
  });
}

/**
 * Tiếp nhận yêu cầu quên mật khẩu và gửi mã OTP đặt lại mật khẩu
 */
export async function forgotPassword(req, res, next) {
  try {
    const result = await requestPasswordReset(req.body);

    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Xác thực mã OTP phục vụ quy trình đặt lại mật khẩu tài khoản
 */
export async function verifyForgotPasswordOtp(req, res, next) {
  try {
    const result = await verifyPasswordResetOtp(req.body);

    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Đặt lại mật khẩu mới cho tài khoản và xóa cookie đăng nhập hiện tại
 */
export async function resetPassword(req, res, next) {
  try {
    const result = await resetAccountPassword(req.body);

    // Xóa cookie đăng nhập của trình duyệt đang đặt lại mật khẩu.
    res.clearCookie(COOKIE_NAME, cookieOptions(req));
    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Đổi mật khẩu cho người dùng đang đăng nhập và ngăn lưu bộ nhớ đệm
 */
export async function changePassword(req, res, next) {
  try {
    const result = await changeAccountPassword(
      req.user._id,
      req.body
    );

    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Cập nhật ảnh đại diện mới từ tệp tải lên cho người dùng hiện tại
 */
export async function updateAvatar(req, res, next) {
  try {
    const result = await updateAccountAvatar(
      req.user._id,
      req.file
    );

    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * Cập nhật thông tin hồ sơ cá nhân của người dùng đang đăng nhập
 */
export async function updateProfile(req, res, next) {
  try {
    const result = await updateAccountProfile(
      req.user._id,
      req.body
    );

    res.set("Cache-Control", "no-store");

    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
}
