// Yêu cầu bổ sung hàng của chi nhánh (phiếu cha) và các phiếu con của nó
// Tính phần còn thiếu, chuyển tiếp hàng nhập NCC cho chi nhánh
// Bỏ phần của phiếu nhập bị hủy, tự đóng phiếu cha
// File này chỉ dùng model, hàm thuần và phần gán món (không import ngược) để không bị import vòng
// với service điều chuyển và nhập kho
import mongoose from 'mongoose';
import { InboundReceipt } from '../../models/warehouse/inbound/InboundReceipt.js';
import { InboundReceiptDetail } from '../../models/warehouse/inbound/InboundReceiptDetail.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import User from '../../models/system/User.js';
import { createNotification } from '../system/notificationService.js';
import { receivedParts } from './inboundPutawayRules.js';
import { makeCode } from './shared/codes.js';
import { autoAssignTransferItems } from './transferAutoPick.js';

const TRANSFER_HOLD = { orderType: 'transfer', status: 'active' };
// Yêu cầu bổ sung là phiếu kho tổng về chi nhánh, không phải phiếu con, không phải phiếu gom của đơn
export const REQUEST_FILTER = { direction: 'central_to_branch', parentTransferId: null, sourceOrderId: null };
const DEAD_STATUSES = ['cancelled', 'rejected'];
const FINISHED_STATUSES = ['completed', 'cancelled', 'rejected'];
const OPEN_RECEIPT_STATUSES = ['awaiting_receiving', 'received', 'approved'];
const WAREHOUSE_MANAGER_ROLE_PATTERN = /^warehouse[\s_-]?manager$/i;
/**
 * Chuyển đổi chuỗi định danh thành đối tượng ObjectId của Mongoose
 */
const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));
/**
 * Trích xuất chuỗi định danh từ đối tượng bản ghi hoặc giá trị ID
 */
const idOf = (value) => String(value?._id ?? value ?? '');
/**
 * Gắn phiên transaction vào câu truy vấn Mongoose nếu có truyền vào session
 */
const withSession = (query, session) => (session ? query.session(session) : query);

// Cộng dồn số lượng vào Map theo id biến thể
const addTo = (map, id, quantity) => map.set(idOf(id), (map.get(idOf(id)) || 0) + (quantity || 0));
/**
 * Tổng hợp danh sách dòng hàng thành Map cộng dồn số lượng theo biến thể
 */
const mapOf = (rows = []) => rows.reduce((map, row) => addTo(map, row.variantId, row.quantity), new Map());
/**
 * Chuyển đổi Map số lượng theo biến thể thành mảng dòng hàng có số lượng dương
 */
const rowsOf = (map) => [...map]
  .filter(([, quantity]) => quantity > 0)
  .map(([variantId, quantity]) => ({ variantId, quantity }));

// Yêu cầu tạo theo luồng điều phối mới thì có dispatch.status, yêu cầu cũ thì không
export const isDispatchRequest = (transfer) => Boolean(transfer?.dispatch?.status);

// Phiếu cha giao phần thiếu của đơn khách cho NCC (TASK-034): có dispatch và trỏ về đơn
export const isOrderSupplierParent = (transfer) => Boolean(transfer?.sourceOrderId && transfer?.dispatch?.status);

// Mọi phiếu cha có phần NCC: yêu cầu bổ sung của chi nhánh hoặc phiếu NCC của đơn khách
export const SUPPLIER_PARENT_FILTER = {
  direction: 'central_to_branch', parentTransferId: null, 'dispatch.status': { $ne: null },
};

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

// Phần thiếu của từng biến thể theo cách cũ: số yêu cầu trừ số đã duyệt
export const shortageByVariant = (details) => {
  const shortage = new Map();
  for (const detail of details) {
    const missing = (detail.quantityRequested || 0) - (detail.quantityApproved || 0);
    if (missing > 0) addTo(shortage, detail.variantId, missing);
  }
  return shortage;
};

