/**
 * Shipper Portal Service
 * Tách toàn bộ nghiệp vụ của role `shipper` (tra cứu vận đơn toàn hệ thống,
 * chuyển trạng thái GHN mô phỏng, cập nhật thủ công và cập nhật trả hàng nội bộ)
 * khỏi các service của Branch Manager (`shipmentService`, `rentalReturnService`, `salesOrderService`).
 */

import mongoose from 'mongoose';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { inTransaction } from '../walletService.js';
import { isShipper } from '../warehouse/shared/roles.js';
import { ServiceError } from '../sale&rental/rentalOrderService.js';
import {
  ServiceError as SalesServiceError,
  saleReturnable,
} from '../sale&rental/salesOrderService.js';
import { assertSalesInventoryReady } from '../sale&rental/salesInventoryService.js';
import {
  fail,
  fetchOrderAndValidateScope,
  isSimulatorEnabled,
  stripInternalReasonTags,
  cleanUserFriendlyDescription,
  syncSalesOutboundShippedStatus,
  executeShipmentTransitionCas,
} from '../shipping/shipmentHelpers.js';
import {
  processGHNWebhook,
  syncSalesReturnShipmentStatus,
  updateOrderStatusOnCancelled,
  updateOrderStatusOnDelivered,
} from '../shipping/shipmentService.js';
import { notifyCustomerOnShipmentStatusChange } from '../shipping/shipmentNotificationHelper.js';

/**
 * Chuẩn hóa thông tin tên, số điện thoại và địa chỉ của bên gửi hoặc nhận cho cổng shipper
 */
const sanitizePartyInfo = (party) => {
  if (!party) return null;
  return {
    name: party.name || '',
    phone: party.phone || '',
    address: party.address || '',
    provinceName: party.provinceName || '',
    districtName: party.districtName || '',
    wardName: party.wardName || '',
  };
};

const CLOSED_OUTBOUND_ORDER_STATUSES = {
  sale: new Set(['cancelled', 'completed']),
  rental: new Set(['cancelled', 'returned', 'partially_returned']),
};

/**
 * Xác thực đơn hàng gốc vẫn cho phép Shipper tiếp nhận/cập nhật vận đơn
 * (chặn khi đơn đã bị hủy hoặc đơn chiều giao đi đã ở trạng thái kết thúc).
 */
const assertParentOrderAllowsTransition = (order, orderType, shipmentType = 'outbound') => {
  if (!order) {
    throw fail('Không tìm thấy đơn hàng gốc của vận đơn.', 404);
  }
  const parentStatus = orderType === 'sale' ? order.orderStatus : order.rentalStatus;
  if (parentStatus === 'cancelled') {
    throw fail('Đơn hàng gốc đã bị hủy, không thể cập nhật trạng thái vận đơn.', 409);
  }
  if (
    shipmentType === 'outbound' &&
    CLOSED_OUTBOUND_ORDER_STATUSES[orderType]?.has(parentStatus)
  ) {
    throw fail('Đơn hàng gốc đã hoàn tất, không thể cập nhật thêm vận đơn.', 409);
  }
  return parentStatus || null;
};

/**
 * Tải đơn mua hoặc đơn thuê gốc và xác thực trạng thái còn cho phép shipper cập nhật vận đơn
 */
const loadParentOrderForShipper = async (orderType, orderId, shipmentType = 'outbound') => {
  const OrderModel = orderType === 'sale' ? SalesOrder : RentalOrder;
  const statusField = orderType === 'sale' ? 'orderStatus' : 'rentalStatus';
  const order = await OrderModel.findById(orderId).select(`_id locationId ${statusField}`).lean();
  assertParentOrderAllowsTransition(order, orderType, shipmentType);
  return order;
};

/**
 * Lấy danh sách vận đơn toàn hệ thống dành riêng cho cổng Shipper.
 * Chỉ trả các trường phục vụ giao nhận (cố ý loại bỏ tiền COD, cước phí, ví và đơn giá sản phẩm).
 *
 * @param {Object} [filters] - Bộ lọc `direction`, `status`, `orderType`, `search`, `page`, `limit`.
 */
