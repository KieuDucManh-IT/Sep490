// Bỏ một món reserved ra khỏi phiếu đang giữ nó, dùng khi áp dụng điều chỉnh (kiểm kê ghi mất / cần xử lý)
// Biết phiếu nào giữ nhờ heldBy của món; món giữ cho đơn bán / thuê thì không tự nhả mà báo lỗi
import { StockRelocation } from '../../models/warehouse/transfer/StockRelocation.js';
import { StockRelocationDetail } from '../../models/warehouse/transfer/StockRelocationDetail.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { reopenPickedHold } from './transferHoldService.js';
import { appError } from './shared/errors.js';

const OPEN_RELOCATION_STATUSES = ['assigned', 'in_progress'];
const PICKING_STATUSES = ['approved', 'preparing'];
const OPEN_RETURN_STATUSES = ['requested', 'approved'];

/**
 * So sánh hai ID hoặc document có _id xem có trùng nhau hay không
 */
const sameId = (a, b) => String(a?._id ?? a) === String(b?._id ?? b);
/**
 * Nối thêm dòng ghi chú mới vào ghi chú hiện tại và bỏ qua chuỗi rỗng
 */
const appendNote = (note, line) => [note, line].filter(Boolean).join('\n');
/**
 * Lọc bỏ giá trị rỗng và chuyển danh sách ID người dùng sang dạng chuỗi
 */
const usersOf = (...ids) => ids.filter(Boolean).map(String);

/**
 * Tạo lỗi xung đột 409 khi món hàng đang giữ không tìm thấy phiếu giữ
 */
const notFound = (item) => appError(
  `Món ${item.itemCode} đang giữ nhưng không tìm thấy phiếu kho đang giữ; báo quản lý kho đối soát tồn.`,
  409,
);

// Phiếu chuyển kệ: bỏ món khỏi dòng, phiếu hết món thì tự hủy
const releaseFromRelocation = async (item, slipCode, session) => {
  const filter = { itemIds: item._id };
  if (item.heldBy?.id) filter.relocationId = item.heldBy.id;
  const rows = await StockRelocationDetail.find(filter).session(session);
  const relocations = rows.length
    ? await StockRelocation.find({
      _id: { $in: rows.map((row) => row.relocationId) },
      status: { $in: OPEN_RELOCATION_STATUSES },
    }).session(session)
    : [];
  const relocation = relocations[0];
  const row = relocation && rows.find((line) => sameId(line.relocationId, relocation._id));
  if (!row) throw notFound(item);
  if (row.quantity <= 1) await StockRelocationDetail.deleteOne({ _id: row._id }, { session });
  else await StockRelocationDetail.updateOne(
    { _id: row._id },
    { $pull: { itemIds: item._id }, $inc: { quantity: -1 } },
    { session },
  );
  const remaining = await StockRelocationDetail.countDocuments({ relocationId: relocation._id }).session(session);
  if (!remaining) {
    relocation.status = 'cancelled';
    relocation.cancelledAt = new Date();
    relocation.note = appendNote(relocation.note, `Tự hủy: món cuối cùng bị bỏ ra khi áp dụng điều chỉnh ${slipCode}.`);
    await relocation.save({ session });
  }
  return {
    userIds: usersOf(relocation.assignedStaffId, relocation.createdBy),
    slipId: relocation._id,
    slipCode: relocation.relocationCode,
    referenceType: 'StockRelocation',
    title: 'Món bị bỏ khỏi phiếu di chuyển kệ',
    itemCode: item.itemCode,
    cancelled: !remaining,
  };
};

// Phiếu điều chuyển đang soạn: bỏ món khỏi phần đã soạn, phiếu quay về chờ soạn để soạn bù
// Phần giữ theo số được mở lại sau khi món đã đổi trạng thái (afterMove)
const releaseFromTransfer = async (item, slipCode, session) => {
  const transfer = await StockTransfer.findOne({ _id: item.heldBy.id, status: { $in: PICKING_STATUSES } })
    .session(session);
  const detail = transfer && await StockTransferDetail.findOne({
    transferId: transfer._id, 'pickAllocations.itemIds': item._id,
  }).session(session);
  if (!detail) throw notFound(item);
  detail.pickAllocations = detail.pickAllocations
    .map((allocation) => {
      if (!allocation.itemIds.some((id) => sameId(id, item._id))) return allocation;
      allocation.itemIds = allocation.itemIds.filter((id) => !sameId(id, item._id));
      allocation.quantity -= 1;
      return allocation;
    })
    .filter((allocation) => allocation.quantity > 0);
  await detail.save({ session });
  transfer.status = 'approved';
  transfer.note = appendNote(transfer.note, `Điều chỉnh ${slipCode}: món ${item.itemCode} bị bỏ khỏi phần đã soạn, cần soạn bù.`);
  await transfer.save({ session });
  const release = {
    userIds: usersOf(transfer.assignedStaffId, transfer.createdBy),
    slipId: transfer._id,
    slipCode: transfer.transferCode,
    referenceType: 'StockTransfer',
    title: 'Món bị bỏ khỏi phiếu điều chuyển',
    itemCode: item.itemCode,
    needsRepick: true,
  };
  return {
    release,
    /**
     * Mở lại trạng thái giữ hàng cho biến thể sau khi bỏ món khỏi phiếu chuyển kho
     */
    afterMove: async () => {
      release.holdReopened = await reopenPickedHold({ transfer, variantId: detail.variantId }, session);
    },
  };
};