// Số món đạt của phiếu nhập theo từng biến thể, món hỏng ở lại kho tổng chờ xử lý
const goodByVariant = (receiptDetails) => {
  const good = new Map();
  for (const detail of receiptDetails) addTo(good, detail.variantId, receivedParts(detail).good);
  return good;
};

// Số chi nhánh xin của từng mẫu
const requestedOf = async (parentId, session) => {
  const details = await withSession(StockTransferDetail.find({ transferId: parentId }).lean(), session);
  return details.reduce((map, row) => addTo(map, row.variantId, row.quantityRequested), new Map());
};

// Phiếu con còn hiệu lực của yêu cầu, kind là dispatch hoặc forward
// Phiếu chuyển tiếp cũ không có childKind nên tính là forward
const liveChildren = async (parentId, kind, session) => {
  const kindFilter = kind === 'dispatch' ? { childKind: 'dispatch' } : { childKind: { $ne: 'dispatch' } };
  const filter = { parentTransferId: parentId, status: { $nin: DEAD_STATUSES }, ...kindFilter };
  const query = StockTransfer.find(filter)
    .select('_id status')
    .lean();
  return withSession(query, session);
};

// Tổng số của các phiếu con theo mẫu, phiếu chờ chi nhánh lấy xác nhận thì tính số yêu cầu
const childQuantities = async (parentId, kind, session) => {
  const children = await liveChildren(parentId, kind, session);
  const statusOf = new Map(children.map((row) => [idOf(row._id), row.status]));
  const details = await withSession(
    StockTransferDetail.find({ transferId: { $in: children.map((row) => row._id) } }).lean(),
    session,
  );
  const totals = new Map();
  for (const detail of details) {
    const requested = statusOf.get(idOf(detail.transferId)) === 'requested';
    addTo(totals, detail.variantId, requested ? detail.quantityRequested : detail.quantityApproved);
  }
  return totals;
};

// Số mỗi mẫu còn phải điều phối: số xin trừ phiếu con điều phối, phần NCC và phần đã bỏ
export const missingOfRequest = async (parent, session = null) => {
  const missing = await requestedOf(parent._id, session);
  const taken = await childQuantities(parent._id, 'dispatch', session);
  for (const [variantId, quantity] of taken) addTo(missing, variantId, -quantity);
  for (const row of parent.dispatch?.supplierPlanned || []) addTo(missing, row.variantId, -row.quantity);
  for (const row of parent.dispatch?.dropped || []) addTo(missing, row.variantId, -row.quantity);
  return new Map([...missing].filter(([, quantity]) => quantity > 0));
};

// Số dự kiến của các phiếu nhập còn mở cho yêu cầu, bỏ qua một phiếu nếu cần
const openReceiptExpected = async (parentId, exceptReceiptId, session) => {
  const filter = { forTransferId: parentId, status: { $in: OPEN_RECEIPT_STATUSES } };
  if (exceptReceiptId) filter._id = { $ne: exceptReceiptId };
  const receipts = await withSession(InboundReceipt.find(filter).select('_id').lean(), session);
  const details = await withSession(
    InboundReceiptDetail.find({ receiptId: { $in: receipts.map((row) => row._id) } }).lean(),
    session,
  );
  return details.reduce((map, row) => addTo(map, row.variantId, row.quantityExpected), new Map());
};

// Phần NCC chưa có phiếu chuyển tiếp của phiếu cha, theo mẫu
// Phiếu cha của đơn tính hàng đang về bằng phần này, phiếu con tính riêng như phiếu gom thường
export const supplierPendingOf = async (parent, session = null) => {
  const planned = mapOf(parent.dispatch?.supplierPlanned);
  const forwarded = await childQuantities(parent._id, 'forward', session);
  const pending = new Map();
  for (const [variantId, quantity] of planned) {
    const left = quantity - (forwarded.get(variantId) || 0);
    if (left > 0) pending.set(variantId, left);
  }
  return pending;
};

