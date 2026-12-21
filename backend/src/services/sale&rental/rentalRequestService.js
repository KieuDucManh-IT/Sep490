import mongoose from 'mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import '../../models/masterdata/Product.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Wallet } from '../../models/finance/Wallet.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { MONEY_SELECT, readBalances, changeFunds } from '../walletService.js';
import { REQUEST_STATUS } from '../../utils/rentalStatus.js';
import { createRentalRequestSchema, createRentalRequestStructureSchema, checkRentalRequestSchema } from '../../validations/sale&rental/rentalRequestValidation.js';
import { parseCalendarDate } from '../../validations/sale&rental/rentalOrderValidation.js';
import { calculateRentalRequestTotals, validateRentalRequestPriceConfirmation } from './rentalRequestPricing.js';
import { assessRentalRequest } from './rental-fulfillment-assessment.js';
import { Shop } from '../../models/shop/Shop.js';
import { saveTransactionalNotifications, emitCommittedNotifications } from '../system/notificationService.js';

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const normalizeId = value => String(value).toLowerCase();
const noWriteCodes = new Set(['ERR_ITEM_NOT_FOUND', 'ERR_ITEM_INACTIVE', 'ERR_ITEM_TYPE_MISMATCH',
  'ERR_INVALID_PRICE', 'ERR_INVALID_QUANTITY', 'ERR_INVALID_DATES', 'ERR_BRANCH_UNAVAILABLE',
  'ERR_PRICE_CHANGED', 'ERR_DELIVERY_RISK_NOT_ACCEPTED', 'ERR_ASSESSMENT_UNAVAILABLE',
  'ERR_WALLET_UNAVAILABLE', 'ERR_INSUFFICIENT_WALLET_BALANCE']);

