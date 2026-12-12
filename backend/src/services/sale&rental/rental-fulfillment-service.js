import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { Shop } from '../../models/shop/Shop.js';
import User from '../../models/system/User.js';
import { Wallet } from '../../models/finance/Wallet.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { MONEY_SELECT, changeFunds } from '../walletService.js';
import { normalizeRole } from '../warehouse/shared/roles.js';
import { reserveStock, orderError } from '../warehouse/orderStockService.js';
import { adjustOrderReservation } from '../warehouse/itemStateService.js';
import { releaseOrderHolds } from '../warehouse/orderConsolidationService.js';
import { createRentalSourceTransfer } from '../warehouse/consolidationDispatchService.js';
import { applyDueRentalLock } from '../warehouse/rental-deadline-stock.js';
import { getRentalReturnProgress } from './rentalReturnService.js';
import { calculateDistanceKm } from '../shipping/storeGpsResolver.js';
import { saveTransactionalNotifications, emitCommittedNotifications, getRoleRegexList } from '../system/notificationService.js';
import { assessPendingOrder, assessFulfillmentStock } from './rental-fulfillment-assessment.js';
import { validateApproval, paidRequestRefund, workingMinutesBetween, rentalLockDeadline } from './rental-fulfillment-rules.js';

const idOf = value => String(value?._id || value || '');
const pending = { rentalStatus: 'requested', 'requestConfirmation.paymentConfirmed': true };
const fail = (status, code, message) => { throw orderError(status, message, code); };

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

async function loadOrder(orderId, session = null) {
  if (!mongoose.isValidObjectId(orderId)) fail(404, 'ERR_NOT_FOUND', 'Không tìm thấy đơn thuê.');
  const order = await RentalOrder.findById(orderId).session(session);
  if (!order) fail(404, 'ERR_NOT_FOUND', 'Không tìm thấy đơn thuê.');
  return order;
}

async function branchScope(order, user, { owner = false, session = null } = {}) {
  const location = await InventoryLocation.findById(order.locationId).session(session).lean();
  const shop = location?.shopId ? await Shop.findById(location.shopId).session(session).lean() : null;
  const role = normalizeRole(user);
  const managerAllowed = role === 'branchmanager' && shop && idOf(shop.managerId) === idOf(user);
  const ownerAllowed = owner && ['shopowner', 'owner'].includes(role) && shop && idOf(shop.ownerId) === idOf(user);
  if (!managerAllowed && !ownerAllowed) fail(403, 'ERR_FORBIDDEN', 'Bạn không có quyền xử lý đơn tại chi nhánh này.');
  return { location, shop };
}