export const listShipperShipments = async (filters = {}) => {
  const {
    direction,
    status,
    orderType,
    search,
    page = 1,
    limit = 20,
  } = filters;

  const query = {};
  if (['outbound', 'return'].includes(direction)) {
    query.shipmentType = direction;
  }
  if (['preparing', 'shipped', 'delivered', 'failed', 'cancelled'].includes(status)) {
    query.shipmentStatus = status;
  }
  if (['sale', 'rental'].includes(orderType)) {
    query.orderType = orderType;
  }

  const trimmedSearch = String(search || '').trim();
  if (trimmedSearch) {
    const escaped = trimmedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    query.$or = [
      { trackingCode: regex },
      { shipmentCode: regex },
      { orderCode: regex },
    ];
  }

  const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
  const parsedLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
  const skip = (parsedPage - 1) * parsedLimit;

  const [total, docs] = await Promise.all([
    OrderShipment.countDocuments(query),
    OrderShipment.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
  ]);

  const saleOrderIds = [];
  const rentalOrderIds = [];
  for (const s of docs) {
    if (s.orderId) {
      if (s.orderType === 'sale') saleOrderIds.push(s.orderId);
      else if (s.orderType === 'rental') rentalOrderIds.push(s.orderId);
    }
  }

  const [saleOrders, rentalOrders] = await Promise.all([
    saleOrderIds.length > 0
      ? SalesOrder.find({ _id: { $in: saleOrderIds } })
        .select('_id orderCode orderStatus returnStatus packingVideo.publicId')
        .lean()
      : Promise.resolve([]),
    rentalOrderIds.length > 0
      ? RentalOrder.find({ _id: { $in: rentalOrderIds } })
        .select('_id orderCode rentalStatus')
        .lean()
      : Promise.resolve([]),
  ]);

  const saleMap = new Map(saleOrders.map((o) => [String(o._id), o]));
  const rentalMap = new Map(rentalOrders.map((o) => [String(o._id), o]));

  const items = docs.map((s) => {
    const orderKey = String(s.orderId);
    const parentOrder = s.orderType === 'sale' ? saleMap.get(orderKey) : rentalMap.get(orderKey);
    // Đơn mua chiều giao đi bắt buộc chi nhánh tải packingVideo trước khi Shipper lấy hàng.
    const hasPackingVideo = s.orderType === 'sale' && s.shipmentType === 'outbound'
      ? Boolean(parentOrder?.packingVideo?.publicId)
      : true;

    return {
      _id: s._id,
      trackingCode: s.trackingCode || '',
      shipmentCode: s.shipmentCode || '',
      orderCode: s.orderCode || parentOrder?.orderCode || '',
      orderType: s.orderType,
      orderId: s.orderId,
      shipmentType: s.shipmentType,
      shipmentStatus: s.shipmentStatus,
      carrierName: s.carrierName || 'Giao Hàng Nhanh',
      deliveryAddress: s.deliveryAddress || '',
      senderInfo: sanitizePartyInfo(s.senderInfo),
      receiverInfo: sanitizePartyInfo(s.receiverInfo),
      items: (s.items || []).map((it) => ({
        name: it.name || '',
        sku: it.sku || '',
        size: it.size || '',
        color: it.color || '',
        quantity: it.quantity || 1,
      })),
      isSimulated: Boolean(s.isSimulated),
      hasPackingVideo,
      parentOrderStatus: parentOrder
        ? (s.orderType === 'sale' ? parentOrder.orderStatus : parentOrder.rentalStatus) || null
        : null,
      deliveryProofImage: s.deliveryProofImage || null,
      failureReason: s.failureReason || null,
      statusHistory: (s.statusHistory || []).map((ev) => ({
        status: ev.status || '',
        ghnStatus: ev.ghnStatus || '',
        description: cleanUserFriendlyDescription(ev.description || ev.status),
        timestamp: ev.timestamp || null,
        evidenceImage: ev.evidenceImage || null,
        failReason: ev.failReason || null,
      })),
      shippedAt: s.shippedAt || null,
      deliveredAt: s.deliveredAt || null,
      createdAt: s.createdAt || null,
      updatedAt: s.updatedAt || null,
    };
  });

  return {
    items,
    total,
    page: parsedPage,
    limit: parsedLimit,
    totalPages: Math.max(1, Math.ceil(total / parsedLimit)),
  };
};

/**
 * Shipper mô phỏng tiến trình vận đơn GHN (delivering / delivered / delivery_fail / cancel).
 * Bước xử lý: kiểm tra môi trường mô phỏng -> xác thực vận đơn & đơn gốc xuyên chi nhánh ->
 * loại bỏ thẻ kỹ thuật ở `reason` -> ủy quyền cho `processGHNWebhook` xử lý FSM & đồng bộ đơn -> gửi thông báo khách.
 *
 * @param {Object} user - Tài khoản đang thực hiện thao tác (`req.user`).
 * @param {Object} payload - `{ trackingCode, ghnStatus, reason, evidenceImage, failReason }`.
 */
