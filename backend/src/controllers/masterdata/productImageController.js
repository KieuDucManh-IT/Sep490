import multer from 'multer';
import {
  MAX_PRODUCT_IMAGE_MB, PRODUCT_IMAGE_MIME_TYPES, uploadProductImage,
} from '../../services/masterdata/productImageUploadService.js';
import { appError } from '../../services/warehouse/shared/errors.js';

const receiveFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PRODUCT_IMAGE_MB * 1024 * 1024, files: 1 },
  /**
   * Kiểm tra định dạng tệp tải lên của Multer chỉ cho phép ảnh JPG, PNG hoặc WEBP
   */
  fileFilter(req, file, callback) {
    if (PRODUCT_IMAGE_MIME_TYPES.includes(file.mimetype)) callback(null, true);
    else callback(appError('Chỉ chấp nhận ảnh JPG, PNG hoặc WEBP.'));
  },
}).single('file');

/**
 * Chuyển đổi lỗi tải ảnh sản phẩm sang thông báo tiếng Việt thân thiện với người dùng
 */
const uploadMessage = (error) => {
  if (error.statusCode) return error.message;
  if (error.code === 'LIMIT_FILE_SIZE') return `Ảnh sản phẩm không được vượt quá ${MAX_PRODUCT_IMAGE_MB} MB.`;
  return 'Dữ liệu tải ảnh không hợp lệ.';
};

/** Đọc một file ảnh (field `file`) vào bộ nhớ; lỗi trả về câu riêng của ảnh sản phẩm. */
export const receiveProductImage = (req, res, next) => receiveFile(req, res, (error) => {
  if (!error) return next();
  const status = error.statusCode || (error.code === 'LIMIT_FILE_SIZE' ? 413 : 400);
  return res.status(status).json({ success: false, message: uploadMessage(error) });
});

/** POST /api/warehouse/masterdata/products/images */
export const uploadProductImageHandler = async (req, res, next) => {
  try {
    res.status(201).json({ success: true, data: await uploadProductImage(req.file) });
  } catch (error) {
    if (!error.statusCode) return next(error);
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
};
