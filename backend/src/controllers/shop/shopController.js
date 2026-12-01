import {
  validateCreateBranchInput,
  validateUpdateShopAddressInput,
  validateUpdateShopInfoInput,
  validateOperatingStatus,
  validateReverseGeocodeQuery,
  validateBranchPerformanceQuery,
} from '../../validations/shop/shopValidation.js';

import { getBranchPerformanceReportData } from '../../services/shop/branchReportService.js';

import {
  listShopApplications,
  getShopStatistics,
  getShopDetails,
  toggleShopSuspension,
  updateOperatingStatus,
  resolveMyShopProfile,
  resolveAssignedBranchForUser,
  updateBranchAddress,
  updateBranchInfo,
  createNewBranch,
  removeBranch,
  listEligibleBranchManagers,
} from '../../services/shop/shopBranchService.js';

import { resolveReverseGeocode } from '../../services/shop/geoService.js';
import { processAndUploadShopMedia } from '../../services/shop/shopMediaService.js';

/**
 * [UC-13] Lấy danh sách hồ sơ chi nhánh / cửa hàng có phân trang, lọc theo trạng thái, Tỉnh/Thành, chủ sở hữu và từ khóa tìm kiếm.
 * - Route: GET /api/shops
 * - Bước tiếp theo: Truyền tham số query vào shopBranchService.listShopApplications() -> trả JSON { success, total, page, totalPages, data }.
 */
export const getShopApplications = async (req, res) => {
  try {
    const {
      status,
      search = '',
      ownerId,
      city = '',
      page = 1,
      limit = 10,
      variantId = '',
      productId = '',
      startDate = '',
      dueDate = '',
      quantity = 1,
      onlyAvailable = false,
    } = req.query;

    const result = await listShopApplications({
      status,
      search,
      ownerId,
      city,
      page,
      limit,
      variantId,
      productId,
      startDate,
      dueDate,
      quantity,
      onlyAvailable,
    });

    return res.json({
      success: true,
      total: result.total,
      page: result.page,
      totalPages: result.totalPages,
      data: result.data,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể tải danh sách hồ sơ chi nhánh.',
    });
  }
};

/**
 * [UC-13] Lấy số liệu thống kê tổng hợp mạng lưới chi nhánh theo trạng thái hoạt động.
 * - Route: GET /api/shops/stats
 * - Bước tiếp theo: Gọi shopBranchService.getShopStatistics() ($facet aggregation) -> trả JSON counts, totalShops, newToday, approvalRate.
 */
export const getShopStats = async (_req, res) => {
  try {
    const stats = await getShopStatistics();

    return res.json({
      success: true,
      counts: stats.counts,
      totalShops: stats.totalShops,
      newToday: stats.newToday,
      approvalRate: stats.approvalRate,
      avgProcessingHours: stats.avgProcessingHours,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể lấy số liệu thống kê.',
    });
  }
};

/**
 * [UC-13] Xem thông tin chi tiết một chi nhánh / cửa hàng theo ID.
 * - Route: GET /api/shops/:id
 * - Bước tiếp theo: Gọi shopBranchService.getShopDetails(req.params.id) (validate ObjectId + populate ownerId/managerId) -> trả JSON data.
 */
export const getShopById = async (req, res) => {
  try {
    const shop = await getShopDetails(req.params.id);
    return res.json({ success: true, data: shop });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể xem chi tiết gian hàng.',
    });
  }
};

/**
 * [UC-13] Tạm ngưng hoặc kích hoạt lại hoạt động của chi nhánh (ACTIVE <-> SUSPENDED).
 * - Route: PUT /api/shops/:id/toggle-suspend
 * - Bước tiếp theo: Gọi shopBranchService.toggleShopSuspension(req.params.id, req.user) -> trả JSON { shopId, status } và thông báo.
 */
export const toggleSuspendShop = async (req, res) => {
  try {
    const result = await toggleShopSuspension(req.params.id, req.user);

    return res.json({
      success: true,
      message: result.message,
      data: {
        shopId: result.shopId,
        status: result.status,
      },
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Có lỗi xảy ra khi thay đổi trạng thái gian hàng.',
    });
  }
};

/**
 * Cập nhật trạng thái vòng đời hoạt động của gian hàng (Admin)
 * PUT /api/shops/:id/operating-status
 */
export const updateShopOperatingStatus = async (req, res) => {
  try {
    const targetStatus = validateOperatingStatus(req.body.status);
    const result = await updateOperatingStatus(req.params.id, targetStatus);

    return res.json({
      success: true,
      message: result.message,
      data: {
        shopId: result.shopId,
        name: result.name,
        status: result.status,
      },
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Có lỗi xảy ra khi cập nhật trạng thái vận hành.',
    });
  }
};