// Tiến độ phần NCC theo mẫu: đã giao NCC, đã chuyển tiếp, phiếu nhập đang mở và phần chưa tạo phiếu nhập
export const supplierProgress = async (parent, session = null) => {
  const planned = mapOf(parent.dispatch?.supplierPlanned);
  const forwarded = await childQuantities(parent._id, 'forward', session);
  const open = await openReceiptExpected(parent._id, null, session);
  const lines = [...planned].filter(([, quantity]) => quantity > 0).map(([variantId, quantity]) => {
    const sent = forwarded.get(variantId) || 0;
    const waiting = open.get(variantId) || 0;
    return {
      variantId,
      planned: quantity,
      forwarded: sent,
      openExpected: waiting,
      uncovered: Math.max(0, quantity - sent - waiting),
    };
  });
  return { lines, uncovered: lines.reduce((total, line) => total + line.uncovered, 0) };
};

// Báo mọi quản lý kho đang hoạt động, lỗi chỉ ghi log
const notifyWarehouseManagers = async (payload) => {
  try {
    const managers = await User.find({ Role: WAREHOUSE_MANAGER_ROLE_PATTERN, Status: /^active$/i })
      .select('_id')
      .lean();
    for (const manager of managers) {
      await createNotification({ type: 'system', ...payload, userId: manager._id });
    }
  } catch (error) {
    console.error('[transferForward] Lỗi gửi thông báo quản lý kho:', error.message);
  }
};

// Quản lý chi nhánh xin hàng của một yêu cầu
const requesterOf = async (parentId) => {
  const parent = await StockTransfer.findById(parentId)
    .populate({ path: 'toLocationId', select: 'shopId', populate: { path: 'shopId', select: 'managerId' } })
    .lean();
  return { parent, managerId: parent?.toLocationId?.shopId?.managerId || null };
};

// Báo quản lý chi nhánh xin hàng, lỗi chỉ ghi log
export const notifyRequester = async (parentId, { title, message }) => {
  try {
    const { parent, managerId } = await requesterOf(parentId);
    if (!managerId) return;
    await createNotification({
      userId: managerId,
      title,
      message,
      type: 'system',
      link: '/branch/stock-requests',
      referenceType: 'StockTransfer',
      referenceId: parent._id,
    });
  } catch (error) {
    console.error('[transferForward] Lỗi gửi thông báo chi nhánh:', error.message);
  }
};

// Yêu cầu quay lại chờ điều phối cho phần còn thiếu, không giữ hàng khi chờ
export const reopenRequestDispatch = async (parent, reason, session) => {
  if (!parent || parent.status !== 'dispatched') return null;
  parent.dispatch.status = 'pending';
  parent.dispatch.redispatch = true;
  parent.dispatch.redispatchReason = reason || '';
  parent.dispatch.dispatchRequestedAt = new Date();
  await parent.save({ session });
  return parent;
};

// Báo quản lý kho yêu cầu cần điều phối lại
export const notifyRequestReopened = async (parent) => {
  if (!parent) return;
  await notifyWarehouseManagers({
    title: 'Yêu cầu bổ sung cần điều phối lại',
    message: `Yêu cầu ${parent.transferCode} còn thiếu hàng. `
      + `Lý do: ${parent.dispatch?.redispatchReason || 'không có'}.`,
    link: '/warehousemanager/consolidation-dispatch',
    referenceType: 'StockTransfer',
    referenceId: parent._id,
  });
};

