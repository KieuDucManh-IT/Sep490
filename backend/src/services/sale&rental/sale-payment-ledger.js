import { WalletTransaction } from '../../models/finance/WalletTransaction.js';
import { Wallet } from '../../models/finance/Wallet.js';
import { MONEY_SELECT } from '../walletService.js';
import { orderError } from '../warehouse/orderStockService.js';

/**
 * Ném lỗi xung đột 409 khi sổ giao dịch thanh toán không khớp trạng thái đơn mua
 */
const conflict = () => { throw orderError(409, 'Sổ giao dịch không khớp đơn mua. Cần đối soát trước khi xử lý.', 'PAYMENT_STATE_CONFLICT'); };

/** Reconcile before any pre-delivery refund. Never create an empty wallet to repair a missing ledger.
 * @ears .sdd/features/sales-cancellation/SPEC.md#REQ-SC-004 */
export async function salePaymentBalance(order, session, loadWallet) {
  const paid = order.paidAmount;
  const refunded = order.refundedAmount ?? 0;
  if (![paid, refunded, order.totalAmount].every(n => Number.isSafeInteger(n) && n >= 0)) conflict();
  const entries = await WalletTransaction.find({ referenceType: 'SalesOrder', referenceId: order._id,
    status: 'success', transactionType: { $in: ['payment', 'refund'] } }).session(session).lean();
  if (order.paymentMethod === 'cod') {
    if (order.paymentStatus !== 'unpaid' || paid || refunded || entries.length) conflict();
    return { remaining: 0, wallet: null };
  }
  if (order.paymentMethod !== 'wallet' || !paid || refunded >= paid || paid - refunded !== order.totalAmount ||
      order.paymentStatus !== (refunded ? 'partially_refunded' : 'paid')) conflict();
  const wallet = loadWallet ? await loadWallet(order.customerId) :
    await Wallet.findOne({ userId: order.customerId }).select(MONEY_SELECT).session(session);
  if (!wallet) conflict();
  let paymentCount = 0, credits = 0;
  for (const tx of entries) {
    if (String(tx.userId) !== String(order.customerId) || String(tx.walletId) !== String(wallet._id) ||
        !Number.isSafeInteger(tx.amount) || tx.amount <= 0 || (tx.currency && tx.currency !== 'VND')) conflict();
    if (tx.transactionType === 'payment') {
      if (tx.direction !== 'debit' || tx.amount !== paid || (order.paymentRefId && String(order.paymentRefId) !== String(tx._id))) conflict();
      paymentCount++;
    } else {
      if (tx.direction !== 'credit') conflict();
      credits += tx.amount;
    }
  }
  if (paymentCount !== 1 || credits !== refunded) conflict();
  return { remaining: paid - credits, wallet };
}
