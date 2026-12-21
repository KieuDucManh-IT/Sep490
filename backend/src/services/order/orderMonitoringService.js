import { activeApproval, readCoverage, readyPhase } from '../sale&rental/order-readiness.js';
import mongoose from 'mongoose';
import { branchWorklist } from './branch-order-worklist.js';
import { operationalRentalFilter } from '../../utils/rentalStatus.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { SalesReturnDetail } from '../../models/sale&rental/SalesReturnDetail.js';
import { RentalReturn } from '../../models/sale&rental/RentalReturn.js';
import { RentalReturnDetail } from '../../models/sale&rental/RentalReturnDetail.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { getRentalReturnProgress } from '../sale&rental/rentalReturnService.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import User from '../../models/system/User.js';
import { ProductImage } from '../../models/masterdata/ProductImages.js';
import { groupImagesByProduct, imageUrlForColor, orderedImageUrls } from '../masterdata/productImageHelper.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { syncSingleShipmentFromGHN } from '../shipping/shipmentSyncService.js';

import { appError as fail } from '../warehouse/shared/errors.js';

/**
 * Gắn tiến độ trả từng món (returnedQuantity / remainingQuantity) và cờ settled
 * cho danh sách đơn thuê, dùng chung cho monitoring & rentalOrderService.
 */
export const enrichRentalOrdersPartialProgress = async (orders = [], details = [], shipments = []) => {
  const orderIds = orders.map((o) => o._id);
  const completedReturns = orderIds.length
    ? await RentalReturn.find({ rentalOrderId: { $in: orderIds }, returnStatus: 'completed' })
        .select('_id rentalOrderId shipmentId')
        .lean()
    : [];

  const completedReturnIds = completedReturns.map((r) => r._id);
  const settledShipmentIds = new Set(completedReturns.map((r) => String(r.shipmentId)).filter(Boolean));
  const returnDetails = completedReturnIds.length
    ? await RentalReturnDetail.find({ rentalReturnId: { $in: completedReturnIds } }).lean()
    : [];

  const returnedByDetail = new Map();
  for (const rd of returnDetails) {
    if (rd.rentalOrderDetailId) {
      const k = String(rd.rentalOrderDetailId);
      returnedByDetail.set(k, (returnedByDetail.get(k) || 0) + Number(rd.quantityReturned || 1));
    }
  }

  const detailsByOrderId = new Map();
  for (const d of details) {
    const k = String(d.rentalOrderId);
    if (!detailsByOrderId.has(k)) detailsByOrderId.set(k, []);
    const qty = Number(d.quantity || 1);
    const returnedQuantity = Math.min(qty, returnedByDetail.get(String(d._id)) || 0);
    detailsByOrderId.get(k).push({
      ...d,
      returnedQuantity,
      remainingQuantity: Math.max(0, qty - returnedQuantity),
    });
  }

  const shipmentsByOrderId = new Map();
  for (const s of shipments) {
    const plain = s.toObject ? s.toObject() : s;
    const k = String(plain.orderId);
    if (!shipmentsByOrderId.has(k)) shipmentsByOrderId.set(k, []);
    const isSettled = plain.shipmentType === 'return'
      && plain.shipmentStatus === 'delivered'
      && settledShipmentIds.has(String(plain._id));
    shipmentsByOrderId.get(k).push(isSettled ? { ...plain, settled: true } : plain);
  }

  return { detailsByOrderId, shipmentsByOrderId };
};

/**
 * Chọn ra vận đơn đại diện đang hoạt động cho đơn hàng
 * Chỉ lấy vận đơn chưa hủy (preparing, shipped, delivered)
 * Nếu tất cả vận đơn đều đã hủy -> trả về null để đơn hàng hiển thị đúng trạng thái vòng đời của đơn
 */
export const mapSalesReturnItems = (returnDetails = [], orderItems = []) => {
  const itemMap = new Map((orderItems || []).map((it) => [String(it._id), it]));
  return (returnDetails || []).map((rd) => {
    const od = itemMap.get(String(rd.salesOrderDetailId));
    return {
      salesOrderDetailId: rd.salesOrderDetailId,
      name: od?.variantId?.variantName || od?.variantId?.productId?.name || 'Sản phẩm Vestora',
      sku: od?.variantId?.sku || od?.variantId?.productId?.productCode || '',
      size: od?.variantId?.size || '',
      color: od?.variantId?.color || '',
      quantity: rd.quantityReturned || 1,
      price: rd.unitRefundAmount || 0,
    };
  });
};

/**
 * Chọn vận đơn đại diện đang hoạt động, ưu tiên vận đơn thu hồi hoặc vận đơn có mã vận chuyển mới nhất
 */
export const resolvePrimaryShipment = (list = []) => {
  if (!Array.isArray(list) || !list.length) return null;
  const active = list.filter((s) => s && ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus));
  if (active.length > 0) {
    // Ưu tiên vận đơn thu hồi (return) đang active
    const activeReturn = active.find((s) => s.shipmentType === 'return');
    if (activeReturn) {
      return activeReturn;
    }

    // Sắp xếp theo ngày tạo mới nhất lên đầu
    const sorted = [...active].sort((a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0));
    const withCode = sorted.find((s) => Boolean(s.trackingCode && !s.trackingCode.startsWith('TRK-') && !s.trackingCode.startsWith('SHP-')));
    return withCode || sorted[0];
  }
  return null;
};

