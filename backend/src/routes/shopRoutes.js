import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import {
  getShopApplications,
  toggleSuspendShop,
  getShopStats,
  getShopById,
  getMyShop,
  getAssignedBranch,
  getBranchPerformanceReport,
  updateShopAddress,
  updateShopInfo,
  reverseGeocodeAddress,
  createBranch,
  assignManager,
  deleteBranch,
  getBranchManagers,
  uploadShopImage,
} from '../controllers/shop/shopController.js';
import {
  getMyPolicy,
  createPolicy,
  updateMyPolicy,
  updatePolicyByKey,
  deletePolicy,
  getPublicPolicies,
} from '../controllers/shop/businessPolicyController.js';
import {
  authMiddleware,
  requireRole,
  requireExactRole,
} from '../middlewares/errorMiddleware.js';
import { ownerPerformanceAuthentication, getOwnerPerformanceReportController } from '../controllers/shop/owner-performance-controller.js';
import { Shop } from '../models/shop/Shop.js';

const router = express.Router();

const reverseGeocodeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Quá nhiều yêu cầu giải mã tọa độ, vui lòng thử lại sau 1 phút.',
  },
});

/**
 * Kiểm tra định dạng tệp ảnh chi nhánh tải lên, chỉ cho phép JPG, PNG hoặc WEBP
 */
export const shopFileFilter = (req, file, cb) => {
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
  if (!allowed.includes(file.mimetype)) {
    return cb(
      Object.assign(new Error('Chỉ chấp nhận file ảnh định dạng JPG, PNG hoặc WEBP'), {
        status: 400,
      })
    );
  }
  cb(null, true);
};

// [UC-12 / UC-13] Cấu hình Multer nhận tối đa 1 file ảnh (JPG/PNG/WEBP, <= 10MB) vào RAM trước khi đưa sang Sharp xử lý.
const shopUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: shopFileFilter,
});

const shopUploadSingle = shopUpload.single('file');

/**
 * Chuẩn hóa phản hồi lỗi khi tải ảnh chi nhánh thất bại hoặc vượt giới hạn 10 MB
 */
export const handleShopUploadError = (error, res) => {
  if (error.name === 'MulterError') {
    const isTooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(isTooLarge ? 413 : 400).json({
      success: false,
      message: isTooLarge
        ? 'Dung lượng ảnh chi nhánh không được vượt quá 10 MB'
        : 'Dữ liệu tải ảnh không hợp lệ',
    });
  }
  return res.status(error.status || 400).json({
    success: false,
    message: error.message || 'Dữ liệu tải ảnh không hợp lệ',
  });
};

/**
 * Middleware tiếp nhận một ảnh chi nhánh qua Multer và chuyển lỗi sang bộ xử lý chuẩn
 */
export const receiveShopImage = (req, res, next) =>
  shopUploadSingle(req, res, (error) => {
    if (!error) return next();
    return handleShopUploadError(error, res);
  });

/**
 * [UC-12 / UC-13] POST /api/shops/upload-image
 * - Kiểm tra đăng nhập (authMiddleware) và quyền (admin, shop_owner, owner, branch_manager hoặc user đang là managerId của Shop).
 * - Bước tiếp theo: Multer đọc file vào req.file -> gọi controller uploadShopImage -> shopMediaService.processAndUploadShopMedia().
 */