// Phiếu trả về kho tổng chưa gửi: bỏ món khỏi phiếu, phiếu hết món thì tự hủy
const releaseFromBranchReturn = async (item, slipCode, session) => {
  const transfer = await StockTransfer.findOne({
    _id: item.heldBy.id, direction: 'branch_to_central', status: { $in: OPEN_RETURN_STATUSES },
  }).session(session);
  const detail = transfer && await StockTransferDetail.findOne({ transferId: transfer._id, itemIds: item._id })
    .session(session);
  if (!detail) throw notFound(item);
  if (detail.itemIds.length <= 1) {
    await StockTransferDetail.deleteOne({ _id: detail._id }, { session });
  } else {
    detail.itemIds = detail.itemIds.filter((id) => !sameId(id, item._id));
    detail.quantityRequested = detail.itemIds.length;
    if (detail.quantityApproved != null) detail.quantityApproved = Math.min(detail.quantityApproved, detail.itemIds.length);
    await detail.save({ session });
  }
  const remaining = await StockTransferDetail.countDocuments({ transferId: transfer._id }).session(session);
  if (!remaining) {
    transfer.status = 'cancelled';
    transfer.note = appendNote(transfer.note, `Tự hủy: món cuối cùng bị bỏ ra khi áp dụng điều chỉnh ${slipCode}.`);
  } else {
    transfer.note = appendNote(transfer.note, `Điều chỉnh ${slipCode}: món ${item.itemCode} bị bỏ khỏi phiếu.`);
  }
  await transfer.save({ session });
  return {
    userIds: usersOf(transfer.createdBy, transfer.assignedStaffId),
    slipId: transfer._id,
    slipCode: transfer.transferCode,
    referenceType: 'StockTransfer',
    title: 'Món bị bỏ khỏi phiếu trả hàng về kho',
    itemCode: item.itemCode,
    cancelled: !remaining,
  };
};

// Món giữ cho đơn khách: phải đổi món ở đơn trước, không nhả trong điều chỉnh
const rejectOrderHold = async (item, session) => {
  const Model = item.heldBy.type === 'sale' ? SalesOrder : RentalOrder;
  const order = await Model.findById(item.heldBy.id).select('orderCode').session(session).lean();
  const code = order?.orderCode || String(item.heldBy.id);
  throw appError(`Món ${item.itemCode} đang giữ cho đơn ${code}; xử lý ở đơn (đổi món) trước khi ghi mất.`, 409);
};

// Nhả món khỏi phiếu đang giữ
// Trả về { release, afterMove }: release để báo người phụ trách, afterMove gọi sau khi món đã đổi trạng thái
export const releaseItemHold = async (item, slipCode, session) => {
  const type = item.heldBy?.type;
  if (type === 'sale' || type === 'rental') return rejectOrderHold(item, session);
  if (type === 'transfer') return releaseFromTransfer(item, slipCode, session);
  if (type === 'branch_return') return { release: await releaseFromBranchReturn(item, slipCode, session) };
  // Dữ liệu cũ chưa có heldBy thì dò như trước: chỉ phiếu chuyển kệ
  return { release: await releaseFromRelocation(item, slipCode, session) };
};

// Câu báo cho người phụ trách phiếu
export const releaseMessage = (release, slipCode) => {
  const removed = `Điều chỉnh ${slipCode}: món ${release.itemCode} đã bỏ khỏi phiếu ${release.slipCode}`;
  if (release.cancelled) return `${removed}; phiếu không còn món nên đã tự hủy.`;
  if (release.needsRepick) {
    return release.holdReopened === false
      ? `${removed}; nơi xuất không còn hàng để giữ thay, cần xem lại số lượng phiếu.`
      : `${removed}; phiếu quay về chờ soạn, vui lòng soạn bù 1 món.`;
  }
  return `${removed}. Vui lòng chọn món khác nếu cần.`;
};
