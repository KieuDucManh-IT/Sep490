import mongoose from 'mongoose';
import { Shop, DEFAULT_SHOP_IMAGE, DEFAULT_SHOP_BANNER } from '../../models/shop/Shop.js';
import { User } from '../../models/system/User.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { sumAvailable } from '../warehouse/balanceQueryService.js';
import { getCustomerStock } from '../warehouse/customer-stock-query.js';
import { getRentalDateAvailability } from '../warehouse/rentalDateAvailabilityService.js';
import { RENTAL_TURNAROUND_DAYS } from '../warehouse/rentalScheduleRules.js';
import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
import { validationError, validateObjectId } from '../../validations/shop/shopValidation.js';
import { clearStoreLocationCache } from '../warehouse/productStockStatusService.js';
import {
  branchLocationAddress,
  buildBranchLocation,
  buildBranchLocationSyncFields,
  toLocationStatus,
} from './branchLocationRules.js';

/**
 * Kiểm tra kết nối Mongoose hiện tại đang ở trạng thái sẵn sàng hoạt động
 */
const isLiveMongoConnection = () => mongoose.connection?.readyState === 1;

/**
 * Kiểm tra phương thức trên đối tượng có bị ghi đè hay mock so với bản gốc
 */
const isOverriddenMethod = (target, methodName, baseMethod) =>
  typeof target?.[methodName] === 'function' && target[methodName] !== baseMethod;

/**
 * Kiểm tra môi trường hiện tại có hỗ trợ mở transaction Mongoose cho thao tác chi nhánh
 */
const canUseBranchTransaction = () =>
  isLiveMongoConnection() ||
  isOverriddenMethod(mongoose, 'startSession', mongoose.Mongoose?.prototype?.startSession);

/**
 * Kiểm tra khả năng thực thi thao tác dữ liệu trên model InventoryLocation
 */
const canRunLocationOp = (methodName) =>
  isLiveMongoConnection() ||
  InventoryLocation?.db?.readyState === 1 ||
  isOverriddenMethod(InventoryLocation, methodName, mongoose.Model?.[methodName]);

/**
 * Thực thi hàm xử lý chi nhánh trong transaction MongoDB hoặc chạy trực tiếp khi không hỗ trợ
 */
