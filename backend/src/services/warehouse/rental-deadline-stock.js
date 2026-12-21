import { refreshOrderReadiness } from '../sale&rental/order-readiness.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { availableOf } from './balanceQueryService.js';
import { adjustOrderReservation } from './itemStateService.js';
import { aggregateLines, orderError, reserveStock } from './orderStockService.js';
import { isOrderSupplierParent, supplierPendingOf } from './transferForwardService.js';

const openStates = ['requested', 'approved', 'preparing', 'shipped', 'dispatched'];
const id = value => String(value);

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-012 */
export async function reserveLocalRentalLines(order, lines, session) {
  if (!lines.length) return;
  const period = { locationId: order.locationId, startDate: order.startDate, dueDate: order.dueDate, turnaroundDays: 0 };
  const physical = order.approvalDecision === 'accepted';
  await reserveStock({ ...(physical ? { locationId: order.locationId } : period), lines }, session);
  await InventoryReservation.insertMany(lines.map(line => ({
    ...line, ...period, ...(physical && { holdMode: 'physical' }), orderType: 'rental', orderId: order._id,
  })), { session });
}

export async function lockRentalSchedule(order, session) {
  const variantIds = await RentalOrderDetail.find({ rentalOrderId: order._id }).distinct('variantId').session(session);
  // Bản ghi tồn chung theo biến thể giúp phát hiện hai giao dịch cùng sửa lịch, kể cả khi chưa giữ hiện vật.
  await InventoryBalance.updateMany({ variantId: { $in: variantIds } }, { $inc: { scheduleVersion: 1 } }, { session });
}

