import {
  SAMPLE_MODELS,
  createDecartToken,
  createWebcamTryOnSession,
  endIkawnSession,
  executePhotoTryOn,
  getWebcamProviderStatus,
} from '../services/tryOnService.js';

/**
 * Lấy trạng thái các nhà cung cấp dịch vụ thử đồ AI qua webcam và tắt bộ nhớ đệm
 */
export function getWebcamProviders(_req, res) {
  res.set('Cache-Control', 'no-store');
  return res.json(getWebcamProviderStatus());
}

/**
 * Khởi tạo phiên thử đồ AI webcam với nhà cung cấp ưu tiên và hỗ trợ khóa idempotency
 */
export async function createWebcamSession(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const { provider, excludeProviders, capability, queue, idempotencyKey } = req.body || {};
    const headerIdempotencyKey = req.get('Idempotency-Key');

    const result = await createWebcamTryOnSession({
      preferredProvider: provider,
      excludeProviders,
      capability,
      queue,
      idempotencyKey: idempotencyKey || headerIdempotencyKey,
    });

    return res.json(result);
  } catch (error) {
    console.error('WEBCAM_TRYON_SESSION_ERROR', {
      status: error?.status || null,
      code: error?.code || null,
      failedProviders: error?.failedProviders || [],
      message: String(error?.message || '').slice(0, 500),
    });

    return res.status(error?.status || 502).json({
      code: error?.code || 'WEBCAM_TRYON_UNAVAILABLE',
      message: error?.message || 'Không khởi tạo được phiên thử đồ AI webcam.',
      failedProviders: error?.failedProviders || [],
    });
  }
}

/**
 * Đóng phiên thử đồ AI webcam của nhà cung cấp iKawn theo mã phiên
 */
export async function closeIkawnWebcamSession(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await endIkawnSession(req.body?.sessionId);
    return res.json(result);
  } catch (error) {
    return res.status(error?.status || 400).json({
      message: error?.message || 'Không đóng được phiên iKawn.',
    });
  }
}

/**
 * Cấp phát token phiên thử đồ ảo Decart cho client và ẩn khóa API khỏi thông báo lỗi
 */
export async function issueDecartToken(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const token = await createDecartToken();
    return res.json(token);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }

    const secret = process.env.DECART_API_KEY?.trim();
    const originalMessage = String(error?.message || 'Không có thông tin lỗi');
    const safeMessage = secret ? originalMessage.split(secret).join('[HIDDEN]') : originalMessage;

    console.error('DECART_TOKEN_ERROR', {
      code: error?.code || null,
      httpStatus: error?.data?.status ?? error?.status ?? null,
      message: safeMessage.slice(0, 1500),
      causeCode: error?.cause?.code || null,
    });

    return res.status(502).json({
      message: 'Không tạo được phiên Decart. Xem DECART_TOKEN_ERROR trong terminal backend.',
    });
  }
}

/**
 * Trả về danh sách người mẫu có sẵn phục vụ tính năng thử đồ ảo
 */
export function getSampleModels(req, res) {
  return res.json({
    success: true,
    data: SAMPLE_MODELS,
  });
}

/**
 * Xử lý yêu cầu ghép trang phục bằng AI từ ảnh tải lên và trả về kết quả
 */
export async function generatePhotoTryOn(req, res) {
  try {
    const data = await executePhotoTryOn({
      file: req.file,
      body: req.body,
    });
    return res.json({
      success: true,
      data,
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        success: false,
        message: err.message,
      });
    }
    console.error('[TryOnController] Lỗi generate try-on:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Lỗi xử lý ghép đồ AI, vui lòng thử lại sau.',
    });
  }
}
