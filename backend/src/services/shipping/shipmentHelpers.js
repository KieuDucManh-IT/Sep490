import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesReturn } from '../../models/sale&rental/SalesReturn.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { StockMovement } from '../../models/warehouse/inventory/StockMovement.js';
import { resolveLocationScope } from '../order/orderMonitoringService.js';
import { resolveGpsToGhn } from './storeGpsResolver.js';
import * as ghnService from './ghnService.js';
import { Shop } from '../../models/shop/Shop.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { closeReservations, handoverItems } from '../warehouse/orderStockService.js';
import { refreshOutOfStockStatus } from '../warehouse/productStockStatusService.js';

import { appError as fail } from '../warehouse/shared/errors.js';

export { fail };

/**
 * [UC-53] Chuẩn hóa và kiểm tra định dạng số điện thoại Việt Nam (chuyển +84/84 về 0, hỗ trợ di động và cố định).
 * Bước tiếp theo: số điện thoại sau chuẩn hóa được dùng trong senderInfo/receiverInfo gửi GHN API.
 */
export const normalizeAndValidateVnPhone = (rawPhone, partyLabel = 'người nhận') => {
  let phone = String(rawPhone || '').trim().replace(/[\s.-]/g, '');
  if (!phone) throw fail(`Số điện thoại ${partyLabel} không được để trống.`, 400);
  if (phone.startsWith('+84')) phone = `0${phone.slice(3)}`;
  else if (phone.startsWith('84') && phone.length >= 11) phone = `0${phone.slice(2)}`;
  if (!/^(0(3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9])[0-9]{7}|02[0-9]{8,9})$/.test(phone)) {
    throw fail(`Số điện thoại ${partyLabel} không hợp lệ.`, 400);
  }
  return phone;
};

/**
 * Chuẩn hóa đối tượng người gửi / người nhận (Tỉnh/Thành, Quận/Huyện, Phường/Xã)
 */
export const formatPartyInfo = ({
  name,
  phone,
  address,
  provinceId,
  districtId,
  wardCode,
  provinceName,
  districtName,
  wardName,
  isNewAddress,
  latitude,
  longitude,
}) => ({
  name: name || '',
  phone: phone || '',
  address: address || '',
  latitude: latitude ? Number(latitude) : null,
  longitude: longitude ? Number(longitude) : null,
  provinceId: provinceId ? Number(provinceId) : undefined,
  districtId: districtId ? Number(districtId) : undefined,
  wardCode: wardCode ? String(wardCode) : undefined,
  provinceName: provinceName || '',
  districtName: districtName || '',
  wardName: wardName || '',
  isNewAddress: Boolean(isNewAddress),
});

/**
 * [UC-53] Lấy chi tiết đơn hàng (bán/thuê) từ DB và kiểm tra quyền thao tác theo chủ đơn hoặc phạm vi chi nhánh.
 * Gọi từ: calculateOrderShippingFee, createOutboundShipment, executeReturnShipment, cancelShipment, getShipmentsByOrderId.
 * Bước tiếp theo: trả về document đơn hàng đã populate customerId và locationId->shopId để lấy địa chỉ gửi/nhận.
 */
export const fetchOrderAndValidateScope = async (user, orderType, orderId) => {
  if (!['sale', 'rental'].includes(orderType)) {
    throw fail('Loại đơn hàng không hợp lệ (chỉ hỗ trợ sale hoặc rental).', 400);
  }
  if (!mongoose.isValidObjectId(orderId)) {
    throw fail('Mã đơn hàng không hợp lệ.', 400);
  }

  const isRental = orderType === 'rental';
  const Model = isRental ? RentalOrder : SalesOrder;

  const order = await Model.findById(orderId)
    .populate({
      path: 'customerId',
      select: 'FullName Email AvatarUrl Information',
    })
    .populate({
      path: 'locationId',
      select: 'name code address type shopId phone provinceId districtId wardCode ghnShopId',
      populate: {
        path: 'shopId',
        select: 'name code address phone managerId provinceId districtId wardCode isNewAddress ghnShopId city ward latitude longitude',
      },
    })
    .lean();

  if (!order) {
    throw fail(`Không tìm thấy ${isRental ? 'đơn thuê' : 'đơn bán'} yêu cầu.`, 404);
  }

  // Khách hàng chính chủ chỉ được thao tác đơn của chính mình
  const role = String(user?.Role || user?.role || '').toLowerCase().replace(/[\s_-]/g, '');
  if (role === 'customer') {
    const custId = String(order.customerId?._id || order.customerId || '');
    if (custId !== String(user._id)) {
      throw fail('Bạn không có quyền thao tác đơn hàng này.', 403);
    }
    return order;
  }

  // Kiểm tra quyền theo chi nhánh đối với quản lý và nhân viên
  const scope = await resolveLocationScope(user);
  const shopManagerId = order.locationId?.shopId?.managerId;
  const isManagerOfThisShop = shopManagerId && String(shopManagerId) === String(user._id);

  if (!isManagerOfThisShop && scope.locationFilter) {
    const locId = String(order.locationId?._id || order.locationId || '');
    const allowed = Array.isArray(scope.locationFilter.$in)
      ? scope.locationFilter.$in.some((id) => String(id) === locId)
      : String(scope.locationFilter) === locId;

    if (!allowed) {
      throw fail('Bạn không có quyền thao tác vận đơn của chi nhánh khác.', 403);
    }
  }

  return order;
};

