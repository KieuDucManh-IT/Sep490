import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { cancelSalesOrderSchema } from '../../validations/sale&rental/salesOrderValidation.js';
import { readyWallet, changeFunds } from '../walletService.js';
import { closeReservations, releaseReserved } from '../warehouse/orderStockService.js';
import { releaseSalesInventory } from './salesInventoryService.js';
import { cancelOrderConsolidation } from '../warehouse/orderConsolidationService.js';
import { assessSaleStock, saleAssessmentFingerprint } from './sale-stock.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';

const cancellableStatuses = ['draft', 'confirmed', 'processing'];
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const hasOutbound = (shipments) => shipments.some((shipment) => shipment.shipmentType === 'outbound');
const isBranchManager = user => String(user?.Role || user?.role || '').toLowerCase().replace(/[\s_-]/g, '') === 'branchmanager';

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-039 */
export async function cancelSalesOrderByManager({ orderId, user, cancelReason, assessmentFingerprint = null }) {
  return cancelSalesOrder({ orderId, user, cancelReason, managerReject: true, assessmentFingerprint });
};

// Khách hủy được cả đơn đang gom hàng; danh sách trên vẫn dùng riêng cho bước tạo vận đơn
const customerCancellableStatuses = [...cancellableStatuses, 'requested', 'awaiting_stock'];

export const canCancelSalesOrder = (order, shipments = []) =>
  customerCancellableStatuses.includes(order.orderStatus) &&
  !order.outboundCreationPending && !hasOutbound(shipments);

export const OUTBOUND_LOCK_TTL_MS = 45 * 1000;

const releaseSalesShipmentClaim = (orderId) =>
  SalesOrder.updateOne({ _id: orderId }, { $set: { outboundCreationPending: false, outboundCreationPendingAt: null } });

/** @ears .sdd/features/sales-cancellation/SPEC.md#REQ-SC-007 */
export async function withSalesShipmentCreation(orderId, operation, validate = async () => {}) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - OUTBOUND_LOCK_TTL_MS);
  const claimed = await SalesOrder.updateOne({
    _id: orderId,
    orderStatus: { $in: cancellableStatuses },
    $or: [
      { outboundCreationPending: { $ne: true } },
      { outboundCreationPendingAt: { $lte: staleBefore } },
      { outboundCreationPendingAt: null, updatedAt: { $lte: staleBefore } },
    ],
  }, { $set: { outboundCreationPending: true, outboundCreationPendingAt: now } });
  if (claimed.matchedCount !== 1) {
    throw fail(409, 'SHIPMENT_CREATION_CONFLICT', 'Đơn mua đang xử lý vận đơn hoặc vừa gặp gián đoạn kết nối. Vui lòng đợi tối đa 45 giây rồi thử lại (hệ thống sẽ tự đối soát).');
  }
  let providerAccepted = false;
  try {
    // Recheck after the persisted claim: another process may have finished creating a shipment.
    const existing = await OrderShipment.exists({
      orderId, orderType: 'sale', shipmentType: 'outbound',
      shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
    });
    if (existing) {
      await releaseSalesShipmentClaim(orderId);
      throw fail(409, 'SHIPMENT_EXISTS', 'Đơn mua đã có vận đơn đang xử lý.');
    }
    // Thất bại kiểm tra nội bộ chắc chắn chưa gọi hãng vận chuyển: nhả claim.
    try {
      await validate();
    } catch (error) {
      await releaseSalesShipmentClaim(orderId);
      throw error;
    }
    const result = await operation(() => { providerAccepted = true; });
    await releaseSalesShipmentClaim(orderId);
    return result;
  } catch (error) {
    // Only a definite validation/rejection before acceptance permits releasing the claim.
    // Timeouts, storage failures and crashes retain it until the provider outcome is reconciled.
    const errStatus = error?.status ?? error?.statusCode;
    if (!providerAccepted && [400, 422].includes(errStatus) &&
        !['GHN_TIMEOUT', 'GHN_UPSTREAM_ERROR'].includes(error.code)) {
      await releaseSalesShipmentClaim(orderId);
    }
    throw error;
  }
}

