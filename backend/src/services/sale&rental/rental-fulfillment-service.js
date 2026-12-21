import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { Shop } from '../../models/shop/Shop.js';
import User from '../../models/system/User.js';
import Notification from '../../models/system/Notification.js';
import { Wallet } from '../../models/finance/Wallet.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { MONEY_SELECT, changeFunds } from '../walletService.js';
import { normalizeRole } from '../warehouse/shared/roles.js';
import { orderError } from '../warehouse/orderStockService.js';
import { adjustOrderReservation } from '../warehouse/itemStateService.js';
import { refreshOrderReadiness } from './order-readiness.js';
import { decisionSnapshot, recordDecisionView } from './decision-context.js';
import { releaseOrderHolds } from '../warehouse/orderConsolidationService.js';
import { createRentalSourceTransfer, rentalRedispatchReasons } from '../warehouse/consolidationDispatchService.js';
import { rentalDispatchLink } from '../warehouse/dispatchSources.js';
import { applyDueRentalLock, lockRentalSchedule } from '../warehouse/rental-deadline-stock.js';
import { getRentalReturnProgress } from './rentalReturnService.js';
import { saveTransactionalNotifications, emitCommittedNotifications, getRoleRegexList } from '../system/notificationService.js';
import { assessPendingOrder, assessRentalDispatch, assessFulfillmentStock, rentalSourcePriority } from './rental-fulfillment-assessment.js';
import { validateApproval, paidRequestRefund, workingMinutesBetween, rentalLockDeadline, fulfillmentAssessmentFingerprint } from './rental-fulfillment-rules.js';

/**
 * Chuyển giá trị đối tượng hoặc mã định danh sang chuỗi ID
 */
const idOf = value => String(value?._id || value || '');
const pending = { rentalStatus: 'requested', 'requestConfirmation.paymentConfirmed': true };
/**
 * Ném lỗi nghiệp vụ đơn hàng kèm mã trạng thái HTTP và mã lỗi
 */
const fail = (status, code, message) => { throw orderError(status, message, code); };

/**
 * Tìm các đơn thuê quá hạn trả gây thiếu hụt tồn kho cho đơn hiện tại
 */
async function overdueRentalCauses(order, assessment, session, now) {
  const byVariant = new Map();
  const variantIds = new Set(assessment.lines.filter(line => line.branchMissing > 0).map(line => idOf(line.variantId)));
  if (!variantIds.size) return byVariant;
  const overdueOrders = await RentalOrder.find({
    _id: { $ne: order._id },
    locationId: order.locationId,
    rentalStatus: { $in: ['renting', 'overdue', 'partially_returned'] },
    dueDate: { $lt: new Date(Math.min(+now, +new Date(order.startDate))) },
  }).select('_id orderCode dueDate').sort({ _id: 1 }).session(session).lean();
  for (const overdue of overdueOrders) {
    const progress = await getRentalReturnProgress(overdue._id, session);
    const quantities = new Map();
    for (const row of progress.progressByDetailId.values()) {
      const variantId = idOf(row.detail.rawVariantId);
      if (variantIds.has(variantId) && row.remainingQuantity > 0) {
        quantities.set(variantId, (quantities.get(variantId) || 0) + row.remainingQuantity);
      }
    }
    for (const [variantId, quantity] of quantities) {
      if (!byVariant.has(variantId)) byVariant.set(variantId, []);
      byVariant.get(variantId).push({ orderId: idOf(overdue), orderCode: overdue.orderCode,
        quantity, dueDate: overdue.dueDate });
    }
  }
  return byVariant;
}

/**
 * Thực thi thao tác trong giao dịch MongoDB và phát thông báo sau khi xác nhận
 */
async function inTransaction(callback) {
  const session = await mongoose.startSession();
  let result;
  let notifications;
  try {
    await session.withTransaction(async () => {
      notifications = [];
      result = await callback(session, notifications);
    });
    emitCommittedNotifications(notifications);
    return result;
  } finally { await session.endSession(); }
}

/**
 * Kiểm tra mã đơn hợp lệ và tải thông tin đơn thuê từ cơ sở dữ liệu
 */
async function loadOrder(orderId, session = null) {
  if (!mongoose.isValidObjectId(orderId)) fail(404, 'ERR_NOT_FOUND', 'Không tìm thấy đơn thuê.');
  const order = await RentalOrder.findById(orderId).session(session);
  if (!order) fail(404, 'ERR_NOT_FOUND', 'Không tìm thấy đơn thuê.');
  return order;
}

/**
 * Kiểm tra quyền quản lý chi nhánh hoặc chủ shop đối với đơn thuê
 */
async function branchScope(order, user, { owner = false, session = null } = {}) {
  const location = await InventoryLocation.findById(order.locationId).session(session).lean();
  const shop = location?.shopId ? await Shop.findById(location.shopId).session(session).lean() : null;
  const role = normalizeRole(user);
  const managerAllowed = role === 'branchmanager' && shop && idOf(shop.managerId) === idOf(user);
  const ownerAllowed = owner && ['shopowner', 'owner'].includes(role) && shop && idOf(shop.ownerId) === idOf(user);
  if (!managerAllowed && !ownerAllowed) fail(403, 'ERR_FORBIDDEN', 'Bạn không có quyền xử lý đơn tại chi nhánh này.');
  return { location, shop };
}

/**
 * Lưu thông báo xử lý đơn thuê theo giao dịch cho danh sách người nhận
 */
async function notify(order, recipients, message, session, notifications, link = '/branch/rental-orders') {
  const unique = [...new Set(recipients.filter(Boolean).map(idOf))];
  notifications.push(...await saveTransactionalNotifications(unique.map(userId => ({ userId,
    title: `Đơn thuê ${order.orderCode}`, message, type: 'rental_fulfillment', link,
    referenceType: 'RentalOrder', referenceId: order._id, metadata: { orderId: idOf(order) } })), session));
}

