// Phần thiếu của yêu cầu bổ sung hàng: phiếu nhập cho phần thiếu và phiếu chuyển tiếp cho chi nhánh
// Nhập về đủ thì tạo phiếu chuyển tiếp ở bước approved và giữ hàng cho chi nhánh bằng InventoryReservation
// File này chỉ dùng model và các hàm thuần để không bị import vòng với service điều chuyển và nhập kho
import mongoose from 'mongoose';
import { InboundReceipt } from '../../models/warehouse/inbound/InboundReceipt.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { createNotification } from '../system/notificationService.js';
import { receivedParts } from './inboundPutawayRules.js';
import { makeCode } from './shared/codes.js';

const TRANSFER_HOLD = { orderType: 'transfer', status: 'active' };
const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

// Số đang giữ cho các phiếu chuyển tiếp theo từng biến thể, bỏ qua phần giữ của chính phiếu đang xét
export const heldForTransfersByVariant = async ({ locationId, variantIds, exceptTransferId = null }, session) => {
  const match = {
    ...TRANSFER_HOLD,
    locationId: toObjectId(locationId),
    variantId: { $in: variantIds.map(toObjectId) },
  };
  if (exceptTransferId) match.orderId = { $ne: toObjectId(exceptTransferId) };
  const query = InventoryReservation.aggregate([
    { $match: match },
    { $group: { _id: '$variantId', quantity: { $sum: '$quantity' } } },
  ]);
  if (session) query.session(session);
  const rows = await query;
  return new Map(rows.map((row) => [String(row._id), row.quantity]));
};

// Phần thiếu của từng biến thể, là số yêu cầu trừ số đã duyệt
export const shortageByVariant = (details) => {
  const shortage = new Map();
  for (const detail of details) {
    const missing = (detail.quantityRequested || 0) - (detail.quantityApproved || 0);
    if (missing <= 0) continue;
    const key = String(detail.variantId);
    shortage.set(key, (shortage.get(key) || 0) + missing);
  }
  return shortage;
};

// Số món đạt của phiếu nhập theo từng biến thể, món hỏng ở lại kho tổng chờ xử lý
const goodByVariant = (receiptDetails) => {
  const good = new Map();
  for (const detail of receiptDetails) {
    const key = String(detail.variantId);
    good.set(key, (good.get(key) || 0) + receivedParts(detail).good);
  }
  return good;
};

// Nhập xong phiếu nhập cho phần thiếu thì tạo phiếu chuyển tiếp về đúng chi nhánh và giữ hàng cho phiếu đó
// Mỗi biến thể chuyển tối đa bằng phần thiếu, chạy chung transaction với bước xếp kệ
export const forwardReceiptToBranch = async ({ receipt, receiptDetails, session }) => {
  const parent = await StockTransfer.findById(receipt.forTransferId).session(session);
  if (!parent) return null;
  const parentDetails = await StockTransferDetail.find({ transferId: parent._id }).session(session);
  const shortage = shortageByVariant(parentDetails);
  const good = goodByVariant(receiptDetails);
  const lines = [...shortage]
    .map(([variantId, missing]) => ({ variantId, quantity: Math.min(missing, good.get(variantId) || 0) }))
    .filter((line) => line.quantity > 0);
  if (!lines.length) return null;
  const now = new Date();
  const [forward] = await StockTransfer.create([{
    transferCode: makeCode('DC'),
    direction: 'central_to_branch',
    fromLocationId: parent.fromLocationId,
    toLocationId: parent.toLocationId,
    createdBy: receipt.createdBy,
    assignedStaffId: receipt.assignedStaffId,
    approvedBy: receipt.createdBy,
    approvedAt: now,
    status: 'approved',
    parentTransferId: parent._id,
    note: `Chuyển tiếp từ ${parent.transferCode}, hàng về theo phiếu nhập ${receipt.receiptCode}.`,
  }], { session });
  await StockTransferDetail.insertMany(lines.map((line) => ({
    transferId: forward._id,
    variantId: line.variantId,
    quantityRequested: line.quantity,
    quantityApproved: line.quantity,
  })), { session });
  await InventoryReservation.insertMany(lines.map((line) => ({
    variantId: line.variantId,
    locationId: parent.fromLocationId,
    orderType: 'transfer',
    orderId: forward._id,
    quantity: line.quantity,
    reservedAt: now,
  })), { session });
  return forward;
};

// Nhả phần giữ của một phiếu chuyển tiếp: xuất kho thì consumed, hủy phiếu thì released
export const releaseTransferHold = (transferId, status, session) => InventoryReservation.updateMany(
  { ...TRANSFER_HOLD, orderId: transferId },
  { $set: { status } },
  { session },
);

// Báo quản lý chi nhánh khi phiếu nhập cho phần thiếu bị hủy, gửi lỗi thì chỉ ghi log
export const notifyShortageReceiptCancelled = async (receipt) => {
  if (!receipt?.forTransferId) return;
  try {
    const parent = await StockTransfer.findById(receipt.forTransferId)
      .populate({ path: 'toLocationId', select: 'shopId', populate: { path: 'shopId', select: 'managerId' } })
      .lean();
    const managerId = parent?.toLocationId?.shopId?.managerId;
    if (!managerId) return;
    await createNotification({
      userId: managerId,
      title: 'Phiếu nhập cho phần thiếu đã bị hủy',
      message: `Phiếu nhập ${receipt.receiptCode} cho yêu cầu ${parent.transferCode} đã bị hủy, `
        + 'phần thiếu sẽ không được chuyển tiếp.',
      type: 'system',
      link: '/branch/stock-requests',
      referenceType: 'StockTransfer',
      referenceId: parent._id,
    });
  } catch (error) {
    console.error('[transferForward] Lỗi gửi thông báo hủy phiếu nhập:', error.message);
  }
};

// Phiếu nhập và phiếu chuyển tiếp sinh ra từ một yêu cầu, để màn chi tiết liên kết qua lại
export const findLinkedDocuments = async (transferId) => {
  const shortageReceipts = await InboundReceipt.find({ forTransferId: transferId })
    .select('receiptCode status')
    .sort({ createdAt: 1 })
    .lean();
  const forwardTransfers = await StockTransfer.find({ parentTransferId: transferId })
    .select('transferCode status')
    .sort({ createdAt: 1 })
    .lean();
  return { shortageReceipts, forwardTransfers };
};