export const simulateGhnShipmentTransition = async (user, payload = {}) => {
  if (!isSimulatorEnabled()) {
    throw fail('Chức năng mô phỏng vận chuyển bị vô hiệu hóa trên môi trường Production.', 403);
  }

  const { trackingCode, ghnStatus, reason, evidenceImage, failReason } = payload;
  if (!trackingCode || !ghnStatus) {
    throw fail('Thiếu trackingCode hoặc ghnStatus trong yêu cầu cập nhật.', 400);
  }

  const target = await OrderShipment.findOne({ trackingCode }).lean();
  if (!target) {
    throw fail('Không tìm thấy vận đơn.', 404);
  }

  // Shipper hoạt động xuyên chi nhánh; xác thực đơn gốc còn tồn tại và chưa bị hủy/hoàn tất.
  if (isShipper(user)) {
    await loadParentOrderForShipper(target.orderType, target.orderId, target.shipmentType);
  } else {
    const scopedOrder = await fetchOrderAndValidateScope(user, target.orderType, target.orderId);
    assertParentOrderAllowsTransition(scopedOrder, target.orderType, target.shipmentType);
  }

  const isDemoFallback = Boolean(
    target.isSimulated && /^GHN-SIM-/i.test(String(target.trackingCode || ''))
  );
  if (target.isSimulated && !isDemoFallback) {
    throw fail('Vận đơn nội bộ này cần cập nhật qua luồng trả hàng nội bộ tương ứng.', 409);
  }

  const cleanedReason = stripInternalReasonTags(failReason || reason || '');
  const normalized = {
    order_code: trackingCode,
    status: ghnStatus,
    time: new Date().toISOString(),
    reason: cleanedReason,
    evidenceImage: evidenceImage || null,
    failReason: failReason || null,
    isSimulated: true,
  };

  const result = await processGHNWebhook(normalized, '', { skipVerifyBack: true });
  if (!result?.success) {
    throw fail(result?.message || 'Cập nhật trạng thái GHN thất bại.', 400);
  }

  if (result.shipment) {
    notifyCustomerOnShipmentStatusChange(result.shipment, result.shipment.shipmentStatus, {
      ghnStatus,
      reason: cleanedReason,
      failReason,
    }).catch((err) => console.error('[Notification] Lỗi thông báo cập nhật GHN:', err.message));
  }

  return result;
};

/**
 * Cập nhật trạng thái vận đơn thủ công theo FSM tuần tự (không cho bỏ bước hoặc đi lùi).
 * Route HTTP chỉ mở cho role `shipper`; nhánh else vẫn giữ scope guard cho script/test nội bộ.
 *
 * @param {Object} user - Người dùng thực hiện thao tác.
 * @param {string} shipmentId - ObjectId của `OrderShipment`.
 * @param {string} newStatus - Trạng thái đích (`shipped` | `delivered` | `failed` | `cancelled`).
 * @param {string} [reason] - Lý do hoặc ghi chú bổ sung.
 */
