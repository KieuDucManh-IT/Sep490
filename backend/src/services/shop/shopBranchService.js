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
import { buildBranchLocation } from './branchLocationRules.js';

const cleanUserRole = (u) => String(u?.Role || u?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
const isShopOwner = (u, s) => Boolean(u && (['shopowner', 'owner'].includes(cleanUserRole(u)) || (s?.ownerId && s.ownerId.toString() === u._id.toString())));

/**
 * Kiểm tra tính duy nhất của tên chi nhánh (không phân biệt hoa/thường).
 * Bỏ qua các chi nhánh đã xóa mềm (isDeleted: true).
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
 * Kiểm tra ràng buộc 1:1 giữa Quản lý và Chi nhánh:
 * Mỗi chi nhánh chỉ được quản lý bởi 1 quản lý, và mỗi quản lý chỉ phụ trách duy nhất 1 chi nhánh.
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
        `Quản lý này đã được bổ nhiệm phụ trách chi nhánh "${existingShop.name || 'khác'}". Mỗi chi nhánh chỉ được quản lý bởi 1 quản lý duy nhất.`,
        400
      );
    }
  }
};

/**
 * Lấy danh sách hồ sơ chi nhánh có phân trang, bộ lọc và tìm kiếm đa năng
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

  const queryBuilder = Shop.find(filter)
    .populate('ownerId', 'FullName Email Role Status Information fullName email createdAt updatedAt')
    .populate('managerId', 'FullName Email Role Status Information Avatar phone')
    .sort({ createdAt: 1, _id: 1 });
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
 * Thống kê tổng hợp số lượng chi nhánh theo trạng thái hoạt động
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
 * Lấy chi tiết hồ sơ một chi nhánh theo ID
 */
export const getShopDetails = async (shopId) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } })
    .populate('ownerId', 'FullName Email Role Status Information fullName email phone createdAt updatedAt')
    .populate('managerId', 'FullName Email Role Status Information Avatar phone')
    .lean();

  if (!shop) {
    throw validationError('Không tìm thấy hồ sơ gian hàng.', 404);
  }

  return shop;
};

/**
 * Tạm ngưng hoặc kích hoạt lại hoạt động của chi nhánh
 */
export const toggleShopSuspension = async (shopId, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = isShopOwner(currentUser, shop);
  const isAdminOrOps = currentUser && ['admin', 'operationstaff'].includes(role);
  if (currentUser && !isOwner && !isAdminOrOps) {
    throw validationError('Bạn không có quyền thay đổi trạng thái chi nhánh này.', 403);
  }

  if (!['ACTIVE', 'SUSPENDED'].includes(shop.status)) {
    throw validationError('Chỉ có thể tạm ngưng hoặc kích hoạt lại gian hàng đang ở trạng thái Hoạt động hoặc Tạm ngưng.', 400);
  }

  const nextStatus = shop.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  shop.status = nextStatus;

  await shop.save();

  const message =
    shop.status === 'SUSPENDED'
      ? `Gian hàng "${shop.name}" đã được chuyển sang trạng thái TẠM NGƯNG HOẠT ĐỘNG.`
      : `Gian hàng "${shop.name}" đã được KÍCH HOẠT HOẠT ĐỘNG TRỞ LẠI thành công.`;

  return {
    shopId: shop._id,
    status: shop.status,
    message,
  };
};

/**
 * Cập nhật trạng thái vòng đời của gian hàng (Dành riêng cho Admin xét duyệt)
 */
export const updateOperatingStatus = async (shopId, targetStatus) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  shop.status = targetStatus;

  // Khi gian hàng được duyệt Hoạt động (ACTIVE), tự động nâng quyền tài khoản chủ sở hữu thành SHOP_OWNER
  if (targetStatus === 'ACTIVE' && shop.ownerId) {
    const owner = await User.findById(shop.ownerId);
    if (owner && owner.Role !== 'admin' && owner.Role !== 'ADMIN') {
      owner.Role = 'SHOP_OWNER';
      await owner.save();
    }
  }

  await shop.save();

  return {
    shopId: shop._id,
    name: shop.name,
    status: shop.status,
    message: `Đã cập nhật trạng thái vận hành của gian hàng "${shop.name}" thành ${targetStatus}.`,
  };
};

/**
 * Tìm gian hàng gắn với người dùng hiện tại hoặc gian hàng mặc định của hệ thống
 */
