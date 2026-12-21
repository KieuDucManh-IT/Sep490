import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { loadDateAvailabilityContext } from '../warehouse/rentalDateAvailabilityService.js';
import { getBalances, sumAvailable, availableOf } from '../warehouse/balanceQueryService.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { rentalInbound } from '../warehouse/rental-deadline-stock.js';
import { heldForTransfersByVariant } from '../warehouse/transferForwardService.js';
import { aggregateLines, orderError } from '../warehouse/orderStockService.js';
import { calculateDistanceKm } from '../shipping/storeGpsResolver.js';
import { effectiveBookingInterval, maxConcurrentQuantity, toCalendarDayIndex } from '../warehouse/rentalScheduleRules.js';
import { assessPeriod, calendarDaysFromToday } from './rental-fulfillment-rules.js';

const idOf = value => String(value?._id || value);

// Đơn thuê lấy Kho tổng trước, sau đó lấy từ gần đến xa kể cả khi phải chia nguồn.
export function rentalSourcePriority(destination) {
  const distance = source => calculateDistanceKm(destination?.latitude, destination?.longitude,
    source.latitude, source.longitude) ?? Infinity;
  return (a, b) => Number(b.type === 'warehouse') - Number(a.type === 'warehouse')
    || distance(a) - distance(b) || a.locationId.localeCompare(b.locationId);
}

export function assessRentalDispatch(order, session = null) {
  const { _id, locationId, fulfillment, startDate, dueDate } = order;
  return assessFulfillmentStock({ _id, locationId: locationId?._id || locationId, fulfillment, startDate, dueDate },
    session, new Date(), { dispatch: true });
}

export async function assessFulfillmentStock(order, session = null, now = new Date(), { dispatch = false } = {}) {
  const assessment = await assessPendingOrder(order, session, { dispatch });
  const autoLock = Boolean(order.fulfillment?.lockPhase);
  if (!autoLock && !dispatch && order.approvalDecision !== 'accepted') return assessment;
  const variantIds = assessment.lines.map(line => line.variantId);
  const ledger = await InventoryReservation.find({ orderId: order._id, orderType: 'rental', locationId: order.locationId,
    status: { $in: ['active', 'committed'] } }).session(session).lean();
  const afterDeadline = autoLock && now >= order.fulfillment.lockDeadline;
  const balances = afterDeadline ? await InventoryBalance.find({ variantId: { $in: variantIds },
    locationId: order.locationId, storageId: null }).session(session).lean() : [];
  const variants = dispatch ? [] : await ProductVariant.find({ _id: { $in: variantIds } }).select('sku').session(session).lean();
  const inbound = await rentalInbound(order, session);
  for (const line of assessment.lines) {
    const rows = ledger.filter(row => idOf(row.variantId) === line.variantId);
    if (!dispatch) line.sku = variants.find(row => idOf(row) === line.variantId)?.sku || line.variantId;
    line.lockedQuantity = rows.filter(row => row.status === 'active' && row.holdMode === 'physical').reduce((n, row) => n + row.quantity, 0);
    line.committedQuantity = rows.filter(row => row.status === 'committed').reduce((n, row) => n + row.quantity, 0);
    const balance = balances.find(row => idOf(row.variantId) === line.variantId);
    if (!autoLock) line.heldAtBranch = rows.filter(row => row.status === 'active').reduce((n, row) => n + row.quantity, 0);
    const atBranch = afterDeadline
      ? line.lockedQuantity + (balance ? availableOf(balance) : 0)
      : Math.max(line.branchAvailable, line.heldAtBranch || 0);
    // Ví dụ chi nhánh thiếu 5 bộ, đã có 3 bộ đang về thì chỉ gom thêm 2. Cả 3 bộ vẫn chưa được tính là đã nhận.
    line.outstandingInbound = inbound.byVariant.get(line.variantId) || 0;
    line.branchMissing = Math.max(0, line.quantity - (!dispatch && (!autoLock || afterDeadline) ? line.lockedQuantity : atBranch));
    line.collectQuantity = Math.max(0, line.branchMissing - line.outstandingInbound);
  }
  assessment.branchEnough = assessment.lines.every(line => !line.branchMissing);
  return assessment;
}

