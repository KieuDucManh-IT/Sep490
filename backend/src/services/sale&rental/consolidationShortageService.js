// Xử lý đơn gom hàng bị thiếu: quản lý chi nhánh giao chọn giao phần đang có hoặc hủy đơn
// Giao một phần: hoàn tiền phần thiếu (đơn thuê hoàn cả cọc), đơn về confirmed
// Hủy đơn: hoàn 100% vì lỗi thuộc về cửa hàng, nhả hàng đã giữ ở chi nhánh giao
import { refreshOrderReadiness } from './order-readiness.js';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import { createNotification } from '../system/notificationService.js';
import { changeFunds, readyWallet } from '../walletService.js';
import { findOrderTransfers, shortageOfOrder } from '../warehouse/orderConsolidationService.js';
import { closeReservations, releaseReserved } from '../warehouse/orderStockService.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { salePaymentBalance } from './sale-payment-ledger.js';
import { cancelSalesOrderAfterApproval } from './salesCancellationService.js';
import { isBranchManager, isWarehouseManagerOrAdmin } from '../warehouse/shared/roles.js';

/**
 * Tạo đối tượng lỗi kèm mã trạng thái HTTP và mã lỗi nghiệp vụ cho dịch vụ xử lý thiếu hàng gom đơn
 */
const fail = (status, message, code) => Object.assign(new Error(
  message,
), { status, statusCode: status, code });
/**
 * Chuẩn hóa định danh đối tượng hoặc chuỗi thành giá trị chuỗi ID
 */
const idOf = (value) => String(value?._id ?? value ?? '');

const TYPES = {
  sale: {
    Model: SalesOrder,
    Detail: SalesOrderDetail,
    parentField: 'salesOrderId',
    statusField: 'orderStatus',
  },
  rental: {
    Model: RentalOrder,
    Detail: RentalOrderDetail,
    parentField: 'rentalOrderId',
    statusField: 'rentalStatus',
  },
};

// Chỉ quản lý chi nhánh giao hàng của đơn được xử lý
const assertDeliveryManager = async (order, user, session) => {
  if (!user?._id || !isBranchManager(user)) {
    throw fail(403, 'Chỉ quản lý chi nhánh giao hàng mới được xử lý đơn thiếu hàng.', 'FORBIDDEN');
  }
  const location = await InventoryLocation.findById(order.locationId)
    .select('shopId')
    .session(session)
    .lean();
  const shop = location?.shopId
    ? await Shop.findById(location.shopId).select('managerId').session(session).lean()
    : null;
  if (idOf(shop?.managerId) !== idOf(user._id)) {
    throw fail(403, 'Đơn này không thuộc chi nhánh bạn quản lý.', 'FORBIDDEN');
  }
};

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-007 */
/**
 * Lấy thông tin gom hàng, phần thiếu và đề xuất điều chỉnh giá cho đơn hàng
 */
export async function getOrderConsolidation({ orderType, orderId, user }) {
  const config = Object.hasOwn(TYPES, orderType) && TYPES[orderType];
  if (!config) throw fail(400, 'Loại đơn không hợp lệ.', 'INVALID_INPUT');
  if (!mongoose.isValidObjectId(orderId)) throw fail(400, 'Mã đơn không hợp lệ.', 'INVALID_INPUT');
  const order = await config.Model.findById(orderId)
    .select('customerId locationId consolidation orderStatus rentalStatus approvalDecision cancelledAt paymentMethod totalAmount fulfillment').lean();
  if (!order) throw fail(404, 'Không tìm thấy đơn.', 'ORDER_NOT_FOUND');
  const viewer = user?._id && (idOf(order.customerId) === idOf(user._id) || isWarehouseManagerOrAdmin(user));
  if (!viewer) await assertDeliveryManager(order, user, null);
  const transfers = await findOrderTransfers(order._id);
  const { short } = await shortageOfOrder(order, null);
  const showOffer = !viewer && order.consolidation?.shortage && order[config.statusField] === 'awaiting_stock';
  const details = await config.Detail.find({ [config.parentField]: order._id }).sort({ _id: 1 })
    .select(showOffer ? 'variantId quantity lineTotal discountAmount reservedItemIds' : 'variantId quantity').lean();
  const consolidation = order.consolidation || { required: false };
  if (viewer) delete consolidation.shortageCustomerConsent;
  return {
    consolidation, transfers,
    adjustment: showOffer ? shortageOffer(order, details, short).offer : null,
    items: details.map(row => ({ variantId: row.variantId, quantity: row.quantity })),
    shortage: [...short].map(([variantId, missing]) => ({ variantId, missing })),
  };
}