/**
 * [UC-53] Xác định thông tin Cửa hàng gửi/nhận hàng (SĐT, địa chỉ, tọa độ GPS và mã hành chính GHN v2/v3).
 * Gọi từ: calculateOrderShippingFee, createOutboundShipment, executeReturnShipment, cancelShipment.
 * Bước tiếp theo: ưu tiên fast-path GHN v3 nếu shop đủ tên Tỉnh/Xã hợp lệ; nếu thiếu mã v2 thì gọi resolveGpsToGhn và tự động cập nhật lại vào DB (không ghi đè shop v3).
 */
export const resolveBranchShippingInfo = async (order) => {
  const loc = order?.locationId || {};
  let shop = loc.shopId || {};

  // Nếu shopId là ObjectId chưa populate hoặc rỗng, tra cứu từ DB
  if (shop && mongoose.isValidObjectId(shop) && typeof shop.name === 'undefined') {
    const foundShop = await Shop.findById(shop).lean();
    if (foundShop) shop = foundShop;
  }

  const originalShopId = shop?._id || null;
  const originalHasAddress = Boolean(shop?.address);
  let persistShopId = originalShopId && originalHasAddress ? originalShopId : null;

  // Chỉ tìm shop mặc định khi gọi ước tính phí ẩn danh (order === null); không mượn chéo địa chỉ shop khác cho đơn cụ thể
  if (!order && !originalHasAddress) {
    const fallbackQuery = Shop.findOne({ status: 'ACTIVE', isDeleted: { $ne: true } });
    const fallbackShop = await (typeof fallbackQuery?.sort === 'function'
      ? fallbackQuery.sort({ createdAt: 1, _id: 1 })
      : fallbackQuery
    ).lean();
    if (fallbackShop) {
      if (fallbackShop._id && fallbackShop.address) {
        persistShopId = fallbackShop._id;
      }
      shop = {
        ...fallbackShop,
        ...shop,
        phone: shop?.phone || fallbackShop.phone,
        address: shop?.address || fallbackShop.address,
        city: shop?.city || fallbackShop.city,
        ward: shop?.ward || fallbackShop.ward,
        provinceId: shop?.provinceId || fallbackShop.provinceId,
        districtId: shop?.districtId || fallbackShop.districtId,
        wardCode: shop?.wardCode || fallbackShop.wardCode,
        isNewAddress: shop?.isNewAddress ?? fallbackShop.isNewAddress,
        ghnShopId: shop?.ghnShopId || fallbackShop.ghnShopId,
      };
    }
  }

  const name = shop.name || loc.name || 'Cửa hàng';
  const rawPhone = shop.phone || loc.phone || '';
  const address = shop.address || loc.address || '';
  const latitude = shop.latitude ?? loc.latitude ?? null;
  const longitude = shop.longitude ?? loc.longitude ?? null;

  if (!rawPhone) {
    throw fail(`Chi nhánh "${name}" chưa được cập nhật số điện thoại liên hệ trên MongoDB Atlas.`, 400);
  }
  if (!address) {
    throw fail(`Chi nhánh "${name}" chưa được cập nhật địa chỉ trên MongoDB Atlas.`, 400);
  }
  const phone = normalizeAndValidateVnPhone(rawPhone, `chi nhánh "${name}"`);

  let provinceId = shop.provinceId || loc.provinceId;
  let districtId = shop.districtId || loc.districtId;
  let wardCode = shop.wardCode || loc.wardCode;
  const ghnShopId = shop.ghnShopId || loc.ghnShopId || null;

  const trimmedWardCode = wardCode ? String(wardCode).trim() : '';
  const hasV3Candidate = Boolean(
    trimmedWardCode &&
    (shop.isNewAddress || (Number(provinceId) >= 1000000 && /^\d+$/.test(trimmedWardCode)))
  );

  // Fast-path GHN v3 (chỉ bypass resolveGpsToGhn khi đủ cả tên Tỉnh & Phường/Xã hợp lệ)
  if (hasV3Candidate) {
    let resolvedProvName = String(shop.city || '').trim();
    let resolvedWardName = String(shop.ward || '').trim();
    if (!resolvedProvName && Number(provinceId) >= 1000000) {
      try {
        const provs = await ghnService.getNewProvinces();
        const foundProv = Array.isArray(provs) && provs.find((p) => Number(p._id) === Number(provinceId));
        if (foundProv?.name) resolvedProvName = foundProv.name;
      } catch { }
    }
    if ((!resolvedWardName || resolvedWardName === trimmedWardCode) && Number(provinceId) > 0 && /^\d+$/.test(trimmedWardCode)) {
      try {
        const wards = await ghnService.getNewWards(provinceId);
        const foundWard = Array.isArray(wards) && wards.find((w) => String(w._id) === trimmedWardCode);
        if (foundWard?.name) resolvedWardName = foundWard.name;
      } catch { }
    }
    if (resolvedProvName && resolvedWardName) {
      return {
        name,
        phone,
        address,
        latitude: latitude ? Number(latitude) : null,
        longitude: longitude ? Number(longitude) : null,
        provinceId: provinceId ? Number(provinceId) : undefined,
        districtId: undefined,
        wardCode: trimmedWardCode,
        provinceName: resolvedProvName,
        wardName: resolvedWardName,
        isNewAddress: true,
        ghnShopId: ghnShopId ? Number(ghnShopId) : undefined,
      };
    }
  }

  // Nếu chi nhánh chưa có ID địa giới GHN v2 trong MongoDB, tự động tra cứu từ GHN API theo địa chỉ/tọa độ
  if (!districtId || !wardCode || hasV3Candidate) {
    const resolvedGhn = await resolveGpsToGhn(latitude, longitude, {
      city: shop.city,
      ward: shop.ward,
      address,
      provinceId,
      districtId: hasV3Candidate ? undefined : districtId,
      wardCode: hasV3Candidate ? undefined : wardCode,
    });
    provinceId = resolvedGhn.provinceId;
    districtId = resolvedGhn.districtId;
    wardCode = resolvedGhn.wardCode;

    const numDistrictId = Number(districtId);
    const numProvinceId = Number(provinceId);
    // Chỉ lưu fallback v2 khi Shop chưa dùng GHN v3 để tránh ghi đè wardCode v3 bằng mã v2 khi mất kết nối tạm thời.
    if (persistShopId && !hasV3Candidate && Number.isFinite(numDistrictId) && numDistrictId > 0 && wardCode) {
      Shop.updateOne(
        { _id: persistShopId },
        {
          $set: {
            districtId: numDistrictId,
            wardCode: String(wardCode),
            ...(Number.isFinite(numProvinceId) && numProvinceId > 0 && numProvinceId < 1000000
              ? { provinceId: numProvinceId }
              : {}),
          },
        }
      ).catch(() => { });
    }
  }

  if (!districtId || !wardCode) {
    throw fail(`Không thể xác định mã Quận/Huyện hoặc Phường/Xã GHN cho chi nhánh "${name}". Vui lòng cập nhật địa chỉ cửa hàng.`, 400);
  }

  return {
    name,
    phone,
    address,
    latitude: latitude ? Number(latitude) : null,
    longitude: longitude ? Number(longitude) : null,
    provinceId: Number(provinceId),
    districtId: Number(districtId),
    wardCode: String(wardCode),
    provinceName: shop.city || '',
    wardName: shop.ward || '',
    isNewAddress: false,
    ghnShopId: ghnShopId ? Number(ghnShopId) : undefined,
  };
};

