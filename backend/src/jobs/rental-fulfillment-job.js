import { RentalOrder } from '../models/sale&rental/RentalOrder.js';
import { lockDueCommitments, processFulfillmentSla, refreshFulfillmentAvailability } from '../services/sale&rental/rental-fulfillment-service.js';

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-015 */
/**
 * Quét các đơn thuê đã thanh toán để xử lý SLA, khóa giữ hàng đến hạn và cập nhật khả dụng
 */
export async function runRentalFulfillmentJob(now = new Date()) {
  const cursor = RentalOrder.find({ 'requestConfirmation.paymentConfirmed': true,
    rentalStatus: { $in: ['requested', 'confirmed', 'awaiting_stock'] } }).select('_id rentalStatus fulfillment.lockPhase fulfillment.lockDeadline')
    .sort({ 'fulfillment.lockDeadline': 1, createdAt: 1, _id: 1 }).lean().cursor({ batchSize: 50 });
  for await (const order of cursor) {
    try {
      if (order.rentalStatus === 'requested') await processFulfillmentSla(order._id, now);
      if (order.fulfillment?.lockPhase === 'deferred' && order.fulfillment.lockDeadline <= now) await lockDueCommitments(order._id, now);
      await refreshFulfillmentAvailability(order._id, now);
    } catch (error) {
      console.error('[RentalFulfillmentJob]', String(order._id), error.message);
    }
  }
}

let timer;
let running = false;
/**
 * Khởi chạy tác vụ nền điều phối đơn thuê theo chu kỳ 60 giây
 */
export function startRentalFulfillmentJob() {
  if (timer) return;
  /**
   * Thực thi một chu kỳ xử lý đơn thuê và chống chạy chồng chéo
   */
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runRentalFulfillmentJob(); }
    catch (error) { console.error('[RentalFulfillmentJob]', error.message); }
    finally { running = false; }
  };
  timer = setInterval(tick, 60000);
  timer.unref();
  void tick();
}

/**
 * Dừng tác vụ nền xử lý điều phối đơn thuê
 */
export function stopRentalFulfillmentJob() {
  clearInterval(timer);
  timer = null;
}
