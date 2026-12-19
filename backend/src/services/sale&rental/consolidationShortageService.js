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
import { shortageOfOrder } from '../warehouse/orderConsolidationService.js';
import { closeReservations, releaseReserved } from '../warehouse/orderStockService.js';
import { isAdmin, isBranchManager } from '../warehouse/shared/roles.js';

const fail = (status, message, code) => Object.assign(new Error(
  message,
), { status, statusCode: status, code });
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

// Chỉ quản lý chi nhánh giao hàng của đơn hoặc admin được xử lý
const assertDeliveryManager = async (order, user, session) => {
  if (isAdmin(user)) return;
  if (!isBranchManager(user)) {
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

// Ghi giao dịch hoàn tiền vào ví khách; lockedDelta âm là mở khóa tiền cọc
const refundToWallet = async ({ order, referenceType, key, balanceDelta, lockedDelta, phase }, session) => {
  const amount = balanceDelta - lockedDelta;
  if (amount <= 0) return;
  const wallet = await readyWallet(order.customerId);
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
    const quantity = Math.min(detail.quantity || 0, left.get(key) || 0);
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

// Giao phần đang có của đơn mua: hoàn tiền hàng phần thiếu, đơn COD thì giảm số tiền phải thu
const settleSalePartial = async (order, rows, session) => {
  let refund = 0;
  for (const { detail, quantity } of rows) {
    const unitNet = ((detail.lineTotal || 0) - (detail.discountAmount || 0)) / (detail.quantity || 1);
    refund += Math.round(unitNet * quantity);
    await cutDetail(detail, quantity, (detail.lineTotal || 0) / (detail.quantity || 1), session);
  }
  if (order.paymentMethod === 'wallet' && order.paymentStatus === 'paid') {
    await refundToWallet({
      order, referenceType: 'SalesOrder', key: 'sales-shortage', balanceDelta: refund, lockedDelta: 0,
      phase: 'sales_order_refund',
    }, session);
    order.refundedAmount = (order.refundedAmount || 0) + refund;
    order.paymentStatus = 'partially_refunded';
  }
  // Đơn COD thu ít đi đúng phần thiếu; đơn ví giữ paidAmount, phần đã hoàn ghi ở refundedAmount
  order.subtotal = Math.max(0, (order.subtotal || 0) - refund);
  order.totalAmount = Math.max(0, (order.totalAmount || 0) - refund);
  order.orderStatus = 'confirmed';
  order.confirmedAt = new Date();
  return refund;
};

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
const cancelByStore = async (order, type, session) => {
  let refund = 0;
  if (type === 'sale') {
    if (order.paymentMethod === 'wallet' && order.paymentStatus !== 'unpaid') {
      refund = (order.paidAmount || 0) - (order.refundedAmount || 0);
      await refundToWallet({
        order, referenceType: 'SalesOrder', key: 'sales-store-cancel', balanceDelta: refund, lockedDelta: 0,
        phase: 'sales_order_refund',
      }, session);
      order.refundedAmount = order.paidAmount || 0;
      order.paymentStatus = 'refunded';
    }
  } else {
    refund = (order.rentalFee || 0) + (order.depositAmount || 0);
    await refundToWallet({
      order, referenceType: 'RentalOrder', key: 'rental-store-cancel', balanceDelta: order.rentalFee || 0,
      lockedDelta: -(order.depositAmount || 0), phase: 'rental_cancellation_refund',
    }, session);
    order.paymentStatus = 'refunded';
    order.depositStatus = 'refunded';
  }
  const orderType = type === 'sale' ? 'sale' : 'rental';
  const reservedByVariant = await closeReservations({ orderId: order._id, orderType }, 'released', session);
  await releaseReserved({ locationId: order.locationId, reservedByVariant }, session);
  order[TYPES[type].statusField] = 'cancelled';
  order.cancelledAt = new Date();
  order.cancelReason = 'Cửa hàng hủy do không gom đủ hàng';
  return refund;
};

const normalizeConsentQuantities = (rows) => {
  if (!Array.isArray(rows) || !rows.length) throw fail(422, 'Cần ghi nhận số lượng khách đã đồng ý.', 'ERR_CUSTOMER_CONSENT_REQUIRED');
  const result = new Map();
  for (const row of rows) {
    const variantId = idOf(row?.variantId);
    const quantity = Number(row?.quantity);
    if (!mongoose.isValidObjectId(variantId) || !Number.isSafeInteger(quantity) || quantity < 0) {
      throw fail(422, 'Số lượng khách đồng ý không hợp lệ.', 'ERR_CUSTOMER_CONSENT_INVALID');
    }
    result.set(variantId, (result.get(variantId) || 0) + quantity);
  }
  return result;
};

// Quản lý chi nhánh giao xử lý đơn thiếu hàng: decision là 'partial' (giao phần đang có) hoặc 'cancel'
export const settleConsolidationShortage = async ({ orderType, orderId, decision, user, customerConfirmed = false, agreementNote = '', agreedQuantities = [] }) => {
  const config = TYPES[orderType];
  if (!config) throw fail(400, 'Loại đơn không hợp lệ.', 'INVALID_INPUT');
  if (!['partial', 'cancel'].includes(decision)) throw fail(400, 'Cách xử lý không hợp lệ.', 'INVALID_INPUT');
  if (!mongoose.isValidObjectId(orderId)) throw fail(400, 'Mã đơn không hợp lệ.', 'INVALID_INPUT');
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
        if (!customerConfirmed || typeof agreementNote !== 'string' || !agreementNote.trim() || agreementNote.trim().length > 500) {
          throw fail(422, 'Cần xác nhận đã liên hệ khách và ghi chú thỏa thuận giao phần đang có.', 'ERR_CUSTOMER_CONSENT_REQUIRED');
        }
        const agreed = normalizeConsentQuantities(agreedQuantities);
        const { short } = await shortageOfOrder(order, session);
        const details = await config.Detail.find({ [config.parentField]: order._id }).session(session);
        const rows = splitShortage(details, short);
        const kept = details.reduce((total, detail) => total + (detail.quantity || 0), 0)
          - rows.reduce((total, row) => total + row.quantity, 0);
        if (kept <= 0) throw fail(409, 'Không còn hàng nào để giao, hãy chọn hủy đơn.', 'NOTHING_TO_DELIVER');
        const keptByVariant = new Map();
        for (const detail of details) keptByVariant.set(idOf(detail.variantId), (keptByVariant.get(idOf(detail.variantId)) || 0) + detail.quantity);
        for (const { detail, quantity } of rows) keptByVariant.set(idOf(detail.variantId), (keptByVariant.get(idOf(detail.variantId)) || 0) - quantity);
        if ([...keptByVariant].some(([variantId, quantity]) => agreed.get(variantId) !== quantity)
          || [...agreed].some(([variantId]) => !keptByVariant.has(variantId))) {
          throw fail(409, 'Số lượng thỏa thuận không khớp phần có thể giao. Vui lòng kiểm tra lại.', 'ERR_SHORTAGE_CHANGED');
        }
        refund = orderType === 'sale'
          ? await settleSalePartial(order, rows, session)
          : await settleRentalPartial(order, rows, session);
        order.consolidation.shortageCustomerConsent = {
          confirmed: true,
          confirmedBy: user._id,
          confirmedAt: new Date(),
          note: agreementNote.trim(),
          agreedQuantities: [...agreed].map(([variantId, quantity]) => ({ variantId, quantity })),
        };
      } else {
        refund = await cancelByStore(order, orderType, session);
        if (orderType === 'rental') {
          order.fulfillment ||= {};
          order.fulfillment.cancelledBy = user._id;
          order.fulfillment.cancellationSource = 'manager';
        }
      }
      order.consolidation.shortage = false;
      if (decision === 'partial') await refreshOrderReadiness(order, session);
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
      message: decision === 'partial'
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