export const updateManualShipmentStatus = async (user, shipmentId, newStatus, reason = '') => {
  const VALID_MANUAL_TRANSITIONS = {
    preparing: ['shipped', 'failed', 'cancelled'],
    shipped: ['delivered', 'failed'],
    failed: ['shipped', 'cancelled'],
    delivered: [],
    cancelled: [],
  };

  if (!mongoose.isValidObjectId(shipmentId)) {
    throw fail('Mã vận đơn không hợp lệ', 400);
  }

  const shipment = await OrderShipment.findById(shipmentId);
  if (!shipment) {
    throw fail('Không tìm thấy thông tin vận đơn', 404);
  }

  let parentOrder = null;
  if (isShipper(user)) {
    parentOrder = await loadParentOrderForShipper(shipment.orderType, shipment.orderId, shipment.shipmentType);
  } else {
    const scopedOrder = await fetchOrderAndValidateScope(user, shipment.orderType, shipment.orderId);
    assertParentOrderAllowsTransition(scopedOrder, shipment.orderType, shipment.shipmentType);
    parentOrder = scopedOrder;
  }

  if (shipment.isSimulated) {
    throw fail('Hãy cập nhật vận chuyển nội bộ qua API trả hàng tương ứng.', 409);
  }

  if (
    shipment.orderType === 'sale' &&
    shipment.shipmentType === 'outbound' &&
    ['shipped', 'delivered'].includes(newStatus)
  ) {
    if (!await SalesOrder.exists({
      _id: shipment.orderId,
      'packingVideo.publicId': { $type: 'string' },
    })) {
      throw fail('Chi nhánh phải tải video đóng hàng ở mục 5 trước khi giao hàng.', 422);
    }
    await assertSalesInventoryReady(parentOrder);
  }

  const allowedTransitions = VALID_MANUAL_TRANSITIONS[shipment.shipmentStatus] || [];
  if (!allowedTransitions.includes(newStatus)) {
    throw fail(`Không thể chuyển trạng thái từ [${shipment.shipmentStatus}] sang [${newStatus}]`, 400);
  }

  const previousStatus = shipment.shipmentStatus;
  const actionTime = new Date();
  const setFields = {
    shipmentStatus: newStatus,
    lastSyncedAt: actionTime,
  };
  if (newStatus === 'shipped' && !shipment.shippedAt) {
    setFields.shippedAt = actionTime;
  }
  if (newStatus === 'delivered' && !shipment.deliveredAt) {
    setFields.deliveredAt = actionTime;
  }
  if (newStatus === 'failed' && reason) {
    setFields.failureReason = reason;
  }
  if (newStatus === 'cancelled' && reason) {
    setFields.cancellationReason = reason;
  }

  const isReturnShipment = shipment.shipmentType === 'return';
  const statusMessages = {
    shipped: isReturnShipment
      ? 'Bưu tá đã lấy hàng thu hồi từ khách'
      : 'Shipper GHN đang trên đường đi giao hàng tới người nhận',
    delivered: isReturnShipment
      ? 'Đơn hàng thu hồi đã giao về cửa hàng'
      : 'Đơn hàng đã được giao thành công cho người nhận',
    failed: reason ? `Giao hàng thất bại: ${reason}` : 'Giao hàng không thành công',
    cancelled: reason ? `Đơn vận chuyển đã được hủy: ${reason}` : 'Đơn vận chuyển đã được hủy',
  };
  const description =
    statusMessages[newStatus] +
    (reason && ['shipped', 'delivered'].includes(newStatus) ? ` (${reason})` : '');

  const historyEntry = {
    status: newStatus,
    ghnStatus: `MANUAL_${newStatus.toUpperCase()}`,
    description,
    timestamp: actionTime,
    failReason: newStatus === 'failed' ? (reason || null) : null,
  };

  const { updated: updatedShipment, conflicted } = await executeShipmentTransitionCas({
    shipment,
    previousStatus,
    nextStatus: newStatus,
    setFields,
    historyEntry,
    actionTime,
    onDelivered: updateOrderStatusOnDelivered,
  });

  if (conflicted || !updatedShipment) {
    throw fail('Trạng thái vận đơn vừa thay đổi bởi thao tác khác, vui lòng tải lại trang.', 409);
  }

  if (newStatus === 'shipped') {
    if (updatedShipment.orderType === 'sale' && updatedShipment.shipmentType === 'return') {
      await syncSalesReturnShipmentStatus(updatedShipment, 'shipped');
    } else {
      await syncSalesOutboundShippedStatus(updatedShipment, actionTime);
    }
  } else if (newStatus === 'cancelled') {
    await updateOrderStatusOnCancelled(updatedShipment, actionTime);
  }

  return updatedShipment;
};

/**
 * Shipper chuyển tiến trình vận đơn thu hồi đồ thuê nội bộ (`isSimulated: true`):
 * `preparing -> shipped -> delivered` (chống nhảy cóc bằng CAS `findOneAndUpdate`).
 *
 * @param {Object} user - Tài khoản Shipper.
 * @param {string} id - ObjectId của `RentalOrder`.
 * @param {string} newStatus - Trạng thái đích (`shipped` | `delivered`).
 */