/**
 * Phân loại khóa cảnh báo tồn kho từ nội dung tin nhắn thông báo
 */
const alertKeyFromMessage = (msg = '') => {
  if (msg.startsWith('Đã đến hạn khóa')) return 'deadline_shortage';
  if (msg.startsWith('Cần bổ sung')) return 'upcoming_shortage';
  if (msg.startsWith('Chi nhánh đủ hàng')) return 'branch_enough';
  if (msg.startsWith('Toàn hệ thống đủ')) return 'system_enough';
  if (msg.startsWith('Toàn hệ thống chưa đủ')) return 'system_shortage';
  return null;
};

const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * Lấy thông tin cảnh báo tồn kho gần nhất của một đơn thuê
 */
async function lastOrderAlert(orderId, session) {
  const latest = await Notification.findOne({
    referenceType: 'RentalOrder',
    referenceId: orderId,
    type: 'rental_fulfillment',
  }).sort({ createdAt: -1 }).select('message createdAt').session(session).lean();
  return {
    key: alertKeyFromMessage(latest?.message || ''),
    createdAt: latest?.createdAt ? new Date(latest.createdAt).getTime() : 0,
  };
}

/**
 * Kiểm tra điều kiện gửi cảnh báo mới tránh trùng lặp và quá tần suất
 */
const canSendAlert = (lastAlert, nextKey, now) => {
  if (!nextKey) return false;
  if (lastAlert.key === nextKey) return false;
  if (lastAlert.createdAt && (now.getTime() - lastAlert.createdAt) < ALERT_COOLDOWN_MS) return false;
  return true;
};

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010 */
/**
 * Lấy chi tiết đánh giá tồn kho, ngữ cảnh quyết định và lịch sử duyệt đơn thuê
 */
export async function getFulfillment(orderId, user) {
  const order = await loadOrder(orderId);
  await branchScope(order, user, { owner: true });
  const assessment = await assessFulfillmentStock(order);
  const isManager = normalizeRole(user) === 'branchmanager';
  const stockVersion = fulfillmentAssessmentFingerprint(assessment);
  const { context: decisionContext, fingerprint: assessmentFingerprint } = isManager
    ? await decisionSnapshot(order, assessment, stockVersion) : { fingerprint: stockVersion };
  // The intermediate calendar limit is only for the manager's decision context.
  for (const line of assessment.lines) delete line.periodAvailable;
  const decisionHistory = isManager ? await recordDecisionView({ order, user, assessmentFingerprint, context: decisionContext }).catch(error => {
    console.warn('[RentalFulfillment] Không ghi được lịch sử xem:', error.message);
    return null;
  }) : undefined;
  const dependencies = assessment.lines.flatMap(line => line.dependencies.map(row => ({ ...row, variantId: line.variantId })));

  const dependencyOrders = await RentalOrder.find({ _id: { $in: dependencies.map(row => row.orderId).filter(Boolean) } })
    .select('_id orderCode').lean();
  const approver = order.fulfillment?.approvedBy
    ? await User.findById(order.fulfillment.approvedBy).select('FullName -_id').lean()
    : null;
  return { orderId: order._id, status: order.rentalStatus, assessment, olderOrders: [],
    dependencies: dependencies.map(row => ({ ...row, orderCode: dependencyOrders.find(order => idOf(order) === idOf(row.orderId))?.orderCode })),
    workingMinutes: workingMinutesBetween(order.createdAt),
    fulfillment: order.fulfillment, approvedByName: approver?.FullName || null,
    assessmentFingerprint, decisionContext, decisionHistory, approvalDecision: order.approvalDecision || 'pending',
    fulfillmentPhase: order.fulfillmentPhase || (order.rentalStatus === 'requested' ? 'assessment_pending' : null),
    lockDeadline: order.fulfillment?.lockDeadline || rentalLockDeadline(order.startDate) };
}


/**
 * Khóa tồn kho thực tế cho các cam kết đơn thuê đã đến hạn
 */
export async function lockDueCommitments(orderId, now = new Date()) {
  return inTransaction(async session => {
    const order = await loadOrder(orderId, session);
    await applyDueRentalLock(order, session, now);
    return order;
  });
}

/** Preserve existing holds and reserve only additional quantities when stock arrives.
 * @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012
 */