export const resolveMyShopProfile = async ({ ownerId, managerId, branchId }) => {
  let shop = null;

  if (branchId && mongoose.Types.ObjectId.isValid(branchId)) {
    shop = await Shop.findOne({ _id: branchId, isDeleted: { $ne: true } })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  } else if (managerId && mongoose.Types.ObjectId.isValid(managerId)) {
    shop = await Shop.findOne({
      managerId,
      status: { $in: ['ACTIVE', 'PENDING', 'SUSPENDED'] },
      isDeleted: { $ne: true },
    })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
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

  if (!shop) {
    shop = await Shop.findOne({ status: 'ACTIVE', isDeleted: { $ne: true } })
      .sort({ createdAt: 1, _id: 1 })
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();
  }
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
 * Lấy chi nhánh được phân công cho người dùng đã xác thực
 */
export const resolveAssignedBranchForUser = async ({ userId, userRole, branchId }) => {
  if (!userId) {
    throw validationError('Chưa xác thực người dùng. Vui lòng đăng nhập lại.', 401);
  }

  const populateShop = (query) =>
    query
      .populate('ownerId', 'FullName Email Role Status phone')
      .populate('managerId', 'FullName Email Role Status Information Avatar phone')
      .lean();

  const validBranchId = branchId && mongoose.Types.ObjectId.isValid(branchId) ? branchId : null;

  // Ưu tiên 1: Chi nhánh chỉ định theo branchId hoặc chi nhánh đầu tiên user làm quản lý
  let shop = await populateShop(
    Shop.findOne({
      managerId: userId,
      isDeleted: { $ne: true },
      ...(validBranchId ? { _id: validBranchId } : {}),
    }).sort({ createdAt: 1, _id: 1 })
  );

  // Ưu tiên 2: Dự phòng theo vai trò Shop Owner hoặc Admin
  if (!shop) {
    const role = cleanUserRole({ Role: userRole });
    const isOwnerRole = ['shopowner', 'owner'].includes(role);

    if (isOwnerRole || role === 'admin') {
      const fallbackFilter = {
        isDeleted: { $ne: true },
        ...(isOwnerRole ? { ownerId: userId } : {}),
        ...(validBranchId ? { _id: validBranchId } : {}),
      };

      shop = await populateShop(
        Shop.findOne(fallbackFilter).sort({ createdAt: 1, _id: 1 })
      );

      if (!shop && (isOwnerRole || role === 'admin')) {
        shop = await populateShop(
          Shop.findOne({ isDeleted: { $ne: true } }).sort({ createdAt: 1, _id: 1 })
        );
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

const applyShopGhnLocationFields = (target, source = {}, addressChanged = true) => {
  const hasProv = source.provinceId !== undefined && source.provinceId !== null && source.provinceId !== '';
  const hasWard = source.wardCode !== undefined && source.wardCode !== null && source.wardCode !== '';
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
  if (addressChanged) {
    target.provinceId = null;
    target.districtId = null;
    target.wardCode = null;
    target.isNewAddress = false;
  }
};

/**
 * Cập nhật địa chỉ và tọa độ vị trí của chi nhánh
 */
export const updateBranchAddress = async (shopId, validatedData, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = isShopOwner(currentUser, shop);
  const isManager = currentUser && shop.managerId && shop.managerId.toString() === currentUser._id.toString();
  const isAdmin = currentUser && role === 'admin';

  if (currentUser && !isOwner && !isManager && !isAdmin) {
    throw validationError('Bạn không có quyền chỉnh sửa địa chỉ chi nhánh này.', 403);
  }

  shop.address = validatedData.address;
  shop.city = validatedData.city;
  shop.ward = validatedData.ward;
  shop.latitude = validatedData.latitude;
  shop.longitude = validatedData.longitude;
  applyShopGhnLocationFields(shop, validatedData, true);

  if (validatedData.phone) {
    shop.phone = validatedData.phone;
  }

  await shop.save();
  await shop.populate('ownerId', 'FullName Email Role Status phone');

  return shop;
};

/**
 * Cập nhật thông tin chi tiết của chi nhánh và quản lý bổ nhiệm
 */
export const updateBranchInfo = async (shopId, validated, currentUser) => {
  validateObjectId(shopId, 'hồ sơ gian hàng');

  const shop = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!shop) {
    throw validationError('Không tìm thấy gian hàng.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = isShopOwner(currentUser, shop);
  const isManager = currentUser && shop.managerId && shop.managerId.toString() === currentUser._id.toString();
  const isAdmin = currentUser && role === 'admin';

  if (currentUser && !isOwner && !isManager && !isAdmin) {
    throw validationError('Bạn không có quyền cập nhật thông tin chi nhánh này.', 403);
  }

  // Quản lý chi nhánh không được phép tự ý thay đổi Quản lý
  if (isManager && !isOwner && !isAdmin) {
    if (validated.managerId !== undefined) {
      throw validationError('Chỉ Shop Owner mới có quyền thay đổi Quản lý chi nhánh.', 403);
    }
  }

  if (validated.name !== undefined && validated.name !== shop.name) {
    await checkDuplicateBranchName(validated.name, shop._id);
    shop.name = validated.name;
  }
  const addressChanged =
    (validated.address !== undefined && validated.address !== shop.address) ||
    (validated.city !== undefined && validated.city !== shop.city) ||
    (validated.ward !== undefined && validated.ward !== shop.ward) ||
    (validated.latitude !== undefined && validated.latitude !== shop.latitude) ||
    (validated.longitude !== undefined && validated.longitude !== shop.longitude);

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

  // Bổ nhiệm Quản lý chi nhánh (Chỉ Owner hoặc Admin)
  if (validated.managerId !== undefined && (isOwner || isAdmin)) {
    if (!validated.managerId) {
      shop.managerId = null;
    } else {
      const mgrUser = await User.findById(validated.managerId);
      if (!mgrUser) {
        throw validationError('Không tìm thấy tài khoản Quản lý chi nhánh.', 404);
      }

      const roleStr = String(mgrUser.Role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
      if (roleStr !== 'branchmanager') {
        throw validationError('Chỉ có thể bổ nhiệm tài khoản có vai trò Quản lý chi nhánh (Branch Manager).', 400);
      }

      // Ràng buộc 1:1: Một chi nhánh chỉ do 1 quản lý phụ trách, và mỗi quản lý chỉ phụ trách 1 chi nhánh
      await checkManagerAssignment1to1(mgrUser._id, shop._id);
      shop.managerId = mgrUser._id;
    }
  }

  if (!shop.ownerId && isOwner && currentUser?._id) {
    shop.ownerId = currentUser._id;
  }

  await shop.save();

  await shop.populate('ownerId', 'FullName Email Role Status phone');
  await shop.populate('managerId', 'FullName Email Role Status Information Avatar phone');

  return shop;
};

/**
 * Khởi tạo một chi nhánh mới trong mạng lưới chuỗi cửa hàng.
 * Kho cửa hàng (InventoryLocation) của chi nhánh được tạo trong cùng transaction: lỗi thì không tạo cả hai.
 */
export const createNewBranch = async (validated, currentUser) => {
  await checkDuplicateBranchName(validated.name);

  let resolvedOwnerId = currentUser?._id;
  if (cleanUserRole(currentUser) === 'admin' && validated.ownerId) {
    resolvedOwnerId = validated.ownerId;
  }

  if (!resolvedOwnerId) {
    if (validated.ownerId) {
      resolvedOwnerId = validated.ownerId;
    } else {
      const shopOwner = await User.findOne({ Role: { $in: ['SHOP_OWNER', 'shop_owner', 'OWNER', 'owner'] } });
      if (shopOwner) resolvedOwnerId = shopOwner._id;
    }
  }

  if (!resolvedOwnerId) {
    throw validationError('Không tìm thấy tài khoản Shop Owner để liên kết chi nhánh.', 400);
  }

  let validManagerId = null;
  if (validated.managerId) {
    const managerUser = await User.findById(validated.managerId);
    if (!managerUser) {
      throw validationError('Không tìm thấy tài khoản Quản lý chi nhánh.', 404);
    }

    const roleStr = String(managerUser.Role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
    if (roleStr !== 'branchmanager') {
      throw validationError('Chỉ có thể bổ nhiệm tài khoản có vai trò Quản lý chi nhánh (Branch Manager).', 400);
    }

    await checkManagerAssignment1to1(managerUser._id);
    validManagerId = managerUser._id;
  }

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

  const session = await mongoose.startSession();
  let newBranch;
  try {
    await session.withTransaction(async () => {
      // Tạo document trong callback: transaction chạy lại thì bắt đầu từ document mới.
      const branch = new Shop(branchData);
      applyShopGhnLocationFields(branch, validated, true);
      await branch.save({ session });
      await InventoryLocation.create([buildBranchLocation(branch)], { session });
      newBranch = branch;
    });
  } finally {
    await session.endSession();
  }
  // Document đã lưu trong transaction vẫn giữ session cũ; bỏ ra trước khi populate.
  newBranch.$session(null);

  await newBranch.populate('ownerId', 'FullName Email Role Status phone');
  await newBranch.populate('managerId', 'FullName Email Role Status Information Avatar phone');

  return newBranch;
};

/**
 * Xóa mềm một chi nhánh khỏi chuỗi cửa hàng
 * Đảm bảo chuỗi duy trì tối thiểu 1 chi nhánh.
 */
export const removeBranch = async (shopId, currentUser) => {
  validateObjectId(shopId, 'chi nhánh');

  const branch = await Shop.findOne({ _id: shopId, isDeleted: { $ne: true } });
  if (!branch) {
    throw validationError('Không tìm thấy chi nhánh cần xóa.', 404);
  }

  const role = cleanUserRole(currentUser);
  const isOwner = isShopOwner(currentUser, branch);
  const isAdmin = currentUser && role === 'admin';
  if (currentUser && !isOwner && !isAdmin) {
    throw validationError('Bạn không có quyền xóa chi nhánh này.', 403);
  }

  // Duy trì tối thiểu một chi nhánh trong hệ thống
  const totalBranches = await Shop.countDocuments({
    isDeleted: { $ne: true },
  });
  if (totalBranches <= 1) {
    throw validationError('Chuỗi phải duy trì ít nhất một chi nhánh hoạt động. Không thể xóa toàn bộ chi nhánh.', 400);
  }

  // Xóa mềm: đánh dấu isDeleted và gỡ bỏ Quản lý chi nhánh
  branch.isDeleted = true;
  branch.deletedAt = new Date();
  branch.status = 'SUSPENDED';
  branch.managerId = null;
  await branch.save();

  return {
    deletedId: shopId,
    branchName: branch.name,
  };
};

/**
 * Lấy danh sách các tài khoản có vai trò Quản lý chi nhánh (Branch Manager) kèm số lượng chi nhánh đang phụ trách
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
