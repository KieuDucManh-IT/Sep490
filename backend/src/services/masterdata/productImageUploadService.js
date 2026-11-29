import crypto from 'crypto';
import sharp from 'sharp';
import { uploadToCloudinary } from '../../config/cloudinary.js';
import { appError } from '../warehouse/shared/errors.js';

export const MAX_PRODUCT_IMAGE_MB = 10;
export const PRODUCT_IMAGE_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SIDE_PX = 2000;

/**
 * Nén ảnh sản phẩm sang WebP (cạnh dài tối đa 2000px) rồi tải lên Cloudinary; trả về URL để lưu vào ProductImage.
 * Không lưu tạm ở máy chủ khi Cloudinary lỗi: DB dùng chung nên URL cục bộ sẽ hỏng ở máy khác.
 * @param {{ buffer: Buffer }} file file từ multer memoryStorage
 * @param {{ upload?: typeof uploadToCloudinary }} [deps] thay được khi test
 * @returns {Promise<{ url: string, publicId: string }>}
 */
export const uploadProductImage = async (file, { upload = uploadToCloudinary } = {}) => {
  if (!file?.buffer?.length) throw appError('Vui lòng chọn file ảnh sản phẩm.');
  let buffer;
  try {
    buffer = await sharp(file.buffer)
      .rotate()
      .resize(MAX_SIDE_PX, MAX_SIDE_PX, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw appError('File không phải ảnh hợp lệ hoặc đã bị hỏng.');
  }
  try {
    const result = await upload(buffer, { folder: 'vestora/products', public_id: `${Date.now()}-${crypto.randomUUID()}` }, 'image/webp');
    return { url: result.secure_url, publicId: result.public_id };
  } catch (error) {
    console.error('[uploadProductImage] Cloudinary:', error?.message || error);
    throw appError('Không tải được ảnh lên Cloudinary. Vui lòng thử lại sau.', 502);
  }
};