// Ảnh của dòng đơn: ảnh theo màu của biến thể → ảnh đại diện sản phẩm (TASK-007).
const attachProductImages = async (details = []) => {
  if (!details || !details.length) return details;
  /**
   * Trích xuất chuỗi ID sản phẩm từ cấu trúc dòng chi tiết đơn hàng đã hoặc chưa populate
   */
  const productIdOf = (d) => {
    const pId = d.variantId?.productId?._id || d.variantId?.productId || d.productId?._id || d.productId;
    return pId ? String(pId) : '';
  };
  const productIds = [...new Set(details.map(productIdOf).filter(Boolean))];
  if (!productIds.length) return details;

  const images = await ProductImage.find({ productId: { $in: productIds } }).lean();
  const recordsByProduct = groupImagesByProduct(images.filter((img) => img.imageUrl));

  for (const d of details) {
    const pId = productIdOf(d);
    const records = (pId && recordsByProduct.get(pId)) || [];
    const productImagesList = orderedImageUrls(records);
    const itemImage =
      (records.length && imageUrlForColor(records, d.variantId?.color)) ||
      (Array.isArray(d.variantId?.productId?.images) && d.variantId.productId.images[0]) ||
      d.variantId?.productId?.image ||
      d.variantId?.image ||
      d.image ||
      '';

    d.image = itemImage;
    d.imageUrl = itemImage;
    if (d.variantId && typeof d.variantId === 'object') {
      d.variantId.image = itemImage;
      d.variantId.imageUrl = itemImage;
      if (d.variantId.productId && typeof d.variantId.productId === 'object') {
        d.variantId.productId.image = itemImage;
        d.variantId.productId.imageUrl = itemImage;
        d.variantId.productId.images = productImagesList.length > 0 ? productImagesList : (itemImage ? [itemImage] : []);
      }
    }
  }

  return details;
};

/**
 * Chuẩn hóa tên vai trò người dùng về chữ thường và loại bỏ khoảng trắng, gạch dưới, gạch nối
 */
const normalizeRole = (r) =>
  String(r || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '');

/**
 * Thoát ký tự đặc biệt trong chuỗi tìm kiếm đơn hàng trước khi dựng biểu thức chính quy
 */
const escapeRegex = (val) => String(val || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Xây dựng điều kiện tìm kiếm $or theo mã đơn, người nhận, số điện thoại và thông tin khách hàng
 */
const buildMonitoringSearchOr = async (search) => {
  const trimmed = String(search || '').trim();
  if (!trimmed) return null;

  const rx = { $regex: escapeRegex(trimmed), $options: 'i' };
  const matchedUsers = await User.find({
    $or: [
      { FullName: rx },
      { Email: rx },
      { 'Information.Phone': rx },
    ],
  })
    .select('_id')
    .lean();

  const customerIds = matchedUsers.map((u) => u._id);
  return [
    { orderCode: rx },
    { 'shippingAddress.receiverName': rx },
    { 'shippingAddress.phone': rx },
    ...(customerIds.length ? [{ customerId: { $in: customerIds } }] : []),
  ];
};

/**
 * Gắn một hoặc nhiều nhóm điều kiện $or vào bộ lọc MongoDB bằng $or hoặc $and
 */
const applyOrGroups = (filter, orGroups = []) => {
  if (orGroups.length === 1) {
    filter.$or = orGroups[0];
  } else if (orGroups.length > 1) {
    filter.$and = orGroups.map(($or) => ({ $or }));
  }
};

/**
 * Kiểm tra mã chi nhánh của đơn hàng có nằm trong phạm vi location được phép truy cập hay không
 */
const isLocationAllowed = (scope, orderLocationId) => {
  if (!scope || !scope.locationFilter) return true;
  const targetId = String(orderLocationId?._id || orderLocationId || '');
  if (scope.locationFilter.$in && Array.isArray(scope.locationFilter.$in)) {
    return scope.locationFilter.$in.some((id) => String(id) === targetId);
  }
  return String(scope.locationFilter) === targetId;
};

/**
 * Xác định phạm vi chi nhánh hoặc toàn chuỗi được phép xem dựa trên vai trò và chi nhánh yêu cầu
 */
export const resolveLocationScope = async (
  user,
  requestedBranchId = '',
  { allowAdmin = true } = {}
) => {
  const role = normalizeRole(user?.Role || user?.role);

  if (role === 'branchmanager') {
    let shop;
    if (requestedBranchId) {
      if (!mongoose.isValidObjectId(requestedBranchId)) {
        throw fail('Mã chi nhánh không hợp lệ.', 400);
      }
      shop = await Shop.findOne({
        _id: requestedBranchId,
        managerId: user._id,
        isDeleted: { $ne: true },
      })
        .select('_id name code managerId address phone status')
        .lean();

      if (!shop) {
        throw fail('Bạn không có quyền truy cập dữ liệu đơn hàng của chi nhánh khác.', 403);
      }

      if (String(shop.managerId) !== String(user._id) || String(shop._id) !== String(requestedBranchId)) {
        throw fail('Bạn không có quyền truy cập dữ liệu đơn hàng của chi nhánh khác.', 403);
      }
    } else {
      const q1 = Shop.findOne({
        managerId: user._id,
        status: 'ACTIVE',
        isDeleted: { $ne: true },
      });
      if (typeof q1.sort === 'function') q1.sort({ createdAt: 1, _id: 1 });
      shop = await q1.select('_id name code managerId address phone status').lean();

      if (!shop) {
        const q2 = Shop.findOne({
          managerId: user._id,
          isDeleted: { $ne: true },
        });
        if (typeof q2.sort === 'function') q2.sort({ createdAt: 1, _id: 1 });
        shop = await q2.select('_id name code managerId address phone status').lean();
      }

      if (!shop) {
        throw fail('Tài khoản chưa được chỉ định chi nhánh vận hành đang hoạt động.', 403);
      }
    }

    let storeLocations = [];
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      storeLocations = (await InventoryLocation.find({
        shopId: shop._id,
        status: 'active',
      })
        .select('_id code name type shopId')
        .lean()) || [];
    }

    if (!storeLocations.length) {
      const single = await InventoryLocation.findOne({
        shopId: shop._id,
        type: 'store',
        status: 'active',
      })
        .select('_id code name type shopId')
        .lean();
      if (single) storeLocations = [single];
    }

    let locationFilter;
    if (storeLocations.length === 1) {
      locationFilter = storeLocations[0]._id;
    } else if (storeLocations.length > 1) {
      locationFilter = { $in: storeLocations.map((loc) => loc._id) };
    } else {
      locationFilter = new mongoose.Types.ObjectId();
    }

    return {
      locationFilter,
      shop,
      storeLocation: storeLocations[0] || null,
      storeLocations,
      isChainScope: false,
    };
  }

  const allowedChainRoles = allowAdmin ? ['shopowner', 'owner', 'admin'] : ['shopowner', 'owner'];
  if (allowedChainRoles.includes(role)) {
    if (requestedBranchId) {
      if (!mongoose.isValidObjectId(requestedBranchId)) {
        throw fail('Mã chi nhánh không hợp lệ.', 400);
      }

      const rawShop = await Shop.findById(requestedBranchId)
        .select('_id name code address phone isDeleted')
        .lean();
      const shop = rawShop && !rawShop.isDeleted ? rawShop : null;

      let storeLocations = [];
      if (!rawShop?.isDeleted && mongoose.connection && mongoose.connection.readyState === 1) {
        storeLocations = (await InventoryLocation.find({
          shopId: requestedBranchId,
          status: 'active',
        })
          .select('_id code name type shopId')
          .lean()) || [];
      }

      if (!rawShop?.isDeleted && !storeLocations.length) {
        const single = await InventoryLocation.findOne({
          shopId: requestedBranchId,
          type: 'store',
          status: 'active',
        })
          .select('_id code name type shopId')
          .lean();
        if (single) storeLocations = [single];
      }

      let locationFilter;
      if (storeLocations.length === 1) {
        locationFilter = storeLocations[0]._id;
      } else if (storeLocations.length > 1) {
        locationFilter = { $in: storeLocations.map((loc) => loc._id) };
      } else {
        locationFilter = new mongoose.Types.ObjectId();
      }

      return {
        locationFilter,
        shop: shop || null,
        storeLocation: storeLocations[0] || null,
        storeLocations,
        isChainScope: false,
      };
    }

    return {
      locationFilter: null,
      shop: null,
      storeLocation: null,
      isChainScope: true,
    };
  }

  throw fail('Bạn không có quyền truy cập tính năng giám sát đơn hàng.', 403);
};

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-046 */
/**
 * Kiểm tra quyền quản lý chi nhánh, áp dụng từ khóa tìm kiếm và tải danh sách công việc chi nhánh
 */
