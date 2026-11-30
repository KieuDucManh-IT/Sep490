// Phần dùng chung của các controller kho: trả kết quả và trả lỗi theo một khuôn duy nhất.

// Trả kết quả thành công.
export const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

// Lỗi nghiệp vụ (có statusCode) trả thẳng câu báo cho người dùng.
// Lỗi trùng khóa của MongoDB chỉ đổi thành 409 khi module có câu báo riêng; còn lại để middleware lỗi xử lý.
export const sendError = (error, res, next, { duplicateMessage } = {}) => {
  if (error.statusCode) {
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
  if (error.code === 11000 && duplicateMessage) {
    return res.status(409).json({ success: false, message: duplicateMessage });
  }
  return next(error);
};

// Bọc một handler để không phải viết try/catch ở từng controller.
export const asyncHandler = (handler, errorOptions) => async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (error) {
    sendError(error, res, next, errorOptions);
  }
};