/** Chỉ mô phỏng khả năng đáp ứng. Đơn đang chờ BM duyệt chưa chiếm hàng.
 * @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010
 */
export async function assessRentalRequest({ locationId, groups, customerPosition, excludeOrderId, includeOwnTransferHolds = true,
  showRemainingStock = false, includeAlternatives = false, dispatch = false, requirePhysical = false }, session = null) {
  const locations = (await InventoryLocation.find({ status: 'active', type: { $in: ['store', 'warehouse'] } })
    .populate('shopId', 'name status isDeleted latitude longitude').session(session).lean())
    .filter(location => location.type === 'warehouse' || (location.shopId?.status === 'ACTIVE' && !location.shopId.isDeleted));
  const deliveryId = idOf(locationId);
  if (!locations.some(location => idOf(location) === deliveryId && location.type === 'store')) {
    throw orderError(422, 'Chi nhánh tiếp nhận không còn hoạt động.', 'ERR_BRANCH_UNAVAILABLE');
  }
  const variantIds = [...new Set(groups.flatMap(group => group.items.map(item => idOf(item.variantId))))];
  const locationIds = locations.map(location => location._id);
  const context = await loadDateAvailabilityContext({ locationIds, variantIds }, session);
  if (!context.ready) throw orderError(503, 'Chưa thể kiểm tra tồn kho.', 'ERR_ASSESSMENT_UNAVAILABLE');
  const allBookings = new Map(context.bookingsByPair);
  // Khi đánh giá lại, bỏ lịch của chính đơn này để không tính nhu cầu hai lần. Giữ bản gốc để đối chiếu lượng đã khóa.
  if (excludeOrderId) {
    for (const [key, bookings] of context.bookingsByPair) {
      context.bookingsByPair.set(key, bookings.filter(booking => idOf(booking.orderId) !== idOf(excludeOrderId)));
    }
  }
  const balances = await getBalances({ locationIds, variantIds }, session);
  const ownTransfers = excludeOrderId && !dispatch ? await StockTransfer.find({ sourceOrderType: 'RentalOrder', sourceOrderId: excludeOrderId })
    .select('_id status').session(session).lean() : [];
  const inTransitDetails = ownTransfers.length ? await StockTransferDetail.find({
    transferId: { $in: ownTransfers.filter(row => row.status === 'shipped').map(row => row._id) },
  }).session(session).lean() : [];
  const ownHolds = excludeOrderId && includeOwnTransferHolds ? await InventoryReservation.find({ orderType: 'transfer', status: 'active',
    orderId: dispatch ? excludeOrderId : { $in: [excludeOrderId, ...ownTransfers.map(row => row._id)] } }).session(session).lean() : [];
  const ownHoldByPair = new Map();
  for (const row of ownHolds) {
    const key = `${idOf(row.variantId)}:${idOf(row.locationId)}`;
    ownHoldByPair.set(key, (ownHoldByPair.get(key) || 0) + row.quantity);
  }
  const transferable = new Map();
  const today = toCalendarDayIndex(new Date());
  for (const location of locations) {
    const holds = location.type === 'warehouse'
      ? await heldForTransfersByVariant({ locationId: location._id, variantIds }, session) : new Map();
    for (const variantId of variantIds) {
      const quantity = sumAvailable(balances.filter(row => idOf(row.locationId) === idOf(location) && idOf(row.variantId) === variantId));
      const key = `${variantId}:${idOf(location)}`;
      const owned = ownHoldByPair.get(key) || 0;
      // Hàng chuyển đi ở lại đích. Nguồn phải đủ cho cả các kỳ sau, không cộng ngày đệm.
      const intervals = (context.bookingsByPair.get(key) || []).map(booking =>
        effectiveBookingInterval({ ...booking, turnaroundDays: 0 }));
      const peak = maxConcurrentQuantity(intervals, { startDay: today, endDay: Infinity });
      const free = quantity - (holds.get(variantId) || 0) + owned;
      const afterCommitments = (context.poolByPair.get(key) || 0) + owned - peak;
      // Chỉ cho chuyển phần vừa trống tại nguồn, vừa không làm thiếu hàng cho các kỳ thuê đã cam kết sau này.
      transferable.set(key, Math.max(0, Math.min(free, afterCommitments)));
    }
  }
  const assessAt = target => {
    // Mỗi nơi nhận là một phương án độc lập. Trong cùng phương án, các nhóm phải chia sẻ nguồn hàng còn lại.
    const extra = new Map();
    const remainingTransfers = new Map(transferable);
    return groups.map(group => {
      const lines = aggregateLines(group.items).map(item => {
        if (!Number.isSafeInteger(item.quantity)) throw orderError(422, 'Tổng số lượng biến thể không hợp lệ.', 'ERR_INVALID_QUANTITY');
        const variantId = idOf(item.variantId);
        const key = `${variantId}:${target}`;
        const local = assessPeriod({ pool: context.poolByPair.get(key) || 0,
          bookings: [...(context.bookingsByPair.get(key) || []), ...(extra.get(key) || [])],
          quantity: item.quantity, startDate: group.startDate, dueDate: group.dueDate });
        const periodAvailable = local.available;
        if (requirePhysical && target === deliveryId) {
          const own = (allBookings.get(key) || []).filter(row => row.status === 'active' && idOf(row.orderId) === idOf(excludeOrderId))
            .reduce((sum, row) => sum + row.quantity, 0);
          const balance = balances.find(row => !row.storageId && idOf(row.locationId) === target && idOf(row.variantId) === variantId);
          local.available = Math.min(local.available, own + (balance ? availableOf(balance) : 0));
        }
        const sources = locations.map(location => ({ locationId: idOf(location), type: location.type,
          quantity: idOf(location) === target ? local.available : remainingTransfers.get(`${variantId}:${idOf(location)}`) || 0,
          latitude: location.shopId?.latitude ?? null, longitude: location.shopId?.longitude ?? null,
        }));
        const inTransit = inTransitDetails.filter(row => idOf(row.variantId) === variantId)
          .reduce((sum, row) => sum + Math.max(0, row.quantityShipped - row.quantityReceived), 0);
        const systemAvailable = sources.reduce((sum, source) => sum + source.quantity, 0) + inTransit;
        const localQuantity = Math.min(item.quantity, local.available);
        extra.set(key, [...(extra.get(key) || []), { quantity: localQuantity, startDate: group.startDate, dueDate: group.dueDate, turnaroundDays: 0 }]);
        let missing = item.quantity - localQuantity;
        for (const source of sources.filter(source => source.locationId !== target)) {
          const used = Math.min(source.quantity, missing);
          remainingTransfers.set(`${variantId}:${source.locationId}`, source.quantity - used);
          missing -= used;
        }
        const physical = context.displayByPair.get(key);
        let remainingStock;
        if (showRemainingStock && target === deliveryId) {
          const bookings = allBookings.get(key) || [];
          const branch = assessPeriod({ pool: context.poolByPair.get(key) || 0, bookings,
            quantity: item.quantity, startDate: group.startDate, dueDate: group.dueDate }).available;
          const held = bookings.filter(row => row.status === 'active' && idOf(row.orderId) === idOf(excludeOrderId))
            .reduce((sum, row) => sum + row.quantity, 0);
          const otherAvailable = sources.filter(source => source.locationId !== target)
            .reduce((sum, source) => {
              const owned = ownHoldByPair.get(`${variantId}:${source.locationId}`) || 0;
              return sum + Math.max(0, source.quantity - owned);
            }, 0);
          remainingStock = { branch, system: branch + otherAvailable, held };
        }
        return { variantId, quantity: item.quantity, branchAvailable: local.available, systemAvailable, inTransit,
          ...(requirePhysical && target === deliveryId && { periodAvailable }),
          ...(remainingStock && { remainingStock }),
          readyAtBranch: Math.min(item.quantity, Math.max(0, (physical?.onHand || 0) - (physical?.unavailable || 0))),
          branchMissing: Math.max(0, item.quantity - local.available), missing: Math.max(0, item.quantity - systemAvailable),
          dependencies: local.dependencies, sources };
      });
      // Đủ toàn hệ thống vẫn có thể phải gom. Cảnh báo giao trễ dựa vào phần thiếu tại chi nhánh và ngày nhận.
      const branchEnough = lines.every(line => line.branchMissing === 0);
      const days = calendarDaysFromToday(group.startDate);
      return { startDate: group.startDate, dueDate: group.dueDate, lines, branchEnough,
        systemEnough: lines.every(line => line.missing === 0), deliveryRisk: !branchEnough && (days === 1 || days === 2) };
    });
  };
  const result = assessAt(deliveryId);
  const suggestions = [];
  if (!dispatch && (includeAlternatives || result.some(group => !group.branchEnough))) {
    for (const location of locations.filter(location => location.type === 'store' && idOf(location) !== deliveryId)) {
      // Chỉ gợi ý chi nhánh đáp ứng được tất cả kỳ đã chọn, không yêu cầu khách tách đơn theo chi nhánh.
      if (!assessAt(idOf(location)).every(group => group.branchEnough)) continue;
      const distanceKm = customerPosition ? calculateDistanceKm(customerPosition.latitude, customerPosition.longitude,
        location.shopId?.latitude, location.shopId?.longitude) : null;
      suggestions.push({ locationId: idOf(location), name: location.shopId?.name || location.name,
        distanceKm, estimatedMinutes: distanceKm == null ? null : Math.max(2, Math.round(distanceKm * 1.25 / 25 * 60)) });
    }
    suggestions.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name));
  }
  return { groups: result, suggestions };
}

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-010 */
export async function assessPendingOrder(order, session = null, { dispatch = false } = {}) {
  const details = await RentalOrderDetail.find({ rentalOrderId: order._id }).session(session).lean();
  const assessment = await assessRentalRequest({ locationId: order.locationId, excludeOrderId: order._id,
    requirePhysical: !order.fulfillment?.lockPhase && !order.fulfillment?.approvedAt,
    showRemainingStock: !dispatch && Boolean(order.fulfillment?.approvedAt) && order.fulfillment?.lockPhase !== 'deferred'
      && ['confirmed', 'awaiting_stock'].includes(order.rentalStatus),
    includeOwnTransferHolds: !order.fulfillment?.lockPhase, dispatch, groups: [{
    startDate: order.startDate, dueDate: order.dueDate,
    items: details.map(detail => ({ variantId: detail.variantId, quantity: detail.quantity })),
  }] }, session);
  if (dispatch) return assessment.groups[0];
  const waiting = await RentalOrder.find({ locationId: order.locationId, rentalStatus: 'requested', _id: { $ne: order._id },
    startDate: { $lte: order.dueDate }, dueDate: { $gte: order.startDate } })
    .select('_id orderCode createdAt startDate dueDate').sort({ createdAt: 1, _id: 1 }).session(session).lean();
  const competingDetails = await RentalOrderDetail.find({ rentalOrderId: { $in: waiting.map(row => row._id) },
    variantId: { $in: details.map(detail => detail.variantId) } }).session(session).lean();
  return { ...assessment.groups[0], waitingOrders: waiting.filter(row => competingDetails.some(detail => idOf(detail.rentalOrderId) === idOf(row))) };
}