async function readBranchWorklist(user, scope, filter, query, rental, page, limit) {
  if (normalizeRole(user?.Role || user?.role) !== 'branchmanager' || !scope.locationFilter) {
    throw fail('Chỉ quản lý chi nhánh được xem danh sách công việc.', 403);
  }
  const search = await buildMonitoringSearchOr(query.search);
  if (search) filter.$or = search;
  const result = await branchWorklist({ rental, filter, query, page, limit });
  return { ...result, scope: { isChainScope: false, shop: scope.shop, location: scope.storeLocation } };
}

/**
 * Get Paginated List of Rental Orders with dynamic scoping
 */
export const getRentalOrders = async (user, query = {}) => {
  const { branchId, search, status, rentalStatus, fromDate, toDate } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 10));
  const skip = (page - 1) * limit;

  const scope = await resolveLocationScope(user, branchId, { allowAdmin: false });
  const monitoringStatuses = [...operationalRentalFilter().$in, 'requested'];
  const filter = { rentalStatus: { $in: monitoringStatuses } };

  if (scope.locationFilter) {
    filter.locationId = scope.locationFilter;
  }

  if (query.worklist === '1') return readBranchWorklist(user, scope, filter, query, true, page, limit);
  const orGroups = [];
  const selected = status || rentalStatus || '';
  const selectedList = String(selected).split(',').map(value => value.trim()).filter(value => monitoringStatuses.includes(value));
  const activeStatus = String(selected).trim();
  if (activeStatus && activeStatus.toLowerCase() !== 'all') {
    if (activeStatus === 'overdue') {
      orGroups.push([
        { rentalStatus: 'overdue' },
        { rentalStatus: { $in: ['renting', 'partially_returned'] }, dueDate: { $lt: new Date() } },
      ]);
    } else if (activeStatus.includes(',')) {
      filter.rentalStatus = { $in: selectedList };
    } else if (activeStatus === 'confirmed') {
      filter.rentalStatus = { $in: ['confirmed', 'draft'] };
    } else {
      filter.rentalStatus = selectedList.includes(activeStatus) ? activeStatus : { $in: [] };
    }
  }

  if (fromDate || toDate) {
    filter.createdAt = {};
    if (fromDate) filter.createdAt.$gte = new Date(fromDate);
    if (toDate) {
      const end = new Date(toDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = end;
    }
  }

  const searchOr = await buildMonitoringSearchOr(search);
  if (searchOr) orGroups.push(searchOr);
  applyOrGroups(filter, orGroups);

  const [totalItems, orders] = await Promise.all([
    RentalOrder.countDocuments(filter),
    RentalOrder.aggregate([
      { $match: filter },
      { $addFields: {
        closed: { $in: ['$rentalStatus', ['returned', 'cancelled']] },
        daysFromToday: { $ifNull: [
          { $abs: { $dateDiff: { startDate: '$$NOW', endDate: '$startDate', unit: 'day', timezone: 'Asia/Ho_Chi_Minh' } } },
          Number.MAX_SAFE_INTEGER,
        ] },
      } },
      { $sort: { closed: 1, daysFromToday: 1, createdAt: activeStatus === 'requested' ? 1 : -1, _id: 1 } },
      { $skip: skip },
      { $limit: limit },
      { $unset: ['closed', 'daysFromToday'] },
    ]),
  ]);
  await RentalOrder.populate(orders, [
      { path: 'fulfillment.cancelledBy', select: 'FullName Role', options: { lean: true } },
      {
        path: 'customerId',
        select: 'FullName Email AvatarUrl Information',
        options: { lean: true },
      },
      {
        path: 'createdBy',
        select: 'FullName Email Role',
        options: { lean: true },
      },
      {
        path: 'locationId',
        select: 'name code address type shopId',
        options: { lean: true },
        populate: {
          path: 'shopId',
          select: 'name code address phone',
        },
      },
  ]);

  const orderIds = orders.map((o) => o._id);
  const [details, shipments] = await Promise.all([
    orderIds.length
      ? RentalOrderDetail.find({ rentalOrderId: { $in: orderIds } })
          .populate({
            path: 'variantId',
            select: 'sku variantName size color productId',
            populate: {
              path: 'productId',
              select: 'name productCode brand salePrice rentalPricePerDay images',
            },
          })
          .lean()
      : [],
    orderIds.length
      ? OrderShipment.find({ orderType: 'rental', orderId: { $in: orderIds } })
          .sort({ createdAt: -1 })
          .lean()
      : [],
  ]);

  // Đồng bộ nhanh các vận đơn đang trong hành trình (preparing, shipped) từ GHN
  const activeShipments = shipments.filter(
    (s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus)
  );
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) {
          shipments[idx] = updated.toObject ? updated.toObject() : updated;
        }
      }
    });
  }

  await attachProductImages(details);

  const { detailsByOrderId, shipmentsByOrderId } = await enrichRentalOrdersPartialProgress(
    orders,
    details,
    shipments
  );

  const enrichedOrders = orders.map((ord) => {
    const ordShipments = shipmentsByOrderId.get(String(ord._id)) || [];
    const ordItems = detailsByOrderId.get(String(ord._id)) || [];
    return {
      ...ord,
      items: ordItems,
      itemCount: ordItems.reduce((sum, item) => sum + (item.quantity || 1), 0),
      shipments: ordShipments,
      shipment: resolvePrimaryShipment(ordShipments),
    };
  });

  return {
    orders: enrichedOrders,
    pagination: {
      page,
      limit,
      totalItems,
      totalPages: Math.ceil(totalItems / limit) || 1,
    },
    scope: {
      isChainScope: scope.isChainScope,
      shop: scope.shop,
      location: scope.storeLocation,
    },
  };
};

