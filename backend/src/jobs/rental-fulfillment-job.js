import { RentalOrder } from '../models/sale&rental/RentalOrder.js';
import { processFulfillmentSla, refreshFulfillmentAvailability } from '../services/sale&rental/rental-fulfillment-service.js';

/** @ears docs/rental-fulfillment/SPEC.md#REQ-RF-015 */
export async function runRentalFulfillmentJob(now = new Date()) {
  const cursor = RentalOrder.find({ 'requestConfirmation.paymentConfirmed': true,
    rentalStatus: { $in: ['requested', 'confirmed', 'awaiting_stock'] } }).select('_id rentalStatus')
    .sort({ createdAt: 1, _id: 1 }).lean().cursor({ batchSize: 50 });
  for await (const order of cursor) {
    try {
      if (order.rentalStatus === 'requested') await processFulfillmentSla(order._id, now);
      await refreshFulfillmentAvailability(order._id);
    } catch (error) {
      console.error('[RentalFulfillmentJob]', String(order._id), error.message);
    }
  }
}

let timer;
let running = false;
export function startRentalFulfillmentJob() {
  if (timer) return;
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

export function stopRentalFulfillmentJob() {
  clearInterval(timer);
  timer = null;
}