const runInBranchTransaction = async (work) => {
  if (!canUseBranchTransaction()) {
    return work(null);
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
};

/**
 * Cập nhật đồng bộ thông tin các vị trí kho cửa hàng thuộc chi nhánh
 */
const syncBranchStoreLocations = async (shopId, patch, session = null) => {
  if (!patch || !canRunLocationOp('updateMany')) return;
  const options = session ? { session } : {};
  await InventoryLocation.updateMany(
    { shopId, type: 'store' },
    { $set: patch },
    options
  );
};

/**
 * Lưu chi nhánh và đồng bộ vị trí kho trong transaction, xóa cache khi đổi trạng thái
 */
const saveShopAndSyncLocations = async (shop, patch, { clearCacheOnStatus = false } = {}) => {
  await runInBranchTransaction(async (session) => {
    await shop.save(session ? { session } : undefined);
    await syncBranchStoreLocations(shop._id, patch, session);
  });
  if (typeof shop?.$session === 'function') shop.$session(null);
  if (clearCacheOnStatus || (patch && 'status' in patch)) {
    clearStoreLocationCache();
  }
};

// Chuẩn hóa chuỗi role của user (chữ thường, bỏ khoảng trắng / '_' / '-') để so sánh phân quyền đồng nhất.
const cleanUserRole = (u) => String(u?.Role || u?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
// Kiểm tra tài khoản hiện tại có phải Shop Owner thực sự sở hữu chi nhánh (nếu chi nhánh đã có ownerId) hay không.
const isShopOwner = (u, s) => {
  if (!u || !['shopowner', 'owner'].includes(cleanUserRole(u))) return false;
  if (!s?.ownerId) return true;
  return String(s.ownerId) === String(u._id);
};
/**
 * Kiểm tra tài khoản quản lý chi nhánh hợp lệ, đang hoạt động và chưa gán nơi khác
 */
const resolveEligibleBranchManager = async (managerId, excludeShopId = null) => {
  const mgrUser = await User.findById(managerId);
  if (!mgrUser) {
    throw validationError('Không tìm thấy tài khoản Quản lý chi nhánh.', 404);
  }
  if (cleanUserRole(mgrUser) !== 'branchmanager') {
    throw validationError('Chỉ có thể bổ nhiệm tài khoản có vai trò Quản lý chi nhánh (Branch Manager).', 400);
  }
  if (mgrUser.Status && String(mgrUser.Status).toLowerCase() !== 'active') {
    throw validationError('Chỉ có thể bổ nhiệm tài khoản Quản lý chi nhánh đang hoạt động.', 400);
  }
  await checkManagerAssignment1to1(mgrUser._id, excludeShopId);
  return mgrUser._id;
};

/**
 * [UC-13] Kiểm tra trùng lặp tên chi nhánh trên toàn hệ thống (so khớp chính xác không phân biệt hoa/thường, bỏ qua chi nhánh đã xóa mềm).
 * - Được gọi từ: createNewBranch và updateBranchInfo (khi đổi tên).
 * - Bước tiếp theo: Thoát regex an toàn và truy vấn Shop.findOne(); ném lỗi HTTP 400 nếu trùng với chi nhánh khác excludeShopId.
 */
export const checkDuplicateBranchName = async (name, excludeShopId = null) => {
  if (!name || typeof name !== 'string') return;
  const trimmed = name.trim();
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filter = {
    name: { $regex: new RegExp(`^${escaped}$`, 'i') },
    isDeleted: { $ne: true },
  };
  if (excludeShopId) {
    filter._id = { $ne: excludeShopId };
  }
  const query = Shop.findOne(filter);
  const existing = query && typeof query.select === 'function'
    ? await query.select('_id name').lean()
    : await query;

  if (existing && (!excludeShopId || String(existing._id) !== String(excludeShopId))) {
    const existingName = String(existing.name || '').trim().toLowerCase();
    if (existingName === trimmed.toLowerCase()) {
      throw validationError(`Tên chi nhánh "${trimmed}" đã tồn tại trong hệ thống. Vui lòng chọn tên khác.`, 400);
    }
  }
};

/**
 * [UC-13] Kiểm tra ràng buộc 1:1 giữa Quản lý và Chi nhánh (mỗi chi nhánh chỉ 1 quản lý, mỗi quản lý chỉ phụ trách tối đa 1 chi nhánh).
 * - Được gọi từ: createNewBranch và updateBranchInfo (khi Owner bổ nhiệm hoặc đổi managerId).
 * - Bước tiếp theo: Truy vấn Shop chưa xóa mềm có cùng managerId (loại trừ excludeShopId); ném lỗi 400 nếu quản lý đã phụ trách cơ sở khác.
 */
export const checkManagerAssignment1to1 = async (managerId, excludeShopId = null) => {
  if (!managerId) return;
  const filter = {
    managerId,
    isDeleted: { $ne: true },
  };
  if (excludeShopId) {
    filter._id = { $ne: excludeShopId };
  }
  const query = Shop.findOne(filter);
  const existingShop = query && typeof query.select === 'function'
    ? await query.select('_id name managerId').lean()
    : await query;

  if (existingShop && existingShop.managerId && String(existingShop.managerId) === String(managerId)) {
    if (!excludeShopId || String(existingShop._id) !== String(excludeShopId)) {
      throw validationError(
        `Quản lý này hiện đang phụ trách chi nhánh "${existingShop.name || 'khác'}". Vui lòng chọn nhân sự khác chưa quản lý cơ sở nào.`,
        400
      );
    }
  }
};

/**
 * [UC-13 / UC-43] Lấy danh sách hồ sơ chi nhánh có phân trang, bộ lọc (status, ownerId, city) và tìm kiếm đa năng.
 * - Được gọi từ: shopController.getShopApplications (GET /api/shops).
 * - Chức năng: Lọc bỏ bản ghi isDeleted; parse danh sách status; chuẩn hóa tiền tố Tỉnh/TP khi lọc city;
 *   tìm theo tên/SĐT/địa chỉ Shop hoặc theo FullName/Email của chủ sở hữu (ownerId) và phân trang safePage/safeLimit.
 * - Bước tiếp theo: Truy vấn MongoDB kết hợp populate ownerId, managerId và trả { data, total, page, totalPages }.
 */
export const listShopApplications = async ({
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
  currentUser = null,
}) => {
  const cleanVariantId = String(variantId || '').trim();
  const cleanProductId = String(productId || '').trim();
  const cleanStartDate = String(startDate || '').trim();
  const cleanDueDate = String(dueDate || '').trim();
  const requestedQty = Math.max(1, parseInt(quantity, 10) || 1);
  const hasDateRange = Boolean(cleanStartDate || cleanDueDate);
  if (hasDateRange) {
    if (!cleanStartDate || !cleanDueDate) {
      throw validationError('Vui lòng cung cấp đầy đủ ngày nhận và ngày trả.', 400);
    }
    const range = validateCalendarRentalRange(cleanStartDate, cleanDueDate);
    if (!range.valid) {
      throw validationError(range.message, 400);
    }
  }
  if (cleanVariantId && !mongoose.Types.ObjectId.isValid(cleanVariantId)) {
    throw validationError('Mã biến thể sản phẩm không hợp lệ.', 400);
  }
  if (cleanProductId && !mongoose.Types.ObjectId.isValid(cleanProductId)) {
    throw validationError('Mã sản phẩm không hợp lệ.', 400);
  }

  const filter = { isDeleted: { $ne: true } };

  if (status) {
    const statusList = status
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => ['PENDING', 'ACTIVE', 'REJECTED', 'SUSPENDED'].includes(s));

    if (statusList.length === 1) {
      filter.status = statusList[0];
    } else if (statusList.length > 1) {
      filter.status = { $in: statusList };
    }
  }

  if (ownerId && mongoose.Types.ObjectId.isValid(ownerId)) {
    filter.ownerId = ownerId;
  }

  if (city && city.trim() && city.trim().toUpperCase() !== 'ALL') {
    const normalizedCity = city.trim().replace(/^(thành phố|tỉnh|tp\.?)\s+/i, '').trim() || city.trim();
    const escapedCity = normalizedCity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.city = { $regex: escapedCity, $options: 'i' };
  }

  if (search && search.trim()) {
    const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const matchedUsers = await User.find({
      $or: [
        { FullName: { $regex: escapedSearch, $options: 'i' } },
        { Email: { $regex: escapedSearch, $options: 'i' } },
      ],
    })
      .select('_id')
      .limit(100)
      .lean();

    const userIds = matchedUsers.map((u) => u._id);

    filter.$or = [
      { name: { $regex: escapedSearch, $options: 'i' } },
      { phone: { $regex: escapedSearch, $options: 'i' } },
      { address: { $regex: escapedSearch, $options: 'i' } },
      ...(userIds.length > 0 ? [{ ownerId: { $in: userIds } }] : []),
    ];
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const skip = (safePage - 1) * safeLimit;
  const needStockEnrich = Boolean(cleanVariantId || cleanProductId || hasDateRange);
  const filterByAvailability = Boolean(onlyAvailable === true || onlyAvailable === 'true');

  const queryBuilder = Shop.find(filter);
  if (typeof queryBuilder.populate === 'function') {
    queryBuilder
      .populate('ownerId', 'FullName Email Role Status Information fullName email createdAt updatedAt')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone');
  }
  queryBuilder.sort({ createdAt: 1, _id: 1 });
  if (!filterByAvailability) {
    queryBuilder.skip(skip).limit(safeLimit);
  }

  const [shopsRaw, totalRaw] = await Promise.all([
    queryBuilder.lean(),
    Shop.countDocuments(filter),
  ]);

  let shops = shopsRaw;
  if (needStockEnrich && shops.length > 0 && (cleanVariantId || cleanProductId)) {
    let targetVariantIds = [];
    if (cleanVariantId) {
      targetVariantIds = [new mongoose.Types.ObjectId(cleanVariantId)];
    } else if (cleanProductId) {
      const variants = await ProductVariant.find({
        productId: cleanProductId,
        status: { $nin: ['inactive', 'INACTIVE'] },
        isDeleted: { $ne: true },
      }).select('_id').lean();
      targetVariantIds = variants.map((v) => v._id);
    }

    const shopIds = shops.map((s) => s._id);
    const locations = await InventoryLocation.find({
      shopId: { $in: shopIds },
      type: 'store',
      status: 'active',
      isDeleted: { $ne: true },
    }).select('_id shopId name').lean();

    const locByShop = new Map(locations.map((l) => [String(l.shopId), l]));
    const locationIds = locations.map((l) => l._id);

    const stockRows = locationIds.length && targetVariantIds.length
      ? (hasDateRange
          ? (await getRentalDateAvailability({
              locationIds,
              variantIds: targetVariantIds,
              startDate: cleanStartDate,
              dueDate: cleanDueDate,
            })).rows
          : await getCustomerStock({ locationIds, variantIds: targetVariantIds }))
      : [];

    shops = shops.map((shop) => {
      const loc = locByShop.get(String(shop._id));
      if (!loc) {
        return {
          ...shop,
          availability: {
            locationId: null,
            availableQty: 0,
            hasStock: false,
            ...(hasDateRange ? { startDate: cleanStartDate, dueDate: cleanDueDate, turnaroundDays: RENTAL_TURNAROUND_DAYS } : {}),
          },
        };
      }
      const availableQty = sumAvailable(
        stockRows.filter((r) => String(r.locationId) === String(loc._id)),
      );
      return {
        ...shop,
        locationId: loc._id,
        availability: {
          locationId: loc._id,
          availableQty,
          hasStock: availableQty >= requestedQty,
          ...(hasDateRange ? { startDate: cleanStartDate, dueDate: cleanDueDate, turnaroundDays: RENTAL_TURNAROUND_DAYS } : {}),
        },
      };
    });
  }

  if (filterByAvailability && (cleanVariantId || cleanProductId)) {
    const filtered = shops.filter((s) => s.availability?.hasStock);
    return {
      data: filtered.slice(skip, skip + safeLimit),
      total: filtered.length,
      page: safePage,
      totalPages: Math.ceil(filtered.length / safeLimit) || 1,
    };
  }

  return {
    data: shops,
    total: totalRaw,
    page: safePage,
    totalPages: Math.ceil(totalRaw / safeLimit) || 1,
  };
};

/**
 * [UC-13] Thống kê tổng hợp số lượng chi nhánh theo trạng thái hoạt động (ACTIVE, SUSPENDED, PENDING, REJECTED).
 * - Được gọi từ: shopController.getShopStats (GET /api/shops/stats).
 * - Chức năng: Chạy MongoDB Aggregation $facet gồm statusCounts (nhóm theo status), total và newToday (hồ sơ PENDING tạo hôm nay).
 * - Bước tiếp theo: Chuẩn hóa map countsMap và tính tỷ lệ duyệt (approvalRate) trả về controller.
 */
export const getShopStatistics = async () => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [facetResult] = await Shop.aggregate([
    {
      $facet: {
        statusCounts: [
          { $match: { isDeleted: { $ne: true } } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ],
        total: [
          { $match: { isDeleted: { $ne: true } } },
          { $count: 'count' },
        ],
        newToday: [
          { $match: { status: 'PENDING', isDeleted: { $ne: true }, createdAt: { $gte: today } } },
          { $count: 'count' },
        ],
      },
    },
  ]);

  const countsMap = {};
  (facetResult?.statusCounts || []).forEach((item) => {
    if (item._id) countsMap[item._id] = item.count;
  });

  const pending = countsMap.PENDING || 0;
  const active = countsMap.ACTIVE || 0;
  const rejected = countsMap.REJECTED || 0;
  const suspended = countsMap.SUSPENDED || 0;
  const total = facetResult?.total?.[0]?.count || 0;
  const newToday = facetResult?.newToday?.[0]?.count || 0;

  const reviewed = active + rejected + suspended;
  const approvalRate = reviewed > 0 ? (((active + suspended) / reviewed) * 100).toFixed(1) : '0.0';

  return {
    counts: {
      ALL: total,
      PENDING: pending,
      ACTIVE: active,
      SUSPENDED: suspended,
      REJECTED: rejected,
    },
    totalShops: total,
    newToday,
    approvalRate,
    avgProcessingHours: '0.0',
  };
};

/**
 * [UC-13] Lấy thông tin chi tiết một chi nhánh theo ID (bỏ qua chi nhánh đã xóa mềm).
 * - Được gọi từ: shopController.getShopById (GET /api/shops/:id).
 * - Bước tiếp theo: Kiểm tra ObjectId -> truy vấn Shop kèm populate ownerId, managerId; ném 404 nếu không tồn tại.
 */
export const getShopDetails = async (shopId, currentUser = null) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  let query = Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (typeof query.populate === 'function') {
    query = query
      .populate('ownerId', 'FullName Email Role Status Information fullName email phone createdAt updatedAt')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone');
  }
  const shop = await query.lean();

  if (!shop) {
    throw validationError('Không tìm thấy hồ sơ gian hàng.', 404);
  }

  return shop;
};

/**
 * [UC-13] Chuyển đổi trạng thái hoạt động của chi nhánh giữa Đang hoạt động (ACTIVE) và Tạm ngưng (SUSPENDED).
 * - Được gọi từ: shopController.toggleSuspendShop (PUT /api/shops/:id/toggle-suspend).
 * - Chức năng: Kiểm tra quyền (Chủ shop, Admin hoặc Operation Staff) và kiểm tra shop đang ở trạng thái ACTIVE/SUSPENDED trước khi đảo trạng thái.
 * - Bước tiếp theo: Lưu trạng thái mới vào MongoDB và trả về { shopId, status, message } cho controller.
 */
export const toggleShopSuspension = async (shopId, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy chi nhánh.', 404);
  }

  if (currentUser && !isShopOwner(currentUser, shop)) {
    throw validationError('Chỉ Shop Owner sở hữu chi nhánh mới có quyền tạm ngưng hoặc mở lại chi nhánh.', 403);
  }

  if (!['ACTIVE', 'SUSPENDED'].includes(shop.status)) {
    throw validationError('Chỉ có thể thay đổi trạng thái khi chi nhánh đang ở trạng thái Đang hoạt động hoặc Tạm ngưng.', 400);
  }

  shop.status = shop.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  await saveShopAndSyncLocations(
    shop,
    { status: toLocationStatus(shop) },
    { clearCacheOnStatus: true }
  );

  return {
    shopId: shop._id,
    status: shop.status,
    message:
      shop.status === 'ACTIVE'
        ? `Đã kích hoạt lại hoạt động cho chi nhánh "${shop.name}".`
        : `Đã tạm ngưng hoạt động chi nhánh "${shop.name}".`,
  };
};

