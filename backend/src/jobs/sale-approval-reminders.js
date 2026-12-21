import { SalesOrder } from '../models/sale&rental/SalesOrder.js';
import { InventoryLocation } from '../models/warehouse/location/InventoryLocation.js';
import { inTransaction } from '../services/walletService.js';
import { workingMinutesBetween } from '../services/sale&rental/rental-fulfillment-rules.js';
import { saveTransactionalNotifications, emitCommittedNotifications } from '../services/system/notificationService.js';

const pending = { orderStatus: 'requested', approvalDecision: 'pending', cancelledAt: null };
const milestones = [
  { minutes: 90, field: 'approvalRemindedAt', recipient: 'managerId', link: '/branch/sale-orders' },
  { minutes: 120, field: 'approvalEscalatedAt', recipient: 'ownerId', link: '/owner/sale-orders' },
];

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-003 */
/**
 * Kiểm tra thời gian chờ duyệt đơn mua để tạo và gửi thông báo nhắc nhở cho quản lý hoặc chủ shop
 */
export async function processSaleReminders(orderId, now = new Date()) {
  const saved = await inTransaction(async session => {
    const order = await SalesOrder.findOne({ _id: orderId, ...pending }).session(session).lean();
    if (!order) return [];
    const elapsed = workingMinutesBetween(order.createdAt, now);
    const due = milestones.filter(m => elapsed >= m.minutes && !order[m.field]);
    if (!due.length) return [];
    const location = await InventoryLocation.findById(order.locationId)
      .populate('shopId', 'managerId ownerId').session(session).lean();
    const notices = [];
    for (const m of due) {
      const userId = location?.shopId?.[m.recipient];
      if (!userId) continue;
      const claim = await SalesOrder.updateOne({ _id: orderId, ...pending, [m.field]: null },
        { $set: { [m.field]: now } }, { session });
      if (claim.matchedCount) notices.push({ userId, title: 'Đơn mua đang chờ duyệt',
        message: `Đơn ${order.orderCode} đã chờ ít nhất ${m.minutes} phút làm việc.`,
        link: m.link, type: 'order_approval_reminder', referenceType: 'SalesOrder', referenceId: orderId,
        metadata: { minutes: m.minutes } });
    }
    const rows = await saveTransactionalNotifications(notices, session);
    if (rows.length !== notices.length) throw new Error('Không thể lưu đủ thông báo nhắc duyệt.');
    return rows;
  });
  emitCommittedNotifications(saved);
  return saved.length;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-005 */
/**
 * Quét các đơn mua chờ duyệt quá 90 phút chưa nhắc hạn để kích hoạt gửi thông báo
 */
export async function runSaleReminders(now = new Date()) {
  const orders = SalesOrder.find({ ...pending, createdAt: { $lte: new Date(+now - 90 * 60000) },
    $or: milestones.map(m => ({ [m.field]: null })) }).select('_id createdAt').lean().cursor({ batchSize: 50 });
  for await (const order of orders) {
    try { await processSaleReminders(order._id, now); }
    catch (error) { console.error('[SaleReminders]', String(order._id), error.message); }
  }
}
