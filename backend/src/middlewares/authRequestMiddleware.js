/**
 * Trả về danh sách origin frontend hợp lệ (đã chuẩn hóa bỏ dấu `/` ở cuối).
 */
export function getAllowedOrigins() {
  const raw = [
    ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(",") : []),
    ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(",") : []),
  ]
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  return raw.length > 0 ? Array.from(new Set(raw)) : ["http://localhost:3000"];
}

/**
 * Kiểm tra header Origin có thuộc danh sách origin được phép hay không.
 */
export function isOriginAllowed(origin) {
  if (!origin) return false;
  const normalized = String(origin).trim().replace(/\/+$/, "");
  return getAllowedOrigins().includes(normalized);
}

/**
 * Kiểm tra nguồn Origin hợp lệ và bắt buộc định dạng application/json cho request xác thực
 */
export default function authRequestMiddleware(req, res, next) {
  const origin = req.get("Origin");

  if (origin && !isOriginAllowed(origin)) {
    return res.status(403).json({
      message: "Nguồn yêu cầu không được phép",
    });
  }

  if (!req.is("application/json")) {
    return res.status(415).json({
      message: "Request phải sử dụng application/json",
    });
  }

  next();
}