/**
 * [UC-13] Tìm gian hàng gắn với người dùng hiện tại hoặc gian hàng mặc định của hệ thống theo 5 tầng ưu tiên.
 * - Được gọi từ: shopController.getMyShop (GET /api/shops/my-shop).
 * - Bước tiếp theo: Populate ownerId, managerId và trả về document Shop đầu tiên tìm thấy (ném 404 nếu toàn hệ thống chưa có).
 */
export const resolveMyShopProfile = async ({ ownerId, managerId, branchId }) => {
  let shop = null;

  // Tầng 1: Ưu tiên đúng chi nhánh theo branchId truyền lên (nếu hợp lệ).
  if (branchId && mongoose.Types.ObjectId.isValid(branchId)) {
    shop = await Shop.findOne({ _id: branchId, isDeleted: { $ne: true } })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  // Tầng 2: Nếu có managerId thì tìm chi nhánh người này đang trực tiếp quản lý.
  } else if (managerId && mongoose.Types.ObjectId.isValid(managerId)) {
    shop = await Shop.findOne({
      managerId,
      status: { $in: ['ACTIVE', 'PENDING', 'SUSPENDED'] },
      isDeleted: { $ne: true },
    })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  // Tầng 3: Nếu truyền ownerId -> thử tìm chi nhánh mà user là managerId trước, nếu chưa có thì lấy chi nhánh lâu đời nhất thuộc ownerId.
  } else if (ownerId && mongoose.Types.ObjectId.isValid(ownerId)) {
    shop = await Shop.findOne({
      managerId: ownerId,
      status: { $in: ['ACTIVE', 'PENDING', 'SUSPENDED'] },
      isDeleted: { $ne: true },
    })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();

    if (!shop) {
      shop = await Shop.findOne({
        ownerId,
        status: { $in: ['ACTIVE', 'PENDING', 'SUSPENDED'] },
        isDeleted: { $ne: true },
      })
        .sort({ createdAt: 1, _id: 1 })
        .populate('ownerId', 'FullName Email Role Status phone')
        .populate('managerId', 'FullName Email Role Status Information Avatar phone')
        .lean();
    }
  }

  // Tầng 4: Dự phòng lấy chi nhánh ACTIVE lâu đời nhất trên toàn hệ thống.
  if (!shop) {
    shop = await Shop.findOne({ status: 'ACTIVE', isDeleted: { $ne: true } })
      .sort({ createdAt: 1, _id: 1 })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  }
  // Tầng 5: Dự phòng cuối cùng lấy bất kỳ bản ghi Shop nào chưa bị xóa mềm.
  if (!shop) {
    shop = await Shop.findOne({ isDeleted: { $ne: true } })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  }

  if (!shop) {
    throw validationError('Chưa tìm thấy gian hàng / chi nhánh nào trên hệ thống.', 404);
  }

  return shop;
};

