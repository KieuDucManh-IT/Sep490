import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { authMiddleware, requireRoles } from '../middlewares/errorMiddleware.js';
import {
  calculateFeeHandler,
  createOutboundHandler,
  createReturnHandler,
  cancelShipmentHandler,
  getShipmentsByOrderHandler,
  getPrintTokenHandler,
  getProvincesHandler,
  getNewProvincesHandler,
  getDistrictsHandler,
  getWardsHandler,
  getNewWardsHandler,
  getWardsByProvinceHandler,
  ghnWebhookHandler,
  updateManualStatusHandler,
  simulateGhnHandler,
  uploadProofHandler,
  trackShipmentHandler,
} from '../controllers/shipping/shipmentController.js';

const router = express.Router();

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

// 1. Webhook tiếp nhận sự kiện từ GHN (bảo vệ bởi secret token URL / query / header)
router.post('/webhook/ghn/:secretKey', ghnWebhookHandler);
router.post('/webhook/ghn', ghnWebhookHandler);

// [UC-53] Giới hạn tần suất gọi API tra cứu danh mục hành chính (tối đa 120 lượt / phút / IP).
const masterDataLimiter = rateLimit({
  windowMs: 60000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Quá nhiều yêu cầu tra cứu địa giới hành chính. Vui lòng thử lại sau ít phút.',
  },
});

// 2. Tra cứu địa giới hành chính GHN (công khai / phục vụ khách hàng checkout tra cứu địa chỉ)
router.use('/master-data', masterDataLimiter);
// [UC-53] GET /api/shipping/master-data/provinces: Lấy danh sách Tỉnh/Thành GHN v2 -> shipmentController.getProvincesHandler.
router.get('/master-data/provinces', getProvincesHandler);
router.get('/master-data/provinces-new', getNewProvincesHandler);
// [UC-53] GET /api/shipping/master-data/districts/:provinceId: Lấy Quận/Huyện GHN v2 theo Tỉnh -> getDistrictsHandler.
router.get('/master-data/districts/:provinceId', getDistrictsHandler);
// [UC-53] GET /api/shipping/master-data/wards/:districtId: Lấy Phường/Xã GHN v2 theo Quận -> getWardsHandler.
router.get('/master-data/wards/:districtId', getWardsHandler);
router.get('/master-data/wards-new/:provinceId', getNewWardsHandler);
// [UC-53] GET /api/shipping/master-data/wards-by-province/:provinceId: Tra toàn bộ Phường/Xã theo Tỉnh (v2 fallback) -> getWardsByProvinceHandler.
router.get('/master-data/wards-by-province/:provinceId', getWardsByProvinceHandler);

// 3. Tra cứu tiến trình vận chuyển cho người dùng đã xác thực (Customer chính chủ hoặc Quản lý)
router.get('/track/:trackingCode', authMiddleware, trackShipmentHandler);

// 4. [UC-53] POST /api/shipping/create-return: Tạo vận đơn thu hồi đồ thuê/trả hàng qua GHN (Customer chính chủ hoặc Branch Manager) -> createReturnHandler.
router.post(
  '/create-return',
  authMiddleware,
  requireRoles('customer', 'branch_manager'),
  createReturnHandler
);

// 5. Các API nghiệp vụ nội bộ bảo vệ bởi auth & role nhân viên / quản lý
router.use(authMiddleware);

// [UC-53] GET /api/shipping/order/:orderType/:orderId: Xem danh sách vận đơn theo đơn bán/đơn thuê -> getShipmentsByOrderHandler.
router.get(
  '/order/:orderType/:orderId',
  requireRoles('branch_manager', 'shop_owner', 'owner', 'admin'),
  getShipmentsByOrderHandler
);
// [UC-53] GET /api/shipping/print-token/:trackingCode: Sinh token & link in phiếu gửi A5 GHN -> getPrintTokenHandler.
router.get(
  '/print-token/:trackingCode',
  requireRoles('branch_manager', 'shop_owner', 'owner', 'admin'),
  getPrintTokenHandler
);

// Giả lập GHN sandbox & toàn bộ nghiệp vụ thao tác vận đơn: CHỈ CHO PHÉP Branch Manager
router.use(requireRoles('branch_manager'));

router.post('/dev/simulate-ghn', simulateGhnHandler);
// [UC-53] POST /api/shipping/calculate-fee: Tính cước dự kiến GHN -> validateShippingInput(calculateFeeSchema) -> shipmentService.previewShippingFee().
router.post('/calculate-fee', calculateFeeHandler);
// [UC-53] POST /api/shipping/create-outbound: Tạo vận đơn giao đi GHN -> validateShippingInput(createOutboundSchema) -> shipmentService.createOutboundShipment().
router.post('/create-outbound', createOutboundHandler);
// [UC-53] PUT /api/shipping/:id/cancel: Hủy vận đơn trên GHN và cập nhật trạng thái cancelled -> cancelShipmentHandler.
router.put('/:id/cancel', cancelShipmentHandler);
router.put('/:id/manual-status', updateManualStatusHandler);
router.post('/upload-proof', proofUpload.single('image'), uploadProofHandler);

export default router;