/**
 * Get Rental Order Details by ID
 */
export const getRentalOrderById = async (user, id) => {
  if (!mongoose.isValidObjectId(id)) {
    throw fail('Mã đơn thuê không hợp lệ.', 400);
  }

  let order = await RentalOrder.findById(id)
    .populate('fulfillment.cancelledBy', 'FullName Role')
    .populate({
      path: 'customerId',
      select: 'FullName Email AvatarUrl Information',
    })
    .populate({
      path: 'createdBy',
      select: 'FullName Email Role',
    })
    .populate({
      path: 'locationId',
      select: 'name code address type shopId',
      populate: {
        path: 'shopId',
        select: 'name code address phone latitude longitude managerId',
      },
    })
    .lean();

  if (!order) {
    throw fail('Không tìm thấy đơn thuê yêu cầu.', 404);
  }

  const scope = await resolveLocationScope(user, '', { allowAdmin: false });
  const isRentalManagerOfShop =
    order.locationId?.shopId?.managerId &&
    String(order.locationId.shopId.managerId) === String(user._id);

  if (!isRentalManagerOfShop && !isLocationAllowed(scope, order.locationId)) {
    throw fail('Bạn không có quyền truy cập đơn hàng của chi nhánh khác.', 403);
  }

  const [items, shipments] = await Promise.all([
    RentalOrderDetail.find({ rentalOrderId: order._id })
      .populate({
        path: 'variantId',
        select: 'sku variantName size color attributes productId',
        populate: {
          path: 'productId',
          select: 'name productCode brand material rentalPricePerDay deposit images',
        },
      })
      .lean(),
    OrderShipment.find({ orderType: 'rental', orderId: order._id })
      .sort({ createdAt: -1 })
      .populate({ path: 'createdBy', select: 'FullName Email' }),
  ]);

  const activeShipments = shipments.filter((s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus));
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) shipments[idx] = updated;
      }
    });

    const freshOrder = await RentalOrder.findById(order._id)
      .populate('fulfillment.cancelledBy', 'FullName Role')
      .populate({ path: 'customerId', select: 'FullName Email AvatarUrl Information' })
      .populate({
        path: 'locationId',
        select: 'name code address type shopId',
        populate: { path: 'shopId', select: 'name code address phone latitude longitude' },
      })
      .lean();
    if (freshOrder) order = freshOrder;
  }

  const [progress, settledReturns] = await Promise.all([
    getRentalReturnProgress(order._id),
    RentalReturn.find({ rentalOrderId: order._id, returnStatus: 'completed' }).select('_id shipmentId').lean(),
  ]);
  const settledShipmentIds = new Set(settledReturns.map((r) => String(r.shipmentId)).filter(Boolean));
  const enrichedItems = items.map((it) => {
    const p = progress.progressByDetailId.get(String(it._id));
    return p
      ? { ...it, returnedQuantity: p.returnedQuantity, remainingQuantity: p.remainingQuantity }
      : { ...it, returnedQuantity: 0, remainingQuantity: Number(it.quantity || 1) };
  });

  const resolvedShipments = shipments.map((s) => {
    const plain = s.toObject ? s.toObject() : s;
    const isSettled = plain.shipmentType === 'return' && plain.shipmentStatus === 'delivered' && settledShipmentIds.has(String(plain._id));
    return isSettled ? { ...plain, settled: true } : plain;
  });
  const primaryShipment = resolvePrimaryShipment(resolvedShipments);
  order.shipments = resolvedShipments;
  order.shipment = primaryShipment;
  order.canPrepare = activeApproval(order) && order.fulfillmentPhase === readyPhase && (await readCoverage(order)).ready;
  await attachProductImages(enrichedItems);

  return { order, items: enrichedItems, shipments: resolvedShipments, shipment: primaryShipment };
};

/**
 * Get Paginated List of Sales Orders with dynamic scoping
 */