/**
 * [UC-12] Lấy chi nhánh được phân công cho tài khoản đã xác thực (được gọi từ shopController.getAssignedBranch).
 * - Chức năng:
 *   1) Tìm Shop theo managerId = userId (ưu tiên theo branchId nếu hợp lệ).
 *   2) Nếu chưa có và user là Shop Owner / Admin thì fallback lấy chi nhánh thuộc quyền sở hữu/quản trị.
 *   3) Truy vấn thêm danh sách toàn bộ chi nhánh user được gán (assignedBranches) để phục vụ chuyển đổi trên Header.
 * - Bước tiếp theo: Trả về { shop, assignedBranches, hasAssignment } cho getAssignedBranch gửi về FE.
 */
export const resolveAssignedBranchForUser = async ({ userId, userRole, branchId }) => {
  if (!userId) {
    throw validationError('Chưa xác thực người dùng. Vui lòng đăng nhập lại.', 401);
  }

  /**
   * Nạp thông tin chủ sở hữu và quản lý cho truy vấn chi nhánh dạng lean
   */
  const populateShop = (query) =>
    query
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();

  const validBranchId = branchId && mongoose.Types.ObjectId.isValid(branchId) ? branchId : null;

  /**
   * Tìm chi nhánh chưa bị xóa do người dùng hiện tại quản lý theo bộ lọc
   */
  const findManagedShop = (branchFilter = {}) =>
    populateShop(
      Shop.findOne({
        managerId: userId,
        isDeleted: { $ne: true },
        ...branchFilter,
      }).sort({ createdAt: 1, _id: 1 })
    );

  // Ưu tiên 1: Chi nhánh chỉ định theo branchId hoặc chi nhánh đầu tiên user làm quản lý
  // (nếu branchId từ client không còn thuộc quyền quản lý thì fallback về chi nhánh đầu tiên của user).
  let shop = await findManagedShop(validBranchId ? { _id: validBranchId } : {});
  if (!shop && validBranchId) {
    shop = await findManagedShop();
  }

  // Ưu tiên 2: Dự phòng theo vai trò Shop Owner (chỉ lấy chi nhánh đang ACTIVE thuộc sở hữu của user, không lấy của Admin hay Owner khác).
  if (!shop) {
    const role = cleanUserRole({ Role: userRole });
    const isOwnerRole = ['shopowner', 'owner'].includes(role);

    if (isOwnerRole) {
      /**
       * Tìm chi nhánh đang hoạt động thuộc sở hữu của người dùng theo bộ lọc
       */
      const findOwnedActiveShop = (branchFilter = {}) =>
        populateShop(
          Shop.findOne({
            ownerId: userId,
            status: 'ACTIVE',
            isDeleted: { $ne: true },
            ...branchFilter,
          }).sort({ createdAt: 1, _id: 1 })
        );

      shop = await findOwnedActiveShop(validBranchId ? { _id: validBranchId } : {});
      if (!shop && validBranchId) {
        shop = await findOwnedActiveShop();
      }
    }
  }

  // Danh sách toàn bộ các chi nhánh được phân công cho Quản lý này (hiển thị theo thứ tự từ cũ đến mới)
  const assignedBranches = await Shop.find({
    managerId: userId,
    isDeleted: { $ne: true },
  })
    .select('_id name address city ward status imageUrl phone createdAt')
    .sort({ createdAt: 1, _id: 1 })
    .lean();

  return {
    shop,
    assignedBranches: assignedBranches || [],
    hasAssignment: Boolean(shop),
  };
};