async function holdAvailableStock(order, assessment, shop, session) {
  const held = await InventoryReservation.find({ orderId: order._id, status: 'active',
    orderType: { $in: ['rental', 'transfer'] } }).session(session).lean();
  /**
   * Tính tổng số lượng đang giữ chỗ của một biến thể tại chi nhánh chỉ định
   */
  const heldAt = (variantId, locationId) => held.filter(row => idOf(row.variantId) === idOf(variantId)
    && idOf(row.locationId) === idOf(locationId)).reduce((sum, row) => sum + row.quantity, 0);
  /**
   * Tính số lượng biến thể còn thiếu cần giữ chỗ thêm cho dòng đơn
   */
  const remaining = line => Math.max(0, line.quantity - held.filter(row => idOf(row.variantId) === idOf(line.variantId))
    .reduce((sum, row) => sum + row.quantity, 0));
  const localLines = assessment.lines.map(line => ({ variantId: line.variantId,
    quantity: Math.min(remaining(line), Math.max(0, line.branchAvailable - heldAt(line.variantId, order.locationId))) }))
    .filter(line => line.quantity > 0);
  // Lệnh giữ theo lịch có thể dùng chung đỉnh nhu cầu. Đơn sát hạn phải giữ từng bộ thực tế.
  for (const line of localLines) {
    const row = await adjustOrderReservation({ locationId: order.locationId, ...line }, session);
    if (!row) fail(409, 'ERR_OUT_OF_STOCK', 'Tồn chi nhánh vừa thay đổi, hãy kiểm tra lại.');
  }
  if (localLines.length) await InventoryReservation.insertMany(localLines.map(line => ({
    ...line, locationId: order.locationId, orderType: 'rental', orderId: order._id,
    holdMode: 'physical', startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0,
  })), { session });
  const sources = [];
  for (const line of assessment.lines) {
    let missing = remaining(line) - (localLines.find(row => row.variantId === line.variantId)?.quantity || 0);
    const candidates = line.sources.filter(source => source.locationId !== idOf(order.locationId) && source.quantity > 0);
    candidates.sort(rentalSourcePriority(shop));
    for (const source of candidates) {
      const quantity = Math.min(Math.max(0, source.quantity - heldAt(line.variantId, source.locationId)), missing);
      if (!quantity) continue;
      if (source.type === 'store') {
        const held = await adjustOrderReservation({ locationId: source.locationId, variantId: line.variantId, quantity }, session);
        if (!held) fail(409, 'ERR_OUT_OF_STOCK', 'Tồn nguồn vừa thay đổi, hãy kiểm tra lại.');
      }
      sources.push({ locationId: source.locationId, variantId: line.variantId, quantity });
      missing -= quantity;
    }
  }
  for (const source of sources) {
    const existingHold = held.find(row => row.orderType === 'transfer'
      && idOf(row.variantId) === idOf(source.variantId) && idOf(row.locationId) === idOf(source.locationId));
    if (existingHold) await InventoryReservation.updateOne({ _id: existingHold._id },
      { $inc: { quantity: source.quantity } }, { session });
    else await InventoryReservation.create([{ ...source, orderType: 'transfer', orderId: order._id }], { session });
  }
  const combined = (order.fulfillment?.sources || []).map(row => ({ locationId: row.locationId,
    variantId: row.variantId, quantity: row.quantity }));
  for (const source of sources) {
    const existing = combined.find(row => idOf(row.locationId) === idOf(source.locationId) && idOf(row.variantId) === idOf(source.variantId));
    if (existing) existing.quantity += source.quantity;
    else combined.push(source);
  }
  return combined;
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012 */
/**
 * Duyệt yêu cầu thuê đã thanh toán, giữ chỗ tồn kho hoặc ghi nhận cam kết theo hạn
 */
export async function approveFulfillment(orderId, input, user) {
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    const { location, shop } = await branchScope(order, user, { session });
    if (order.fulfillment?.approvedAt && ['confirmed', 'awaiting_stock'].includes(order.rentalStatus)) {
      if (input.assessmentFingerprint && order.fulfillment.approvedBy && idOf(order.fulfillment.approvedBy) !== idOf(user)) {
        fail(409, 'ERR_REQUEST_STATE', 'Đơn đã được xử lý. Vui lòng tải lại.');
      }
      return order;
    }
    if (order.rentalStatus !== 'requested' || order.paymentStatus !== 'paid' || !order.requestConfirmation?.paymentConfirmed) {
      fail(409, 'ERR_REQUEST_STATE', 'Chỉ duyệt đơn chờ đã thanh toán.');
    }
    // Serialize concurrent approvals within the branch.
    await InventoryLocation.updateOne({ _id: location._id }, { $inc: { rentalQueueVersion: 1 } }, { session });
    await lockRentalSchedule(order, session);
    const assessment = await assessPendingOrder(order, session);
    const { fingerprint: currentFingerprint } = await decisionSnapshot(order, assessment, fulfillmentAssessmentFingerprint(assessment), session);
    if (input.assessmentFingerprint && input.assessmentFingerprint !== currentFingerprint) {
      fail(409, 'ERR_ASSESSMENT_STALE', 'Khả năng đáp ứng đã thay đổi. Vui lòng tải lại trước khi quyết định.');
    }
    const dependencies = assessment.lines.flatMap(line => line.dependencies.map(row => ({ ...row, variantId: line.variantId })));
    validateApproval({ ...input, dependencies });
    const now = new Date();
    const lockDeadline = rentalLockDeadline(order.startDate);
    const deferred = now < lockDeadline;
    // BM chỉ giữ phần tại đích. Nguồn ngoài chỉ được Kho xác nhận trong bước dispatch.
    const sources = [];
    if (!deferred) {
      const localAssessment = { ...assessment, lines: assessment.lines.map(line => ({
        ...line, sources: line.sources.filter(source => source.locationId === idOf(order.locationId)),
      })) };
      await holdAvailableStock(order, localAssessment, shop, session);
    }
    if (deferred) await InventoryReservation.insertMany(assessment.lines.map(line => ({ orderType: 'rental', orderId: order._id,
      locationId: order.locationId, variantId: line.variantId, quantity: line.quantity, status: 'committed',
      startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0 })), { session });
    order.fulfillment = { ...order.fulfillment?.toObject?.(), approvedBy: user._id, approvedAt: now,
      ...(deferred ? { lockPhase: 'deferred', lockDeadline } : {}),
      dependencies, ...(dependencies.length ? { riskAcceptedAt: now } : {}),
      availabilityFingerprint: currentFingerprint, sources };
    order.approvalDecision = 'accepted';
    order.rentalStatus = deferred || assessment.branchEnough ? 'confirmed' : 'awaiting_stock';
    order.consolidation.required = !assessment.branchEnough;
    await refreshOrderReadiness(order, session, now);
    await order.save({ session });
    await notify(order, [order.customerId], !deferred && !assessment.branchEnough ? 'Cửa hàng đã xác nhận, đang chờ gom hàng.' : 'Cửa hàng đã xác nhận đơn thuê.',
      session, notifications, '/rental-orders');
    return order;
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-031 */
/**
 * Gửi yêu cầu gom hàng từ chi nhánh lên quản lý kho để điều phối
 */
export async function sendConsolidationRequest(orderId, user, requestKey) {
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    await branchScope(order, user, { session });
    const deferred = Boolean(order.fulfillment?.lockPhase);
    let request;
    if (deferred) {
      if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 128)
        fail(409, 'ERR_REQUEST_KEY', 'Cần mã riêng cho đợt gom.');
      const previous = order.fulfillment.consolidationRequests || [];
      const existing = previous.find(row => row.requestKey === requestKey);
      if (existing) return { ...order.toObject(), consolidationRequest: existing };
      if (previous.some(row => row.requestStatus === 'requested')) fail(409, 'ERR_REQUEST_STATE', 'Đang có đợt gom chờ Kho duyệt.');
      if (!['confirmed', 'awaiting_stock'].includes(order.rentalStatus)) fail(409, 'ERR_REQUEST_STATE', 'Đơn đã đóng.');
      const assessment = await assessFulfillmentStock(order, session);
      const shortageSnapshot = assessment.lines.filter(line => line.collectQuantity > 0)
        .map(line => ({ variantId: line.variantId, quantity: line.collectQuantity }));
      if (!shortageSnapshot.length) fail(409, 'ERR_REQUEST_STATE', 'Nguồn tại chi nhánh và hàng đang về đã đủ.');
      order.fulfillment.consolidationRequests = [...previous, { requestKey, requestStatus: 'requested',
        requestedAt: new Date(), createdBy: user._id, shortageSnapshot }];
      order.fulfillment.requestStatus = 'requested';
      request = order.fulfillment.consolidationRequests.at(-1);
    } else if (['requested', 'dispatched'].includes(order.fulfillment?.requestStatus)) return order;
    else if (order.rentalStatus !== 'awaiting_stock' || !order.fulfillment?.approvedAt || order.fulfillment?.requestStatus) {
      fail(409, 'ERR_REQUEST_STATE', 'Chỉ gửi yêu cầu gom cho đơn đã duyệt đang chờ hàng.');
    }
    order.fulfillment.requestStatus = 'requested';
    order.fulfillment.requestedAt = new Date();
    await order.save({ session });
    const warehouseUsers = await User.find({ Role: { $in: getRoleRegexList('warehousemanager') }, Status: { $in: ['active', 'ACTIVE'] } })
      .select('_id').session(session).lean();
    await notify(order, warehouseUsers.map(row => row._id), 'Chi nhánh gửi yêu cầu gom hàng. Kho cần duyệt điều phối.', session, notifications,
      rentalDispatchLink(order));
    return request ? { ...order.toObject(), consolidationRequest: request } : order;
  });
}