// Tự đóng yêu cầu khi không còn phần chờ điều phối, mọi phiếu con đã xong và phần NCC đã hết
export const closeRequestIfDone = async (parentOrId, session) => {
  const parent = parentOrId?.dispatch
    ? parentOrId
    : await withSession(StockTransfer.findById(parentOrId), session);
  if (!parent || parent.status !== 'dispatched' || parent.dispatch?.status !== 'dispatched') return false;
  if ((await missingOfRequest(parent, session)).size) return false;
  const children = await withSession(
    StockTransfer.find({ parentTransferId: parent._id }).select('status').lean(),
    session,
  );
  if (children.some((row) => !FINISHED_STATUSES.includes(row.status))) return false;
  const planned = mapOf(parent.dispatch.supplierPlanned);
  const forwarded = await childQuantities(parent._id, 'forward', session);
  if ([...planned].some(([variantId, quantity]) => quantity > (forwarded.get(variantId) || 0))) return false;
  parent.status = 'completed';
  parent.dispatch.status = 'closed';
  parent.receivedAt = new Date();
  await parent.save({ session });
  return true;
};

// Số chuyển tiếp của yêu cầu cũ: mỗi mẫu tối đa bằng số yêu cầu trừ số đã duyệt
const legacyForwardLines = async (parent, good, session) => {
  const parentDetails = await StockTransferDetail.find({ transferId: parent._id }).session(session);
  return [...shortageByVariant(parentDetails)]
    .map(([variantId, missing]) => ({ variantId, quantity: Math.min(missing, good.get(variantId) || 0) }))
    .filter((line) => line.quantity > 0);
};

// Số chuyển tiếp theo phần NCC đã điều phối, kèm phần phiếu nhập về thiếu cần điều phối lại
// Mỗi mẫu chuyển tối đa phần NCC chưa chuyển tiếp, phần thiếu chỉ tính khi không còn phiếu nhập khác bù
const plannedForwardLines = async ({ parent, receipt, receiptDetails, good }, session) => {
  const planned = mapOf(parent.dispatch.supplierPlanned);
  const forwarded = await childQuantities(parent._id, 'forward', session);
  const others = await openReceiptExpected(parent._id, receipt._id, session);
  const expected = receiptDetails
    .reduce((map, row) => addTo(map, row.variantId, row.quantityExpected), new Map());
  const lines = [];
  const short = new Map();
  for (const [variantId, quantity] of planned) {
    const remaining = Math.max(0, quantity - (forwarded.get(variantId) || 0));
    const got = good.get(variantId) || 0;
    const sent = Math.min(got, remaining);
    if (sent > 0) lines.push({ variantId, quantity: sent });
    const failed = Math.max(0, Math.min(expected.get(variantId) || 0, remaining) - got);
    const uncovered = Math.max(0, remaining - sent - (others.get(variantId) || 0));
    if (Math.min(failed, uncovered) > 0) short.set(variantId, Math.min(failed, uncovered));
  }
  return { lines, short };
};

// Tạo phiếu chuyển tiếp ở bước approved và giữ hàng ở kho tổng theo id phiếu
const createForwardTransfer = async ({ parent, receipt, lines }, session) => {
  const now = new Date();
  // Phiếu cha của đơn thì phiếu con mang theo đơn, chi nhánh nhận xong sẽ giữ hàng cho đơn đó
  const orderLink = parent.sourceOrderId
    ? { sourceOrderType: parent.sourceOrderType, sourceOrderId: parent.sourceOrderId }
    : {};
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
    childKind: 'forward',
    ...orderLink,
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
  // Hàng vừa xếp kệ nên gán món luôn, giống phiếu kho tổng tạo từ điều phối
  await autoAssignTransferItems(forward, session);
  return forward;
};

// Phiếu cha của đơn: phần NCC không về thì bỏ khỏi phiếu cha và trả đơn về hàng chờ điều phối
// Việc đưa đơn về hàng chờ do nơi gọi làm (reopenDispatch), file này không import service điều phối
const dropOrderSupplierPart = async ({ parent, rows, reason, user }, session) => {
  const planned = mapOf(parent.dispatch.supplierPlanned);
  for (const row of rows) addTo(planned, row.variantId, -row.quantity);
  parent.dispatch.supplierPlanned = rowsOf(planned);
  const now = new Date();
  parent.dispatch.dropped = [
    ...(parent.dispatch.dropped || []),
    ...rows.map((row) => ({ ...row, reason, droppedBy: user?._id || null, droppedAt: now })),
  ];
  await parent.save({ session });
  await closeRequestIfDone(parent, session);
  return { orderType: parent.sourceOrderType, orderId: parent.sourceOrderId, reason };
};