export async function simulateReturnProgress(user, id, newStatus) {
  if (!isSimulatorEnabled()) {
    throw new ServiceError(403, 'Mô phỏng chỉ được phép trên dev.');
  }

  if (!isShipper(user)) {
    throw new ServiceError(403, 'Chỉ có Shipper mới có quyền cập nhật trạng thái vận đơn.');
  }

  if (!mongoose.isValidObjectId(id)) {
    throw new ServiceError(400, 'Mã đơn không hợp lệ.');
  }

  const orderExists = await RentalOrder.findById(id)
    .select('_id rentalStatus')
    .session(null);
  if (!orderExists) {
    throw new ServiceError(404, 'Không tìm thấy đơn thuê.');
  }

  const transitions = {
    preparing: 'shipped',
    shipped: 'delivered',
  };

  const shipment = await OrderShipment.findOne({
    orderId: id,
    orderType: 'rental',
    shipmentType: 'return',
    isSimulated: true,
  }).sort({ createdAt: -1 });

  if (!shipment) {
    throw new ServiceError(404, 'Chưa có vận đơn trả đồ.');
  }

  if (shipment.shipmentStatus === newStatus) {
    return shipment;
  }

  if (transitions[shipment.shipmentStatus] !== newStatus) {
    throw new ServiceError(409, 'Không được bỏ bước hoặc lùi trạng thái.');
  }

  const now = new Date();
  const updated = await OrderShipment.findOneAndUpdate(
    {
      _id: shipment._id,
      shipmentStatus: shipment.shipmentStatus,
    },
    {
      $set: {
        shipmentStatus: newStatus,
        [newStatus === 'shipped' ? 'shippedAt' : 'deliveredAt']: now,
      },
      $push: {
        statusHistory: {
          status: newStatus,
          timestamp: now,
          description:
            newStatus === 'shipped'
              ? 'Bưu tá đã lấy đồ từ khách, đang chuyển về shop'
              : 'Đã giao đồ về shop, chờ nghiệm thu',
        },
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    }
  );

  if (!updated) {
    throw new ServiceError(409, 'Trạng thái vừa thay đổi, hãy tải lại.');
  }

  return updated;
}

/**
 * Shipper chuyển tiến trình vận đơn hoàn hàng mua nội bộ (`isSimulated: true`):
 * đồng bộ cả `SalesOrder.returnStatus` (`returning` / `received`) và `OrderShipment` trong cùng transaction.
 *
 * @param {Object} user - Tài khoản Shipper.
 * @param {string} id - ObjectId của `SalesOrder`.
 * @param {string} newStatus - Trạng thái đích (`shipped` | `delivered`).
 */
export async function advanceSalesReturn(user, id, newStatus) {
  if (!isSimulatorEnabled()) {
    throw new SalesServiceError(403, 'Mô phỏng chỉ được phép trên dev.');
  }
  if (!isShipper(user)) {
    throw new SalesServiceError(403, 'Chỉ có Shipper mới có quyền cập nhật trạng thái vận đơn.');
  }
  if (!mongoose.isValidObjectId(id)) {
    throw new SalesServiceError(400, 'Mã đơn mua không hợp lệ.');
  }

  return inTransaction(async (session) => {
    const order = await SalesOrder.findById(id).session(session);
    if (!order) {
      throw new SalesServiceError(404, 'Không tìm thấy đơn mua.');
    }

    if (!saleReturnable(order)) {
      throw new SalesServiceError(409, 'Đơn không còn ở trạng thái có thể trả hàng.');
    }

    const shipment = await OrderShipment.findOne({
      orderId: id,
      orderType: 'sale',
      shipmentType: 'return',
      isSimulated: true,
    }).session(session);

    if (!shipment) {
      throw new SalesServiceError(404, 'Chưa có vận đơn trả hàng.');
    }

    if (shipment.shipmentStatus === newStatus) return shipment;

    const nextStatus = {
      preparing: 'shipped',
      shipped: 'delivered',
    };

    if (nextStatus[shipment.shipmentStatus] !== newStatus) {
      throw new SalesServiceError(409, 'Không được bỏ bước hoặc lùi trạng thái.');
    }

    const now = new Date();
    await SalesOrder.updateOne(
      { _id: id },
      {
        $inc: { returnFlowVersion: 1 },
        $set: {
          returnStatus: newStatus === 'shipped' ? 'returning' : 'received',
        },
      },
      { session }
    );

    const updated = await OrderShipment.findOneAndUpdate(
      {
        _id: shipment._id,
        shipmentStatus: shipment.shipmentStatus,
      },
      {
        $set: {
          shipmentStatus: newStatus,
          [newStatus === 'shipped' ? 'shippedAt' : 'deliveredAt']: now,
        },
        $push: {
          statusHistory: {
            status: newStatus,
            timestamp: now,
            description: newStatus === 'shipped'
              ? 'Bưu tá đã lấy hàng từ khách, đang chuyển về shop'
              : 'Đã giao hàng về shop, chờ nghiệm thu',
          },
        },
      },
      { returnDocument: 'after', runValidators: true, session }
    );

    if (!updated) {
      throw new SalesServiceError(409, 'Vận đơn vừa thay đổi; vui lòng tải lại.');
    }

    return updated;
  });
}

