import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { authMiddleware } from '../middlewares/errorMiddleware.js';
import {
  closeIkawnWebcamSession,
  createWebcamSession,
  generatePhotoTryOn,
  getSampleModels,
  getWebcamProviders,
  issueDecartToken,
} from '../controllers/tryOnController.js';
import tryOnVideoRoutes from './tryOnVideoRoutes.js';

const router = express.Router();

// 1. VIDEO TRY-ON ROUTES (DECART AI + IKAWN MIRROR BACKUP)
router.use('/videos', tryOnVideoRoutes);

const limiter = rateLimit({
  windowMs: 60_000,
  max: 5,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: 'Bạn đã mở nhiều phiên thử đồ. Hãy chờ một phút.',
  },
});

const webcamSessionLimiter = rateLimit({
  windowMs: 60_000,
  max: 12,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: 'Bạn đã mở nhiều phiên thử đồ. Hãy chờ một phút.',
  },
});

router.post('/token', authMiddleware, limiter, issueDecartToken);
router.get('/webcam/providers', authMiddleware, getWebcamProviders);
router.post('/webcam/session', authMiddleware, webcamSessionLimiter, createWebcamSession);
router.post('/webcam/ikawn/end', authMiddleware, closeIkawnWebcamSession);

// 2. PHOTO TRY-ON ROUTES (IDM-VTON)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Chỉ chấp nhận file định dạng ảnh (JPEG, PNG, WEBP)'));
    }
  },
});

router.get('/sample-models', getSampleModels);
router.post('/generate', authMiddleware, upload.single('photo'), generatePhotoTryOn);

export default router;
