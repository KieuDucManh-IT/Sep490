/**
 * Shipper Routes (`/api/shipper`)
 * Toàn bộ endpoint dành riêng cho role `shipper`, tách hoàn toàn khỏi các router của Branch Manager.
 */

import express from 'express';
import multer from 'multer';
import { authMiddleware, requireExactRole } from '../middlewares/errorMiddleware.js';
import {
  listShipperShipmentsHandler,
  simulateGhnHandler,
  updateManualStatusHandler,
  uploadProofHandler,
  simulateRentalReturnHandler,
  simulateSalesReturnHandler,
} from '../controllers/shipper/shipperController.js';

const router = express.Router();

const ALLOWED_PROOF_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  /**
   * Kiểm tra định dạng ảnh minh chứng giao hàng tải lên, chỉ chấp nhận JPG, PNG hoặc WEBP
   */
  fileFilter(req, file, callback) {
    if (!ALLOWED_PROOF_MIME_TYPES.has(file.mimetype)) {
      return callback(
        Object.assign(
          new Error('Chỉ chấp nhận ảnh minh chứng định dạng JPG, PNG hoặc WEBP'),
          { status: 400 }
        )
      );
    }
    return callback(null, true);
  },
});

// Áp dụng xác thực và khóa cứng role `shipper` dùng chung cho mọi route bên dưới (Admin cũng không bypass).
router.use(authMiddleware, requireExactRole('shipper'));

router.get('/shipments', listShipperShipmentsHandler);
router.post('/ghn/simulate', simulateGhnHandler);
router.put('/shipments/:id/manual-status', updateManualStatusHandler);
router.post('/upload-proof', proofUpload.single('image'), uploadProofHandler);
router.post('/rental-returns/:id/simulate', simulateRentalReturnHandler);
router.post('/sales-orders/:id/return-simulate', simulateSalesReturnHandler);

export default router;