/**
 * [UC-13] Lấy thông tin gian hàng mặc định gắn với tài khoản hiện tại (hoặc gian hàng mặc định của hệ thống).
 * - Route: GET /api/shops/my-shop
 * - Bước tiếp theo: Lấy ownerId/managerId/branchId từ query hoặc req.user -> gọi shopBranchService.resolveMyShopProfile() -> trả JSON data.
 */
export const getMyShop = async (req, res) => {
  try {
    const { ownerId, managerId, branchId } = req.query;
    const shop = await resolveMyShopProfile({ ownerId, managerId, branchId });

    return res.json({
      success: true,
      data: shop,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi tải thông tin gian hàng.',
    });
  }
};


/**
 * [UC-12] Lấy chi nhánh được chỉ định cho tài khoản đã xác thực (Branch Manager / Owner / Admin).
 * - Route: GET /api/shops/assigned-branch
 * - Bước tiếp theo: Gọi resolveAssignedBranchForUser({ userId, userRole, branchId }) để truy vấn Shop theo managerId;
 *   trả về { data: null, assignedBranches: [] } nếu chưa được gán, hoặc trả về chi nhánh đang chọn kèm danh sách assignedBranches.
 */
export const getAssignedBranch = async (req, res) => {
  try {
    const userId = req.user?._id;
    const userRole = (req.user?.Role || req.user?.role || '').toLowerCase();
    const { branchId } = req.query;

    const result = await resolveAssignedBranchForUser({
      userId,
      userRole,
      branchId,
    });

    if (!result.hasAssignment) {
      return res.json({
        success: true,
        data: null,
        assignedBranches: result.assignedBranches,
        message: 'Tài khoản chưa được chỉ định quản lý chi nhánh nào.',
      });
    }

    return res.json({
      success: true,
      data: result.shop,
      assignedBranches: result.assignedBranches,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi lấy thông tin chi nhánh được chỉ định.',
    });
  }
};

/**
 * [UC-12] Cập nhật địa chỉ và vị trí bản đồ số của chi nhánh.
 * - Route: PUT /api/shops/:id/address
 * - Bước tiếp theo: Validate body qua validateUpdateShopAddressInput() -> gọi updateBranchAddress() kiểm tra quyền và lưu vào Shop -> trả JSON data mới.
 */
export const updateShopAddress = async (req, res) => {
  try {
    const validatedData = validateUpdateShopAddressInput(req.body);
    const updatedShop = await updateBranchAddress(req.params.id, validatedData, req.user);

    return res.json({
      success: true,
      message: 'Cập nhật địa chỉ và tọa độ GPS gian hàng thành công.',
      data: updatedShop,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi cập nhật địa chỉ gian hàng.',
    });
  }
};

/**
 * [UC-12 / UC-13] Cập nhật toàn bộ thông tin chi nhánh (hồ sơ, địa chỉ, ảnh, trạng thái, mã GHN và quản lý bổ nhiệm).
 * - Route: PUT /api/shops/:id/info hoặc PUT /api/shops/:id
 * - Bước tiếp theo: Validate payload qua validateUpdateShopInfoInput() -> gọi updateBranchInfo() kiểm tra quyền (chặn BM sửa managerId) & lưu MongoDB -> trả JSON updatedShop.
 */
export const updateShopInfo = async (req, res) => {
  try {
    const validated = validateUpdateShopInfoInput(req.body);
    const updatedShop = await updateBranchInfo(req.params.id, validated, req.user);

    return res.json({
      success: true,
      message: 'Cập nhật thông tin gian hàng và địa chỉ thành công.',
      data: updatedShop,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi cập nhật thông tin gian hàng.',
    });
  }
};

/**
 * [UC-13] Hàm hỗ trợ hạ cấp vai trò quản lý chi nhánh (tạm giữ rỗng để đảm bảo tương thích ngược khi nơi khác import).
 */
export const checkAndDemoteBranchManager = async (_managerId) => {
  return;
};

/**
 * [UC-13] Khởi tạo chi nhánh mới trong mạng lưới cửa hàng (có kiểm tra trùng tên & bổ nhiệm Branch Manager 1:1).
 * - Route: POST /api/shops
 * - Bước tiếp theo: Validate payload qua validateCreateBranchInput() -> gọi shopBranchService.createNewBranch(validated, req.user) -> trả JSON HTTP 201.
 */