export const getSalesOrders = async (user, query = {}) => {
  const { branchId, search, status, orderStatus, fromDate, toDate } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 10));
  const skip = (page - 1) * limit;

  const scope = await resolveLocationScope(user, branchId, { allowAdmin: false });
  const filter = {};

  if (scope.locationFilter) {
    filter.locationId = scope.locationFilter;
  }

  if (query.worklist === '1') return readBranchWorklist(user, scope, filter, query, false, page, limit);
  const activeStatus = (status || orderStatus || '').trim();
  if (activeStatus && activeStatus !== 'all') {
    if (activeStatus === 'confirmed') {
      filter.orderStatus = { $in: ['confirmed', 'draft'] };
    } else {
      filter.orderStatus = activeStatus;
    }
  }

  if (fromDate || toDate) {
    filter.createdAt = {};
    if (fromDate) filter.createdAt.$gte = new Date(fromDate);
    if (toDate) {
      const end = new Date(toDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = end;
    }
  }

  const searchOr = await buildMonitoringSearchOr(search);
  if (searchOr) {
    filter.$or = searchOr;
  }

  const [totalItems, orders] = await Promise.all([
    SalesOrder.countDocuments(filter),
    SalesOrder.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate({
        path: 'customerId',
        select: 'FullName Email AvatarUrl Information',
      })
      .populate({
        path: 'createdBy',
        select: 'FullName Email Role',
      })
      .populate({
        path: 'locationId',
        select: 'name code address type shopId',
        populate: {
          path: 'shopId',
          select: 'name code address phone',
        },
      })
      .lean(),
  ]);

  const orderIds = orders.map((o) => o._id);
  const [details, shipments] = await Promise.all([
    orderIds.length
      ? SalesOrderDetail.find({ salesOrderId: { $in: orderIds } })
          .populate({
            path: 'variantId',
            select: 'sku variantName size color productId',
            populate: {
              path: 'productId',
              select: 'name productCode brand salePrice images',
            },
          })
          .lean()
      : [],
    orderIds.length
      ? OrderShipment.find({ orderType: 'sale', orderId: { $in: orderIds } })
          .sort({ createdAt: -1 })
          .lean()
      : [],
  ]);

  // Đồng bộ nhanh các vận đơn đang trong hành trình (preparing, shipped) từ GHN
  const activeShipments = shipments.filter(
    (s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus)
  );
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) {
          shipments[idx] = updated.toObject ? updated.toObject() : updated;
        }
      }
    });
  }

  await attachProductImages(details);

  const detailsByOrderId = new Map();
  details.forEach((item) => {
    const key = String(item.salesOrderId);
    if (!detailsByOrderId.has(key)) detailsByOrderId.set(key, []);
    detailsByOrderId.get(key).push(item);
  });

  const shipmentsByOrderId = new Map();
  shipments.forEach((s) => {
    const key = String(s.orderId);
    if (!shipmentsByOrderId.has(key)) shipmentsByOrderId.set(key, []);
    shipmentsByOrderId.get(key).push(s);
  });

  const enrichedOrders = orders.map((ord) => {
    const ordShipments = shipmentsByOrderId.get(String(ord._id)) || [];
    return {
      ...ord,
      items: detailsByOrderId.get(String(ord._id)) || [],
      itemCount: (detailsByOrderId.get(String(ord._id)) || []).reduce(
        (sum, item) => sum + (item.quantity || 1),
        0
      ),
      shipments: ordShipments,
      shipment: resolvePrimaryShipment(ordShipments),
    };
  });

  return {
    orders: enrichedOrders,
    pagination: {
      page,
      limit,
      totalItems,
      totalPages: Math.ceil(totalItems / limit) || 1,
    },
    scope: {
      isChainScope: scope.isChainScope,
      shop: scope.shop,
      location: scope.storeLocation,
    },
  };
};

/**
 * Get Sales Order Details by ID
 */
export const getSalesOrderById = async (user, id) => {
  if (!mongoose.isValidObjectId(id)) {
    throw fail('Mã đơn bán không hợp lệ.', 400);
  }

  let order = await SalesOrder.findById(id)
    .populate({
      path: 'customerId',
      select: 'FullName Email AvatarUrl Information',
    })
    .populate({
      path: 'createdBy',
      select: 'FullName Email Role',
    })
    .populate({
      path: 'locationId',
      select: 'name code address type shopId',
      populate: {
        path: 'shopId',
        select: 'name code address phone latitude longitude managerId',
      },
    })
    .populate({
      path: 'returnId',
      select: 'returnCode returnStatus returnReason refundAmount requestedAt completedAt',
    })
    .lean();

  if (!order) {
    throw fail('Không tìm thấy đơn bán yêu cầu.', 404);
  }

  const scope = await resolveLocationScope(user, '', { allowAdmin: false });
  const isRentalManagerOfShop =
    order.locationId?.shopId?.managerId &&
    String(order.locationId.shopId.managerId) === String(user._id);

  if (!isRentalManagerOfShop && !isLocationAllowed(scope, order.locationId)) {
    throw fail('Bạn không có quyền truy cập đơn hàng của chi nhánh khác.', 403);
  }

  const returnIdRef = order.returnId?._id || order.returnId;
  const [items, shipments, returnDetails] = await Promise.all([
    SalesOrderDetail.find({ salesOrderId: order._id })
      .populate({
        path: 'variantId',
        select: 'sku variantName size color attributes productId',
        populate: {
          path: 'productId',
          select: 'name productCode brand material salePrice images',
        },
      })
      .lean(),
    OrderShipment.find({ orderType: 'sale', orderId: order._id })
      .sort({ createdAt: -1 })
      .populate({ path: 'createdBy', select: 'FullName Email' }),
    returnIdRef
      ? SalesReturnDetail.find({ salesReturnId: returnIdRef }).lean()
      : Promise.resolve([]),
  ]);

  const activeShipments = shipments.filter((s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus));
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) shipments[idx] = updated;
      }
    });

    const freshOrder = await SalesOrder.findById(order._id)
      .populate({ path: 'customerId', select: 'FullName Email AvatarUrl Information' })
      .populate({
        path: 'locationId',
        select: 'name code address type shopId',
        populate: { path: 'shopId', select: 'name code address phone latitude longitude managerId' },
      })
      .populate({
        path: 'returnId',
        select: 'returnCode returnStatus returnReason refundAmount requestedAt completedAt',
      })
      .lean();
    if (freshOrder) order = freshOrder;
  }

  const returnItems = mapSalesReturnItems(returnDetails, items);
  const resolvedShipments = shipments.map((s) => {
    const plain = s.toObject ? s.toObject() : s;
    if (plain.shipmentType === 'return' && (!Array.isArray(plain.items) || !plain.items.length) && returnItems.length) {
      return { ...plain, items: returnItems };
    }
    return plain;
  });
  const primaryShipment = resolvePrimaryShipment(resolvedShipments);
  order.returnItems = returnItems;
  order.shipments = resolvedShipments;
  order.shipment = primaryShipment;
  order.canPrepare = activeApproval(order) && order.fulfillmentPhase === readyPhase && (await readCoverage(order)).ready;

  return { order, items, shipments: resolvedShipments, shipment: primaryShipment };
};

