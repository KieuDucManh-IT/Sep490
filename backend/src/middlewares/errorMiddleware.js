import jwt from "jsonwebtoken";
import User from "../models/system/User.js";

async function resolveAuthenticatedUser(req) {
  const authHeader = req.get?.('Authorization') || req.headers?.authorization || '';
  const headerToken =
    typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)
      ? authHeader.replace(/^Bearer\s+/i, '').trim()
      : null;
  const cookieToken = req.cookies?.vestora_token || null;

  // Lấy danh sách các token ứng viên (ưu tiên token hợp lệ từ Cookie hoặc Header)
  const candidateTokens = [headerToken, cookieToken].filter(
    (t) => t && typeof t === 'string' && t !== 'undefined' && t !== 'null'
  );

  if (candidateTokens.length === 0) {
    return { status: 401, message: "Bạn chưa đăng nhập" };
  }

  if (!process.env.JWT_SECRET) {
    return { status: 500, message: "Server chưa cấu hình JWT_SECRET" };
  }

  let payload = null;
  for (const token of candidateTokens) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ["HS256"],
        issuer: "vestora",
        audience: "vestora-web",
      });
      if (typeof decoded.sub === "string" && /^[a-f0-9]{24}$/i.test(decoded.sub)) {
        payload = decoded;
        break; // Tìm thấy token hợp lệ
      }
    } catch {
      // Thử token tiếp theo (ví dụ cookie nếu header bị cũ/hết hạn)
    }
  }

  if (!payload) {
    return { status: 401, message: "Thông tin đăng nhập không hợp lệ hoặc đã hết hạn" };
  }

  const user = await User.findById(payload.sub);
  if (!user) {
    return { status: 401, message: "Tài khoản không còn tồn tại" };
  }
  if (user.Status !== "active") {
    return { status: 403, message: "Tài khoản đã bị vô hiệu hóa" };
  }
  return { status: 200, user };
}

export async function authMiddleware(req, res, next) {
  try {
    const result = await resolveAuthenticatedUser(req);
    if (!result.user) {
      return res.status(result.status).json({
        success: false,
        message: result.message,
      });
    }
    req.user = result.user;
    return next();
  } catch (error) {
    return next(error);
  }
}

/**
 * Xác thực tùy chọn cho endpoint công khai: gắn req.user nếu có JWT hợp lệ, bỏ qua nếu là khách chưa đăng nhập.
 */
export async function optionalAuthMiddleware(req, _res, next) {
  try {
    const result = await resolveAuthenticatedUser(req);
    req.user = result.user || null;
  } catch {
    req.user = null;
  }
  return next();
}

const normalizeRole = (r) => String(r || '').trim().toLowerCase().replace(/[\s_-]/g, '');

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Bạn chưa đăng nhập" });
    }
    const userRole = normalizeRole(req.user.Role || req.user.role);
    const normalizedAllowed = allowedRoles.map(normalizeRole);
    if (userRole !== "admin" && !normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: "Bạn không có quyền thực hiện thao tác này.",
      });
    }
    return next();
  };
}

export const requireRoles = requireRole;

/**
 * Kiểm tra chính xác role được phép (không cho Admin tự động bypass).
 * Dùng để tách biệt cổng Shipper giả lập khỏi các role nội bộ của hệ thống.
 */
export function requireExactRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Bạn chưa đăng nhập" });
    }
    const userRole = normalizeRole(req.user.Role || req.user.role);
    const normalizedAllowed = allowedRoles.map(normalizeRole);
    if (!normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: "Bạn không có quyền thực hiện thao tác này.",
      });
    }
    return next();
  };
}

export function requireShopOwnerOnly(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: "Bạn chưa đăng nhập" });
  }
  const userRole = normalizeRole(req.user.Role || req.user.role);
  if (!["shopowner", "owner", "admin"].includes(userRole)) {
    return res.status(403).json({
      success: false,
      message: "Chỉ Shop Owner mới có quyền cấu hình bảng giá và tiền cọc.",
    });
  }
  return next();
}

export function notFound(req, res) {
  return res.status(404).json({
    message: "API không tồn tại",
  });
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error.name === "MulterError") {
    return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      message:
        error.code === "LIMIT_FILE_SIZE"
          ? "Ảnh đại diện không được vượt quá 5 MB"
          : "Dữ liệu tải ảnh không hợp lệ",
    });
  }

  if (error.code === 11000) {
    return res.status(409).json({
      message: "Thông tin tài khoản đã tồn tại",
    });
  }

  if (error.name === "ValidationError") {
    const errorList = Object.values(error.errors || {}).map((item) => item.message).filter(Boolean);
    const message = errorList.length > 0 ? errorList.join("; ") : "Dữ liệu không hợp lệ";
    return res.status(400).json({
      success: false,
      message,
      errors: Object.values(error.errors || {}).map((item) => ({
        field: item.path,
        message: item.message,
      })),
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      message: "Dữ liệu JSON không hợp lệ",
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      message: "Dữ liệu gửi lên quá lớn",
    });
  }

  const status =
    Number.isInteger(error.status) &&
      error.status >= 400 &&
      error.status <= 599
      ? error.status
      : 500;

  // CHỈ log stack trace khi là lỗi máy chủ thực sự (status >= 500)
  // Các lỗi 4xx client thông thường (400, 401, 403, 404) không in stack trace gây rác log
  if (status >= 500) {
    console.error(
      `[LỖI SERVER ${status}] ${req.method} ${req.originalUrl || req.path}:`,
      error.stack || error.message
    );
  }

  return res.status(status).json({
    success: false,
    message: error.status === status
      ? error.message
      : "Có lỗi phía server. Vui lòng thử lại",
  });
}