// Ghi giao dịch hoàn tiền vào ví khách; lockedDelta âm là mở khóa tiền cọc
const refundToWallet = async ({ order, referenceType, key, balanceDelta, lockedDelta, phase, verifiedWallet }, session) => {
  const amount = balanceDelta - lockedDelta;
  if (amount <= 0) return;
  const wallet = verifiedWallet || await readyWallet(order.customerId);
  const [transaction] = await WalletTransaction.create([{
    walletId: wallet._id,
    userId: order.customerId,
    code: `REF-${crypto.randomUUID()}`,
    transactionType: 'refund',
    direction: 'credit',
    amount,
    currency: 'VND',
    status: 'success',
    referenceType,
    referenceId: order._id,
    businessKey: `${key}:${order._id}`,
    completedAt: new Date(),
  }], { session });
  await changeFunds(wallet, transaction, balanceDelta, lockedDelta, phase, session);
  await transaction.save({ session });
};

// Chia số thiếu của một biến thể cho các dòng đơn cùng biến thể
const splitShortage = (details, short) => {
  const left = new Map(short);
  return details.map((detail) => {
    const key = idOf(detail.variantId);
    const unassigned = detail.quantity - (detail.reservedItemIds?.length || 0);
    const quantity = Math.min(unassigned, left.get(key) || 0);
    left.set(key, (left.get(key) || 0) - quantity);
    return { detail, quantity };
  }).filter((row) => row.quantity > 0);
};

// Cắt phần thiếu khỏi dòng đơn: quantity còn lại là số sẽ giao, quantityShortCancelled giữ dấu vết
// Các bước chọn hiện vật, đóng gói về sau so số giữ chỗ với quantity nên phải giảm quantity
// Dòng không còn món nào thì xóa
const cutDetail = async (detail, quantity, unitTotal, session) => {
  detail.quantity -= quantity;
  detail.quantityShortCancelled = (detail.quantityShortCancelled || 0) + quantity;
  if (detail.quantity <= 0) {
    await detail.deleteOne({ session });
    return;
  }
  detail.lineTotal = Math.round(unitTotal * detail.quantity);
  await detail.save({ session });
};