/** Tính lượng còn dự kiến về đúng chi nhánh giao, không phải số đã nhận đạt. */
export const rentalInbound = (order, session) => orderInbound(order, session, 'RentalOrder');

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-020 */
export async function orderInbound(order, session, sourceOrderType) {
  const roots = await StockTransfer.find({ sourceOrderId: order._id, sourceOrderType,
    toLocationId: order.locationId }).select('_id status parentTransferId sourceOrderId dispatch').session(session).lean();
  const children = roots.length ? await StockTransfer.find({ parentTransferId: { $in: roots.map(row => row._id) },
    $or: [{ sourceOrderId: null }, { sourceOrderId: order._id, sourceOrderType }],
    toLocationId: order.locationId, status: { $nin: ['rejected', 'cancelled'] } })
    .select('_id status parentTransferId').session(session).lean() : [];
  // Phần nhà cung cấp đã tách thành phiếu con chỉ tính ở phiếu con; phiếu cha chỉ còn phần chưa phân bổ.
  const supplierParents = roots.filter(row => isOrderSupplierParent(row) && row.status === 'dispatched');
  const supplierIds = new Set(roots.filter(isOrderSupplierParent).map(row => id(row._id)));
  const parents = new Set(children.map(row => id(row.parentTransferId)));
  const stages = new Map([...roots, ...children].filter(row => openStates.includes(row.status)
    && !parents.has(id(row._id)) && !supplierIds.has(id(row._id)))
    .map(row => [id(row._id), row.status]));
  const details = stages.size ? await StockTransferDetail.find({ transferId: { $in: [...stages.keys()] } }).session(session).lean() : [];
  const byVariant = new Map();
  for (const line of details) {
    const status = stages.get(id(line.transferId));
    // Lấy lượng theo tiến độ phiếu rồi loại phần đã nhận và phần xác nhận thiếu để không chờ nhầm hàng.
    const sent = status === 'requested' ? line.quantityRequested : status === 'shipped' ? line.quantityShipped : line.quantityApproved;
    const remaining = Math.max(0, (sent || 0) - (line.quantityReceived || 0) - (line.quantityMissing || 0));
    byVariant.set(id(line.variantId), (byVariant.get(id(line.variantId)) || 0) + remaining);
  }
  let supplierOpen = false;
  for (const parent of supplierParents) {
    for (const [variantId, quantity] of await supplierPendingOf(parent, session)) {
      byVariant.set(variantId, (byVariant.get(variantId) || 0) + quantity);
      supplierOpen = true;
    }
  }
  return { byVariant, open: stages.size > 0 || supplierOpen };
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-033 */
export async function applyDueRentalLock(order, session, now = new Date(), receipt = null) {
  if (!order.fulfillment?.lockPhase || !['confirmed', 'awaiting_stock'].includes(order.rentalStatus)
      || now < order.fulfillment.lockDeadline) return;
  const details = await RentalOrderDetail.find({ rentalOrderId: order._id }).session(session).lean();
  const lines = aggregateLines(details);
  let short = false;
  for (const line of lines) {
    const pair = { locationId: order.locationId, variantId: line.variantId };
    const ledger = await InventoryReservation.find({ ...pair, orderId: order._id, orderType: 'rental',
      status: { $in: ['active', 'committed'] } }).sort({ _id: 1 }).session(session);
    const committed = ledger.filter(row => row.status === 'committed');
    if (!committed.length && ledger.every(row => row.holdMode === 'physical')
        && ledger.reduce((n, row) => n + row.quantity, 0) === line.quantity) continue;
    const physical = ledger.filter(row => row.status === 'active' && row.holdMode === 'physical');
    // Mỗi bộ phải thuộc đúng một trong hai phần: đã khóa thực tế hoặc còn cam kết. Lệch sổ thì dừng đối chiếu.
    const need = line.quantity - physical.reduce((sum, row) => sum + row.quantity, 0);
    if (need !== committed.reduce((sum, row) => sum + row.quantity, 0)) {
      throw orderError(409, 'Cam kết thuê không khớp số lượng của đơn.', 'ERR_BALANCE_MISMATCH');
    }
    const balance = await InventoryBalance.findOne({ ...pair, storageId: null }).session(session).lean();
    // Thiếu hàng vẫn khóa phần đang trống. Phần cam kết còn lại được xét tiếp khi có hàng hoặc khi tác vụ chạy lại.
    const take = Math.min(need, balance ? availableOf(balance) : 0);
    if (take < need) short = true;
    if (!take) continue;
    await InventoryBalance.updateOne({ _id: balance._id }, { $inc: { scheduleVersion: 1 } }, { session });
    if (!await adjustOrderReservation({ ...pair, quantity: take }, session)) throw orderError(409, 'Tồn kho vừa thay đổi.', 'ERR_OUT_OF_STOCK');
    let remaining = take;
    for (const row of committed) {
      if (!remaining) break;
      const used = Math.min(remaining, row.quantity);
      if (used === row.quantity) row.status = 'released';
      else row.quantity -= used;
      await row.save({ session });
      remaining -= used;
    }
    const receiptQuantity = receipt?.quantities.get(id(line.variantId)) || 0;
    // Chỉ gắn mã phiếu cho phần khóa từ đợt nhận này, tránh nhả nhầm hàng cũ nếu số nhận được điều chỉnh.
    const fromReceipt = Math.min(take, receiptQuantity);
    for (const [quantity, sourceTransferId] of [[fromReceipt, receipt?.id], [take - fromReceipt, null]]) {
      if (quantity) await InventoryReservation.create([{ ...pair, orderId: order._id, orderType: 'rental', quantity,
        status: 'active', holdMode: 'physical', startDate: order.startDate, dueDate: order.dueDate,
        turnaroundDays: 0, sourceTransferId }], { session });
    }
  }
  if (!lines.length) throw orderError(409, 'Đơn thiếu chi tiết thuê.', 'ERR_BALANCE_MISMATCH');
  const waiting = short || (order.approvalDecision !== 'accepted' && (await rentalInbound(order, session)).open);
  order.fulfillment.autoLockShortfall = short;
  order.fulfillment.lockPhase = waiting ? 'deferred' : 'locked';
  order.rentalStatus = waiting ? 'awaiting_stock' : 'confirmed';
  order.consolidation.required = waiting;
  if (order.approvalDecision === 'accepted') await refreshOrderReadiness(order, session, now);
  if (order.isModified()) await order.save({ session });
}
