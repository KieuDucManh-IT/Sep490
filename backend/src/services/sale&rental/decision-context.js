import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { SystemLog } from '../../models/system/SystemLog.js';
import { rentalLockDeadline } from './rental-fulfillment-rules.js';
import { availableOf, getBalances } from '../warehouse/balanceQueryService.js';

/**
 * Trích xuất chuỗi định danh từ đối tượng hoặc giá trị ID đầu vào
 */
const id = value => String(value?._id ?? value);
/**
 * Tạo khóa ghép giữa mã đơn hàng và mã biến thể sản phẩm
 */
const pair = (order, variant) => `${id(order)}:${id(variant)}`;
/**
 * Cộng dồn số lượng theo khóa vào bảng ánh xạ
 */
const add = (map, key, quantity) => map.set(key, (map.get(key) || 0) + quantity);
/**
 * Kiểm tra đơn hàng có đang ở trạng thái chờ duyệt hay không
 */
const pending = order => (order.rentalStatus || order.orderStatus) === 'requested';

// Match variants before loading any orders. A duplicate detail is demand, not a second competitor.
async function competingLines(order, variants, rental, session) {
  const Model = rental ? RentalOrder : SalesOrder;
  const Detail = rental ? RentalOrderDetail : SalesOrderDetail;
  const parent = rental ? '$rentalOrderId' : '$salesOrderId';
  const filter = rental ? { 'order.rentalStatus': { $in: ['requested', 'confirmed', 'awaiting_stock'] } }
    : { 'order.orderStatus': { $in: ['requested', 'confirmed', 'awaiting_stock', 'processing'] } };
  if (rental && order.rentalStatus) {
    filter['order.startDate'] = { $lte: order.dueDate };
    filter['order.dueDate'] = { $gte: order.startDate };
  }
  const local = { $eq: ['$order.locationId', order.locationId] };
  const query = Detail.aggregate([
    { $match: { variantId: { $in: variants }, [parent.slice(1)]: { $ne: order._id } } },
    { $group: { _id: { parent, variant: '$variantId' }, quantity: { $sum: '$quantity' } } },
    { $lookup: { from: Model.collection.name, localField: '_id.parent', foreignField: '_id', as: 'order' } },
    { $unwind: '$order' }, { $match: { ...filter, 'order.cancelledAt': null } },
    { $project: { quantity: 1, locationId: '$order.locationId', status: rental ? '$order.rentalStatus' : '$order.orderStatus',
      local: { $cond: [local, { orderCode: '$order.orderCode', paymentStatus: '$order.paymentStatus',
        startDate: '$order.startDate', dueDate: '$order.dueDate', value: rental
          ? { $add: ['$order.rentalFee', '$order.depositAmount'] } : '$order.totalAmount' }, null] } } },
    { $sort: { '_id.parent': 1, '_id.variant': 1 } },
  ]);
  if (session) query.session(session);
  return query;
}

/**
 * Tính lượng hàng đang vận chuyển về chi nhánh cho các đơn cạnh tranh
 */
async function inboundFor(candidates, variants, session) {
  const inbound = new Map();
  if (!candidates.length) return inbound;
  const transfers = await StockTransfer.find({ sourceOrderId: { $in: candidates.map(row => row._id.parent) }, status: 'shipped' })
    .select('sourceOrderId sourceOrderType toLocationId').session(session).lean();
  const byTransfer = new Map(transfers.map(row => [id(row), row]));
  if (!transfers.length) return inbound;
  const details = await StockTransferDetail.find({ transferId: { $in: transfers.map(row => row._id) }, variantId: { $in: variants } })
    .select('transferId variantId quantityShipped quantityReceived quantityMissing').session(session).lean();
  for (const row of details) {
    const transfer = byTransfer.get(id(row.transferId));
    add(inbound, `${transfer.sourceOrderType}:${id(transfer.toLocationId)}:${pair(transfer.sourceOrderId, row.variantId)}`,
      Math.max(0, row.quantityShipped - row.quantityReceived - (row.quantityMissing || 0)));
  }
  return inbound;
}