function requestFingerprint(payload) {
  const canonical = {
    expectedTotalAmount: payload.expectedTotalAmount,
    paymentConfirmed: payload.paymentConfirmed,
    deliveryRiskAccepted: payload.deliveryRiskAccepted,
    locationId: normalizeId(payload.locationId),
    startDate: payload.startDate,
    dueDate: payload.dueDate,
    items: payload.items.map(({ variantId, quantity, note }) => ({
      variantId: normalizeId(variantId), quantity, ...(note === undefined ? {} : { note }),
    })),
    shippingAddress: payload.shippingAddress,
    ...(payload.note === undefined ? {} : { note: payload.note }),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function isRequestKeyDuplicate(error) {
  if (error?.code !== 11000) return false;
  const keyPattern = error.keyPattern || error.errorResponse?.keyPattern;
  if (keyPattern) return keyPattern.customerId === 1 && keyPattern.requestKey === 1;
  return String(error.message || '').includes('customerId_1_requestKey_1');
}

function assertSameFingerprint(existing, fingerprint) {
  if (existing.requestFingerprint !== fingerprint) {
    throw failure(409, 'ERR_IDEMPOTENCY_CONFLICT', 'Định danh đã được dùng cho nội dung yêu cầu khác.');
  }
  return existing;
}

function mapRequestItem(detail) {
  const variant = detail.variantId && typeof detail.variantId === 'object' ? detail.variantId : null;
  const product = variant?.productId && typeof variant.productId === 'object' ? variant.productId : null;
  return {
    variantId: variant?._id || detail.variantId,
    productId: product?._id || detail.productId || null,
    productName: product?.name || detail.productName || null,
    variantName: variant?.name || detail.variantName || null,
    size: variant?.size || detail.size || null,
    color: variant?.color || detail.color || null,
    quantity: detail.quantity,
    unitRentalFee: detail.unitRentalFee,
    lineTotal: detail.lineTotal,
    depositPerUnit: detail.depositPerUnit,
    startDate: detail.startDate,
    dueDate: detail.dueDate,
    note: detail.note,
  };
}

function toRentalRequestDto(order, details = []) {
  const location = order.locationId && typeof order.locationId === 'object' ? order.locationId : null;
  return {
    _id: order._id,
    requestCode: order.orderCode,
    requestStatus: order.rentalStatus === REQUEST_STATUS ? 'pending' : order.rentalStatus,
    rentalStatus: order.rentalStatus,
    location: location ? { _id: location._id, name: location.name, address: location.address } : null,
    locationId: location?._id || order.locationId,
    startDate: order.startDate,
    dueDate: order.dueDate,
    rentalFee: order.rentalFee,
    depositAmount: order.depositAmount,
    paymentStatus: order.paymentStatus,
    paidAmount: order.paidAmount,
    depositStatus: order.depositStatus,
    refundedDepositAmount: order.refundedDepositAmount || 0,
    cancelReason: order.cancelReason || null,
    cancelledAt: order.cancelledAt || null,
    fulfillment: {
      cancellationSource: order.fulfillment?.cancellationSource || null,
      cancelledBy: order.fulfillment?.cancelledBy || null,
    },
    shippingAddress: order.shippingAddress,
    note: order.note,
    items: details.map(mapRequestItem),
    createdAt: order.createdAt,
  };
}

async function loadRentalRequestDetails(orderIds) {
  if (!orderIds.length) return [];
  return RentalOrderDetail.find({ rentalOrderId: { $in: orderIds } })
    .populate({ path: 'variantId', populate: { path: 'productId' } })
    .sort({ createdAt: 1 }).lean();
}

async function toRentalRequestDtos(orders) {
  if (!orders.length) return [];
  const details = await loadRentalRequestDetails(orders.map(order => order._id));
  const detailsByOrder = new Map();
  for (const detail of details) {
    const key = String(detail.rentalOrderId);
    if (!detailsByOrder.has(key)) detailsByOrder.set(key, []);
    detailsByOrder.get(key).push(detail);
  }
  return orders.map(order => toRentalRequestDto(order, detailsByOrder.get(String(order._id)) || []));
}

async function readCommittedRequest(customerId, requestKey, session = null) {
  const query = RentalOrder.findOne({ customerId, requestKey });
  if (session) query.session(session);
  return query.populate('locationId').lean();
}

/**
 * Receive a paid customer demand without reserving inventory.
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-001
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-002
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-004
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-005
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-006
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-008
 */
export async function createRentalRequest({ customerId, ...input }, deps = {}) {
  if (!customerId || !mongoose.isValidObjectId(String(customerId))) {
    throw failure(401, 'ERR_UNAUTHORIZED', 'Vui lòng đăng nhập để gửi yêu cầu thuê.');
  }
  const structure = createRentalRequestStructureSchema.safeParse(input);
  if (!structure.success) {
    throw failure(400, 'ERR_VALIDATION_FAILED', 'Thông tin yêu cầu thuê không hợp lệ.');
  }
  const payload = structure.data;
  // Tra mã gửi trước khi kiểm ngày và giá hiện tại. Nếu lần trước đã thành công, trả đơn cũ thay vì thu lại.
  const fingerprint = requestFingerprint(payload);
  const existing = await readCommittedRequest(customerId, payload.requestKey);
  if (existing) {
    assertSameFingerprint(existing, fingerprint);
    const details = await loadRentalRequestDetails([existing._id]);
    return toRentalRequestDto(existing, details);
  }

  const validation = createRentalRequestSchema.safeParse(input);
  if (!validation.success) {
    throw failure(400, 'ERR_VALIDATION_FAILED', 'Thông tin yêu cầu thuê không hợp lệ.');
  }
  const validPayload = validation.data;
  let location, totals;
  try {
    location = await InventoryLocation.findById(validPayload.locationId).lean();
    if (!location || location.type !== 'store' || location.status !== 'active') {
      throw failure(422, 'ERR_BRANCH_UNAVAILABLE', 'Chi nhánh tiếp nhận không còn hoạt động.');
    }
    const variants = await ProductVariant.find({
      _id: { $in: validPayload.items.map(item => item.variantId) },
    }).populate('productId').lean();
    const records = new Map(variants.map(variant => [normalizeId(variant._id), { variant }]));
    totals = calculateRentalRequestTotals(validPayload.items.map(item => ({
      ...item, variantId: normalizeId(item.variantId),
      startDate: validPayload.startDate, dueDate: validPayload.dueDate,
    })), records);
    validateRentalRequestPriceConfirmation(validPayload.expectedTotalAmount, totals.expectedTotalAmount);

    // Kiểm lại khả năng đáp ứng trước khi thu tiền. Thiếu hàng khác với không lấy được kết quả đánh giá:
    // trường hợp đầu có thể cần khách chấp nhận giao trễ, trường hợp sau phải dừng.
    const assessment = await checkRentalRequest({ customerId, locationId: validPayload.locationId,
      groups: [{ startDate: validPayload.startDate, dueDate: validPayload.dueDate, items: validPayload.items }] }, deps);
    if (assessment.groups.some(group => group.deliveryRisk) && !validPayload.deliveryRiskAccepted) {
      throw failure(422, 'ERR_DELIVERY_RISK_NOT_ACCEPTED', 'Vui lòng xác nhận cảnh báo giao trễ trước khi thanh toán.');
    }
  } catch (error) {
    if (!noWriteCodes.has(error?.code)) throw error;
    const committed = await readCommittedRequest(customerId, validPayload.requestKey);
    if (committed) {
      assertSameFingerprint(committed, fingerprint);
      return toRentalRequestDto(committed, await loadRentalRequestDetails([committed._id]));
    }
    error.noWrite = true;
    throw error;
  }

  const orderCode = `REQ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
  const session = await mongoose.startSession();
  try {
    let result;
    let notifications = [];
    await session.withTransaction(async () => {
      notifications = [];
      // Khi giao dịch ví bị xung đột, trình điều khiển có thể chạy lại khối này.
      // Một lần gửi khác có thể đã ghi cùng mã trong lúc chờ, nên phải tra lại trong giao dịch.
      const committed = await readCommittedRequest(customerId, validPayload.requestKey, session);
      if (committed) {
        assertSameFingerprint(committed, fingerprint);
        result = toRentalRequestDto(committed, await loadRentalRequestDetails([committed._id]));
        return;
      }
      const currentLocation = await InventoryLocation.findById(validPayload.locationId).session(session).lean();
      if (!currentLocation || currentLocation.type !== 'store' || currentLocation.status !== 'active') {
        throw failure(422, 'ERR_BRANCH_UNAVAILABLE', 'Chi nhánh tiếp nhận không còn hoạt động.');
      }
      const currentVariants = await ProductVariant.find({ _id: { $in: validPayload.items.map(item => item.variantId) } })
        .session(session).populate('productId').lean();
      const currentTotals = calculateRentalRequestTotals(validPayload.items.map(item => ({ ...item,
        variantId: normalizeId(item.variantId), startDate: validPayload.startDate, dueDate: validPayload.dueDate,
      })), new Map(currentVariants.map(variant => [normalizeId(variant._id), { variant }])));
      validateRentalRequestPriceConfirmation(validPayload.expectedTotalAmount, currentTotals.expectedTotalAmount);
      const wallet = await Wallet.findOne({ userId: customerId }).select(`${MONEY_SELECT} +passwordHash`).session(session);
      if (!wallet || !wallet.passwordHash || wallet.status !== 'active') {
        throw failure(409, 'ERR_WALLET_UNAVAILABLE', 'Vui lòng thiết lập hoặc mở khóa ví trước khi thanh toán.');
      }
      const balances = (deps.readBalances || readBalances)(wallet);
      if (balances.availableBalance < currentTotals.expectedTotalAmount) {
        throw failure(409, 'ERR_INSUFFICIENT_WALLET_BALANCE', 'Ví không đủ tiền thuê và cọc. Vui lòng nạp thêm.');
      }
      const orderId = new mongoose.Types.ObjectId();
      let depositHoldTransactionId = null;
      // Phí thuê trừ khỏi số dư; cọc chuyển sang phần bị khóa. Cả hai phải được ghi cùng đơn hoặc cùng hoàn tác.
      for (const entry of [
        { type: 'rental_payment', amount: currentTotals.rentalFee, balance: -currentTotals.rentalFee, locked: 0 },
        { type: 'rental_deposit', amount: currentTotals.depositAmount, balance: 0, locked: currentTotals.depositAmount },
      ]) {
        if (entry.amount === 0) continue;
        const [transaction] = await WalletTransaction.create([{
          walletId: wallet._id, userId: customerId, code: `RNT-${randomBytes(12).toString('hex').toUpperCase()}`,
          transactionType: entry.type, direction: 'debit', amount: entry.amount, status: 'success',
          referenceType: 'RentalOrder', referenceId: orderId, businessKey: `${entry.type}:${orderId}`, completedAt: new Date(),
        }], { session });
        await (deps.changeFunds || changeFunds)(wallet, transaction, entry.balance, entry.locked, entry.type, session);
        await transaction.save({ session });
        if (entry.type === 'rental_deposit') depositHoldTransactionId = transaction._id;
      }
      // Đã thanh toán không có nghĩa là đã giữ trang phục. Đơn vẫn chờ quản lý chi nhánh duyệt.
      const [order] = await RentalOrder.create([{
        _id: orderId, orderCode, customerId, createdBy: customerId, locationId: validPayload.locationId,
        requestKey: validPayload.requestKey, requestFingerprint: fingerprint, rentalStatus: REQUEST_STATUS,
        paymentStatus: 'paid', paidAmount: currentTotals.expectedTotalAmount,
        depositStatus: currentTotals.depositAmount > 0 ? 'held' : 'pending', paymentMethod: 'wallet', depositHoldTransactionId,
        requestConfirmation: { paymentConfirmed: true, deliveryRiskAccepted: validPayload.deliveryRiskAccepted, confirmedAt: new Date() },
        startDate: parseCalendarDate(validPayload.startDate), dueDate: parseCalendarDate(validPayload.dueDate),
        rentalFee: currentTotals.rentalFee, depositAmount: currentTotals.depositAmount,
        shippingAddress: validPayload.shippingAddress, note: validPayload.note,
      }], { session });
      const insertedDetails = await RentalOrderDetail.insertMany(currentTotals.lines.map((line, index) => ({
        rentalOrderId: order._id, variantId: line.variantId, quantity: line.quantity,
        unitRentalFee: line.rentalPricePerDay, lineTotal: line.lineRentalFee,
        depositPerUnit: line.depositPerUnit, startDate: order.startDate, dueDate: order.dueDate,
        note: validPayload.items[index].note,
      })), { session });
      result = toRentalRequestDto({ ...order.toObject?.() || order, locationId: location }, insertedDetails);
      const shop = currentLocation.shopId
        ? await Shop.findById(currentLocation.shopId).select('managerId ownerId').session(session).lean()
        : null;
      const pendingNotifs = [];
      if (shop?.managerId) {
        pendingNotifs.push({
          userId: shop.managerId,
          title: `Yêu cầu thuê mới ${order.orderCode}`,
          message: 'Khách hàng vừa gửi yêu cầu thuê. Vui lòng xem và duyệt đơn.',
          type: 'rental_fulfillment',
          link: '/branch/rental-orders',
          referenceType: 'RentalOrder', referenceId: order._id,
          metadata: { orderId: String(order._id), orderCode: order.orderCode },
        });
      }
      if (shop?.ownerId && String(shop.ownerId) !== String(shop?.managerId || '')) {
        pendingNotifs.push({
          userId: shop.ownerId,
          title: `Yêu cầu thuê mới ${order.orderCode}`,
          message: 'Khách hàng vừa gửi yêu cầu thuê tại chi nhánh.',
          type: 'rental_fulfillment',
          link: '/owner/rental-orders',
          referenceType: 'RentalOrder', referenceId: order._id,
          metadata: { orderId: String(order._id), orderCode: order.orderCode },
        });
      }
      if (pendingNotifs.length) {
        notifications = await saveTransactionalNotifications(pendingNotifs, session);
      }
    }, { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    emitCommittedNotifications(notifications);
    return result;
  } catch (error) {
    const unknownCommit = error?.hasErrorLabel?.('UnknownTransactionCommitResult') || error?.errorLabels?.includes('UnknownTransactionCommitResult');
    const rejected = noWriteCodes.has(error?.code);
    if (!isRequestKeyDuplicate(error) && !unknownCommit && !rejected) throw error;
    const winner = await readCommittedRequest(customerId, validPayload.requestKey);
    if (!winner && rejected && !unknownCommit) { error.noWrite = true; throw error; }
    if (!winner) throw failure(503, 'ERR_REQUEST_RETRY', 'Chưa xác định được kết quả. Vui lòng gửi lại cùng mã và nội dung yêu cầu.');
    assertSameFingerprint(winner, fingerprint);
    const details = await loadRentalRequestDetails([winner._id]);
    return toRentalRequestDto(winner, details);
  } finally {
    await session.endSession();
  }
}

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-007 */
export async function listRentalRequests({ customerId, requestKey, page = 1, limit = 20 } = {}) {
  if (!customerId || !mongoose.isValidObjectId(String(customerId))) {
    throw failure(401, 'ERR_UNAUTHORIZED', 'Vui lòng đăng nhập để xem yêu cầu thuê.');
  }
  if (requestKey !== undefined) {
    if (typeof requestKey !== 'string' || !requestKey.trim()) throw failure(400, 'ERR_VALIDATION_FAILED', 'Mã yêu cầu không hợp lệ.');
    const order = await readCommittedRequest(customerId, requestKey.trim());
    if (!order) throw failure(404, 'ERR_NOT_FOUND', 'Không tìm thấy yêu cầu thuê.');
    return { items: await toRentalRequestDtos([order]), page: 1, limit: 1, total: 1 };
  }
  const safePage = Number.isSafeInteger(Number(page)) && Number(page) > 0 ? Number(page) : 1;
  const safeLimit = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 100) : 20;
  const filter = { customerId, rentalStatus: REQUEST_STATUS };
  const [orders, total] = await Promise.all([
    RentalOrder.find(filter).sort({ createdAt: -1, _id: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit)
      .populate('locationId').lean(),
    RentalOrder.countDocuments(filter),
  ]);
  return { items: await toRentalRequestDtos(orders), page: safePage, limit: safeLimit, total };
}

/** @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-007 */
export async function getRentalRequestById({ orderId, customerId } = {}) {
  if (!customerId || !mongoose.isValidObjectId(String(customerId))) {
    throw failure(401, 'ERR_UNAUTHORIZED', 'Vui lòng đăng nhập để xem yêu cầu thuê.');
  }
  if (!mongoose.isValidObjectId(String(orderId))) throw failure(404, 'ERR_NOT_FOUND', 'Không tìm thấy yêu cầu thuê.');
  const order = await RentalOrder.findOne({ _id: orderId, requestKey: { $type: 'string' } }).populate('locationId')
    .populate('fulfillment.cancelledBy', 'FullName Role').lean();
  if (!order) throw failure(404, 'ERR_NOT_FOUND', 'Không tìm thấy yêu cầu thuê.');
  if (String(order.customerId) !== String(customerId)) throw failure(403, 'ERR_FORBIDDEN', 'Bạn không có quyền xem yêu cầu thuê này.');
  const details = await loadRentalRequestDetails([order._id]);
  return toRentalRequestDto(order, details);
}

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-034
 * @ears .sdd/features/customer-rental-requests/SPEC.md#REQ-CRR-005
 */
export async function checkRentalRequest({ customerId, ...input }, deps = {}) {
  if (!customerId || !mongoose.isValidObjectId(String(customerId))) {
    throw failure(401, 'ERR_UNAUTHORIZED', 'Vui lòng đăng nhập để kiểm tra yêu cầu.');
  }
  const parsed = checkRentalRequestSchema.safeParse(input);
  if (!parsed.success) throw failure(400, 'ERR_VALIDATION_FAILED', 'Thông tin kiểm tra không hợp lệ.');
  const result = await (deps.assessRentalRequest || assessRentalRequest)(parsed.data);
  if (!result || !Array.isArray(result.groups) || result.groups.length !== parsed.data.groups.length ||
      result.groups.some(group => typeof group.branchEnough !== 'boolean' || typeof group.systemEnough !== 'boolean' || typeof group.deliveryRisk !== 'boolean')) {
    throw failure(503, 'ERR_ASSESSMENT_UNAVAILABLE', 'Chưa thể kiểm tra khả năng đáp ứng.');
  }
  // Khách chỉ cần biết khả năng đáp ứng và nguy cơ giao trễ. Không trả số tồn chi tiết dành cho BM.
  return { groups: result.groups.map(({ branchEnough, systemEnough, deliveryRisk }) => ({ branchEnough, systemEnough, deliveryRisk })),
    suggestions: (result.suggestions || []).map(({ locationId, name, distanceKm, estimatedMinutes }) => ({ locationId, name,
      distanceKm: parsed.data.customerPosition ? distanceKm ?? null : null,
      estimatedMinutes: parsed.data.customerPosition ? estimatedMinutes ?? null : null })), checkedAt: new Date().toISOString() };
}