/**
 * [UC-53] Lấy danh sách sản phẩm từ chi tiết đơn hàng (bán/thuê) để đóng gói danh sách items khai báo với GHN và lưu snapshot vận đơn.
 * Gọi từ: createOutboundShipment.
 * Bước tiếp theo: ánh xạ tên, SKU, số lượng, đơn giá từng sản phẩm (dùng item mặc định nếu đơn không có chi tiết).
 */
export const fetchOrderItemsForGHN = async (orderType, orderId) => {
  const DetailModel = orderType === 'rental' ? RentalOrderDetail : SalesOrderDetail;
  const detailKey = orderType === 'rental' ? 'rentalOrderId' : 'salesOrderId';

  const orderItems = await DetailModel.find({ [detailKey]: orderId })
    .populate({
      path: 'variantId',
      select: 'variantName sku productId',
      populate: { path: 'productId', select: 'name productCode' },
    })
    .lean();

  if (!orderItems.length) {
    return [
      {
        name: 'Trang phục thời trang cao cấp Vestora',
        sku: 'SKU-VESTORA',
        quantity: 1,
        price: 0,
      },
    ];
  }

  return orderItems.map((item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = item.unitPrice ?? item.unitRentalFee ?? Math.round((Number(item.lineTotal) || 0) / qty);
    return {
      name: item.variantId?.variantName || item.variantId?.productId?.name || 'Sản phẩm Vestora',
      sku: item.variantId?.sku || item.variantId?.productId?.productCode || 'SKU-VESTORA',
      quantity: qty,
      price: Math.max(0, Math.round(Number(unitPrice) || 0)),
    };
  });
};

/**
 * [UC-53] Tính số tiền thu hộ (COD) gửi GHN dựa trên loại đơn, trạng thái thanh toán và số tiền customCod (nếu có).
 * Gọi từ: createOutboundShipment.
 * Bước tiếp theo: trả về 0 nếu đơn đã thanh toán đủ (chặn customCod > 0); ngược lại trả customCod hoặc số tiền còn thiếu của đơn.
 */