/**
 * [UC-12 / UC-13] Đồng bộ các trường mã địa giới hành chính GHN (provinceId, districtId, wardCode, isNewAddress) vào document Shop.
 * - Được gọi từ: updateBranchAddress, updateBranchInfo và createNewBranch.
 * - Chức năng: Kiểm tra đồng bộ cặp provinceId + wardCode (phân biệt mã GHN v3 2 cấp >= 1_000_000 với v2 3 cấp);
 *   nếu địa chỉ thay đổi mà không gửi kèm mã GHN thì xóa trắng các mã GHN cũ để tránh lệch khi tính cước/tạo vận đơn.
 */
const applyShopGhnLocationFields = (target, source = {}, addressChanged = true) => {
  const hasProv = source.provinceId !== undefined && source.provinceId !== null && source.provinceId !== '';
  const hasWard = source.wardCode !== undefined && source.wardCode !== null && source.wardCode !== '';
  // Bắt buộc phải có đồng thời cả provinceId và wardCode (không nhận dữ liệu nửa vời).
  if (hasProv !== hasWard) {
    throw validationError('Cần cung cấp đồng bộ cả Tỉnh/Thành (provinceId) và Phường/Xã (wardCode) GHN.', 400);
  }
  const hasExplicitBoolNew =
    source.isNewAddress === true ||
    source.isNewAddress === false ||
    source.isNewAddress === 'true' ||
    source.isNewAddress === 'false';
  const parsedIsNew = source.isNewAddress === true || source.isNewAddress === 'true';

  if (hasProv && hasWard) {
    const numProv = Number(source.provinceId);
    // Quy ước mã GHN: >= 1_000_000 là Tỉnh/Thành mới 2 cấp (v3, không dùng districtId); < 1_000_000 là hệ 3 cấp cũ (v2).
    const isV3 = hasExplicitBoolNew ? parsedIsNew : numProv >= 1000000;
    if (!isV3 && numProv >= 1000000) {
      throw validationError('Mã Tỉnh/Thành GHN v3 yêu cầu isNewAddress: true.', 400);
    }
    if (isV3 && numProv < 1000000) {
      throw validationError('Mã Tỉnh/Thành v2 không thể đi kèm isNewAddress: true.', 400);
    }
    target.provinceId = numProv;
    target.wardCode = String(source.wardCode);
    if (isV3) {
      // Địa chỉ 2 cấp (v3) bỏ cấp quận/huyện nên xóa sạch districtId cũ nếu có.
      target.districtId = null;
    } else if (source.districtId !== undefined) {
      target.districtId = source.districtId != null ? Number(source.districtId) : null;
    }
    target.isNewAddress = isV3;
    return;
  }
  if (parsedIsNew) {
    throw validationError('Mã Tỉnh/Thành và Phường/Xã GHN v3 không được để trống khi isNewAddress: true.', 400);
  }
  // Nếu văn bản địa chỉ/tọa độ thay đổi mà client không gửi mã GHN mới thì xóa mã cũ để tránh tính sai cước/gửi nhầm phường cũ.
  if (addressChanged) {
    target.provinceId = null;
    target.districtId = null;
    target.wardCode = null;
    target.isNewAddress = false;
  }
};