/**
 * Get Order Metrics (KPI overview) for Rentals and Sales
 */
export const getOrderMetrics = async (user, { branchId = '' } = {}) => {
  const scope = await resolveLocationScope(user, branchId, { allowAdmin: false });
  const matchRental = { ...(scope.locationFilter ? { locationId: scope.locationFilter } : {}), rentalStatus: operationalRentalFilter() };
  const matchSales = scope.locationFilter ? { locationId: scope.locationFilter } : {};

  const [rentalAgg, salesAgg] = await Promise.all([
    RentalOrder.aggregate([
      { $match: matchRental },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$rentalStatus', count: { $sum: 1 } } },
          ],
          totals: [
            {
              $group: {
                _id: null,
                totalRentals: { $sum: 1 },
                totalRentalFee: {
                  $sum: {
                    $cond: [{ $ne: ['$rentalStatus', 'cancelled'] }, '$rentalFee', 0],
                  },
                },
                totalDepositAmount: { $sum: '$depositAmount' },
              },
            },
          ],
          escrowHeld: [
            {
              $match: {
                depositStatus: { $in: ['held', 'partially_refunded', 'partially_deducted'] },
                rentalStatus: { $ne: 'returned' },
              },
            },
            {
              $group: {
                _id: null,
                totalEscrowHeld: {
                  $sum: {
                    $max: [
                      0,
                      {
                        $subtract: [
                          '$depositAmount',
                          {
                            $add: [
                              { $ifNull: ['$refundedDepositAmount', 0] },
                              { $ifNull: ['$deductedDepositAmount', 0] },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ]),
    SalesOrder.aggregate([
      { $match: matchSales },
      {
        $facet: {
          byStatus: [
            { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
          ],
          totals: [
            {
              $group: {
                _id: null,
                totalSales: { $sum: 1 },
                totalAmount: { $sum: '$totalAmount' },
              },
            },
          ],
          completedRevenue: [
            { $match: { orderStatus: 'completed' } },
            {
              $group: {
                _id: null,
                completedRevenue: {
                  $sum: {
                    $max: [
                      0,
                      {
                        $subtract: [
                          { $ifNull: ['$totalAmount', 0] },
                          { $ifNull: ['$refundedAmount', 0] },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ]),
  ]);

  const rentalStatusMap = {};
  (rentalAgg[0]?.byStatus || []).forEach((item) => {
    rentalStatusMap[item._id] = item.count;
  });

  const salesStatusMap = {};
  (salesAgg[0]?.byStatus || []).forEach((item) => {
    salesStatusMap[item._id] = item.count;
  });

  const overdueCount = await RentalOrder.countDocuments({
    ...matchRental,
    $or: [
      { rentalStatus: 'overdue' },
      { rentalStatus: { $in: ['renting', 'partially_returned'] }, dueDate: { $lt: new Date() } },
    ],
  });

  return {
    rentalMetrics: {
      total: rentalAgg[0]?.totals[0]?.totalRentals || 0,
      totalRentalFee: rentalAgg[0]?.totals[0]?.totalRentalFee || 0,
      totalDepositAmount: rentalAgg[0]?.totals[0]?.totalDepositAmount || 0,
      totalDepositHeld: rentalAgg[0]?.escrowHeld[0]?.totalEscrowHeld || 0,
      totalEscrowHeld: rentalAgg[0]?.escrowHeld[0]?.totalEscrowHeld || 0,
      draft: rentalStatusMap.draft || 0,
      confirmed: (rentalStatusMap.confirmed || 0) + (rentalStatusMap.draft || 0),
      renting: rentalStatusMap.renting || 0,
      partially_returned: rentalStatusMap.partially_returned || 0,
      returned: rentalStatusMap.returned || 0,
      cancelled: rentalStatusMap.cancelled || 0,
      overdue: overdueCount,
    },
    salesMetrics: {
      total: salesAgg[0]?.totals[0]?.totalSales || 0,
      totalAmount: salesAgg[0]?.totals[0]?.totalAmount || 0,
      completedRevenue: salesAgg[0]?.completedRevenue[0]?.completedRevenue || 0,
      draft: salesStatusMap.draft || 0,
      confirmed: (salesStatusMap.confirmed || 0) + (salesStatusMap.draft || 0),
      processing: salesStatusMap.processing || 0,
      shipped: salesStatusMap.shipped || 0,
      completed: salesStatusMap.completed || 0,
      cancelled: salesStatusMap.cancelled || 0,
    },
    scope: {
      isChainScope: scope.isChainScope,
      shop: scope.shop,
      location: scope.storeLocation,
    },
  };
};

/**
 * Lấy danh sách đơn thuê của khách hàng kèm chi tiết, ảnh, vận đơn GHN và tiến độ trả từng phần
 */
export const getCustomerRentalOrders = async (user, query = {}) => {
  if (!user?._id) throw fail('Vui lòng đăng nhập để xem đơn thuê.', 401);

  const filter = { customerId: user._id, rentalStatus: operationalRentalFilter() };
  if (query.status && query.status !== 'all') {
    if (query.status === 'overdue') {
      filter.$or = [
        { rentalStatus: 'overdue' },
        { rentalStatus: 'renting', dueDate: { $lt: new Date() } },
      ];
    } else if (query.status === 'confirmed') {
      filter.rentalStatus = { $in: ['confirmed', 'draft'] };
    } else if (query.status === 'returned') {
      filter.rentalStatus = { $in: ['returned', 'partially_returned'] };
    } else {
      filter.rentalStatus = operationalRentalFilter(query.status);
    }
  }
  if (query.search && String(query.search).trim()) {
    filter.orderCode = { $regex: escapeRegex(String(query.search).trim()), $options: 'i' };
  }

  const orders = await RentalOrder.find(filter)
    .sort({ createdAt: -1 })
    .populate('locationId', 'name address phone')
    .lean();

  const orderIds = orders.map((o) => o._id);
  const details = await RentalOrderDetail.find({ rentalOrderId: { $in: orderIds } })
    .populate({
      path: 'variantId',
      populate: { path: 'productId' },
    })
    .lean();

  await attachProductImages(details);

  const shipments = orderIds.length
    ? await OrderShipment.find({ orderType: 'rental', orderId: { $in: orderIds } })
        .sort({ createdAt: -1 })
        .lean()
    : [];

  // Đồng bộ nhanh các vận đơn đang trong hành trình từ GHN
  const activeShipments = shipments.filter(
    (s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus)
  );
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) {
          shipments[idx] = updated.toObject ? updated.toObject() : updated;
        }
      }
    });
  }

  const { detailsByOrderId, shipmentsByOrderId } = await enrichRentalOrdersPartialProgress(
    orders,
    details,
    shipments
  );

  return orders.map((o) => {
    const ordShipments = shipmentsByOrderId.get(String(o._id)) || [];
    return {
      ...o,
      items: detailsByOrderId.get(String(o._id)) || [],
      shipments: ordShipments,
      shipment: resolvePrimaryShipment(ordShipments),
    };
  });
};

/**
 * Xử lý thanh toán tạo đơn mua hoặc đơn thuê, xác thực địa chỉ nhận hàng, chi nhánh và biến thể
 */
export const createCustomerCheckoutOrder = async (user, data = {}, deps = {}) => {
  if (!user?._id) throw fail('Vui lòng đăng nhập để tiến hành đặt hàng.', 401);
  const {
    items = [],
    recipientName,
    phone,
    address,
    province,
    ward,
    deliveryMethod = 'delivery',
    paymentMethod,
    note,
    acceptConsolidation = false,
  } = data;
  if (!Array.isArray(items) || !items.length) {
    throw fail('Không có sản phẩm nào được chọn để thanh toán.', 400);
  }

  const rentalItems = items.filter((it) => it.isRental !== false);
  const saleItems = items.filter((it) => it.isRental === false);

  if (rentalItems.length && normalizeRole(user.Role || user.role) === 'customer') {
    const error = fail('Vui lòng gửi yêu cầu thuê qua /api/rental-requests để cửa hàng xác nhận.', 409);
    error.code = 'ERR_RENTAL_REQUEST_REQUIRED';
    throw error;
  }

  // Đơn thuê chỉ chấp nhận thanh toán qua ví nội bộ Vestora (REQ-RENT-005).
  if (rentalItems.length > 0 && paymentMethod && paymentMethod !== 'wallet') {
    throw fail('Đơn thuê chỉ hỗ trợ thanh toán qua Ví nội bộ Vestora.', 400);
  }
  const online = normalizeRole(user.Role || user.role) === 'customer';
  const salePaymentMethod = ['wallet', 'cod'].includes(paymentMethod) ? paymentMethod : 'cod';

  // Xác định chi nhánh cửa hàng đang hoạt động (không lấy kho tổng).
  let locationId = online ? data.locationId : data.locationId || items[0]?.selectedBranch?.locationId;
  if (online && !mongoose.Types.ObjectId.isValid(locationId)) throw fail('Vui lòng xác nhận chi nhánh tiếp nhận.', 400);
  if (!locationId || !mongoose.Types.ObjectId.isValid(locationId)) {
    const activeStore = await InventoryLocation.findOne({ type: 'store', status: 'active', isDeleted: { $ne: true } }).lean();
    locationId = activeStore?._id;
  }
  if (!locationId || !mongoose.Types.ObjectId.isValid(locationId)) {
    throw fail('Không xác định được chi nhánh hợp lệ để đặt hàng.', 400);
  }

  const receiverName = String(recipientName || user.FullName || user.name || '').trim();
  const receiverPhone = String(phone || user.Phone || user.phone || '').trim();
  const street = deliveryMethod === 'pickup'
    ? String(address || 'Nhận tại Showroom Vestora').trim()
    : String(address || '').trim();
  const city = String(province || data.city || '').trim();
  if (!receiverName || !receiverPhone || !street || !city) {
    throw fail('Vui lòng cung cấp đầy đủ tên người nhận, số điện thoại, địa chỉ và tỉnh/thành phố.', 400);
  }

  const shippingAddress = {
    receiverName,
    phone: receiverPhone,
    street,
    ward: String(ward || '').trim(),
    city,
    provinceId: Number.isFinite(Number(data.provinceId)) ? Number(data.provinceId) : null,
    wardCode: data.wardCode ? String(data.wardCode).trim() : null,
    isNewAddress: Boolean(data.isNewAddress),
  };

  /**
   * Xác định ID biến thể hợp lệ từ biến thể chỉ định hoặc tìm biến thể hoạt động đầu tiên của sản phẩm
   */
  const resolveVariantId = async (it) => {
    if (it.variantId && mongoose.Types.ObjectId.isValid(it.variantId)) {
      return String(it.variantId);
    }
    if (it.productId && mongoose.Types.ObjectId.isValid(it.productId)) {
      const found = await ProductVariant.findOne({
        productId: it.productId,
        status: { $nin: ['inactive', 'INACTIVE'] },
        isDeleted: { $ne: true },
      }).select('_id').lean();
      if (found?._id) return String(found._id);
    }
    throw fail('Biến thể sản phẩm không hợp lệ hoặc không còn tồn tại.', 400);
  };

  const resolvedRentalItems = [];
  let rentalStartDate = null;
  let rentalDueDate = null;
  for (const it of rentalItems) {
    const variantId = await resolveVariantId(it);
    const qty = Math.max(1, Number(it.quantity) || 1);
    if (!rentalStartDate && it.startDate) rentalStartDate = it.startDate;
    if (!rentalDueDate && (it.dueDate || it.endDate)) rentalDueDate = it.dueDate || it.endDate;
    if (!rentalDueDate && rentalStartDate && it.duration) {
      const d = new Date(rentalStartDate);
      if (!Number.isNaN(d.getTime())) {
        d.setDate(d.getDate() + Math.max(1, Number(it.duration) || 1));
        rentalDueDate = d.toISOString().slice(0, 10);
      }
    }
    resolvedRentalItems.push({ variantId, quantity: qty, note: it.note });
  }
  if (rentalItems.length > 0 && (!rentalStartDate || !rentalDueDate)) {
    throw fail('Vui lòng chọn ngày nhận và ngày trả cho sản phẩm thuê.', 400);
  }

  const resolvedSaleItems = [];
  for (const it of saleItems) {
    if (online && !mongoose.Types.ObjectId.isValid(it.variantId)) throw fail('Biến thể mua không hợp lệ.', 400);
    const variantId = await resolveVariantId(it);
    resolvedSaleItems.push({ variantId, quantity: online ? it.quantity : Math.max(1, Number(it.quantity) || 1), note: it.note });
  }

  const runRentalOrder = deps.createRentalOrder
    || (await import('../sale&rental/rentalOrderService.js')).createRentalOrder;
  const saleService = await import('../sale&rental/salesOrderService.js');
  const runSalesOrder = deps.createSalesOrder || (online ? saleService.createSalesOrder : saleService.createLegacySalesOrder);
  if (online && resolvedSaleItems.length) {
    const result = await runSalesOrder({ customerId: user._id, requestKey: data.requestKey,
      locationId: String(locationId), items: resolvedSaleItems, paymentMethod: paymentMethod ?? 'cod',
      expectedTotalAmount: data.expectedTotalAmount, waitConsent: data.waitConsent, shippingAddress, note });
    return { rentalOrder: null, salesOrder: result.order, order: result.order, replayed: result.replayed };
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  let createdRentalOrder = null;
  let createdSalesOrder = null;
  try {
    if (resolvedRentalItems.length > 0) {
      const rentalResult = await runRentalOrder({
        customerId: user._id,
        createdBy: user._id,
        locationId,
        startDate: rentalStartDate,
        dueDate: rentalDueDate,
        items: resolvedRentalItems,
        note: note || '',
        paymentMethod: 'wallet',
        shippingAddress,
        acceptConsolidation: acceptConsolidation === true,
        session,
      });
      createdRentalOrder = rentalResult.order;
    }

    if (resolvedSaleItems.length > 0) {
      const saleResult = await runSalesOrder({
        customerId: user._id,
        createdBy: user._id,
        locationId,
        items: resolvedSaleItems,
        paymentMethod: salePaymentMethod,
        shippingAddress,
        note: note || '',
        acceptConsolidation: acceptConsolidation === true,
        session,
      });
      createdSalesOrder = saleResult.order;
    }

    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }

  if (createdSalesOrder && !deps.createSalesOrder) {
    await saleService.notifyLegacySaleCreated(createdSalesOrder, user._id);
  }
  return {
    rentalOrder: createdRentalOrder,
    salesOrder: createdSalesOrder,
    order: createdRentalOrder || createdSalesOrder,
  };
};

export const createCustomerRentalOrder = createCustomerCheckoutOrder;

/**
 * Lấy danh sách đơn mua của khách hàng kèm chi tiết, ảnh sản phẩm và trạng thái vận đơn GHN
 */
export const getCustomerSalesOrders = async (user, query = {}) => {
  if (!user?._id) throw fail('Vui lòng đăng nhập để xem đơn mua.', 401);

  const filter = { customerId: user._id };
  if (query.status && query.status !== 'all') {
    if (query.status === 'confirmed') {
      filter.orderStatus = { $in: ['confirmed', 'draft'] };
    } else {
      filter.orderStatus = query.status;
    }
  }
  if (query.search && String(query.search).trim()) {
    filter.orderCode = { $regex: escapeRegex(String(query.search).trim()), $options: 'i' };
  }

  const orders = await SalesOrder.find(filter)
    .sort({ createdAt: -1 })
    .populate('locationId', 'name address phone')
    .lean();

  const orderIds = orders.map((o) => o._id);
  const details = await SalesOrderDetail.find({ salesOrderId: { $in: orderIds } })
    .populate({
      path: 'variantId',
      populate: { path: 'productId' },
    })
    .lean();

  await attachProductImages(details);

  const shipments = orderIds.length
    ? await OrderShipment.find({ orderType: 'sale', orderId: { $in: orderIds } })
        .sort({ createdAt: -1 })
        .lean()
    : [];

  // Đồng bộ nhanh các vận đơn đang trong hành trình từ GHN
  const activeShipments = shipments.filter(
    (s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus)
  );
  if (activeShipments.length > 0) {
    const synced = await Promise.all(
      activeShipments.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (updated && updated._id) {
        const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
        if (idx !== -1) {
          shipments[idx] = updated.toObject ? updated.toObject() : updated;
        }
      }
    });
  }

  const detailsByOrder = {};
  for (const d of details) {
    const oid = String(d.salesOrderId);
    if (!detailsByOrder[oid]) detailsByOrder[oid] = [];
    detailsByOrder[oid].push(d);
  }

  const shipmentsByOrder = {};
  for (const s of shipments) {
    const oid = String(s.orderId);
    if (!shipmentsByOrder[oid]) shipmentsByOrder[oid] = [];
    shipmentsByOrder[oid].push(s);
  }

  return orders.map((o) => {
    const ordShipments = shipmentsByOrder[String(o._id)] || [];
    return {
      ...o,
      items: detailsByOrder[String(o._id)] || [],
      shipments: ordShipments,
      shipment: resolvePrimaryShipment(ordShipments),
    };
  });
};