// These are alternative sources, not transfers or holds. Never expose another shop's identity.
function externalCapacity(sources, destination) {
  const totals = { stores: 0, warehouse: 0 };
  for (const source of sources) {
    if (id(source.locationId) === id(destination)) continue;
    if (source.type === 'warehouse') totals.warehouse += source.quantity;
    if (source.type === 'store') totals.stores += source.quantity;
  }
  return totals;
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-040
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-041
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-042 */
/**
 * Tổng hợp ngữ cảnh tồn kho, đơn cạnh tranh và cảnh báo phục vụ duyệt đơn
 */
export async function buildDecisionContext({ order, assessment, session = null }) {
  const variants = assessment.lines.map(line => new mongoose.Types.ObjectId(id(line.variantId)));
  const sales = await competingLines(order, variants, false, session);
  const rentals = await competingLines(order, variants, true, session);
  const candidates = [...sales, ...rentals];
  const inbound = await inboundFor(candidates, variants, session);
  const ledger = await InventoryReservation.find({ variantId: { $in: variants }, orderType: { $in: ['sale', 'rental'] },
    orderId: { $in: candidates.map(row => row._id.parent) }, status: { $in: ['active', 'committed'] } })
    .select('orderType orderId variantId locationId quantity status holdMode').session(session).lean();
  const held = new Map(), committed = new Map();
  for (const row of ledger) {
    const key = `${row.orderType}:${id(row.locationId)}:${pair(row.orderId, row.variantId)}`;
    if (row.status === 'committed') add(committed, key, row.quantity);
    else if (row.orderType === 'sale' || row.holdMode === 'physical') add(held, key, row.quantity);
  }
  const byStatus = InventoryItem.aggregate([
    { $match: { variantId: { $in: variants }, locationId: order.locationId, status: { $nin: ['sold', 'disposed'] } } },
    { $group: { _id: { variant: '$variantId', status: '$status' }, count: { $sum: 1 } } },
  ]);
  if (session) byStatus.session(session);
  const itemStates = new Map();
  for (const row of await byStatus) {
    const key = id(row._id.variant);
    if (!itemStates.has(key)) itemStates.set(key, {});
    itemStates.get(key)[row._id.status] = row.count;
  }
  if (sales.length) {
    const assigned = InventoryItem.aggregate([
      { $match: { variantId: { $in: variants }, 'heldBy.type': 'sale', status: 'reserved',
        'heldBy.id': { $in: sales.map(row => row._id.parent) } } },
      { $group: { _id: { order: '$heldBy.id', location: '$locationId', variant: '$variantId' }, count: { $sum: 1 } } },
    ]);
    if (session) assigned.session(session);
    for (const { _id: key, count } of await assigned) add(held, `sale:${id(key.location)}:${pair(key.order, key.variant)}`, count);
  }
  const deferred = Boolean(order.rentalStatus && (pending(order) ? new Date() < rentalLockDeadline(order.startDate)
    : order.fulfillment?.lockPhase === 'deferred'));
  // Individual barcodes can still be available when quantities are already reserved.
  const balances = await getBalances({ locationIds: [order.locationId], variantIds: variants, storageIds: [null] }, session);
  const byStock = new Map(balances.map(row => [id(row.variantId), {
    onHand: row.quantityOnHand, reserved: row.quantityReserved, unavailable: row.quantityUnavailable, free: availableOf(row),
  }]));
  const local = new Map(), remote = new Map();
  const lines = assessment.lines.map(line => {
    const variantId = id(line.variantId);
    const alreadyHeld = line.lockedQuantity ?? line.heldAtBranch ?? 0;
    const before = line.remainingStock?.branch ?? line.branchAvailable;
    const take = pending(order) && !deferred ? Math.min(before, line.quantity) : 0;
    const missing = Math.max(0, line.quantity - alreadyHeld - take);
    const inboundQuantity = line.outstandingInbound || 0;
    const collect = pending(order) && !deferred ? missing : line.collectQuantity ?? line.branchMissing;
    return { variantId, requiredQuantity: line.quantity, branchAvailable: before, systemAvailable: line.systemAvailable,
      balance: byStock.get(variantId) ?? null,
      ...(pending(order) && {
        externalAvailable: externalCapacity(line.sources, order.locationId),
        ...(order.rentalStatus ? { periodAvailable: line.periodAvailable } : { protectedRental: line.protectedRental }),
      }),
      heldAtDestination: alreadyHeld, outstandingInbound: inboundQuantity, projectedHoldAtDestination: alreadyHeld + take,
      projectedCommitment: pending(order) && deferred ? line.quantity : line.committedQuantity || 0,
      projectedRemainingAtDestination: Math.max(0, before - take), projectedShortageAfterAccept: missing,
      collectQuantity: collect, missingSystemWide: line.missing, itemStates: itemStates.has(variantId) ? Object.fromEntries(Object.entries(itemStates.get(variantId)).sort(([a],[b]) => a.localeCompare(b))) : null };
  }).sort((a, b) => a.variantId.localeCompare(b.variantId));
  const byVariant = new Map(lines.map(line => [line.variantId, line]));
  for (const [type, rows] of [['sale', sales], ['rental', rentals]]) {
    for (const row of rows) {
      const orderId = id(row._id.parent), variantId = id(row._id.variant);
      const key = `${id(row.locationId)}:${pair(orderId, variantId)}`;
      const heldQuantity = held.get(`${type}:${key}`) || 0;
      const commitment = committed.get(`${type}:${key}`) || 0;
      const inTransit = inbound.get(`${type === 'sale' ? 'SalesOrder' : 'RentalOrder'}:${key}`) || 0;
      const waiting = row.status === 'requested';
      const missing = Math.max(0, row.quantity - heldQuantity);
      const uncovered = Math.max(0, missing - inTransit);
      if (row.local) {
        if (!local.has(orderId)) local.set(orderId, { orderId, ...row.local, orderType: type, status: row.status,
          approvalDecision: waiting ? 'pending' : 'accepted', lines: [] });
        const projection = byVariant.get(variantId);
        local.get(orderId).lines.push({ variantId, quantity: row.quantity, heldQuantity, commitment, inTransit, missing,
          uncovered, before: Math.min(uncovered, projection.branchAvailable), after: Math.min(uncovered, projection.projectedRemainingAtDestination) });
      } else {
        if (!remote.has(variantId)) remote.set(variantId, { variantId, requestedQuantity: 0, pendingQuantity: 0,
          pendingOrderCount: 0, heldQuantity: 0, commitment: 0, inTransit: 0, uncovered: 0 });
        const sum = remote.get(variantId);
        sum.requestedQuantity += row.quantity;
        if (waiting) { sum.pendingOrderCount++; sum.pendingQuantity += row.quantity; }
        sum.heldQuantity += heldQuantity;
        sum.commitment += commitment;
        sum.inTransit += inTransit;
        sum.uncovered += uncovered;
      }
    }
  }
  const warnings = [];
  if (lines.some(line => line.missingSystemWide > 0)) warnings.push('shortage');
  if (lines.some(line => line.collectQuantity > 0)) warnings.push('collection');
  if (local.size || remote.size) warnings.push('competition');
  if (assessment.lines.some(line => line.dependencies?.length)) warnings.push('dependency');
  if (deferred) warnings.push('deferred');
  if (order.fulfillment?.autoLockShortfall) warnings.push('lockShortfall');
  return { deferred, pending: pending(order), projectedAccept: { lines, needsConsolidation: lines.some(line => line.collectQuantity > 0) },
    sameBranchOrders: [...local.values()], otherBranchAggregate: [...remote.values()].sort((a,b) => a.variantId.localeCompare(b.variantId)), warnings };
}

/** The view timestamp does not invalidate another tab. Only decision inputs are versioned.
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-039 */
export async function decisionSnapshot(order, assessment, stockFingerprint, session = null) {
  const context = await buildDecisionContext({ order, assessment, session });
  const fingerprint = createHash('sha256').update(JSON.stringify([id(order), id(order.locationId), order.startDate,
    order.dueDate, order.waitConsent, order.paymentStatus, order.totalAmount, order.rentalFee, order.depositAmount,
    stockFingerprint, context])).digest('hex');
  return { context, fingerprint };
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-043 */
/**
 * Ghi nhận nhật ký xem đánh giá tồn kho và trả về lịch sử xem gần đây
 */
export async function recordDecisionView({ order, user, assessmentFingerprint, context }) {
  const filter = { action: 'fulfillment.assessment.viewed', entityType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder', entityId: order._id };
  const entry = await SystemLog.create({ ...filter, userId: user._id,
    newValues: { assessmentFingerprint, warnings: context.warnings, locationId: id(order.locationId) } });
  const history = await SystemLog.find({ ...filter, 'newValues.locationId': id(order.locationId) })
    .sort({ createdAt: -1, _id: -1 }).limit(20).populate('userId', 'FullName -_id').lean();
  return history.map(row => ({ viewedAt: row.createdAt, viewerName: row.userId?.FullName || 'Quản lý chi nhánh',
    currentView: id(row) === id(entry), assessmentFingerprint: row.newValues.assessmentFingerprint,
    warnings: row.newValues.warnings || [] }));
}