// Xếp kệ xong phiếu nhập cho yêu cầu thì chuyển tiếp cho chi nhánh xin, chạy chung transaction với xếp kệ
// Yêu cầu đã hủy hoặc bị từ chối thì hàng ở lại kho tổng; phần dư so với NCC cũng thành tồn kho tổng
// Phiếu nhập về thiếu mà không còn phiếu khác bù thì phần thiếu quay lại chờ điều phối
export const forwardReceiptToBranch = async ({ receipt, receiptDetails, session }) => {
  const parent = await StockTransfer.findById(receipt.forTransferId).session(session);
  if (!parent || DEAD_STATUSES.includes(parent.status)) return { forward: null, reopened: null };
  const good = goodByVariant(receiptDetails);
  if (!isDispatchRequest(parent)) {
    const lines = await legacyForwardLines(parent, good, session);
    const forward = lines.length ? await createForwardTransfer({ parent, receipt, lines }, session) : null;
    return { forward, reopened: null };
  }
  if (parent.status !== 'dispatched') return { forward: null, reopened: null };
  const { lines, short } = await plannedForwardLines({ parent, receipt, receiptDetails, good }, session);
  const forward = lines.length ? await createForwardTransfer({ parent, receipt, lines }, session) : null;
  let reopened = null;
  if (short.size && isOrderSupplierParent(parent)) {
    const rows = rowsOf(short);
    const count = rows.reduce((total, row) => total + row.quantity, 0);
    const reopenOrder = await dropOrderSupplierPart({
      parent, rows, reason: `Phiếu nhập ${receipt.receiptCode} về thiếu ${count} món`,
    }, session);
    return { forward, reopened: null, reopenOrder };
  }
  if (short.size) {
    const planned = mapOf(parent.dispatch.supplierPlanned);
    for (const [variantId, quantity] of short) addTo(planned, variantId, -quantity);
    parent.dispatch.supplierPlanned = rowsOf(planned);
    reopened = await reopenRequestDispatch(parent, `Phiếu nhập ${receipt.receiptCode} về thiếu`, session);
  } else {
    await closeRequestIfDone(parent, session);
  }
  return { forward, reopened };
};

// Phiếu nhập cho yêu cầu bị hủy: phần của nó chưa có phiếu khác bù thì vào dropped, không điều phối lại
// Trả các dòng đã bỏ để báo chi nhánh xin
export const dropCancelledReceipt = async ({ receipt, user }, session) => {
  if (!receipt?.forTransferId) return [];
  const parent = await StockTransfer.findById(receipt.forTransferId).session(session);
  if (!parent || !isDispatchRequest(parent) || parent.status !== 'dispatched') return [];
  const details = await InboundReceiptDetail.find({ receiptId: receipt._id }).session(session).lean();
  const expected = details.reduce((map, row) => addTo(map, row.variantId, row.quantityExpected), new Map());
  const planned = mapOf(parent.dispatch.supplierPlanned);
  const forwarded = await childQuantities(parent._id, 'forward', session);
  const others = await openReceiptExpected(parent._id, receipt._id, session);
  const dropped = [];
  for (const [variantId, quantity] of planned) {
    const remaining = quantity - (forwarded.get(variantId) || 0) - (others.get(variantId) || 0);
    const drop = Math.max(0, Math.min(expected.get(variantId) || 0, remaining));
    if (drop > 0) dropped.push({ variantId, quantity: drop });
  }
  if (!dropped.length) return [];
  // Phiếu cha của đơn: bỏ phần của phiếu nhập rồi trả đơn về hàng chờ điều phối
  if (isOrderSupplierParent(parent)) {
    const reopenOrder = await dropOrderSupplierPart({
      parent, rows: dropped, reason: `Phiếu nhập ${receipt.receiptCode} bị hủy`, user,
    }, session);
    return Object.assign(dropped, { reopenOrder });
  }
  for (const row of dropped) addTo(planned, row.variantId, -row.quantity);
  parent.dispatch.supplierPlanned = rowsOf(planned);
  const now = new Date();
  parent.dispatch.dropped = [
    ...(parent.dispatch.dropped || []),
    ...dropped.map((row) => ({
      ...row,
      reason: `Phiếu nhập ${receipt.receiptCode} bị hủy`,
      droppedBy: user?._id || null,
      droppedAt: now,
    })),
  ];
  await parent.save({ session });
  await closeRequestIfDone(parent, session);
  return dropped;
};