export const calculateCodAmount = (order, orderType, customCod) => {
  if (!['sale', 'rental'].includes(orderType)) {
    throw fail('Loại đơn hàng không hợp lệ (chỉ hỗ trợ sale hoặc rental).', 400);
  }
  const hasCustomCod = customCod !== undefined && customCod !== null && customCod !== '';
  let parsedCustomCod = null;
  if (hasCustomCod) {
    if (
      typeof customCod === 'boolean' ||
      typeof customCod === 'object' ||
      (typeof customCod === 'string' && customCod.trim() === '')
    ) {
      throw fail('Số tiền thu hộ COD không hợp lệ.', 400);
    }
    parsedCustomCod = Number(customCod);
    if (!Number.isInteger(parsedCustomCod) || parsedCustomCod < 0) {
      throw fail('Số tiền thu hộ COD không hợp lệ.', 400);
    }
  }

  if (order.paymentStatus === 'paid') {
    if (hasCustomCod && parsedCustomCod > 0) {
      throw fail('Đơn hàng đã thanh toán đủ, không thể đặt tiền thu hộ COD lớn hơn 0.', 400);
    }
    return 0;
  }

  if (hasCustomCod) return parsedCustomCod;

  if (orderType === 'sale') {
    return Math.max(0, (order.totalAmount || 0) - (order.paidAmount || 0));
  }
  const totalDue = (order.rentalFee || 0) + (order.depositAmount || 0);
  return Math.max(0, totalDue - (order.paidAmount || 0));
};

/**
 * [UC-53] Lưu bản ghi vận đơn (OrderShipment) vào MongoDB (hỗ trợ chạy trong transaction session nếu truyền vào).
 * Gọi từ: saveShipmentOrRollbackGhn (trong shipmentService.js).
 * Bước tiếp theo: sinh mã vận đơn nội bộ `SHP-...`, khởi tạo `statusHistory` với trạng thái `preparing`, lưu thông tin gửi/nhận, COD, kích thước kiện và danh sách sản phẩm snapshot.
 */
export const saveShipmentRecord = async ({
  user,
  order,
  orderType,
  shipmentType,
  ghnRes,
  senderInfo,
  receiverInfo,
  codAmount = 0,
  weight = 500,
  length = 30,
  width = 20,
  height = 10,
  note = '',
  items = [],
  initialDescription = 'Đơn hàng đã được tạo thành công, đang chờ bàn giao cho bưu tá vận chuyển',
  session = null,
}) => {
  const canonicalTrackingCode = ghnRes.order_code;
  const isFallbackSimulated = Boolean(ghnRes?.isSimulated ?? ghnRes?.isMock);
  const initialHistory = [
    {
      status: 'preparing',
      ghnStatus: 'ready_to_pick',
      description: initialDescription,
      timestamp: new Date(),
    },
  ];

  const shopObj = order.locationId?.shopId;
  const fromShopId = shopObj?._id || (shopObj && typeof shopObj !== 'object' ? shopObj : null) || null;
  const fromLocationId = order.locationId?._id || (order.locationId && typeof order.locationId === 'object' ? order.locationId._id : order.locationId) || null;
  const deliveryAddress = receiverInfo?.address || order.shippingAddress?.street || '';
  const deliveryMethod = order.deliveryMethod || 'delivery';

  const shipmentDateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomHex = crypto.randomBytes(4).toString('hex').toUpperCase();
  const shipmentCode = `SHP-${shipmentDateStr}-${randomHex}`;

  const doc = {
    trackingCode: canonicalTrackingCode,
    shipmentCode,
    orderCode: order.orderCode,
    orderType,
    orderId: order._id,
    fromShopId,
    fromLocationId,
    deliveryAddress,
    deliveryMethod,
    carrierName: 'Giao Hàng Nhanh',
    shipmentType,
    shipmentStatus: 'preparing',
    shippingFee: ghnRes.total_fee || 0,
    codAmount,
    weight: Number(weight) || 500,
    length: Number(length) || 30,
    width: Number(width) || 20,
    height: Number(height) || 10,
    expectedDeliveryTime: ghnRes.expected_delivery_time,
    senderInfo,
    receiverInfo,
    statusHistory: initialHistory,
    items: Array.isArray(items) ? items : [],
    note,
    isSimulated: isFallbackSimulated,
    createdBy: user._id,
    lastSyncedAt: new Date(),
  };

  if (session) {
    const [created] = await OrderShipment.create([doc], { session });
    return created;
  }
  return await OrderShipment.create(doc);
};

/**
 * [UC-53/UC-72] Helper thực thi Mongoose query ở chế độ lean bên trong transaction session (tương thích mock query không có `.session`/`.lean`).
 */
const runLeanInSession = async (query, selectFields = '', session = null) => {
  if (!query) return [];
  let q = session && typeof query.session === 'function' ? query.session(session) : query;
  if (selectFields && typeof q.select === 'function') q = q.select(selectFields);
  return typeof q.lean === 'function' ? await q.lean() : await q;
};

/**
 * [UC-53/UC-72] Thực thi hàm công việc trong MongoDB transaction session (ưu tiên `session.withTransaction` khi replica set đã kết nối, fallback `startTransaction`/`commitTransaction` thủ công).
 * Gọi từ: activateRentalDeliveryIfEligible để cập nhật đơn thuê, hiện vật kho và biến động tồn kho nguyên tử.
 */
