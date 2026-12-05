import {
  SAMPLE_MODELS,
  createDecartToken,
  executePhotoTryOn,
} from '../services/tryOnService.js';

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

export function getSampleModels(req, res) {
  return res.json({
    success: true,
    data: SAMPLE_MODELS,
  });
}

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