async function notify(order, recipients, message, session, notifications, link = '/branch/rental-orders') {
  const unique = [...new Set(recipients.filter(Boolean).map(idOf))];
  notifications.push(...await saveTransactionalNotifications(unique.map(userId => ({ userId,
    title: `Đơn thuê ${order.orderCode}`, message, type: 'rental_fulfillment', link,
    referenceType: 'RentalOrder', referenceId: order._id, metadata: { orderId: idOf(order) } })), session));
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010 */
export async function getFulfillment(orderId, user) {
  const order = await loadOrder(orderId);
  await branchScope(order, user, { owner: true });
  const assessment = await assessFulfillmentStock(order);
  const dependencies = assessment.lines.flatMap(line => line.dependencies.map(row => ({ ...row, variantId: line.variantId })));
  const dependencyOrders = await RentalOrder.find({ _id: { $in: dependencies.map(row => row.orderId).filter(Boolean) } })
    .select('_id orderCode').lean();
  return { orderId: order._id, status: order.rentalStatus, assessment, olderOrders: [],
    dependencies: dependencies.map(row => ({ ...row, orderCode: dependencyOrders.find(order => idOf(order) === idOf(row.orderId))?.orderCode })),
    workingMinutes: workingMinutesBetween(order.createdAt), fulfillment: order.fulfillment,
    lockDeadline: order.fulfillment?.lockDeadline || rentalLockDeadline(order.startDate) };
}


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
  const heldAt = (variantId, locationId) => held.filter(row => idOf(row.variantId) === idOf(variantId)
    && idOf(row.locationId) === idOf(locationId)).reduce((sum, row) => sum + row.quantity, 0);
  const remaining = line => Math.max(0, line.quantity - held.filter(row => idOf(row.variantId) === idOf(line.variantId))
    .reduce((sum, row) => sum + row.quantity, 0));
  const localLines = assessment.lines.map(line => ({ variantId: line.variantId,
    quantity: Math.min(remaining(line), Math.max(0, line.branchAvailable - heldAt(line.variantId, order.locationId))) }))
    .filter(line => line.quantity > 0);
  if (localLines.length) await reserveStock({ locationId: order.locationId, lines: localLines, startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0 }, session);
  if (localLines.length) await InventoryReservation.insertMany(localLines.map(line => ({ ...line, locationId: order.locationId,
    orderType: 'rental', orderId: order._id, startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0 })), { session });
  const sources = [];
  for (const line of assessment.lines) {
    let missing = remaining(line) - (localLines.find(row => row.variantId === line.variantId)?.quantity || 0);
    const candidates = line.sources.filter(source => source.locationId !== idOf(order.locationId) && source.quantity > 0);
    const distance = source => calculateDistanceKm(shop.latitude, shop.longitude, source.latitude, source.longitude) ?? Infinity;
    candidates.sort((a, b) => Number(b.type === 'warehouse') - Number(a.type === 'warehouse') || distance(a) - distance(b) || a.locationId.localeCompare(b.locationId));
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
export async function approveFulfillment(orderId, input, user) {
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    const { location, shop } = await branchScope(order, user, { session });
    if (order.fulfillment?.approvedAt && ['confirmed', 'awaiting_stock'].includes(order.rentalStatus)) return order;
    if (order.rentalStatus !== 'requested' || order.paymentStatus !== 'paid' || !order.requestConfirmation?.paymentConfirmed) {
      fail(409, 'ERR_REQUEST_STATE', 'Chỉ duyệt đơn chờ đã thanh toán.');
    }
    // Serialize concurrent approvals within the branch.
    await InventoryLocation.updateOne({ _id: location._id }, { $inc: { rentalQueueVersion: 1 } }, { session });
    const details = await RentalOrderDetail.find({ rentalOrderId: order._id }).session(session).lean();
    // Use the inventory's existing version field to serialize multi-source holds.
    await InventoryBalance.updateMany({ variantId: { $in: details.map(row => row.variantId) } },
      { $inc: { scheduleVersion: 1 } }, { session });
    const assessment = await assessPendingOrder(order, session);
    const dependencies = assessment.lines.flatMap(line => line.dependencies.map(row => ({ ...row, variantId: line.variantId })));
    validateApproval({ ...input, dependencies });
    const now = new Date();
    const lockDeadline = rentalLockDeadline(order.startDate);
    const deferred = now < lockDeadline;
    const sources = deferred ? [] : await holdAvailableStock(order, assessment, shop, session);
    if (deferred) await InventoryReservation.insertMany(assessment.lines.map(line => ({ orderType: 'rental', orderId: order._id,
      locationId: order.locationId, variantId: line.variantId, quantity: line.quantity, status: 'committed',
      startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0 })), { session });
    order.fulfillment = { ...order.fulfillment?.toObject?.(), approvedBy: user._id, approvedAt: now,
      ...(deferred ? { lockPhase: 'deferred', lockDeadline } : {}),
      dependencies, ...(dependencies.length ? { riskAcceptedAt: now } : {}), sources };
    order.rentalStatus = deferred || assessment.branchEnough ? 'confirmed' : 'awaiting_stock';
    order.consolidation.required = !assessment.branchEnough;
    await order.save({ session });
    await notify(order, [order.customerId], !deferred && !assessment.branchEnough ? 'Cửa hàng đã xác nhận, đang chờ gom hàng.' : 'Cửa hàng đã xác nhận đơn thuê.',
      session, notifications, '/rental-orders');
    return order;
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-031 */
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
    await notify(order, warehouseUsers.map(row => row._id), 'Chi nhánh gửi yêu cầu gom hàng. Kho cần duyệt điều phối.', session, notifications, '/warehousemanager/outbound');
    return request ? { ...order.toObject(), consolidationRequest: request } : order;
  });
}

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
export async function rejectFulfillment(orderId, reason, user) {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) fail(422, 'ERR_CANCEL_REASON', 'Cần lý do hủy (tối đa 500 ký tự).');
  return inTransaction(async (session, notifications) => {
    const order = await loadOrder(orderId, session);
    await branchScope(order, user, { session });
    if (order.rentalStatus === 'cancelled' && order.fulfillment?.cancellationSource) return order;
    if (order.rentalStatus !== 'requested' || !order.requestConfirmation?.paymentConfirmed) fail(409, 'ERR_REQUEST_STATE', 'Đơn không còn chờ duyệt.');
    return refundRequested(order, reason.trim(), 'manager', user._id, session, notifications);
  });
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-033 */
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
      const lines = await RentalOrderDetail.find({ rentalOrderId: order._id }).distinct('variantId').session(session);
      await InventoryBalance.updateMany({ variantId: { $in: lines } }, { $inc: { scheduleVersion: 1 } }, { session });
      const assessment = await assessFulfillmentStock(order, session);
      const destination = await InventoryLocation.findById(order.locationId).populate('shopId', 'latitude longitude').session(session).lean();
      const allocations = new Map();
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
        const distance = row => calculateDistanceKm(destination.shopId?.latitude, destination.shopId?.longitude, row.latitude, row.longitude) ?? Infinity;
        sources.sort((a, b) => Number(b.type === 'warehouse') - Number(a.type === 'warehouse') || distance(a) - distance(b) || a.locationId.localeCompare(b.locationId));
        for (const source of sources) {
          const requested = selectedSources?.find(row => idOf(row.variantId) === idOf(line.variantId)
            && idOf(row.fromLocationId) === idOf(source.locationId))?.quantity;
          const quantity = requested === undefined ? Math.min(needed, source.quantity)
            : Math.min(needed, Math.min(source.quantity, requested));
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
      }
      request.requestStatus = order.fulfillment.requestStatus = 'dispatched';
      request.dispatchedAt = order.fulfillment.dispatchedAt = new Date();
      request.dispatchedBy = order.fulfillment.dispatchedBy = user._id;
      if (allocations.size) {
        order.rentalStatus = 'awaiting_stock';
        order.consolidation.required = true;
      }
      await order.save({ session });
      await notify(order, [destination.shopId?.managerId || request.createdBy], 'Kho đã xử lý đợt gom cho đơn thuê.', session, notifications);
      return { ...order.toObject(), consolidationRequest: request };
    }
    if (requestId) fail(409, 'ERR_REQUEST_ID', 'Đơn này dùng yêu cầu gom một đợt.');
    if (order.fulfillment?.requestStatus === 'dispatched') return order;
    if (order.rentalStatus !== 'awaiting_stock' || order.fulfillment?.requestStatus !== 'requested') fail(409, 'ERR_REQUEST_STATE', 'Yêu cầu không còn chờ Kho duyệt.');
    const details = await RentalOrderDetail.find({ rentalOrderId: order._id }).session(session).lean();
    await InventoryBalance.updateMany({ variantId: { $in: details.map(row => row.variantId) } },
      { $inc: { scheduleVersion: 1 } }, { session });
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
        await InventoryReservation.updateMany({ orderId: transfer._id, orderType: 'transfer', status: 'active' },
          { $set: { quantity: 0 } }, { session });
        await InventoryReservation.deleteMany({ orderId: transfer._id, quantity: 0 }, { session });
        await InventoryReservation.create(group.items.map(item => ({
          orderId: transfer._id, orderType: 'transfer', status: 'active', locationId: group.fromLocationId,
          variantId: item.variantId, quantity: item.quantity,
        })), { session });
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
export async function refreshFulfillmentAvailability(orderId, now = new Date()) {
  return inTransaction(async (session, notifications) => {
    const order = await RentalOrder.findOne({ _id: orderId, rentalStatus: { $in: ['requested', 'confirmed', 'awaiting_stock'] },
      'requestConfirmation.paymentConfirmed': true }).session(session);
    if (!order) return null;
    const assessment = await assessFulfillmentStock(order, session, now);
    const deadlineLock = Boolean(order.fulfillment?.lockPhase);
    const lockDeadline = order.fulfillment?.lockDeadline || rentalLockDeadline(order.startDate);
    const warnShortage = Boolean(order.fulfillment?.approvedAt) && !assessment.branchEnough;
    const overdueCauses = warnShortage
      ? await overdueRentalCauses(order, assessment, session, now) : new Map();
    const fingerprint = JSON.stringify(assessment.lines.map(line => [line.variantId, line.branchAvailable, line.systemAvailable, line.missing,
      line.lockedQuantity, line.branchMissing, line.outstandingInbound, order.fulfillment?.autoLockShortfall,
      line.dependencies.map(row => [idOf(row.orderId), row.quantity]),
      warnShortage, warnShortage && now >= lockDeadline,
      overdueCauses.get(idOf(line.variantId)) || []]));
    if (fingerprint === order.fulfillment?.availabilityFingerprint) return null;
    const previous = order.fulfillment?.availabilityFingerprint;
    order.fulfillment.availabilityFingerprint = fingerprint;
    if (deadlineLock && now < order.fulfillment.lockDeadline) order.consolidation.required = !assessment.branchEnough;
    if (warnShortage) {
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
    await order.save({ session });
    if (previous && !deadlineLock && !warnShortage) {
      const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
      const message = (assessment.branchEnough ? 'Chi nhánh đủ hàng theo lịch thuê.' : assessment.systemEnough
        ? 'Toàn hệ thống đủ — Cần gom về chi nhánh.' : `Toàn hệ thống chưa đủ. ${assessment.lines.filter(line => line.missing).map(line => `${line.variantId}: thiếu ${line.missing}`).join('; ')}`)
        + (assessment.lines.some(line => line.dependencies.length) ? ' Có thay đổi phụ thuộc lịch trả, cần kiểm tra đơn liên quan.' : '');
      await notify(order, [location?.shopId?.managerId], message, session, notifications);
    }
    return assessment;
  });
}