/**
 * [UC-12] Cập nhật riêng địa chỉ hành chính, tọa độ GPS và mã GHN của chi nhánh (được gọi từ shopController.updateShopAddress).
 * - Chức năng: Kiểm tra Shop tồn tại & quyền sở hữu/quản lý (Owner, managerId của shop hoặc Admin) -> gán address, city, ward, latitude, longitude
 *   -> đồng bộ mã GHN qua applyShopGhnLocationFields() -> lưu DB.
 * - Bước tiếp theo: Populate thông tin ownerId và trả document shop mới cho controller.
 */
export const updateBranchAddress = async (shopId, validatedData, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = currentUser ? isShopOwner(currentUser, shop) : false;
  const isManager = Boolean(
    currentUser &&
    role === 'branchmanager' &&
    shop.managerId &&
    shop.managerId.toString() === currentUser._id.toString()
  );

  if (currentUser && !isOwner && !isManager) {
    throw validationError('Bạn không có quyền chỉnh sửa địa chỉ chi nhánh này.', 403);
  }

  const addressChanged =
    validatedData.address !== shop.address ||
    validatedData.city !== shop.city ||
    validatedData.ward !== shop.ward;

  shop.address = validatedData.address;
  shop.city = validatedData.city;
  shop.ward = validatedData.ward;
  shop.latitude = validatedData.latitude;
  shop.longitude = validatedData.longitude;
  applyShopGhnLocationFields(shop, validatedData, true);

  if (validatedData.phone) {
    shop.phone = validatedData.phone;
  }

  if (addressChanged) {
    await saveShopAndSyncLocations(shop, { address: branchLocationAddress(shop) });
  } else {
    await shop.save();
  }
  await shop.populate('ownerId', 'FullName Email Role Status phone');

  return shop;
};

/**
 * [UC-12 / UC-13] Cập nhật hồ sơ thông tin chi nhánh và quản lý bổ nhiệm (được gọi từ shopController.updateShopInfo).
 * - Chức năng:
 *   1) Kiểm tra tồn tại Shop và quyền cập nhật (Owner, Branch Manager đang phụ trách shop, hoặc Admin).
 *   2) Chặn Branch Manager gửi managerId (403 - chỉ Owner/Admin được đổi quản lý).
 *   3) Check trùng tên qua checkDuplicateBranchName(), cập nhật các trường hồ sơ, gọi applyShopGhnLocationFields() nếu đổi địa chỉ/mã GHN,
 *      kiểm tra trạng thái (không đổi khi PENDING/REJECTED) và kiểm tra ràng buộc 1:1 qua checkManagerAssignment1to1() nếu Owner đổi managerId.
 * - Bước tiếp theo: Lưu shop vào MongoDB, populate ownerId & managerId rồi trả về cho controller.
 */