export const createBranch = async (req, res) => {
  try {
    const validated = validateCreateBranchInput(req.body);
    const newBranch = await createNewBranch(validated, req.user);

    return res.status(201).json({
      success: true,
      message: `Khởi tạo chi nhánh "${newBranch.name}" thành công.`,
      data: newBranch,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi khởi tạo chi nhánh mới.',
    });
  }
};

/**
 * [UC-13] Xóa mềm chi nhánh khỏi hệ thống (gỡ bỏ Branch Manager đang phụ trách và bảo vệ tối thiểu 1 cơ sở).
 * - Route: DELETE /api/shops/:id
 * - Bước tiếp theo: Gọi shopBranchService.removeBranch(req.params.id, req.user) -> trả JSON { deletedId, message }.
 */
export const deleteBranch = async (req, res) => {
  try {
    const result = await removeBranch(req.params.id, req.user);

    return res.json({
      success: true,
      message: `Đã xóa chi nhánh "${result.branchName}" khỏi hệ thống thành công.`,
      deletedId: result.deletedId,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi xóa chi nhánh.',
    });
  }
};

/**
 * [UC-13] Lấy danh sách tài khoản Quản lý chi nhánh (Branch Manager) đủ điều kiện bổ nhiệm (chưa phụ trách chi nhánh nào).
 * - Route: GET /api/shops/managers
 * - Bước tiếp theo: Gọi shopBranchService.listEligibleBranchManagers() -> trả JSON { success, data: managers }.
 */
export const getBranchManagers = async (_req, res) => {
  try {
    const managers = await listEligibleBranchManagers();

    return res.json({
      success: true,
      data: managers,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi lấy danh sách quản lý chi nhánh.',
    });
  }
};

/**
 * [UC-12 / UC-74] Giải mã tọa độ bản đồ số (lat, lng) sang địa giới hành chính Việt Nam.
 * - Route: GET /api/shops/reverse-geocode
 * - Bước tiếp theo: Validate tọa độ qua validateReverseGeocodeQuery() -> gọi geoService.resolveReverseGeocode() (cache -> BigDataCloud -> Photon -> Nominatim) -> trả JSON { source, data }.
 */
export const reverseGeocodeAddress = async (req, res) => {
  try {
    const { targetLat, targetLng } = validateReverseGeocodeQuery(req.query);
    const result = await resolveReverseGeocode(targetLat, targetLng);

    return res.json({
      success: true,
      source: result.source,
      data: result.data,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Lỗi khi giải mã tọa độ địa chỉ GPS.',
    });
  }
};

/**
 * [UC-12 / UC-13] Nén và tải ảnh Logo ('avatar') hoặc Ảnh bìa ('banner') chi nhánh lên Cloudinary (fallback local).
 * - Route: POST /api/shops/upload-image (sau middleware auth & multer shopUpload)
 * - Bước tiếp theo: Gọi shopMediaService.processAndUploadShopMedia() -> trả JSON { success, url, public_id, message } về FE.
 */
export const uploadShopImage = async (req, res, next) => {
  try {
    const file = req.file;
    const imageType = req.body?.type === 'banner' ? 'banner' : 'avatar';
    const host = req.get('host') || 'localhost:5001';
    const protocol = req.protocol || 'http';

    const uploadResult = await processAndUploadShopMedia({
      file,
      imageType,
      host,
      protocol,
    });

    return res.status(200).json(uploadResult);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  }
};

/**
 * Lấy báo cáo hiệu suất và vận hành dành riêng cho Quản lý chi nhánh
 * GET /api/shops/reports/branch-performance
 * @ears .sdd/features/branch-performance-reports/SPEC-B4-AUTHORIZATION.md#REQ-B4-AUTH-001
 * @ears .sdd/features/branch-performance-reports/SPEC.md#REQ-BPR-001
 * @ears .sdd/features/branch-performance-reports/SPEC.md#REQ-BPR-002
 */
export const getBranchPerformanceReport = async (req, res) => {
  try {
    const normalizedRole = String(req.user?.Role || req.user?.role || '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]/g, '');

    if (!['branchmanager', 'admin'].includes(normalizedRole)) {
      return res.status(403).json({
        success: false,
        message: 'Chức năng báo cáo hiệu suất chi nhánh chỉ dành cho Quản lý chi nhánh hoặc Ban quản trị.',
      });
    }

    const validatedQuery = validateBranchPerformanceQuery(req.query);
    const report = await getBranchPerformanceReportData({
      user: req.user,
      branchId: validatedQuery.branchId,
      timeRange: validatedQuery.timeRange,
      startDate: validatedQuery.startDate,
      endDate: validatedQuery.endDate,
    });

    return res.json({
      success: true,
      data: report,
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: error.message || 'Không thể tải báo cáo hiệu suất chi nhánh.',
    });
  }
};