/** Derive the offer from order prices and actual shortage, not client amounts.
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-006 */
export function shortageOffer(order, details, short) {
  const original = new Map();
  for (const detail of details) {
    const variant = idOf(detail.variantId);
    original.set(variant, (original.get(variant) || 0) + detail.quantity);
  }
  const agreedQuantities = [...original].map(([variantId, originalQuantity]) => ({ variantId, originalQuantity,
    quantity: originalQuantity - (short.get(variantId) || 0) }));
  const rows = splitShortage(details, short);
  if (rows.reduce((n, row) => n + row.quantity, 0) !== [...short.values()].reduce((n, qty) => n + qty, 0)) {
    throw fail(409, 'Lượng đã gán không khớp số lượng có thể giao.', 'ERR_SHORTAGE_CHANGED');
  }
  if (!order.orderStatus) return { rows, offer: { agreedQuantities } };
  let reduction = 0, gross = 0;
  for (const { detail, quantity } of rows) {
    const amount = detail.lineTotal, discount = detail.discountAmount ?? 0;
    if (![amount, discount].every(n => Number.isSafeInteger(n) && n >= 0) || amount < discount) {
      throw fail(409, 'Giá trị dòng đơn không hợp lệ.', 'PAYMENT_STATE_CONFLICT');
    }
    gross += amount - Math.round(amount / detail.quantity * (detail.quantity - quantity));
    reduction += Math.round((amount - discount) / detail.quantity * quantity);
  }
  const adjustedTotalAmount = order.totalAmount - reduction;
  if (![gross, reduction, adjustedTotalAmount].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw fail(409, 'Cần đối soát số tiền điều chỉnh.', 'PAYMENT_STATE_CONFLICT');
  }
  return { rows, gross, offer: { agreedQuantities, originalTotalAmount: order.totalAmount, adjustedTotalAmount,
    paymentMethod: order.paymentMethod, refundAmount: order.paymentMethod === 'wallet' ? reduction : 0 } };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-007 */
/**
 * Điều chỉnh đơn bán giao một phần, cắt giảm số lượng thiếu và hoàn tiền ví
 */
async function settleSalePartial(order, rows, offer, gross, session) {
  if (order.approvalDecision !== 'accepted' || order.cancelledAt || order.outboundCreationPending ||
      await OrderShipment.exists({ orderId: order._id, orderType: 'sale', shipmentType: 'outbound' }).session(session)) {
    throw fail(409, 'Đơn không còn đủ điều kiện điều chỉnh.', 'ORDER_CHANGED');
  }
  const { wallet } = await salePaymentBalance(order, session);
  const reduction = order.totalAmount - offer.adjustedTotalAmount;
  if (order.subtotal < gross || order.discountAmount < gross - reduction || !rows.length || order.consolidation.shortageResolvedAt) {
    throw fail(409, 'Cần kiểm tra lại giá trị và trạng thái đơn.', 'ERR_SHORTAGE_CHANGED');
  }
  for (const { detail, quantity } of rows) {
    const unitTotal = detail.lineTotal / detail.quantity;
    const unitNet = (detail.lineTotal - detail.discountAmount) / detail.quantity;
    const newGross = Math.round(unitTotal * (detail.quantity - quantity));
    detail.discountAmount = newGross - (detail.lineTotal - detail.discountAmount - Math.round(unitNet * quantity));
    await cutDetail(detail, quantity, unitTotal, session);
  }
  if (wallet && offer.refundAmount) {
    await refundToWallet({ order, verifiedWallet: wallet, referenceType: 'SalesOrder', key: 'sales-shortage',
      balanceDelta: offer.refundAmount, lockedDelta: 0, phase: 'sales_order_refund' }, session);
    order.refundedAmount += offer.refundAmount;
    order.paymentStatus = 'partially_refunded';
  }
  order.subtotal -= gross;
  order.discountAmount -= gross - reduction;
  order.totalAmount = offer.adjustedTotalAmount;
  order.orderStatus = 'confirmed';
  order.confirmedAt = new Date();
  return offer.refundAmount;
}

// Giao phần đang có của đơn thuê: hoàn tiền thuê và tiền cọc của phần thiếu
const settleRentalPartial = async (order, rows, session) => {
  let fee = 0;
  let deposit = 0;
  for (const { detail, quantity } of rows) {
    const unitFee = (detail.lineTotal || 0) / (detail.quantity || 1);
    fee += Math.round(unitFee * quantity);
    deposit += (detail.depositPerUnit || 0) * quantity;
    await cutDetail(detail, quantity, unitFee, session);
  }
  await refundToWallet({
    order, referenceType: 'RentalOrder', key: 'rental-shortage', balanceDelta: fee, lockedDelta: -deposit,
    phase: 'rental_cancellation_refund',
  }, session);
  order.rentalFee = Math.max(0, (order.rentalFee || 0) - fee);
  order.depositAmount = Math.max(0, (order.depositAmount || 0) - deposit);
  order.paymentStatus = 'partially_refunded';
  order.rentalStatus = 'confirmed';
  return fee + deposit;
};

// Hủy đơn phía cửa hàng: hoàn 100%, nhả hàng giữ ở chi nhánh giao
const cancelRentalByStore = async (order, session) => {
  const refund = (order.rentalFee || 0) + (order.depositAmount || 0);
  await refundToWallet({
    order, referenceType: 'RentalOrder', key: 'rental-store-cancel', balanceDelta: order.rentalFee || 0,
    lockedDelta: -(order.depositAmount || 0), phase: 'rental_cancellation_refund',
  }, session);
  order.paymentStatus = 'refunded';
  order.depositStatus = 'refunded';
  const orderType = 'rental';
  const reservedByVariant = await closeReservations({ orderId: order._id, orderType }, 'released', session);
  await releaseReserved({ locationId: order.locationId, reservedByVariant }, session);
  order.rentalStatus = 'cancelled';
  order.cancelledAt = new Date();
  order.cancelReason = 'Cửa hàng hủy do không gom đủ hàng';
  return refund;
};

/**
 * Kiểm tra và chuẩn hóa danh sách số lượng biến thể khách đồng ý nhận một phần
 */
const normalizeConsentQuantities = (rows) => {
  if (!Array.isArray(rows) || !rows.length) throw fail(422, 'Cần ghi nhận số lượng khách đã đồng ý.', 'ERR_CUSTOMER_CONSENT_REQUIRED');
  const result = new Map();
  for (const row of rows) {
    const variantId = idOf(row?.variantId);
    const quantity = row?.quantity;
    if (!mongoose.isValidObjectId(variantId) || !Number.isSafeInteger(quantity) || quantity < 0 || result.has(variantId)) {
      throw fail(422, 'Số lượng khách đồng ý không hợp lệ.', 'ERR_CUSTOMER_CONSENT_INVALID');
    }
    result.set(variantId, (result.get(variantId) || 0) + quantity);
  }
  return result;
};

// Quản lý chi nhánh giao xử lý đơn thiếu hàng: decision là 'partial' (giao phần đang có) hoặc 'cancel'
export const settleConsolidationShortage = async ({ orderType, orderId, decision, user, customerConfirmed = false, agreementNote = '', agreedQuantities = [], expectedTotalAmount = null, reason }) => {
  const config = Object.hasOwn(TYPES, orderType) && TYPES[orderType];
  if (!config) throw fail(400, 'Loại đơn không hợp lệ.', 'INVALID_INPUT');
  if (!['partial', 'cancel'].includes(decision)) throw fail(400, 'Cách xử lý không hợp lệ.', 'INVALID_INPUT');
  if (!mongoose.isValidObjectId(orderId)) throw fail(400, 'Mã đơn không hợp lệ.', 'INVALID_INPUT');
  if (orderType === 'sale' && decision === 'cancel') {
    const result = await cancelSalesOrderAfterApproval({ orderId, user, cancelReason: reason });
    return { order: result.order, refund: result.refundSummary.totalRefunded };
  }
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const order = await config.Model.findById(orderId).session(session);
      if (!order) throw fail(404, 'Không tìm thấy đơn.', 'ORDER_NOT_FOUND');
      await assertDeliveryManager(order, user, session);
      if (order[config.statusField] !== 'awaiting_stock' || !order.consolidation?.shortage) {
        throw fail(409, 'Đơn không ở trạng thái thiếu hàng chờ xử lý.', 'ORDER_CHANGED');
      }
      let refund;
      if (decision === 'partial') {
        if (customerConfirmed !== true || typeof agreementNote !== 'string' || !agreementNote.trim() || agreementNote.trim().length > 500) {
          throw fail(422, 'Cần xác nhận đã liên hệ khách và ghi chú thỏa thuận giao phần đang có.', 'ERR_CUSTOMER_CONSENT_REQUIRED');
        }
        const agreed = normalizeConsentQuantities(agreedQuantities);
        const { short } = await shortageOfOrder(order, session);
        const details = await config.Detail.find({ [config.parentField]: order._id }).sort({ _id: 1 }).session(session);
        const { rows, offer, gross } = shortageOffer(order, details, short);
        if (!offer.agreedQuantities.some(line => line.quantity > 0)) throw fail(409, 'Không còn hàng nào để giao.', 'NOTHING_TO_DELIVER');
        if (agreed.size !== offer.agreedQuantities.length || offer.agreedQuantities.some(line => agreed.get(line.variantId) !== line.quantity)
            || (orderType === 'sale' && expectedTotalAmount !== offer.adjustedTotalAmount)) {
          throw fail(409, 'Số lượng hoặc tổng tiền đã thay đổi. Vui lòng xác nhận lại với khách.', 'ERR_SHORTAGE_CHANGED');
        }
        refund = orderType === 'sale' ? await settleSalePartial(order, rows, offer, gross, session)
          : await settleRentalPartial(order, rows, session);
        order.consolidation.shortageCustomerConsent = { confirmed: true, confirmedBy: user._id,
          confirmedAt: new Date(), note: agreementNote.trim(), agreedQuantities: offer.agreedQuantities,
          ...(orderType === 'sale' && { originalTotalAmount: offer.originalTotalAmount, adjustedTotalAmount: offer.adjustedTotalAmount,
            refundAmount: offer.refundAmount, refundedAmount: order.refundedAmount }) };
      } else {
        refund = await cancelRentalByStore(order, session);
        if (orderType === 'rental') {
          order.fulfillment ||= {};
          order.fulfillment.cancelledBy = user._id;
          order.fulfillment.cancellationSource = 'manager';
        }
      }
      order.consolidation.shortage = false;
      if (decision === 'partial') {
        const ready = await refreshOrderReadiness(order, session);
        if (orderType === 'sale' && !ready) throw fail(409, 'Lượng giữ đã thay đổi. Vui lòng kiểm tra lại.', 'ERR_SHORTAGE_CHANGED');
      }
      order.consolidation.shortageResolution = decision;
      order.consolidation.shortageResolvedBy = user._id;
      order.consolidation.shortageResolvedAt = new Date();
      await order.save({ session });
      result = { order, refund };
    });
  } finally {
    await session.endSession();
  }
  await notifyCustomer(result.order, decision, result.refund);
  return result;
};

// Báo khách cách cửa hàng xử lý phần thiếu, lỗi chỉ ghi log
const notifyCustomer = async (order, decision, refund) => {
  const money = `${Number(refund || 0).toLocaleString('vi-VN')} đ`;
  try {
    await createNotification({
      userId: order.customerId,
      type: 'system',
      title: decision === 'partial' ? 'Đơn được giao một phần' : 'Cửa hàng đã hủy đơn',
      message: order.orderStatus && order.paymentMethod === 'cod'
        ? 'Đơn ' + order.orderCode + ' đã điều chỉnh. COD còn ' + order.totalAmount.toLocaleString('vi-VN') + ' đ.'
        : decision === 'partial'
        ? `Đơn ${order.orderCode} không gom đủ hàng, cửa hàng giao phần đang có và hoàn ${money}.`
        : `Đơn ${order.orderCode} không gom đủ hàng nên đã bị hủy, cửa hàng hoàn ${money}.`,
      link: order.rentalStatus ? '/rental-orders' : '/rental-orders?tab=sale',
      referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
      referenceId: order._id,
      metadata: { orderCode: order.orderCode },
    });
  } catch (error) {
    console.error('[consolidationShortage] Lỗi gửi thông báo:', error.message);
  }
};