/**
 * Hủy yêu cầu thuê, đối soát giao dịch và hoàn trả tiền thuê cùng cọc về ví
 */
async function refundRequested(order, reason, source, userId, session, notifications) {
  const transactions = await WalletTransaction.find({ referenceType: 'RentalOrder', referenceId: order._id,
    userId: order.customerId, transactionType: { $in: ['rental_payment', 'rental_deposit'] }, status: 'success' }).session(session).lean();
  const refund = paidRequestRefund(transactions);
  if (refund.total !== order.paidAmount) fail(409, 'ERR_PAYMENT_LEDGER', 'Số tiền thực thu không khớp. Cần đối soát ví trước khi hoàn.');
  // Competing approval/cancellation writes this same order in its transaction.
  order.rentalStatus = 'cancelled';
  order.paymentStatus = 'refunded';
  order.depositStatus = 'refunded';
  order.refundedDepositAmount = refund.deposit;
  order.cancelReason = reason;
  order.cancelledAt = new Date();
  order.fulfillment.cancellationSource = source;
  if (userId) order.fulfillment.cancelledBy = userId;
  await order.save({ session });
  if (refund.total) {
    const wallet = await Wallet.findOne({ userId: order.customerId }).select(MONEY_SELECT).session(session);
    if (!wallet) fail(409, 'ERR_WALLET_UNAVAILABLE', 'Không tìm thấy ví để hoàn tiền.');
    const [transaction] = await WalletTransaction.create([{ walletId: wallet._id, userId: order.customerId,
      code: `RF-${randomBytes(12).toString('hex').toUpperCase()}`, transactionType: 'refund', direction: 'credit',
      amount: refund.total, status: 'success', referenceType: 'RentalOrder', referenceId: order._id,
      businessKey: `rental-request-refund:${order._id}`, completedAt: new Date() }], { session });
    await changeFunds(wallet, transaction, refund.rental, -refund.deposit, reason, session);
    await transaction.save({ session });
  }
  await notify(order, [order.customerId], `Đơn đã hủy; hoàn ${refund.total.toLocaleString('vi-VN')}đ về ví. ${reason}`, session, notifications, '/rental-orders');
  return order;
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-013 */
/**
 * Từ chối yêu cầu thuê đang chờ duyệt và hoàn tiền về ví khách hàng
 */
export async function rejectFulfillment(orderId, reason, user, assessmentFingerprint = null) {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) fail(422, 'ERR_CANCEL_REASON', 'Cần lý do hủy (tối đa 500 ký tự).');
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    await branchScope(order, user, { session });
    if (order.rentalStatus === 'cancelled' && order.fulfillment?.cancellationSource) return order;
    if (order.rentalStatus !== 'requested' || !order.requestConfirmation?.paymentConfirmed) fail(409, 'ERR_REQUEST_STATE', 'Đơn không còn chờ duyệt.');
    const assessment = await assessPendingOrder(order, session);
    const { fingerprint: currentFingerprint } = await decisionSnapshot(order, assessment, fulfillmentAssessmentFingerprint(assessment), session);
    if (assessmentFingerprint !== currentFingerprint) fail(409, 'ERR_ASSESSMENT_STALE', 'Khả năng đáp ứng đã thay đổi. Vui lòng tải lại trước khi quyết định.');
    order.approvalDecision = 'rejected';
    order.fulfillment.availabilityFingerprint = currentFingerprint;
    return refundRequested(order, reason.trim(), 'manager', user._id, session, notifications);
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-033 */
/**
 * Cho phép khách hàng hủy yêu cầu thuê đang chờ duyệt và nhận hoàn tiền ví
 */
export async function cancelRequestedRental(orderId, reason, customerId) {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) {
    fail(422, 'ERR_CANCEL_REASON', 'Lý do hủy cần từ 3 đến 500 ký tự.');
  }
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    if (!customerId || idOf(order.customerId) !== idOf(customerId)) fail(403, 'ERR_FORBIDDEN', 'Bạn không có quyền hủy đơn này.');
    if (order.rentalStatus === 'cancelled' && !order.fulfillment?.cancellationSource
        && idOf(order.fulfillment?.cancelledBy) === idOf(customerId)) return order;
    if (order.rentalStatus !== 'requested' || order.paymentStatus !== 'paid' || !order.requestConfirmation?.paymentConfirmed) {
      fail(409, 'ERR_REQUEST_STATE', 'Đơn không còn chờ cửa hàng xác nhận. Vui lòng tải lại.');
    }
    const cancelled = await refundRequested(order, reason.trim(), undefined, customerId, session, notifications);
    const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
    await notify(order, [location?.shopId?.managerId], 'Khách đã hủy yêu cầu thuê; đã hoàn toàn bộ tiền về ví.', session, notifications);
    return cancelled;
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012 */
/**
 * Lấy danh sách yêu cầu gom hàng theo vai trò quản lý kho hoặc chi nhánh
 */
export async function listConsolidationRequests(user) {
  const role = normalizeRole(user);
  if (!['warehousemanager', 'branchmanager'].includes(role) || !user?._id) {
    fail(403, 'ERR_FORBIDDEN', 'Bạn không có quyền xem yêu cầu gom hàng.');
  }
  const filter = { rentalStatus: { $in: ['awaiting_stock', 'confirmed'] }, 'fulfillment.requestStatus': 'requested' };
  if (role === 'branchmanager') {
    const shops = await Shop.find({ managerId: user._id, isDeleted: { $ne: true } }).select('_id').lean();
    if (!shops.length) return [];
    const locations = await InventoryLocation.find({ shopId: { $in: shops.map(shop => shop._id) }, type: 'store' }).select('_id').lean();
    if (!locations.length) return [];
    delete filter.rentalStatus;
    filter['fulfillment.requestStatus'] = { $in: ['requested', 'dispatched', 'cancelled'] };
    filter.locationId = { $in: locations.map(location => location._id) };
  }
  const orders = await RentalOrder.find(filter)
    .select('orderCode locationId startDate dueDate rentalStatus fulfillment.requestStatus fulfillment.requestedAt fulfillment.dispatchedAt fulfillment.sources fulfillment.consolidationRequests').populate('locationId', 'name')
    .populate('fulfillment.consolidationRequests.shortageSnapshot.variantId', 'sku')
    .populate('fulfillment.sources.locationId', 'name').populate('fulfillment.sources.variantId', 'sku size color')
    .sort(role === 'branchmanager' ? { 'fulfillment.requestedAt': -1, _id: -1 } : { 'fulfillment.requestedAt': 1, _id: 1 }).limit(100).lean();
  return orders.flatMap(order => order.fulfillment?.consolidationRequests?.length
    ? order.fulfillment.consolidationRequests.filter(row => role === 'branchmanager' || row.requestStatus === 'requested')
      .map(row => ({ ...order, consolidationRequestId: row._id, fulfillment: { ...order.fulfillment, ...row } }))
    : [order]).sort((a, b) => (role === 'branchmanager' ? -1 : 1)
      * ((a.fulfillment?.requestedAt ?? 0) - (b.fulfillment?.requestedAt ?? 0))).slice(0, 100);
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012 */
/**
 * Điều phối yêu cầu gom hàng, phân bổ nguồn xuất và tạo phiếu chuyển kho
 */
export async function dispatchConsolidationRequest(orderId, user, requestId, selectedSources = null) {
  if (normalizeRole(user) !== 'warehousemanager') fail(403, 'ERR_FORBIDDEN', 'Chỉ quản lý Kho được điều phối.');
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    if (order.fulfillment?.lockPhase) {
      const request = order.fulfillment.consolidationRequests?.find(row => idOf(row) === idOf(requestId));
      if (!request || !requestId) fail(409, 'ERR_REQUEST_ID', 'Cần đúng mã đợt gom đã gửi.');
      if (request.requestStatus === 'dispatched') return { ...order.toObject(), consolidationRequest: request };
      if (request.requestStatus !== 'requested' || !['confirmed', 'awaiting_stock'].includes(order.rentalStatus))
        fail(409, 'ERR_REQUEST_STATE', 'Đợt gom đã đóng.');
      await lockRentalSchedule(order, session);
      const assessment = await assessRentalDispatch(order, session);
      if (order.consolidation?.redispatch && !Array.isArray(selectedSources)
        && assessment.lines.some(line => line.collectQuantity > 0)) {
        fail(422, 'ERR_INVALID_TOTAL', 'Chọn rõ nguồn cho phần thiếu đang điều phối lại.');
      }
      const destination = await InventoryLocation.findById(order.locationId).populate('shopId', 'latitude longitude managerId').session(session).lean();
      const allocations = new Map();
      const rejected = order.consolidation?.redispatch
        ? await rentalRedispatchReasons(order, session) : new Map();
      const createdTransfers = [];
      if (selectedSources) {
        for (const line of assessment.lines) {
          const selected = selectedSources.filter(row => idOf(row.variantId) === idOf(line.variantId))
            .reduce((sum, row) => sum + Number(row.quantity || 0), 0);
          if (selected !== line.collectQuantity) {
            throw orderError(422, 'Tổng nguồn phải đúng lượng cần gom.', 'ERR_INVALID_TOTAL');
          }
        }
      }
      for (const line of assessment.lines) {
        let needed = line.collectQuantity;
        const sources = line.sources.filter(row => row.locationId !== idOf(order.locationId));
        sources.sort(rentalSourcePriority(destination.shopId));
        for (const source of sources) {
          const requested = selectedSources?.find(row => idOf(row.variantId) === idOf(line.variantId)
            && idOf(row.fromLocationId) === idOf(source.locationId))?.quantity;
          if (selectedSources && requested > 0 && rejected.has([source.locationId, line.variantId].join('|'))) {
            throw orderError(422, 'Nguồn này đã giảm hoặc từ chối phiếu trong đợt đang điều phối lại.', 'ERR_SOURCE_INACTIVE');
          }
          if (requested > source.quantity) {
            throw orderError(409, 'Nguồn vừa thay đổi, hãy kiểm tra lại ma trận.', 'ERR_OUT_OF_STOCK', assessment);
          }
          const quantity = selectedSources ? Math.min(needed, requested || 0)
            : Math.min(needed, source.quantity);
          if (!quantity) continue;
          if (!allocations.has(source.locationId)) allocations.set(source.locationId, { fromLocationId: source.locationId, fromStore: source.type === 'store', items: [] });
          allocations.get(source.locationId).items.push({ variantId: line.variantId, quantity });
          needed -= quantity;
        }
        if (needed > 0) throw orderError(409, 'Chưa đủ nguồn để tạo phiếu cho đợt gom.', 'ERR_OUT_OF_STOCK', assessment);
      }
      if (selectedSources) {
        const accepted = new Set([...allocations.values()].flatMap(group => group.items.map(item => idOf(group.fromLocationId) + '|' + idOf(item.variantId))));
        if (selectedSources.some(row => Number(row.quantity) > 0
          && !accepted.has(idOf(row.fromLocationId) + '|' + idOf(row.variantId)))) {
          throw orderError(422, 'Nguồn hoặc biến thể không thuộc đợt gom.', 'ERR_SOURCE_INACTIVE');
        }
      }
      for (const allocation of allocations.values()) {
        const transfer = await createRentalSourceTransfer(order, allocation, user, session, request._id);
        request.transferIds.push(transfer._id);
        createdTransfers.push({ transfer, fromLocationId: allocation.fromLocationId, fromStore: allocation.fromStore });
      }
      request.requestStatus = order.fulfillment.requestStatus = 'dispatched';
      request.dispatchedAt = order.fulfillment.dispatchedAt = new Date();
      request.dispatchedBy = order.fulfillment.dispatchedBy = user._id;
      order.consolidation.redispatchTransferIds = undefined;
      order.consolidation.dispatchStatus = 'confirmed';
      order.consolidation.redispatch = false;
      if (allocations.size) {
        const lockDeadline = order.fulfillment.lockDeadline || rentalLockDeadline(order.startDate);
        if (order.fulfillment.lockPhase !== 'deferred' || new Date() >= lockDeadline) {
          order.rentalStatus = 'awaiting_stock';
        }
        order.consolidation.required = true;
      } else {
        await applyDueRentalLock(order, session);
      }
      await order.save({ session });
      const sourceLocationIds = createdTransfers.filter(row => row.fromStore).map(row => row.fromLocationId);
      const sourceLocations = sourceLocationIds.length ? await InventoryLocation.find({ _id: { $in: sourceLocationIds } })
        .populate('shopId', 'managerId').session(session).lean() : [];
      const sourceManagerByLocation = new Map(sourceLocations.map(location => [idOf(location), location.shopId?.managerId]));
      const sourceNotifications = createdTransfers.filter(row => row.fromStore && sourceManagerByLocation.get(idOf(row.fromLocationId)))
        .map(({ transfer, fromLocationId }) => ({ userId: sourceManagerByLocation.get(idOf(fromLocationId)),
          title: `Có phiếu gom hàng chờ xác nhận cho đơn thuê ${order.orderCode}`,
          message: `Phiếu ${transfer.transferCode} đang chờ xác nhận số lượng giao được.`,
          type: 'rental_fulfillment', link: '/branch/stock-requests?tab=outgoing',
          referenceType: 'StockTransfer', referenceId: transfer._id,
          metadata: { orderId: idOf(order), transferId: idOf(transfer) } }));
      notifications.push(...await saveTransactionalNotifications(sourceNotifications, session));
      await notify(order, [destination.shopId?.managerId || request.createdBy], 'Kho đã xử lý đợt gom cho đơn thuê.', session, notifications);
      return { ...order.toObject(), consolidationRequest: request };
    }
    if (requestId) fail(409, 'ERR_REQUEST_ID', 'Đơn này dùng yêu cầu gom một đợt.');
    if (order.fulfillment?.requestStatus === 'dispatched') return order;
    if (order.rentalStatus !== 'awaiting_stock' || order.fulfillment?.requestStatus !== 'requested') fail(409, 'ERR_REQUEST_STATE', 'Yêu cầu không còn chờ Kho duyệt.');
    if (order.consolidation?.redispatch) fail(409, 'ERR_REQUEST_STATE', 'Chọn nguồn thay thế trên màn Điều phối gom.');
    await lockRentalSchedule(order, session);
    // Tính lại theo tồn và các kỳ thuê mới trước khi chuyển giữ theo đơn sang giữ theo phiếu.
    await releaseOrderHolds(order, session);
    order.fulfillment.sources = [];
    const assessment = await assessPendingOrder(order, session);
    if (!assessment.systemEnough) throw orderError(409, 'Toàn hệ thống chưa đủ hàng để điều phối. Yêu cầu vẫn đang chờ.', 'ERR_OUT_OF_STOCK', assessment);
    const destination = await InventoryLocation.findById(order.locationId).populate('shopId', 'latitude longitude').session(session).lean();
    const sources = await holdAvailableStock(order, assessment, destination.shopId, session);
    const held = await InventoryReservation.find({ orderId: order._id, status: 'active',
      orderType: { $in: ['rental', 'transfer'] } }).session(session).lean();
    if (assessment.lines.some(line => held.filter(row => idOf(row.variantId) === idOf(line.variantId))
      .reduce((sum, row) => sum + row.quantity, 0) < line.quantity)) {
      fail(409, 'ERR_OUT_OF_STOCK', 'Chưa giữ đủ hàng cho tất cả biến thể. Yêu cầu vẫn đang chờ.');
    }
    order.fulfillment.sources = sources;
    const locations = (await InventoryLocation.find({ _id: { $in: sources.map(row => row.locationId) }, status: 'active' })
      .populate('shopId', 'status isDeleted managerId').session(session).lean())
      .filter(location => location.type === 'warehouse' || (location.shopId?.status === 'ACTIVE' && !location.shopId.isDeleted));
    if (sources.some(source => !locations.some(location => idOf(location) === idOf(source.locationId)))) fail(409, 'ERR_SOURCE_INACTIVE', 'Nguồn gom không còn hoạt động.');
    const transfers = [...new Set(sources.map(row => idOf(row.locationId)))].map(fromLocationId => ({ fromLocationId,
      items: sources.filter(row => idOf(row.locationId) === fromLocationId).map(row => ({ variantId: row.variantId, quantity: row.quantity })) }));
    for (const group of transfers) {
      const transfer = await createRentalSourceTransfer(order, { ...group,
        fromStore: locations.find(row => idOf(row) === group.fromLocationId).type === 'store' }, user, session, null, true);
      await InventoryReservation.updateMany({
        orderId: order._id, orderType: 'transfer', status: 'active', locationId: group.fromLocationId,
        variantId: { $in: group.items.map(item => item.variantId) },
      }, { $set: { orderId: transfer._id } }, { session });
      if (locations.find(row => idOf(row) === group.fromLocationId).type === 'store') {
        const transferDetails = await StockTransferDetail.find({ transferId: transfer._id }).session(session);
        for (const detail of transferDetails) {
          detail.quantityApproved = detail.quantityRequested;
          await detail.save({ session });
        }
      }
    }
    if (!sources.length) {
      order.rentalStatus = 'confirmed';
      order.consolidation.required = false;
    }
    await refreshOrderReadiness(order, session);
    order.fulfillment.requestStatus = 'dispatched';
    order.fulfillment.dispatchedBy = user._id;
    order.fulfillment.dispatchedAt = new Date();
    await order.save({ session });
    const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
    await notify(order, locations.filter(row => row.type === 'store').map(row => row.shopId?.managerId),
      'Kho đã tạo phiếu gom hàng từ chi nhánh của bạn. Mở mục gửi hàng để soạn và xuất.', session, notifications, '/branch/stock-requests?tab=outgoing');
    await notify(order, [location?.shopId?.managerId], sources.length
      ? 'Kho đã duyệt điều phối. Theo dõi nhận hàng trên các phiếu chuyển liên kết.'
      : 'Đã bổ sung đủ hàng tại chi nhánh và xác nhận đơn thuê.', session, notifications);
    if (!sources.length) await notify(order, [order.customerId], 'Đơn thuê đã đủ hàng tại chi nhánh.', session, notifications, '/rental-orders');
    return order;
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-015 */
/**
 * Xử lý mốc thời gian SLA duyệt đơn thuê: nhắc nhở, leo thang hoặc tự động hủy
 */
export async function processFulfillmentSla(orderId, now = new Date()) {
  return inTransaction(async (session, notifications) => {
    const order = await RentalOrder.findOne({ _id: orderId, ...pending }).session(session);
    if (!order) return null;
    const minutes = workingMinutesBetween(order.createdAt, now);
    const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId ownerId').session(session).lean();
    if (minutes >= 180) {
      const cancelled = await refundRequested(order, 'BM không phản hồi SLA', 'sla', null, session, notifications);
      await notify(order, [location?.shopId?.managerId, location?.shopId?.ownerId], 'Đơn quá 180 phút làm việc: đã hủy và hoàn ví.', session, notifications);
      return cancelled;
    }
    if (minutes >= 90 && !order.fulfillment?.remindedAt) {
      await notify(order, [location?.shopId?.managerId], 'Đơn đã chờ 90 phút làm việc. Vui lòng kiểm tra và xử lý.', session, notifications);
      order.fulfillment.remindedAt = now;
    }
    if (minutes >= 120 && !order.fulfillment?.escalatedAt) {
      await notify(order, [location?.shopId?.ownerId], 'Đơn đã chờ 120 phút làm việc, cần theo dõi với quản lý chi nhánh.', session, notifications, '/owner/rental-orders');
      order.fulfillment.escalatedAt = now;
    }
    if (order.isModified()) await order.save({ session });
    return order;
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-012 */
/**
 * Liệt kê báo cáo các đơn thuê bị bỏ qua thứ tự ưu tiên trong khoảng ngày chọn
 */
export async function listPriorityAudit(user, { from, to } = {}) {
  if (!['owner', 'shopowner'].includes(normalizeRole(user))) fail(403, 'ERR_FORBIDDEN', 'Chỉ chủ shop được xem báo cáo.');
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 7 * 86400000);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || start > end || end - start > 31 * 86400000) fail(422, 'ERR_REPORT_RANGE', 'Khoảng báo cáo tối đa 31 ngày.');
  const shops = await Shop.find({ ownerId: user._id }).select('_id').lean();
  const locations = await InventoryLocation.find({ shopId: { $in: shops.map(row => row._id) } }).select('_id').lean();
  return RentalOrder.find({ locationId: { $in: locations.map(row => row._id) },
    'fulfillment.skippedOrderIds.0': { $exists: true }, 'fulfillment.approvedAt': { $gte: start, $lte: end } })
    .select('orderCode locationId fulfillment').populate('locationId', 'name').populate('fulfillment.approvedBy', 'FullName')
    .populate('fulfillment.skippedOrderIds', 'orderCode createdAt').sort({ 'fulfillment.approvedAt': -1 }).lean();
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010 */
/**
 * Kiểm tra lại khả năng đáp ứng tồn kho đơn thuê và gửi cảnh báo khi thay đổi
 */
export async function refreshFulfillmentAvailability(orderId, now = new Date()) {
  return inTransaction(async (session, notifications) => {
    const order = await RentalOrder.findOne({ _id: orderId, rentalStatus: { $in: ['requested', 'confirmed', 'awaiting_stock'] },
      'requestConfirmation.paymentConfirmed': true }).session(session);
    if (!order) return null;
    const deadlineLock = Boolean(order.fulfillment?.lockPhase);
    // SLA warnings describe the rental calendar, not the amount already locked.
    const assessment = deadlineLock ? await assessFulfillmentStock(order, session, now) : await assessPendingOrder(order, session);
    const lockDeadline = order.fulfillment?.lockDeadline || rentalLockDeadline(order.startDate);
    const warnShortage = Boolean(order.fulfillment?.approvedAt) && !assessment.branchEnough;
    const overdueCauses = warnShortage
      ? await overdueRentalCauses(order, assessment, session, now) : new Map();
    const fingerprint = JSON.stringify(assessment.lines.map(line => [line.variantId, line.branchAvailable, line.systemAvailable, line.missing,
      line.lockedQuantity, line.branchMissing, line.outstandingInbound, order.fulfillment?.autoLockShortfall,
      line.dependencies.map(row => [idOf(row.orderId), row.quantity]),
      warnShortage, warnShortage && now >= lockDeadline,
      overdueCauses.get(idOf(line.variantId)) || []]));
    if (fingerprint === order.fulfillment?.lastAvailabilityCheck) return null;
    const previous = order.fulfillment?.lastAvailabilityCheck || order.fulfillment?.availabilityFingerprint;
    order.fulfillment.lastAvailabilityCheck = fingerprint;
    if (deadlineLock && now < order.fulfillment.lockDeadline) order.consolidation.required = !assessment.branchEnough;
    if (warnShortage) {
      const alertKey = now >= lockDeadline ? 'deadline_shortage' : 'upcoming_shortage';
      const lastAlert = await lastOrderAlert(order._id, session);
      if (canSendAlert(lastAlert, alertKey, now)) {
        const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId ownerId').session(session).lean();
        const missingSkus = assessment.lines.filter(line => line.branchMissing && !line.sku).map(line => line.variantId);
        const variants = missingSkus.length ? await ProductVariant.find({ _id: { $in: missingSkus } })
          .select('_id sku').session(session).lean() : [];
        const shortages = assessment.lines.filter(line => line.branchMissing).map(line => {
          const causes = overdueCauses.get(idOf(line.variantId)) || [];
          const reason = causes.map(cause => `đơn ${cause.orderCode || cause.orderId} quá hạn trả còn ${cause.quantity} món`).join(', ');
          const sku = line.sku || variants.find(row => idOf(row) === idOf(line.variantId))?.sku || line.variantId;
          return `${sku} thiếu ${line.branchMissing}${reason ? ` (cùng SKU, ${reason})` : ''}`;
        }).join(', ');
        const deadline = lockDeadline.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        const label = now >= lockDeadline ? 'Đã đến hạn khóa' : 'Cần bổ sung';
        await notify(order, [location?.shopId?.managerId, location?.shopId?.ownerId],
          `${label} cho đơn ${order.orderCode}. ${shortages}. Hạn bổ sung ${deadline}.`, session, notifications);
        order.fulfillment.autoLockNotifiedAt = now;
      }
    } else if (previous && !deadlineLock && !warnShortage) {
      const alertKey = assessment.branchEnough ? 'branch_enough' : assessment.systemEnough ? 'system_enough' : 'system_shortage';
      const lastAlert = await lastOrderAlert(order._id, session);
      const hadShortageAlert = ['deadline_shortage', 'upcoming_shortage', 'system_shortage', 'system_enough'].includes(lastAlert.key);
      if ((alertKey !== 'branch_enough' || hadShortageAlert) && canSendAlert(lastAlert, alertKey, now)) {
        const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
        const message = (assessment.branchEnough ? 'Chi nhánh đủ hàng theo lịch thuê.' : assessment.systemEnough
          ? 'Toàn hệ thống đủ — Cần gom về chi nhánh.' : `Toàn hệ thống chưa đủ. ${assessment.lines.filter(line => line.missing).map(line => `${line.variantId}: thiếu ${line.missing}`).join('; ')}`)
          + (assessment.lines.some(line => line.dependencies.length) ? ' Có thay đổi phụ thuộc lịch trả, cần kiểm tra đơn liên quan.' : '');
        await notify(order, [location?.shopId?.managerId], message, session, notifications);
      }
    }
    await order.save({ session });
    return assessment;
  });
}
