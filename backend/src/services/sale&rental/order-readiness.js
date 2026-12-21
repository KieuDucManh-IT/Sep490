import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { orderError } from '../warehouse/orderStockService.js';

const id = value => String(value?._id ?? value ?? '');
export const readyPhase = 'ready_for_handover';

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-021 */
export function activeApproval(order) {
  return order?.approvalDecision === 'accepted' && !order.cancelledAt && (
    order.rentalStatus ? ['confirmed', 'awaiting_stock'].includes(order.rentalStatus)
      : ['confirmed', 'awaiting_stock', 'processing'].includes(order.orderStatus));
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-021 */
export function destinationCoverage(order, details, holds, balances, now = new Date(), assignedItems = []) {
  const rental = Boolean(order.rentalStatus);
  const required = new Map();
  for (const row of details) {
    const variant = id(row.variantId);
    // Sau khi khách đồng ý nhận một phần, quantity đã là số cần giao mới. Không trừ phần thiếu lần nữa.
    const quantity = row.quantity;
    if (!variant || !Number.isSafeInteger(quantity) || quantity < 0) return { ready: false, lines: [] };
    if (quantity) required.set(variant, (required.get(variant) || 0) + quantity);
  }
  const held = new Map();
  // Không cộng hàng ở nguồn, hàng đang chuyển hay cam kết thuê chưa khóa vào lượng đã giữ tại đích.
  for (const row of holds) {
    if (row.status !== 'active' || id(row.orderId) !== id(order) || id(row.locationId) !== id(order.locationId)
        || row.orderType !== (rental ? 'rental' : 'sale') || (rental && row.holdMode !== 'physical')) continue;
    const variant = id(row.variantId);
    if (!Number.isSafeInteger(row.quantity) || row.quantity < 1) return { ready: false, lines: [] };
    held.set(variant, (held.get(variant) || 0) + row.quantity);
  }
  // Khi gán món bán, phần giữ theo số tương ứng đã chuyển sang consumed.
  if (!rental) {
    const byId = new Map(assignedItems.map(item => [id(item), item]));
    for (const detail of details) {
      const variant = id(detail.variantId);
      for (const itemId of detail.reservedItemIds || []) {
        const item = byId.get(id(itemId));
        if (!item || item.status !== 'reserved' || item.storageId || id(item.locationId) !== id(order.locationId)
            || id(item.variantId) !== variant || item.heldBy?.type !== 'sale' || id(item.heldBy.id) !== id(order)) continue;
        // Mỗi hiện vật chỉ được tính một lần, kể cả khi mã bị lặp ở nhiều dòng đơn.
        byId.delete(id(itemId));
        held.set(variant, (held.get(variant) || 0) + 1);
      }
    }
  }
  const stock = new Map(balances.filter(row => !row.storageId && id(row.locationId) === id(order.locationId))
    .map(row => [id(row.variantId), row]));
  const lines = [...required].map(([variantId, quantity]) => {
    const row = stock.get(variantId);
    const heldAtBranch = held.get(variantId) || 0;
    // Sổ giữ của đơn phải được bảo đảm bằng tồn thực tế. Nếu tổng đang giữ vượt số dùng được, không cho chuẩn bị.
    const usable = row && row.quantityOnHand - (row.quantityUnavailable || 0) >= row.quantityReserved
      ? Math.min(heldAtBranch, row.quantityReserved) : 0;
    return { variantId, quantity, heldAtBranch, branchMissing: Math.max(0, quantity - usable) };
  });
  const deadline = order.fulfillment?.lockDeadline;
  const due = !rental || !order.fulfillment?.lockPhase || (order.fulfillment.lockPhase === 'locked' && deadline && now >= new Date(deadline));
  // Phải đủ đúng từng biến thể tại chi nhánh giao. Dư size S không bù được thiếu size M.
  const ready = Boolean(activeApproval(order) && due && lines.length && held.size === lines.length
    && lines.every(line => line.heldAtBranch === line.quantity && line.branchMissing === 0));
  return { ready, lines };
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-045 */
export async function readCoverage(order, session = null, now = new Date()) {
  const rental = Boolean(order.rentalStatus);
  const details = await (rental ? RentalOrderDetail.find({ rentalOrderId: order._id })
    : SalesOrderDetail.find({ salesOrderId: order._id })).select('variantId quantity reservedItemIds').session(session).lean();
  const locationId = id(order.locationId);
  const holds = await InventoryReservation.find({ locationId, orderId: order._id, status: 'active', orderType: rental ? 'rental' : 'sale' })
    .select('variantId quantity locationId orderId status orderType holdMode').session(session).lean();
  const balances = await InventoryBalance.find({ locationId, storageId: null, variantId: { $in: details.map(row => row.variantId) } })
    .select('locationId variantId quantityOnHand quantityUnavailable quantityReserved').session(session).lean();
  const ids = rental ? [] : details.flatMap(detail => detail.reservedItemIds || []);
  const assignedItems = ids.length ? await InventoryItem.find({ _id: { $in: ids } })
    .select('locationId variantId storageId status heldBy').session(session).lean() : [];
  return destinationCoverage(order, details, holds, balances, now, assignedItems);
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-021
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
export async function refreshOrderReadiness(order, session, now = new Date()) {
  if (!activeApproval(order)) return false;
  const { ready } = await readCoverage(order, session, now);
  order.fulfillmentPhase = ready ? readyPhase : 'awaiting_consolidation';
  if (order.fulfillment?.lockPhase === 'deferred' && now < order.fulfillment.lockDeadline) return false;
  order.consolidation.required = !ready;
  if (ready) order.consolidation.shortage = false;
  if (order.rentalStatus) order.rentalStatus = ready ? 'confirmed' : 'awaiting_stock';
  else if (order.orderStatus !== 'processing') {
    order.orderStatus = ready ? 'confirmed' : 'awaiting_stock';
    if (ready && !order.confirmedAt) order.confirmedAt = now;
  }
  return ready;
}

/** @ears .sdd/features/rental-orders/SPEC.md#REQ-RENT-007
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
export async function assertPreparationReady(order, session = null) {
  // Kiểm lại ngay trước khi chuẩn bị vì sau lần cập nhật trạng thái, chi nhánh có thể đã sửa số nhận đạt.
  const coverage = activeApproval(order) ? await readCoverage(order, session) : null;
  if (order?.fulfillmentPhase !== readyPhase || !coverage?.ready) {
    throw orderError(409, 'Chưa khóa đủ hàng tại chi nhánh. Hãy kiểm tra lại từng biến thể.',
      'ERR_FULFILLMENT_NOT_READY', { lines: coverage?.lines || [] });
  }
}