// Báo quản lý chi nhánh khi phiếu nhập cho yêu cầu bị hủy
export const notifyShortageReceiptCancelled = async (receipt, dropped = []) => {
  if (!receipt?.forTransferId) return;
  const count = dropped.reduce((total, row) => total + row.quantity, 0);
  const { parent } = await requesterOf(receipt.forTransferId).catch(() => ({}));
  // Phiếu của đơn khách: quản lý kho được báo qua thông báo điều phối lại
  if (!parent || parent.sourceOrderId) return;
  await notifyRequester(parent._id, {
    title: 'Phiếu nhập cho yêu cầu bổ sung đã bị hủy',
    message: count
      ? `Phiếu nhập ${receipt.receiptCode} cho yêu cầu ${parent.transferCode} đã bị hủy, `
        + `bỏ ${count} món không giao.`
      : `Phiếu nhập ${receipt.receiptCode} cho yêu cầu ${parent.transferCode} đã bị hủy, `
        + 'phần thiếu sẽ không được chuyển tiếp.',
  });
};

// Tổng số yêu cầu, đồng ý, đã xuất và đã nhận tốt của từng phiếu con
const childTotals = async (children) => {
  const details = await StockTransferDetail.find({ transferId: { $in: children.map((row) => row._id) } })
    .select('transferId quantityRequested quantityApproved quantityShipped quantityReceived quantityDamaged')
    .lean();
  const totals = new Map();
  for (const detail of details) {
    const key = idOf(detail.transferId);
    const row = totals.get(key) || { quantityRequested: 0, quantityApproved: 0, quantityShipped: 0, quantityGood: 0 };
    row.quantityRequested += detail.quantityRequested || 0;
    row.quantityApproved += detail.quantityApproved || 0;
    row.quantityShipped += detail.quantityShipped || 0;
    row.quantityGood += Math.max((detail.quantityReceived || 0) - (detail.quantityDamaged || 0), 0);
    totals.set(key, row);
  }
  return totals;
};

// Phiếu nhập và các phiếu con sinh ra từ một yêu cầu, để màn chi tiết liên kết qua lại
export const findLinkedDocuments = async (transferId) => {
  const shortageReceipts = await InboundReceipt.find({ forTransferId: transferId })
    .select('receiptCode status')
    .sort({ createdAt: 1 })
    .lean();
  const children = await StockTransfer.find({ parentTransferId: transferId })
    .select('transferCode status direction childKind fromLocationId sourceDecisionReason shortShipReason')
    .populate('fromLocationId', 'code name type')
    .sort({ createdAt: 1 })
    .lean();
  const totals = await childTotals(children);
  const childTransfers = children.map((row) => ({ ...row, ...totals.get(idOf(row._id)) }));
  const forwardTransfers = childTransfers.filter((row) => row.childKind !== 'dispatch');
  return { shortageReceipts, forwardTransfers, childTransfers };
};