/** @ears .sdd/features/sales-cancellation/SPEC.md#REQ-SC-001 */
export async function cancelSalesOrder({ orderId, user, cancelReason, deps = {}, managerReject = false, assessmentFingerprint = null }) {
  if (!user?._id) throw fail(401, 'UNAUTHENTICATED', 'Bạn cần đăng nhập để hủy đơn mua.');
  const role = String(user.Role || user.role || '').trim().toLowerCase();
  if (!managerReject && role !== 'customer') throw fail(403, 'FORBIDDEN', 'Chỉ khách hàng sở hữu đơn được hủy đơn mua.');
  if (managerReject && !isBranchManager(user)) throw fail(403, 'FORBIDDEN', 'Chỉ quản lý chi nhánh được từ chối đơn mua.');
  const input = cancelSalesOrderSchema.safeParse({ orderId: String(orderId), cancelReason });
  if (!input.success) throw fail(400, 'INVALID_INPUT', input.error.issues.map((issue) => issue.message).join('; '));

  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const order = await SalesOrder.findById(input.data.orderId).session(session);
    if (!order) throw fail(404, 'ORDER_NOT_FOUND', 'Không tìm thấy đơn mua.');
    if (managerReject) {
      const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
      if (String(location?.shopId?.managerId) !== String(user._id)) throw fail(403, 'FORBIDDEN', 'Bạn không có quyền xử lý đơn mua này.');
      if (order.approvalDecision !== 'pending' || order.orderStatus !== 'requested') throw fail(409, 'ORDER_CHANGED', 'Đơn mua không còn chờ duyệt.');
      const details = await SalesOrderDetail.find({ salesOrderId: order._id }).select('variantId quantity').session(session).lean();
      const assessment = await assessSaleStock({ locationId: order.locationId, items: details }, session);
      if (assessmentFingerprint !== saleAssessmentFingerprint({ locationId: order.locationId, plan: assessment.plan, stock: assessment.stock })) {
        throw fail(409, 'ERR_ASSESSMENT_STALE', 'Khả năng đáp ứng đã thay đổi. Vui lòng tải lại trước khi quyết định.');
      }
    } else if (String(order.customerId?._id || order.customerId) !== String(user._id)) {
      throw fail(403, 'FORBIDDEN', 'Bạn không có quyền hủy đơn mua này.');
    }
    if (!canCancelSalesOrder(order)) {
      throw fail(409, 'CANNOT_CANCEL_SALES_ORDER', 'Đơn mua đã thay đổi trạng thái hoặc đang xử lý tạo vận đơn, không thể hủy.');
    }
    const shipment = await OrderShipment.exists({
      orderId: order._id, orderType: 'sale', shipmentType: 'outbound',
    }).session(session);
    if (shipment) throw fail(409, 'SHIPMENT_EXISTS', 'Đơn mua đã có vận đơn, không thể hủy.');

    const paidWallet = order.paymentMethod === 'wallet' && ['paid', 'partially_refunded'].includes(order.paymentStatus);
    const unpaidCod = order.paymentMethod === 'cod' && order.paymentStatus === 'unpaid' && order.paidAmount === 0;
    const originalPaid = Number(order.paidAmount || 0);
    const alreadyRefunded = Number(order.refundedAmount || 0);
    const refundRemaining = paidWallet ? originalPaid - alreadyRefunded : 0;
    if ((!paidWallet && !unpaidCod) || (paidWallet &&
        (!Number.isSafeInteger(originalPaid) || originalPaid < 0 || !Number.isSafeInteger(alreadyRefunded) || alreadyRefunded < 0 || refundRemaining < 0
          || (order.paymentStatus === 'paid' && (alreadyRefunded !== 0 || originalPaid !== order.totalAmount))))) {
      throw fail(409, 'PAYMENT_STATE_CONFLICT', 'Thông tin thanh toán cần được kiểm tra trước khi hủy.');
    }

    const now = new Date();
    const totalRefunded = refundRemaining;
    const fields = {
      orderStatus: 'cancelled', cancelledAt: now, cancelReason: input.data.cancelReason,
      ...(managerReject ? {
        approvalDecision: 'rejected', availabilityFingerprint: assessmentFingerprint, rejectedBy: user._id, rejectedAt: now, rejectionReason: input.data.cancelReason,
      } : {}),
      ...(paidWallet ? { paymentStatus: 'refunded', refundedAmount: originalPaid } : {}),
    };
    // This write conflicts with both another cancellation and the shipment creation claim.
    const claim = await SalesOrder.updateOne({
      _id: order._id, customerId: managerReject ? order.customerId : user._id, orderStatus: order.orderStatus,
      ...(managerReject && { approvalDecision: 'pending' }),
      paymentStatus: order.paymentStatus, paidAmount: order.paidAmount, refundedAmount: order.refundedAmount || 0,
      outboundCreationPending: { $ne: true },
    }, { $set: fields }, { session });
    if (claim.matchedCount !== 1) throw fail(409, 'ORDER_CHANGED', 'Đơn mua vừa được cập nhật. Vui lòng tải lại.');

    // Đơn đang gom hàng thì hủy các phiếu gom và nhả hàng giữ ở nơi lấy
    const awaitingStock = order.orderStatus === 'awaiting_stock';
    if (awaitingStock || (order.approvalDecision === 'accepted' && order.consolidation?.dispatchStatus)) {
      await cancelOrderConsolidation(order, session);
    }
    // Đơn chờ duyệt chưa giữ hàng; khi đang gom chỉ nhả những món đã gán.
    if (order.orderStatus !== 'requested') {
      await releaseSalesInventory(order, session, { strict: !awaitingStock });
    }
    const reservedByVariant = await closeReservations({ orderId: order._id, orderType: 'sale' }, 'released', session);
    await releaseReserved({ locationId: order.locationId, reservedByVariant }, session);
    if (totalRefunded > 0) {
      const wallet = await (deps.readyWallet || readyWallet)(order.customerId);
      const [transaction] = await WalletTransaction.create([{
        walletId: wallet._id, userId: order.customerId,
        code: `REF-SO-${crypto.randomUUID()}`, transactionType: 'refund', direction: 'credit',
        amount: totalRefunded, currency: 'VND', status: 'success',
        referenceType: 'SalesOrder', referenceId: order._id,
        businessKey: `sales-cancellation:${order._id}`, completedAt: now,
      }], { session });
      await (deps.changeFunds || changeFunds)(wallet, transaction, totalRefunded, 0, 'sales_order_refund', session);
      await transaction.save({ session });
    }
    await session.commitTransaction();
    return {
      order: { ...(typeof order.toObject === 'function' ? order.toObject() : order), ...fields, canCancel: false },
      refundSummary: { totalRefunded, cancellationFee: 0 },
    };
  } catch (error) {
    await session.abortTransaction();
    if (error.code === 112 || error.hasErrorLabel?.('TransientTransactionError')) {
      throw fail(409, 'ORDER_CHANGED', 'Đơn mua hoặc số dư vừa thay đổi. Vui lòng tải lại rồi thử lại.');
    }
    throw error;
  } finally {
    await session.endSession();
  }
}