export const updateBranchInfo = async (shopId, validated, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = currentUser ? isShopOwner(currentUser, shop) : false;
  const isManager = Boolean(
    currentUser &&
    role === 'branchmanager' &&
    shop.managerId &&
    shop.managerId.toString() === currentUser._id.toString()
  );

  if (currentUser && !isOwner && !isManager) {
    throw validationError('Bạn không có quyền cập nhật thông tin chi nhánh này.', 403);
  }

  if (validated.managerId !== undefined) {
    if (currentUser && !isOwner) {
      throw validationError('Chỉ Shop Owner mới có quyền thay đổi Quản lý chi nhánh.', 403);
    }
    shop.managerId = validated.managerId
      ? await resolveEligibleBranchManager(validated.managerId, shop._id)
      : null;
  }

  const prevName = shop.name;
  const prevStatus = shop.status;

  if (validated.name !== undefined && validated.name !== shop.name) {
    await checkDuplicateBranchName(validated.name, shop._id);
    shop.name = validated.name;
  }
  // Chỉ coi địa chỉ hành chính thay đổi khi address/city/ward đổi; việc nhích tọa độ GPS giữ nguyên mã GHN cũ.
  const addressChanged =
    (validated.address !== undefined && validated.address !== shop.address) ||
    (validated.city !== undefined && validated.city !== shop.city) ||
    (validated.ward !== undefined && validated.ward !== shop.ward);

  if (validated.description !== undefined) shop.description = validated.description;
  if (validated.phone !== undefined) shop.phone = validated.phone;
  if (validated.address !== undefined) shop.address = validated.address;
  if (validated.city !== undefined) shop.city = validated.city;
  if (validated.ward !== undefined) shop.ward = validated.ward;
  if (validated.latitude !== undefined) shop.latitude = validated.latitude;
  if (validated.longitude !== undefined) shop.longitude = validated.longitude;
  const ghnMetaTouched =
    validated.provinceId !== undefined ||
    validated.wardCode !== undefined;
  applyShopGhnLocationFields(shop, validated, addressChanged || ghnMetaTouched);
  if (validated.imageUrl !== undefined) shop.imageUrl = validated.imageUrl;
  if (validated.bannerUrl !== undefined) shop.bannerUrl = validated.bannerUrl;
  if (validated.openingHours !== undefined) shop.openingHours = validated.openingHours;

  if (validated.status !== undefined) {
    if (['PENDING', 'REJECTED'].includes(shop.status)) {
      throw validationError('Không thể thay đổi trạng thái khi gian hàng đang chờ xét duyệt hoặc đã bị từ chối.', 400);
    }
    shop.status = validated.status;
  }

  const nameChanged = shop.name !== prevName;
  const statusChanged = shop.status !== prevStatus;
  const locationSyncPatch = buildBranchLocationSyncFields({
    shop,
    nameChanged,
    addressChanged,
    statusChanged,
  });

  if (locationSyncPatch) {
    await saveShopAndSyncLocations(shop, locationSyncPatch, { clearCacheOnStatus: statusChanged });
  } else {
    await shop.save();
  }

  await shop.populate('ownerId', 'FullName Email Role Status phone');
  await shop.populate('managerId', 'FullName Email Role Status Information Avatar phone');

  return shop;
};

/**
 * [UC-13] Bổ nhiệm hoặc thay đổi Quản lý chi nhánh cho một chi nhánh thuộc sở hữu của Shop Owner.
 * - Chỉ Shop Owner sở hữu chi nhánh mới được phép bổ nhiệm; chặn Admin và giữ nguyên tắc 1 quản lý / 1 chi nhánh.
 */
export const assignBranchManager = async (shopId, managerId, currentUser) => {
  validateObjectId(shopId, 'chi nhánh');
  validateObjectId(managerId, 'người quản lý (managerId)');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy chi nhánh cần bổ nhiệm.', 404);
  }

  if (currentUser && !isShopOwner(currentUser, shop)) {
    throw validationError('Chỉ Shop Owner sở hữu chi nhánh mới có quyền bổ nhiệm Quản lý chi nhánh.', 403);
  }

  shop.managerId = await resolveEligibleBranchManager(managerId, shop._id);
  if (!shop.ownerId && currentUser?._id) {
    shop.ownerId = currentUser._id;
  }

  await shop.save();
  await shop.populate('ownerId', 'FullName Email Role Status phone');
  await shop.populate('managerId', 'FullName Email Role Status Information Avatar phone');

  return shop;
};

/**
 * [UC-13] Khởi tạo một chi nhánh mới trong mạng lưới chuỗi cửa hàng và tự động tạo kho cửa hàng liên kết (type: 'store') trong cùng transaction.
 * - Được gọi từ: shopController.createBranch (POST /api/shops) sau khi validateCreateBranchInput().
 */
