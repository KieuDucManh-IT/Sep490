// Tạo lỗi kèm mã HTTP để controller trả về cho người dùng
export const appError = (message, statusCode = 400, code) => {
  const error = new Error(message);
  error.status = statusCode;
  error.statusCode = statusCode;
  if (code !== undefined) error.code = code;
  return error;
};