router.post(
  '/upload-image',
  authMiddleware,
  async (req, res, next) => {
    const userRole = String(req.user?.Role || req.user?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (['shopowner', 'owner', 'branchmanager'].includes(userRole)) {
      return next();
    }
    try {
      const isAssigned = await Shop.exists({
        managerId: req.user._id,
        isDeleted: { $ne: true },
      });
      if (isAssigned) {
        return next();
      }
    } catch {
    }
    return res.status(403).json({
      success: false,
      message: 'Bạn không có quyền thực hiện thao tác này',
    });
  },
  receiveShopImage,
  uploadShopImage
);

/**
 * [UC-13] GET /api/shops/managers
 * - Chức năng: Lấy danh sách các tài khoản Quản lý chi nhánh (Branch Manager) chưa được gán chi nhánh để bổ nhiệm (ràng buộc 1:1).
 * - Bước tiếp theo: Xác thực quyền Admin/Owner -> gọi controller getBranchManagers -> shopBranchService.listEligibleBranchManagers().
 */
router.get(
  '/managers',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  getBranchManagers
);

/**
 * [UC-13] GET /api/shops/stats
 * - Chức năng: Lấy số liệu thống kê tổng quan chi nhánh theo trạng thái (ACTIVE, SUSPENDED, PENDING, REJECTED).
 * - Bước tiếp theo: Gọi controller getShopStats -> shopBranchService.getShopStatistics().
 */
router.get('/stats', authMiddleware, requireExactRole('shop_owner', 'owner'), getShopStats);

/**
 * [UC-13] GET /api/shops/my-shop
 * - Chức năng: Lấy thông tin gian hàng mặc định gắn với Shop Owner (hoặc theo query ownerId/managerId/branchId).
 * - Bước tiếp theo: Gọi controller getMyShop -> shopBranchService.resolveMyShopProfile().
 */
router.get('/my-shop', authMiddleware, requireExactRole('shop_owner', 'owner', 'branch_manager'), getMyShop);
/**
 * [UC-12] GET /api/shops/assigned-branch
 * - Chức năng: Lấy thông tin chi nhánh được phân công cho Branch Manager (hoặc nhánh mặc định của Owner/Admin).
 * - Bước tiếp theo: Xác thực + kiểm tra role -> gọi controller getAssignedBranch -> shopBranchService.resolveAssignedBranchForUser().
 */
router.get(
  '/assigned-branch',
  authMiddleware,
  requireExactRole('shop_owner', 'owner', 'branch_manager'),
  getAssignedBranch
);
router.get(
  '/reports/owner-performance',
  ownerPerformanceAuthentication,
  getOwnerPerformanceReportController
);
router.get(
  '/reports/branch-performance',
  authMiddleware,
  requireExactRole('branch_manager'),
  getBranchPerformanceReport
);
router.get('/reverse-geocode', reverseGeocodeLimiter, reverseGeocodeAddress);

// ==========================================
// [UC-15] CHÍNH SÁCH KINH DOANH CHUỖI (Chỉ Shop Owner)
// ==========================================
/**
 * [UC-15] GET /api/shops/policies/my-policy
 * - Chức năng: Lấy toàn bộ danh sách chính sách kinh doanh chuỗi (bao gồm chính sách đang tạm ẩn).
 * - Bước tiếp theo: Xác thực Shop Owner -> gọi businessPolicyController.getMyPolicy.
 */
router.get(
  '/policies/my-policy',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  getMyPolicy
);

/**
 * [UC-15] POST /api/shops/policies
 * - Chức năng: Tạo mới một chính sách kinh doanh chuỗi (BE tự sinh slug key duy nhất).
 * - Bước tiếp theo: Xác thực Shop Owner -> gọi businessPolicyController.createPolicy.
 */
router.post(
  '/policies',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  createPolicy
);

/**
 * [UC-15] PUT /api/shops/policies/my-policy
 * - Chức năng: Lưu hàng loạt cập nhật cho danh sách chính sách kinh doanh chuỗi.
 * - Bước tiếp theo: Xác thực Shop Owner -> gọi businessPolicyController.updateMyPolicy.
 */
router.put(
  '/policies/my-policy',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  updateMyPolicy
);

/**
 * [UC-15] PUT /api/shops/policies/:key
 * - Chức năng: Cập nhật một chính sách cụ thể theo ObjectId hoặc mã slug key.
 * - Bước tiếp theo: Xác thực Shop Owner -> gọi businessPolicyController.updatePolicyByKey.
 */
router.put(
  '/policies/:key',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  updatePolicyByKey
);

/**
 * [UC-15] DELETE /api/shops/policies/:key
 * - Chức năng: Xóa chính sách kinh doanh theo ObjectId hoặc slug key.
 * - Bước tiếp theo: Xác thực Shop Owner -> gọi businessPolicyController.deletePolicy.
 */
router.delete(
  '/policies/:key',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  deletePolicy
);
/**
 * [UC-71] GET /api/shops/policies/public
 * - Chức năng: Endpoint công khai (không cần đăng nhập) trả về các chính sách hoạt động đang bật (`isActive: true`) cho khách hàng xem.
 * - Bước tiếp theo: Gọi thẳng controller `businessPolicyController.getPublicPolicies` -> truy vấn `BusinessPolicy` và trả về FE (`PolicyPage`).
 */
router.get('/policies/public', getPublicPolicies);

/**
 * [UC-13 / UC-43] GET /api/shops
 * - Chức năng: Lấy danh sách chi nhánh / cửa hàng có phân trang, tìm kiếm và bộ lọc (status, city, ownerId...).
 * - Bước tiếp theo: Gọi controller getShopApplications -> shopBranchService.listShopApplications().
 */
router.get('/', getShopApplications);

/**
 * [UC-13] GET /api/shops/:id
 * - Chức năng: Lấy thông tin chi tiết một chi nhánh theo ObjectId (bao gồm thông tin liên hệ công khai).
 */
router.get('/:id', getShopById);

/**
 * [UC-13] POST /api/shops
 * - Chức năng: Chỉ Shop Owner được tạo chi nhánh mới (tự động tạo kho cửa hàng InventoryLocation type 'store' trong cùng transaction, kèm bổ nhiệm Branch Manager 1:1).
 */
router.post(
  '/',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  createBranch
);

/**
 * [UC-13] PATCH /api/shops/:id/manager
 * - Chức năng: Chỉ Shop Owner được bổ nhiệm Quản lý cho chi nhánh chưa có người phụ trách.
 */
router.patch(
  '/:id/manager',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  assignManager
);

/**
 * [UC-12 / UC-13] PUT /api/shops/:id/address
 * - Chức năng: Shop Owner sở hữu chi nhánh hoặc Branch Manager phụ trách được cập nhật địa chỉ hành chính, mã địa giới GHN và tọa độ GPS.
 */
router.put(
  '/:id/address',
  authMiddleware,
  requireExactRole('shop_owner', 'owner', 'branch_manager'),
  updateShopAddress
);
/**
 * [UC-12 / UC-13] PUT /api/shops/:id/info & PUT /api/shops/:id (alias)
 * - Chức năng: Shop Owner hoặc Branch Manager được cập nhật hồ sơ chi nhánh (chỉ Shop Owner mới được thay đổi managerId).
 */
router.put(
  '/:id/info',
  authMiddleware,
  requireExactRole('shop_owner', 'owner', 'branch_manager'),
  updateShopInfo
);
router.put(
  '/:id',
  authMiddleware,
  requireExactRole('shop_owner', 'owner', 'branch_manager'),
  updateShopInfo
);
/**
 * [UC-13] DELETE /api/shops/:id & PUT /api/shops/:id/toggle-suspend
 * - Chức năng: Shop Owner được xóa mềm chi nhánh (bảo vệ tối thiểu 1 cơ sở) và tạm ngưng/mở lại chi nhánh (chặn Admin & Branch Manager).
 */
router.delete(
  '/:id',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  deleteBranch
);
router.put(
  '/:id/toggle-suspend',
  authMiddleware,
  requireExactRole('shop_owner', 'owner'),
  toggleSuspendShop
);

export default router;

