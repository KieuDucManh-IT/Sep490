import express from 'express';
import multer from 'multer';
import {
  getShopApplications,
  toggleSuspendShop,
  updateShopOperatingStatus,
  getShopStats,
  getShopById,
  getMyShop,
  getAssignedBranch,
  getBranchPerformanceReport,
  updateShopAddress,
  updateShopInfo,
  reverseGeocodeAddress,
  createBranch,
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
import { authMiddleware, requireRole } from '../middlewares/errorMiddleware.js';
import { ownerPerformanceAuthentication, getOwnerPerformanceReportController } from '../controllers/shop/owner-performance-controller.js';
import { Shop } from '../models/shop/Shop.js';

const router = express.Router();

// [UC-12 / UC-13] Cấu hình Multer nhận tối đa 1 file ảnh (JPG/PNG/WEBP, <= 10MB) vào RAM trước khi đưa sang Sharp xử lý.
const shopUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter(req, file, cb) {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error('Chỉ chấp nhận file ảnh định dạng JPG, PNG hoặc WEBP'));
    }
    cb(null, true);
  },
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
    if (['admin', 'shopowner', 'owner', 'branchmanager'].includes(userRole)) {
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
  shopUpload.single('file'),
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
  requireRole('admin', 'shop_owner', 'owner'),
  getBranchManagers
);

/**
 * [UC-13] GET /api/shops/stats
 * - Chức năng: Lấy số liệu thống kê tổng quan chi nhánh theo trạng thái (ACTIVE, SUSPENDED, PENDING, REJECTED).
 * - Bước tiếp theo: Gọi controller getShopStats -> shopBranchService.getShopStatistics().
 */
router.get('/stats', getShopStats);

/**
 * [UC-13] GET /api/shops/my-shop
 * - Chức năng: Lấy thông tin gian hàng mặc định gắn với Shop Owner (hoặc theo query ownerId/managerId/branchId).
 * - Bước tiếp theo: Gọi controller getMyShop -> shopBranchService.resolveMyShopProfile().
 */
router.get('/my-shop', getMyShop);
/**
 * [UC-12] GET /api/shops/assigned-branch
 * - Chức năng: Lấy thông tin chi nhánh được phân công cho Branch Manager (hoặc nhánh mặc định của Owner/Admin).
 * - Bước tiếp theo: Xác thực + kiểm tra role -> gọi controller getAssignedBranch -> shopBranchService.resolveAssignedBranchForUser().
 */
router.get(
  '/assigned-branch',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner', 'branch_manager'),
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
  requireRole('admin', 'shop_owner', 'owner', 'branch_manager'),
  getBranchPerformanceReport
);
// [UC-12 / UC-74] GET /api/shops/reverse-geocode: Giải mã tọa độ GPS (lat, lng) sang Tỉnh/Thành & Phường/Xã qua controller reverseGeocodeAddress.
router.get('/reverse-geocode', reverseGeocodeAddress); //dịch ngược

// ==========================================
// [UC-15] CHÍNH SÁCH KINH DOANH CHUỖI (Shop Owner)
// ==========================================
/**
 * [UC-15] GET /api/shops/policies/my-policy
 * - Chức năng: Lấy toàn bộ danh sách chính sách kinh doanh chuỗi (bao gồm chính sách đang tạm ẩn).
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi businessPolicyController.getMyPolicy.
 */
router.get(
  '/policies/my-policy',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  getMyPolicy
);

/**
 * [UC-15] POST /api/shops/policies
 * - Chức năng: Tạo mới một chính sách kinh doanh chuỗi (BE tự sinh slug key duy nhất).
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi businessPolicyController.createPolicy.
 */
router.post(
  '/policies',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  createPolicy
);

/**
 * [UC-15] PUT /api/shops/policies/my-policy
 * - Chức năng: Lưu hàng loạt cập nhật cho danh sách chính sách kinh doanh chuỗi.
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi businessPolicyController.updateMyPolicy.
 */
router.put(
  '/policies/my-policy',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  updateMyPolicy
);

/**
 * [UC-15] PUT /api/shops/policies/:key
 * - Chức năng: Cập nhật một chính sách cụ thể theo ObjectId hoặc mã slug key.
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi businessPolicyController.updatePolicyByKey.
 */
router.put(
  '/policies/:key',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  updatePolicyByKey
);

/**
 * [UC-15] DELETE /api/shops/policies/:key
 * - Chức năng: Xóa chính sách kinh doanh theo ObjectId hoặc slug key.
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi businessPolicyController.deletePolicy.
 */
router.delete(
  '/policies/:key',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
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
 * - Chức năng: Lấy thông tin chi tiết một chi nhánh theo ObjectId.
 * - Bước tiếp theo: Gọi controller getShopById -> shopBranchService.getShopDetails().
 */
router.get('/:id', getShopById);

/**
 * [UC-13] POST /api/shops
 * - Chức năng: Tạo chi nhánh mới cho mạng lưới cửa hàng (kèm bổ nhiệm Branch Manager theo ràng buộc 1:1).
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi controller createBranch -> validateCreateBranchInput() -> shopBranchService.createNewBranch().
 */
router.post(
  '/',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  createBranch
);
/**
 * [UC-12] PUT /api/shops/:id/address
 * - Chức năng: Cập nhật địa chỉ hành chính, mã địa giới GHN và tọa độ GPS của chi nhánh.
 * - Bước tiếp theo: Gọi controller updateShopAddress -> validateUpdateShopAddressInput() -> shopBranchService.updateBranchAddress().
 */
router.put(
  '/:id/address',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner', 'branch_manager'),
  updateShopAddress
);
/**
 * [UC-12 / UC-13] PUT /api/shops/:id/info & PUT /api/shops/:id (alias)
 * - Chức năng: Cập nhật hồ sơ chi nhánh (tên, SĐT, mô tả, giờ mở cửa, trạng thái, địa chỉ, ảnh, mã GHN; riêng managerId chỉ Owner/Admin được sửa).
 * - Bước tiếp theo: Gọi controller updateShopInfo -> validateUpdateShopInfoInput() -> shopBranchService.updateBranchInfo().
 */
router.put(
  '/:id/info',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner', 'branch_manager'),
  updateShopInfo
);
router.put(
  '/:id',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner', 'branch_manager'),
  updateShopInfo
);
/**
 * [UC-13] DELETE /api/shops/:id
 * - Chức năng: Xóa mềm chi nhánh (đánh dấu isDeleted, tạm ngưng hoạt động, gỡ bỏ managerId và đảm bảo giữ tối thiểu 1 cơ sở).
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi controller deleteBranch -> shopBranchService.removeBranch().
 */
router.delete(
  '/:id',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  deleteBranch
);

/**
 * [UC-13] PUT /api/shops/:id/toggle-suspend
 * - Chức năng: Chuyển đổi qua lại trạng thái chi nhánh giữa ACTIVE (Hoạt động) và SUSPENDED (Tạm ngưng).
 * - Bước tiếp theo: Xác thực Admin/Owner -> gọi controller toggleSuspendShop -> shopBranchService.toggleShopSuspension().
 */
router.put(
  '/:id/toggle-suspend',
  authMiddleware,
  requireRole('admin', 'shop_owner', 'owner'),
  toggleSuspendShop
);
router.put(
  '/:id/operating-status',
  authMiddleware,
  requireRole('admin'),
  updateShopOperatingStatus
);

export default router;

