import { randomUUID } from 'node:crypto';

const ERROR_CATALOG = {
  ERR_UNAUTHORIZED: [401, 'Vui lòng đăng nhập.'],
  ERR_FORBIDDEN: [403, 'Bạn không có quyền truy cập yêu cầu thuê.'],
  ERR_VALIDATION_FAILED: [400, 'Thông tin yêu cầu thuê không hợp lệ.'],
  ERR_NOT_FOUND: [404, 'Không tìm thấy yêu cầu thuê.'],
  ERR_PRICE_CHANGED: [409, 'Giá đã thay đổi. Vui lòng lấy báo giá mới và xác nhận lại.'],
  ERR_IDEMPOTENCY_CONFLICT: [409, 'Định danh đã được dùng cho nội dung yêu cầu khác.'],
  ERR_BRANCH_UNAVAILABLE: [422, 'Chi nhánh tiếp nhận không còn hoạt động.'],
  ERR_ITEM_INACTIVE: [422, 'Sản phẩm hoặc biến thể không còn hoạt động.'],
  ERR_ITEM_TYPE_MISMATCH: [400, 'Sản phẩm không hỗ trợ cho thuê.'],
  ERR_ITEM_NOT_FOUND: [404, 'Không tìm thấy sản phẩm hoặc biến thể trong yêu cầu.'],
  ERR_INVALID_PRICE: [400, 'Giá hoặc tiền cọc không hợp lệ.'],
  ERR_INVALID_QUANTITY: [400, 'Số lượng yêu cầu thuê không hợp lệ.'],
  ERR_INVALID_DATES: [400, 'Kỳ thuê không hợp lệ.'],
  ERR_REQUEST_RETRY: [503, 'Chưa xác định được kết quả. Vui lòng gửi lại cùng mã và nội dung yêu cầu.'],
  ERR_ASSESSMENT_UNAVAILABLE: [503, 'Chưa thể kiểm tra khả năng đáp ứng. Vui lòng thử lại sau.'],
  ERR_DELIVERY_RISK_NOT_ACCEPTED: [422, 'Vui lòng xác nhận cảnh báo giao trễ trước khi thanh toán.'],
  ERR_WALLET_UNAVAILABLE: [409, 'Vui lòng thiết lập hoặc mở khóa ví trước khi thanh toán.'],
  ERR_INSUFFICIENT_WALLET_BALANCE: [409, 'Ví không đủ tiền thuê và cọc. Vui lòng nạp thêm.'],
};

/**
 * Trả về phản hồi lỗi chuẩn hóa kèm mã lỗi, thông điệp và request_id cho luồng yêu cầu thuê
 */
export function sendRequestError(req, res, error) {
  const entry = ERROR_CATALOG[error?.code];
  const [status, message] = entry || [500, null];
  return res.status(status).json({
    success: false,
    error_code: entry ? error.code : 'ERR_REQUEST_UNAVAILABLE',
    message: entry ? message : 'Không thể xử lý yêu cầu thuê. Vui lòng thử lại với cùng mã yêu cầu.',
    request_id: req.rentalRequestId || (req.rentalRequestId = randomUUID()),
    timestamp: new Date().toISOString(),
    ...(entry && error?.noWrite === true ? { noWrite: true } : {}),
  });
}

/**
 * Middleware bọc res.json để chuẩn hóa phản hồi lỗi 401 hoặc 403 chưa có error_code
 */
export function wrapLegacyAuthResponse(req, res, next) {
  const json = res.json;
  /**
   * Ghi đè res.json nhằm chuyển đổi các phản hồi lỗi xác thực cũ sang định dạng chuẩn
   */
  res.json = function (body) {
    if (res.statusCode >= 400 && body && !body.error_code) {
      res.json = json;
      return sendRequestError(req, res, {
        code: res.statusCode === 401 ? 'ERR_UNAUTHORIZED' : 'ERR_FORBIDDEN',
      });
    }
    return json.call(this, body);
  };
  next();
}