export const createNewBranch = async (validated, currentUser) => {
  if (currentUser && !['shopowner', 'owner'].includes(cleanUserRole(currentUser))) {
    throw validationError('Chỉ Shop Owner mới có quyền tạo chi nhánh mới.', 403);
  }

  await checkDuplicateBranchName(validated.name);

  let resolvedOwnerId = currentUser?._id || null;
  if (!resolvedOwnerId && !currentUser) {
    const shopOwner = await User.findOne({ Role: { $in: ['SHOP_OWNER', 'shop_owner', 'OWNER', 'owner'] } });
    if (shopOwner) resolvedOwnerId = shopOwner._id;
  }

  if (!resolvedOwnerId) {
    throw validationError('Không tìm thấy tài khoản Shop Owner để liên kết chi nhánh.', 400);
  }

  // Nếu có bổ nhiệm Quản lý chi nhánh ngay lúc tạo: kiểm tra tồn tại, đúng vai trò, đang active và chưa phụ trách cơ sở khác.
  const validManagerId = validated.managerId
    ? await resolveEligibleBranchManager(validated.managerId)
    : null;

  const finalImageUrl = validated.imageUrl || DEFAULT_SHOP_IMAGE;
  const finalBanner = validated.bannerUrl || DEFAULT_SHOP_BANNER;

  const branchData = {
    ownerId: resolvedOwnerId,
    managerId: validManagerId,
    name: validated.name,
    description: validated.description,
    phone: validated.phone,
    address: validated.address,
    city: validated.city,
    ward: validated.ward,
    latitude: validated.latitude,
    longitude: validated.longitude,
    imageUrl: finalImageUrl,
    bannerUrl: finalBanner,
    openingHours: validated.openingHours,
    status: 'ACTIVE',
  };

  let newBranch;
  await runInBranchTransaction(async (session) => {
    const branch = new Shop(branchData);
    applyShopGhnLocationFields(branch, validated, true);
    await branch.save(session ? { session } : undefined);
    if (canRunLocationOp('create')) {
      await InventoryLocation.create(
        [buildBranchLocation(branch)],
        session ? { session } : undefined
      );
    }
    newBranch = branch;
  });

  if (typeof newBranch?.$session === 'function') newBranch.$session(null);
  clearStoreLocationCache();

  await newBranch.populate('ownerId', 'FullName Email Role Status phone');
  await newBranch.populate('managerId', 'FullName Email Role Status Information Avatar phone');

  return newBranch;
};

/**
 * [UC-13] Xóa mềm chi nhánh đã bị khóa theo chính sách phân quyền và ngừng kích hoạt kho cửa hàng liên kết.
 */
export const removeBranch = async (shopId, currentUser) => {
  validateObjectId(shopId, 'chi nhánh');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy chi nhánh cần xóa.', 404);
  }

  if (currentUser && !isShopOwner(currentUser, shop)) {
    throw validationError('Chỉ Shop Owner sở hữu chi nhánh mới có quyền xóa chi nhánh.', 403);
  }

  const remainingFilter = shop.ownerId
    ? { ownerId: shop.ownerId, isDeleted: { $ne: true } }
    : { isDeleted: { $ne: true } };
  const activeCount = await Shop.countDocuments(remainingFilter);
  if (activeCount <= 1) {
    throw validationError('Chuỗi phải duy trì ít nhất một chi nhánh đang hoạt động, không thể xóa chi nhánh cuối cùng.', 400);
  }

  shop.isDeleted = true;
  shop.deletedAt = new Date();
  shop.status = 'SUSPENDED';
  shop.managerId = null;

  await saveShopAndSyncLocations(shop, { status: 'inactive' }, { clearCacheOnStatus: true });

  return {
    deletedId: shop._id,
    branchName: shop.name,
  };
};

/**
 * [UC-13] Lấy danh sách tài khoản Quản lý chi nhánh (Branch Manager) đủ điều kiện bổ nhiệm kèm đếm số chi nhánh đang phụ trách.
 * - Được gọi từ: shopController.getBranchManagers (GET /api/shops/managers).
 * - Chức năng: Lọc User đang ACTIVE có vai trò Branch Manager -> chạy Aggregation Pipeline đếm số chi nhánh chưa xóa mềm theo managerId
 *   -> chỉ giữ những tài khoản chưa phụ trách chi nhánh nào (ràng buộc 1:1) để trả về dropdown bổ nhiệm ở FE.
 */
export const listEligibleBranchManagers = async () => {
  const users = await User.find(
    {
      Role: {
        $regex: /^branch_?manager$/i,
      },
      Status: { $in: ['active', 'ACTIVE'] },
    },
    'FullName Email Role Status Information Avatar createdAt'
  ).lean();

  // Bộ lọc nghiêm ngặt: Đảm bảo không tài khoản khách hàng hay vai trò nào khác lọt vào
  const validBranchManagers = (users || []).filter((u) => {
    const r = cleanUserRole(u);
    return r === 'branchmanager' && r !== 'customer';
  });

  const managerIds = validBranchManagers.map((u) => u._id);

  // Aggregation Pipeline: Đếm số lượng chi nhánh từng quản lý đang phụ trách theo thời gian thực
  const branchCounts = await Shop.aggregate([
    {
      $match: {
        managerId: { $in: managerIds },
        isDeleted: { $ne: true },
      },
    },
    {
      $group: {
        _id: '$managerId',
        count: { $sum: 1 },
      },
    },
  ]);

  const countMap = new Map(branchCounts.map((b) => [String(b._id), b.count]));

  return validBranchManagers
    .filter((u) => (countMap.get(String(u._id)) || 0) === 0)
    .map((u) => {
      let phone = '';
      if (Array.isArray(u.Information) && u.Information.length > 0) {
        phone = u.Information[0]?.Phone || '';
      }

      return {
        _id: u._id,
        FullName: u.FullName,
        Email: u.Email,
        Role: u.Role,
        Status: u.Status,
        Avatar: u.Avatar || '',
        phone,
        assignedBranchesCount: 0,
      };
    });
};
