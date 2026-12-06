import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import { uploadToCloudinary } from '../../config/cloudinary.js';
import { validationError } from '../../validations/shop/shopValidation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_UPLOADS_ROOT = path.resolve(__dirname, '..', '..', '..', 'uploads', 'shops');

/**
 * [UC-12 / UC-13] Xử lý tối ưu hóa và lưu trữ ảnh Logo/Banner chi nhánh (được gọi từ shopController.uploadShopImage).
 * - Route đầu vào: POST /api/shops/upload-image
 * 1. Kiểm tra file buffer tồn tại và dung lượng tối đa 10MB.
 * 2. Nén và định cỡ bằng Sharp (WebP chất lượng 85%):
 *    - Logo chi nhánh (avatar): 512x512 pixels (fit cover).
 *    - Ảnh bìa cửa hàng (banner): 1920x1080 pixels (fit inside).
 * 3. Tải lên dịch vụ lưu trữ đám mây Cloudinary (uploadToCloudinary).
 * 4. Tự động dự phòng lưu cục bộ (/uploads/shops/...) nếu Cloudinary lỗi/mất mạng.
 * - Bước tiếp theo: Trả về { success, url, public_id, message } cho controller trả về FE.
 */
export const processAndUploadShopMedia = async ({ file, imageType = 'avatar', host = 'localhost:5001', protocol = 'http' }) => {
  if (!file || !file.buffer) {
    throw validationError('Vui lòng chọn file hình ảnh hợp lệ (JPG, PNG, WEBP).', 400);
  }

  const maxSizeBytes = 10 * 1024 * 1024;
  if (file.buffer.length > maxSizeBytes) {
    throw validationError('Dung lượng ảnh vượt quá giới hạn 10MB.', 413);
  }

  const normalizedType = imageType === 'banner' ? 'banner' : 'avatar';
  let processedBuffer = file.buffer;
  let uploadMimeType = file.mimetype || 'image/jpeg';

  // 1. Tối ưu nén ảnh bằng Sharp
  try {
    if (normalizedType === 'avatar') {
      processedBuffer = await sharp(file.buffer)
        .rotate()
        .resize(512, 512, { fit: 'cover' })
        .webp({ quality: 85 })
        .toBuffer();
    } else {
      processedBuffer = await sharp(file.buffer)
        .rotate()
        .resize(1920, 1080, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
    }
    uploadMimeType = 'image/webp';
  } catch (sharpError) {
    console.warn('[processAndUploadShopMedia] Sharp optimization warning, using original buffer:', sharpError.message);
    processedBuffer = file.buffer;
  }

  // 2. Tải lên Cloudinary
  try {
    const uploadResult = await uploadToCloudinary(
      processedBuffer,
      {
        folder: `vestora/shops/${normalizedType}`,
        public_id: `${Date.now()}-${crypto.randomUUID()}`,
      },
      uploadMimeType
    );

    return {
      success: true,
      url: uploadResult.secure_url,
      public_id: uploadResult.public_id,
      message: 'Tải ảnh lên thành công!',
    };
  } catch (cloudError) {
    console.warn('[processAndUploadShopMedia] Cloudinary upload unavailable, falling back to local uploads:', cloudError.message);

    // 3. Fallback: Lưu vào thư mục uploads của backend (khớp với express.static trong server.js bất kể cwd)
    try {
      const uploadDir = path.join(BACKEND_UPLOADS_ROOT, normalizedType);
      await fs.promises.mkdir(uploadDir, { recursive: true });

      const extMap = {
        'image/webp': 'webp',
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
      };
      const fileExtension = extMap[String(uploadMimeType || '').toLowerCase()] || 'jpg';
      const fileName = `${Date.now()}-${crypto.randomUUID()}.${fileExtension}`;
      const filePath = path.join(uploadDir, fileName);

      await fs.promises.writeFile(filePath, processedBuffer);

      const localUrl = `${protocol}://${host}/uploads/shops/${normalizedType}/${fileName}`;

      return {
        success: true,
        url: localUrl,
        message: 'Tải ảnh lên máy chủ thành công!',
      };
    } catch (localError) {
      console.error('[processAndUploadShopMedia] Local storage save also failed:', localError.message);
      throw validationError(
        cloudError.message || 'Không thể tải ảnh lên dịch vụ lưu trữ. Vui lòng thử lại sau.',
        502
      );
    }
  }
};