const runRentalDeliveryTxn = async (workFn) => {
  const session = await mongoose.startSession();
  try {
    if (typeof session.withTransaction === 'function' && mongoose.connection?.readyState === 1) {
      return await session.withTransaction(
        () => workFn(session),
        { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      );
    }
    session.startTransaction?.();
    try {
      const out = await workFn(session);
      await session.commitTransaction?.();
      return out;
    } catch (err) {
      if (typeof session.inTransaction !== 'function' || session.inTransaction()) {
        await session.abortTransaction?.().catch(() => { });
      }
      throw err;
    }
  } finally {
    await session.endSession?.();
  }
};

/**
 * [UC-53/UC-72] Kích hoạt trạng thái đang thuê (`renting`) và bàn giao hiện vật kho (nếu đơn đã gán mã kho) khi GHN giao thành công.
 * Gọi từ: dùng chung cho webhook/manual delivery và auto-sync (UC-72); chạy trọn vẹn trong transaction để chống split-brain & lệch tồn kho.
 * Bước tiếp theo: claim nguyên tử RentalOrder từ `confirmed` -> `renting`, chuyển InventoryItem `reserved` -> `rented`, ghi StockMovement (`rental_out`) và làm mới trạng thái hết hàng.
 */
export const activateRentalDeliveryIfEligible = async (orderId, actionTime = new Date()) => {
  const precheck = await RentalOrder.findOne({ _id: orderId });
  if (!precheck || precheck.actualDeliveryDate || precheck.rentalStatus !== 'confirmed') {
    return null;
  }

  const durationMs = precheck.dueDate && precheck.startDate
    ? Math.max(86400000, new Date(precheck.dueDate).getTime() - new Date(precheck.startDate).getTime())
    : 3 * 86400000;
  const deliveryDate = new Date(actionTime);
  const nextDueDate = new Date(deliveryDate.getTime() + durationMs);
  const deliveryUpdate = {
    rentalStatus: 'renting',
    actualDeliveryDate: deliveryDate,
    actualPickupDate: deliveryDate,
    startDate: deliveryDate,
    dueDate: nextDueDate,
  };

  const activated = await runRentalDeliveryTxn(async (session) => {
    const claimed = await RentalOrder.updateOne(
      { _id: precheck._id, rentalStatus: 'confirmed', actualDeliveryDate: null },
      { $set: deliveryUpdate },
      { session }
    );
    if ((claimed?.matchedCount ?? claimed?.modifiedCount ?? 0) !== 1) {
      return null;
    }

    const details = await runLeanInSession(
      RentalOrderDetail.find({
        rentalOrderId: precheck._id,
      }),
      '_id variantId quantity',
      session
    );

    const detailIds = Array.isArray(details)
      ? details.map(detail => detail._id).filter(Boolean)
      : [];

    const assignedItems = detailIds.length
      ? await runLeanInSession(
        RentalOrderItem.find({
          rentalOrderDetailId: {
            $in: detailIds,
          },
          status: 'assigned',
        }),
        '',
        session
      )
      : [];

    const assigned = Array.isArray(assignedItems)
      ? assignedItems
      : [];

    const incomplete =
      !details.length ||
      new Set(
        assigned.map(row => String(row.itemId))
      ).size !== assigned.length ||
      assigned.some(
        row =>
          !details.some(
            detail =>
              String(detail._id) ===
              String(row.rentalOrderDetailId)
          )
      ) ||
      details.some(
        detail =>
          assigned.filter(
            row =>
              String(row.rentalOrderDetailId) ===
              String(detail._id)
          ).length !== detail.quantity
      );

    if (incomplete) {
      throw fail(
        'Chưa gán đủ hiện vật cho đơn thuê; cần đối soát trước khi xác nhận bàn giao.',
        409
      );
    }
    const itemIds = assignedItems.map((a) => a.itemId).filter(Boolean);
    const invQuery = InventoryItem.find({ _id: { $in: itemIds } });
    const invItems = itemIds.length
      ? await (typeof invQuery?.session === 'function' ? invQuery.session(session) : invQuery)
      : [];
    if (invItems.length !== itemIds.length) {
      throw fail('Một hoặc nhiều hiện vật đã gán không còn tồn tại trong kho.', 409);
    }
    for (const item of invItems) {
      if (item.status !== 'reserved' || String(item.locationId) !== String(precheck.locationId)) {
        throw fail(
          `Hiện vật [${item.itemCode || item._id}] không còn ở trạng thái giữ cho đơn (hiện tại: ${item.status}).`,
          409
        );
      }
    }

    await RentalOrderItem.updateMany(
      { _id: { $in: assignedItems.map((a) => a._id) }, status: 'assigned' },
      { $set: { status: 'handed_over', handedOverAt: deliveryDate } },
      { session }
    );

    const reservedByVariant = await closeReservations({ orderId: precheck._id, orderType: 'rental' }, 'consumed', session);
    await handoverItems({ locationId: precheck.locationId, items: invItems, reservedByVariant }, session);

    const invById = new Map(invItems.map((item) => [String(item._id), item]));
    const operatorId = precheck.createdBy || precheck.customerId;
    const movementDocs = [];
    for (const assigned of assignedItems) {
      const invItem = invById.get(String(assigned.itemId));
      if (!invItem || !operatorId) continue;
      movementDocs.push({
        variantId: invItem.variantId,
        itemId: invItem._id,
        locationId: precheck.locationId,
        storageId: null,
        movementType: 'rental_out',
        quantityChange: -1,
        referenceType: 'rental_order',
        referenceId: precheck._id,
        createdBy: operatorId,
      });
    }
    if (movementDocs.length > 0) {
      await StockMovement.insertMany(movementDocs, { session });
    }

    return deliveryUpdate;
  });

  if (activated) {
    try {
      const populatedDetails = await RentalOrderDetail.find({ rentalOrderId: precheck._id })
        .populate({ path: 'variantId', select: 'productId' })
        .lean();
      const productIds = [...new Set(
        (populatedDetails || [])
          .map((d) => d.variantId?.productId && String(d.variantId.productId))
          .filter(Boolean)
      )];
      if (productIds.length > 0) {
        refreshOutOfStockStatus(productIds).catch(() => { });
      }
    } catch { }
  }

  return activated;
};

/**
 * Kiểm tra môi trường có bật giả lập giao nhận/trả hàng hay không (tắt cứng trên production).
 */
export const isSimulatorEnabled = () =>
  process.env.NODE_ENV !== 'production' && process.env.ENABLE_GHN_SIMULATOR !== 'false';

/**
 * Bộ xử lý lỗi HTTP dùng chung cho controller Vận đơn và Cổng Shipper
 * để map các mã lỗi nghiệp vụ 4xx/502/504 và đẩy lỗi hệ thống về Express middleware.
 */
export const handleShippingHttpError = (error, res, next, defaultMessage = 'Lỗi xử lý vận đơn') => {
  const rawStatus = Number(error?.statusCode || error?.status);
  const isOperational =
    Number.isInteger(rawStatus) &&
    ((rawStatus >= 400 && rawStatus < 500) || rawStatus === 502 || rawStatus === 504);

  if (!isOperational || error?.code === 11000 || error?.name === 'ValidationError') {
    if (typeof next === 'function') {
      return next(error);
    }
    return res.status(500).json({
      success: false,
      message: 'Có lỗi phía server. Vui lòng thử lại',
      code: null,
    });
  }

  return res.status(rawStatus).json({
    success: false,
    message: error.message || defaultMessage,
    code: typeof error.code === 'string' ? error.code : null,
  });
};

const GENERIC_SIMULATED_REASONS = new Set([
  'đang giao hàng',
  'giao thành công',
  'giao hàng thành công',
  'hủy vận đơn',
  'cập nhật trạng thái giao hàng',
  'bưu tá đã lấy hàng',
  'đã giao về shop',
]);

/** Loại bỏ các thẻ kỹ thuật/mô phỏng/ShopID nội bộ trước khi lưu hoặc hiển thị ra UI. */
export const stripTechnicalMarkers = (text) =>
  String(text || '')
    .replace(/\s*\((?:[^()]*\([^()]*\))*[^()]*Shipper Simulate[^()]*\)/gi, '')
    .replace(/\s*\(Shipper Simulate\)/gi, '')
    .replace(/\s*\(Cập nhật trạng thái vận chuyển qua Sandbox\)/gi, '')
    .replace(/\s*\(Cập nhật trạng thái giao hàng\)/gi, '')
    .replace(/\s*\(Giao hàng thành công(?:\s*\(Có ảnh xác nhận\))?\)/gi, '')
    .replace(/\s*\(Đang giao hàng\)/gi, '')
    .replace(/\s*\(Có ảnh xác nhận\)/gi, '')
    .replace(/\s*\(Sandbox\)/gi, '')
    .replace(/\s*\(chế độ dự phòng do GHN tạm gián đoạn\)/gi, '')
    .replace(/\s*\(mô phỏng\)/gi, '')
    .replace(/Cập nhật thủ công:\s*/gi, '')
    .replace(/trên Shop ID \d+/gi, 'tại cửa hàng')
    .replace(/trên Shop \d+/gi, 'tại cửa hàng')
    .replace(/sang Shop ID \d+/gi, 'sang thông tin mới')
    .replace(/sang Shop \d+/gi, 'sang thông tin mới')
    .replace(/\s*\(\s*\)/g, '')
    .trim();

/** Làm sạch chuỗi `reason` gửi từ cổng Shipper/webhook, bỏ các nhãn nút trùng lặp để tránh ghi đè mô tả chuẩn. */
export const stripInternalReasonTags = (text) => {
  if (!text) return '';
  const stripped = stripTechnicalMarkers(text);
  return GENERIC_SIMULATED_REASONS.has(stripped.toLowerCase()) ? '' : stripped;
};

/**
 * Kiểm tra model Mongoose đã sẵn sàng kết nối hoặc đã được mock để truy vấn an toàn
 */
const canQueryModel = (Model, method = 'findById') =>
  Boolean(Model?.db?.readyState === 1 || mongoose.connection?.readyState === 1 || Model?.[method] !== mongoose.Model?.[method]);

/**
 * Chuyển đổi giá trị sang mã shop GHN số nguyên dương hợp lệ hoặc trả về undefined
 */
const toValidGhnShopId = (val) => {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Tra cứu `ghnShopId` chi nhánh của vận đơn (qua `fromShopId` -> `fromLocationId` -> đơn hàng gốc) để gọi GHN `/detail` đúng shop. */
export const resolveShipmentGhnShopId = async (shipment) => {
  if (!shipment) return undefined;
  const embedded = toValidGhnShopId(shipment.senderInfo?.ghnShopId || shipment.fromShopId?.ghnShopId);
  if (embedded) return embedded;

  const shopRefId = shipment.fromShopId?._id || shipment.fromShopId;
  if (shopRefId && canQueryModel(Shop)) {
    try {
      const shop = await Shop.findById(shopRefId).select('ghnShopId').lean();
      const found = toValidGhnShopId(shop?.ghnShopId);
      if (found) return found;
    } catch {}
  }

  const locRefId = shipment.fromLocationId?._id || shipment.fromLocationId || shopRefId;
  if (locRefId && canQueryModel(InventoryLocation)) {
    try {
      const loc = await InventoryLocation.findById(locRefId)
        .select('shopId ghnShopId')
        .populate({ path: 'shopId', select: 'ghnShopId' })
        .lean();
      const found = toValidGhnShopId(loc?.shopId?.ghnShopId || loc?.ghnShopId);
      if (found) return found;
    } catch {}
  }

  if (shipment.orderId && ['sale', 'rental'].includes(shipment.orderType)) {
    const OrderModel = shipment.orderType === 'rental' ? RentalOrder : SalesOrder;
    if (canQueryModel(OrderModel)) {
      try {
        const ord = await OrderModel.findById(shipment.orderId)
          .select('locationId')
          .populate({
            path: 'locationId',
            select: 'shopId ghnShopId',
            populate: { path: 'shopId', select: 'ghnShopId' },
          })
          .lean();
        return toValidGhnShopId(ord?.locationId?.shopId?.ghnShopId || ord?.locationId?.ghnShopId);
      } catch {}
    }
  }
  return undefined;
};

/** Chuẩn hóa mô tả hành trình thân thiện cho khách hàng và chi nhánh. */
export const cleanUserFriendlyDescription = (desc) => {
  if (!desc) return 'Cập nhật hành trình vận chuyển';
  return stripTechnicalMarkers(desc) || 'Cập nhật hành trình vận chuyển';
};

/**
 * Đồng bộ trạng thái `shipped` (+ mốc `shippedAt`) sang `SalesOrder` cho chiều giao đi (`sale + outbound`).
 * Chặn kéo lùi các đơn đã `cancelled` hoặc đã `completed`.
 */
export const syncSalesOutboundShippedStatus = async (shipment, actionTime = new Date()) => {
  if (shipment?.orderType !== 'sale' || shipment?.shipmentType !== 'outbound' || !shipment?.orderId) {
    return;
  }
  const isConnected = SalesOrder.db?.readyState === 1 || mongoose.connection?.readyState === 1;
  const isMocked = SalesOrder.updateOne !== mongoose.Model.updateOne;
  if (!isConnected && !isMocked) {
    return;
  }
  await SalesOrder.updateOne(
    { _id: shipment.orderId, orderStatus: { $nin: ['cancelled', 'completed'] } },
    { $set: { orderStatus: 'shipped', shippedAt: actionTime } }
  );
};

/**
 * Thực thi chuyển trạng thái `OrderShipment` nguyên tử theo Compare-And-Swap (`shipmentStatus === previousStatus`),
 * kèm hoàn tác bù trừ nếu đồng bộ đơn hàng khi `delivered` thất bại để tránh kẹt trạng thái cuối.
 * Giữ fallback `.save()` khi chạy unit test cô lập chưa kết nối DB và chưa mock `OrderShipment.findOneAndUpdate`.
 */
export const executeShipmentTransitionCas = async ({
  shipment,
  previousStatus,
  nextStatus,
  setFields = {},
  historyEntry = null,
  actionTime = new Date(),
  onDelivered = null,
}) => {
  const isDbConnected =
    OrderShipment.db?.readyState === 1 || mongoose.connection?.readyState === 1;
  const isCasMocked =
    OrderShipment.findOneAndUpdate !== mongoose.Model.findOneAndUpdate;

  // Fallback dành riêng cho unit test cũ stub `doc.save()` (chưa kết nối DB và chưa mock CAS).
  if (!isDbConnected && !isCasMocked && typeof shipment?.save === 'function') {
    if (nextStatus === 'delivered' && typeof onDelivered === 'function') {
      await onDelivered(shipment, actionTime);
    }
    Object.assign(shipment, setFields);
    if (historyEntry && Array.isArray(shipment.statusHistory)) {
      shipment.statusHistory.push(historyEntry);
    }
    await shipment.save();
    return { updated: shipment, conflicted: false };
  }

  const update = { $set: setFields };
  if (historyEntry) {
    update.$push = { statusHistory: historyEntry };
  }

  const updated = await OrderShipment.findOneAndUpdate(
    { _id: shipment._id, shipmentStatus: previousStatus },
    update,
    { returnDocument: 'after', runValidators: true }
  );

  if (!updated) {
    return { updated: null, conflicted: true };
  }

  if (nextStatus === 'delivered' && typeof onDelivered === 'function') {
    try {
      await onDelivered(updated, actionTime);
    } catch (syncErr) {
      const canRollback =
        OrderShipment.db?.readyState === 1 ||
        mongoose.connection?.readyState === 1 ||
        OrderShipment.updateOne !== mongoose.Model.updateOne;
      if (canRollback) {
        const rollbackUpdate = {
          $set: {
            shipmentStatus: previousStatus,
            deliveredAt: shipment.deliveredAt || null,
            deliveryProofImage: shipment.deliveryProofImage || null,
          },
        };
        if (historyEntry) {
          rollbackUpdate.$pop = { statusHistory: 1 };
        }
        await OrderShipment.updateOne(
          { _id: shipment._id, shipmentStatus: 'delivered' },
          rollbackUpdate
        ).catch(() => {});
      }
      throw syncErr;
    }
  }

  return { updated, conflicted: false };
};

/**
 * Đồng bộ trạng thái vận đơn trả hàng (`sale + return`) về `SalesOrder.returnStatus` và `SalesReturn`.
 * Tôn trọng unit test offline khi DB chưa kết nối và method DB chưa được mock.
 */
export const syncSalesReturnShipmentStatus = async (shipment, internalStatus) => {
  if (shipment?.orderType !== 'sale' || shipment?.shipmentType !== 'return' || !shipment?.orderId) {
    return;
  }

  const isConnected = mongoose.connection?.readyState === 1;
  const canWriteSalesOrder =
    isConnected ||
    SalesOrder.db?.readyState === 1 ||
    SalesOrder.updateOne !== mongoose.Model.updateOne;
  const canWriteSalesReturn =
    isConnected ||
    SalesReturn.db?.readyState === 1 ||
    SalesReturn.updateMany !== mongoose.Model.updateMany;

  if (internalStatus === 'shipped') {
    if (!canWriteSalesOrder) return;
    await SalesOrder.updateOne(
      { _id: shipment.orderId, returnStatus: { $in: ['requested', 'returning'] } },
      { $set: { returnStatus: 'returning' }, $inc: { returnFlowVersion: 1 } }
    );
  } else if (internalStatus === 'delivered') {
    if (!canWriteSalesOrder) return;
    await SalesOrder.updateOne(
      { _id: shipment.orderId, returnStatus: { $in: ['requested', 'returning', 'received'] } },
      { $set: { returnStatus: 'received' }, $inc: { returnFlowVersion: 1 } }
    );
  } else if (internalStatus === 'cancelled') {
    if (canWriteSalesReturn) {
      await SalesReturn.updateMany(
        { salesOrderId: shipment.orderId, returnStatus: 'requested' },
        { $set: { returnStatus: 'cancelled' } }
      );
    }
    if (canWriteSalesOrder) {
      await SalesOrder.updateOne(
        { _id: shipment.orderId, returnStatus: { $in: ['requested', 'returning'] } },
        { $set: { returnStatus: 'none', returnId: null }, $inc: { returnFlowVersion: 1 } }
      );
    }
  }
};

/**
 * Tự động cập nhật trạng thái đơn thuê / đơn bán khi bưu tá giao hàng thành công.
 * Dùng chung cho webhook GHN, polling cron/track (`shipmentSyncService`), và `shipperService`.
 */
export const handleDeliveredOrderSync = async (shipment, actionTime, recordSalesDeliveryFn) => {
  if (shipment.orderType === 'sale') {
    if (shipment.shipmentType === 'return') {
      await syncSalesReturnShipmentStatus(shipment, 'delivered');
    } else if (typeof recordSalesDeliveryFn === 'function') {
      await recordSalesDeliveryFn(shipment, actionTime);
    }
  } else if (shipment.orderType === 'rental') {
    if (shipment.shipmentType === 'outbound') {
      await activateRentalDeliveryIfEligible(shipment.orderId, actionTime);
    } else if (shipment.shipmentType === 'return') {
      // Vận đơn thu hồi đã giao về Showroom; giữ nguyên tiền cọc chờ Shop KCS.
    }
  }
};

/** Đồng bộ hủy vận đơn return từ GHN sang đơn bán hàng; vận đơn outbound giữ nguyên trạng thái đơn hàng. */
export const updateOrderStatusOnCancelled = async (shipment) => {
  if (shipment?.shipmentType === 'return' && shipment?.orderType === 'sale') {
    await syncSalesReturnShipmentStatus(shipment, 'cancelled');
  }
};

