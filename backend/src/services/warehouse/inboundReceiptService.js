// Phiếu nhập hàng từ nhà cung cấp vào kho tổng
// Các bước: awaiting_receiving, received, approved, completed
// Quản lý kho tạo và duyệt phiếu, nhân viên được giao thì nhận hàng và xếp kệ
// Xếp kệ xong mới cộng tồn, trước đó phiếu chỉ chiếm chỗ của kho
import mongoose from 'mongoose';
import { InboundReceipt } from '../../models/warehouse/inbound/InboundReceipt.js';
import { InboundReceiptDetail } from '../../models/warehouse/inbound/InboundReceiptDetail.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { Supplier } from '../../models/masterdata/Supplier.js';
import User from '../../models/system/User.js';
import {
  validateCancelReason,
  validateCreateInboundReceipt,
  validatePutaway,
  validateReceiptCheck,
  validateReceiptDecision,
} from '../../validations/warehouse/inboundReceiptValidation.js';
import { assertCentralWarehouse } from './centralWarehouseService.js';
import { createItems, generateItemCodes, recordItemMovements } from './itemStateService.js';
import { buildPutawayPlan, inboundItemDocs } from './inboundPutawayRules.js';
import { refreshOutOfStockStatus, markRestockRequested } from './productStockStatusService.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import {
  WAREHOUSE_STAFF_ROLE_PATTERN,
  isSameUser,
  isWarehouseManagerOrAdmin,
  isWarehouseStaff,
} from './shared/roles.js';
import { addToStorageChain } from './shared/capacity.js';
import { parsePaging } from './shared/pagination.js';
import { createNotification } from '../system/notificationService.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import {
  REQUEST_FILTER, dropCancelledReceipt, forwardReceiptToBranch, notifyRequestReopened,
  notifyShortageReceiptCancelled,
} from './transferForwardService.js';

export const RECEIPT_STATUS = {
  AWAITING_RECEIVING: 'awaiting_receiving',
  RECEIVED: 'received',
  APPROVED: 'approved',
  COMPLETED: 'completed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
};
// Phiếu còn mở thì vẫn chiếm chỗ trong kho và còn hủy được
const OPEN_STATUSES = [RECEIPT_STATUS.AWAITING_RECEIVING, RECEIPT_STATUS.RECEIVED, RECEIPT_STATUS.APPROVED];
const RECEIPT_STATUSES = Object.values(RECEIPT_STATUS);
const SUPPLIER_RECEIPT = { receiptType: 'supplier' };
const NOT_ASSIGNED_MESSAGE = 'Phiếu này chưa được giao cho bạn.';

const capacityOf = (value) => (Number.isInteger(value) && value > 0 ? value : 0);
const sum = (rows, field) => rows.reduce((total, row) => total + (row[field] || 0), 0);

const receiptPopulation = [
  { path: 'locationId', select: 'code name maxCapacity' },
  { path: 'supplierId', select: 'supplierCode name' },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'assignedStaffId', select: 'FullName Email' },
  { path: 'receivedBy', select: 'FullName Email' },
  { path: 'approvedBy', select: 'FullName Email' },
  { path: 'putawayBy', select: 'FullName Email' },
  { path: 'cancelledBy', select: 'FullName Email' },
  { path: 'lastRecountBy', select: 'FullName Email' },
  { path: 'forTransferId', select: 'transferCode status' },
];

// Lấy chi tiết của một hoặc nhiều phiếu
const findDetails = (receiptIds) => InboundReceiptDetail.find({ receiptId: { $in: receiptIds } })
  .sort({ createdAt: 1 })
  .populate({
    path: 'variantId',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'name productCode' },
  })
  .populate('storageAllocations.storageId', 'code name type')
  .populate('damagedStorageAllocations.storageId', 'code name type')
  .populate('storageId', 'code name type');

// Tính lại trạng thái hết hàng của các sản phẩm trong phiếu
// Nếu lỗi thì chỉ ghi log, không ảnh hưởng tới phiếu
const refreshStockStatusOfReceipt = async (receiptId, stepLabel) => {
  try {
    const detailsForStock = await InboundReceiptDetail.find({ receiptId })
      .populate({ path: 'variantId', select: 'productId' })
      .lean();
    const productIds = [
      ...new Set(detailsForStock.map((d) => String(d.variantId?.productId)).filter(Boolean)),
    ];
    if (productIds.length) await refreshOutOfStockStatus(productIds);
  } catch (err) {
    console.error(`[inboundReceipt] Lỗi refreshOutOfStockStatus sau ${stepLabel}:`, err.message);
  }
};

// Sức chứa

// Tính số hàng đang chứa của kho và từng kệ
const getPhysicalCapacity = async (locationId, session = null) => {
  const location = await InventoryLocation.findById(locationId).session(session).lean();
  if (!location) throw appError('Không tìm thấy kho/cửa hàng.', 404);
  const storageLocations = await StorageLocation.find({ locationId })
    .select('_id parentStorageId maxCapacity type status')
    .session(session)
    .lean();
  const storageById = new Map(storageLocations.map((storage) => [String(storage._id), storage]));
  const balanceRows = await InventoryBalance.aggregate([
    { $match: { locationId: new mongoose.Types.ObjectId(String(locationId)) } },
    { $group: { _id: '$storageId', quantity: { $sum: '$quantityOnHand' } } },
  ]).session(session);
  const usedByStorage = new Map();
  let used = 0;
  for (const row of balanceRows) {
    const quantity = Math.max(0, row.quantity || 0);
    used += quantity;
    if (row._id) addToStorageChain(usedByStorage, storageById, String(row._id), quantity);
  }
  return { location, storageLocations, storageById, usedByStorage, used };
};

// Tính chỗ mà các phiếu nhập khác đang chiếm
const getOpenCommitment = async (locationId, excludeReceiptId = null, session = null) => {
  const query = { locationId, status: { $in: OPEN_STATUSES } };
  if (excludeReceiptId) query._id = { $ne: excludeReceiptId };
  const receipts = await InboundReceipt.find(query).select('_id status').session(session).lean();
  if (!receipts.length) return 0;
  const details = await InboundReceiptDetail.aggregate([
    { $match: { receiptId: { $in: receipts.map((receipt) => receipt._id) } } },
    {
      $group: {
        _id: '$receiptId',
        expected: { $sum: '$quantityExpected' },
        received: { $sum: { $max: ['$quantityReceived', 0] } },
      },
    },
  ]).session(session);
  const receiptById = new Map(receipts.map((receipt) => [String(receipt._id), receipt]));
  return details.reduce((total, detail) => {
    const receipt = receiptById.get(String(detail._id));
    if (receipt.status === RECEIPT_STATUS.AWAITING_RECEIVING) return total + detail.expected;
    return total + detail.received;
  }, 0);
};

// Đọc phiếu

// Danh sách nhân viên kho để giao việc
export const listWarehouseStaff = async () => User.find({
  Role: WAREHOUSE_STAFF_ROLE_PATTERN,
  Status: /^active$/i,
})
  .select('FullName Email')
  .sort({ FullName: 1 })
  .lean();

// Danh sách phiếu nhập, nhân viên kho chỉ thấy phiếu của mình
// Có gửi page hoặc limit thì mới phân trang
export const listInboundReceipts = async (query = {}, user = null) => {
  const filter = { ...SUPPLIER_RECEIPT };
  if (query.status && RECEIPT_STATUSES.includes(query.status)) filter.status = query.status;
  const staffId = isWarehouseStaff(user) ? user._id : query.staffId;
  if (staffId) filter.assignedStaffId = staffId;
  const searchFilter = await buildSearchFilter(query.search, {
    codeField: 'receiptCode',
    locationFields: ['locationId'],
    userFields: ['createdBy', 'assignedStaffId'],
  });
  return listSlips({
    Model: InboundReceipt,
    filter: andFilter(filter, searchFilter),
    decorate: (find) => find.populate(receiptPopulation),
    paging: parsePaging(query),
    attachDetails: { findDetails, parentField: 'receiptId' },
    summary: {
      DetailModel: InboundReceiptDetail,
      parentField: 'receiptId',
      quantityField: 'quantityExpected',
    },
  });
};

// Chi tiết phiếu nhập, nhân viên kho chỉ xem được phiếu giao cho mình
export const getInboundReceipt = async (receiptId, requester = null) => {
  const receipt = await InboundReceipt.findOne({ _id: receiptId, ...SUPPLIER_RECEIPT })
    .populate(receiptPopulation);
  if (!receipt) throw appError('Không tìm thấy phiếu nhập.', 404);
  if (isWarehouseStaff(requester) && !isSameUser(receipt.assignedStaffId, requester)) {
    throw appError(NOT_ASSIGNED_MESSAGE, 403);
  }
  return { ...receipt.toObject(), items: await findDetails([receipt._id]) };
};

// Tạo phiếu

// Đọc lần lượt vì trong cùng transaction không được chạy song song
const loadCreateReferences = async (data, session = null) => {
  const location = await InventoryLocation.findById(data.locationId).session(session);
  const supplier = await Supplier.findOne({ _id: data.supplierId, status: 'active' }).session(session);
  const staff = await User.findOne({
    _id: data.assignedStaffId,
    Role: WAREHOUSE_STAFF_ROLE_PATTERN,
    Status: /^active$/i,
  })
    .session(session);
  const variants = await ProductVariant.find({
    _id: { $in: data.items.map((item) => item.variantId) },
    status: 'active',
  })
    .populate('productId', 'status')
    .session(session);
  return [location, supplier, staff, variants];
};

const checkCreateReferences = async (data, [location, supplier, staff, variants], session = null) => {
  if (!location || location.status !== 'active') {
    throw appError('Kho/cửa hàng không tồn tại hoặc đang ngừng hoạt động.', 400);
  }
  await assertCentralWarehouse(location._id, session);
  if (!supplier) throw appError('Nhà cung cấp không tồn tại hoặc đang ngừng hoạt động.', 400);
  if (!staff) {
    throw appError(
      'Nhân viên được giao không tồn tại, không phải nhân viên kho hoặc đã ngừng hoạt động.',
      400,
    );
  }
  const uniqueVariantCount = new Set(data.items.map((item) => item.variantId)).size;
  const inactive = variants.some((variant) => !variant.productId || variant.productId.status !== 'active');
  if (variants.length !== uniqueVariantCount || inactive) {
    throw appError('Một hoặc nhiều biến thể không tồn tại hoặc đang ngừng kinh doanh.', 400);
  }
};

// Quản lý kho tạo phiếu nhập và giao cho nhân viên
// Dòng nào lỗi thì cả phiếu không được lưu
// Lưu phiếu nhập trong transaction của nơi gọi, forTransferId là yêu cầu bổ sung hàng nếu nhập cho phần thiếu
export const createSupplierReceiptInSession = async ({ payload, userId, forTransferId = null }, session) => {
  const data = validateCreateInboundReceipt(payload);
  const references = await loadCreateReferences(data, session);
  await checkCreateReferences(data, references, session);
  const code = makeCode('PN');
  const [receipt] = await InboundReceipt.create([{
    receiptCode: code,
    locationId: data.locationId,
    supplierId: data.supplierId,
    ...SUPPLIER_RECEIPT,
    status: RECEIPT_STATUS.AWAITING_RECEIVING,
    createdBy: userId,
    assignedStaffId: data.assignedStaffId,
    forTransferId,
    note: data.note,
  }], { session });
  await InboundReceiptDetail.insertMany(data.items.map((item, index) => ({
    receiptId: receipt._id,
    receiptDetailCode: `${code}-${String(index + 1).padStart(2, '0')}`,
    ...item,
  })), { session });
  return { receipt, data };
};

// Phiếu nhập cho yêu cầu bổ sung: yêu cầu phải đã điều phối và chưa đóng
// Được tăng số và thêm mẫu khác, phần ngoài phần NCC đã điều phối chỉ thành tồn kho tổng
const loadForTransfer = async (forTransferId, session) => {
  if (forTransferId == null || forTransferId === '') return null;
  if (!mongoose.isValidObjectId(forTransferId)) throw appError('Yêu cầu bổ sung không hợp lệ.');
  const request = await StockTransfer.findOne({ _id: forTransferId, ...REQUEST_FILTER, status: 'dispatched' })
    .select('_id')
    .session(session)
    .lean();
  if (!request) throw appError('Yêu cầu bổ sung không còn chờ hàng nhập.', 409);
  return request._id;
};

export const createInboundReceipt = async (payload, userId) => {
  const session = await mongoose.startSession();
  let receiptId;
  let data;
  try {
    await session.withTransaction(async () => {
      const forTransferId = await loadForTransfer(payload?.forTransferId, session);
      const created = await createSupplierReceiptInSession({ payload, userId, forTransferId }, session);
      receiptId = created.receipt._id;
      data = created.data;
    });
  } finally {
    await session.endSession();
  }

  // Hàng sắp về nên cho hiện lại sản phẩm với khách
  await markRestockRequested(data.items.map((item) => item.variantId));

  return getInboundReceipt(receiptId);
};

// Ghi nhận / duyệt

// Nhân viên ghi số hàng nhận được và số hỏng, chưa cộng tồn
export const recordReceipt = async (receiptId, payload, user) => {
  const existing = await InboundReceipt.findOne({ _id: receiptId, ...SUPPLIER_RECEIPT })
    .select('status assignedStaffId')
    .lean();
  if (!existing || existing.status !== RECEIPT_STATUS.AWAITING_RECEIVING) {
    throw appError('Phiếu không ở trạng thái chờ ghi nhận hàng.', 409);
  }
  if (String(existing.assignedStaffId) !== String(user._id)) throw appError(NOT_ASSIGNED_MESSAGE, 403);
  const details = await InboundReceiptDetail.find({ receiptId }).select('_id');
  const changes = validateReceiptCheck(payload, details.map((item) => String(item._id)));
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // Kiểm tra lại trạng thái lúc cập nhật, phòng khi phiếu vừa bị hủy
      const receipt = await InboundReceipt.findOneAndUpdate(
        {
          _id: receiptId,
          ...SUPPLIER_RECEIPT,
          status: RECEIPT_STATUS.AWAITING_RECEIVING,
          assignedStaffId: user._id,
        },
        { $set: { status: RECEIPT_STATUS.RECEIVED, receivedBy: user._id, receivedAt: new Date() } },
        { returnDocument: 'after', session },
      );
      if (!receipt) throw appError('Phiếu không ở trạng thái chờ ghi nhận hàng.', 409);
      for (const item of changes) {
        await InboundReceiptDetail.findOneAndUpdate(
          { _id: item.detailId, receiptId },
          {
            $set: {
              quantityReceived: item.quantityReceived,
              quantityDamaged: item.quantityDamaged,
              note: item.note,
            },
          },
          { runValidators: true, session },
        );
      }
    });
  } finally {
    await session.endSession();
  }

  // Số nhận có thể khác số đặt nên tính lại trạng thái hết hàng
  await refreshStockStatusOfReceipt(receiptId, 'ghi nhận hàng');

  return getInboundReceipt(receiptId);
};

// Báo cho nhân viên biết phiếu cần kiểm lại, gửi lỗi thì thôi
const notifyRecount = async (receipt, reason) => {
  try {
    await createNotification({
      userId: receipt.assignedStaffId,
      title: 'Phiếu nhập cần kiểm nhận lại',
      message: `Phiếu ${receipt.receiptCode} cần kiểm nhận lại: ${reason}`,
      type: 'inbound_recount',
      link: '/warehousestaff/inbound-receipts',
      referenceType: 'InboundReceipt',
      referenceId: receipt._id,
      metadata: { recountCount: receipt.recountCount },
    });
  } catch (err) {
    console.error('[inboundReceipt] Lỗi gửi thông báo kiểm nhận lại:', err.message);
  }
};

// Quản lý kho duyệt phiếu hoặc yêu cầu nhân viên kiểm nhận lại
// Kiểm lại thì phải có lý do, số đã ghi vẫn giữ để nhân viên sửa
export const approveReceipt = async (receiptId, userId, payload = {}) => {
  const { decision, reason } = validateReceiptDecision(payload);
  const notReceivedMessage = 'Chỉ có thể duyệt hoặc yêu cầu kiểm nhận lại phiếu đã được nhân viên ghi nhận.';
  const now = new Date();
  const update = decision === 'recount'
    ? {
      $set: {
        status: RECEIPT_STATUS.AWAITING_RECEIVING,
        receivedBy: null,
        receivedAt: null,
        recountReason: reason,
        lastRecountAt: now,
        lastRecountBy: userId,
      },
      $inc: { recountCount: 1 },
    }
    : { $set: { status: RECEIPT_STATUS.APPROVED, approvedAt: now, approvedBy: userId } };
  // Phiếu có thể vừa bị hủy hoặc người khác xử lý rồi
  const updated = await InboundReceipt.findOneAndUpdate(
    { _id: receiptId, ...SUPPLIER_RECEIPT, status: RECEIPT_STATUS.RECEIVED },
    update,
    { returnDocument: 'after', runValidators: true },
  );
  if (!updated) {
    const exists = await InboundReceipt.exists({ _id: receiptId, ...SUPPLIER_RECEIPT });
    if (!exists) throw appError('Không tìm thấy phiếu nhập.', 404);
    throw appError(notReceivedMessage, 409);
  }
  if (decision === 'recount') await notifyRecount(updated, reason);
  return getInboundReceipt(receiptId);
};

// Xếp hàng lên kệ

const assertShelvesValid = async (receipt, toStore, session) => {
  const shelfIds = toStore.map((line) => line.storageId);
  const shelves = await StorageLocation.find({
    _id: { $in: shelfIds }, type: 'shelf', status: 'active', locationId: receipt.locationId,
  }).session(session).lean();
  if (shelves.length !== new Set(shelfIds).size) {
    throw appError('Một hoặc nhiều kệ không hợp lệ, ngừng hoạt động hoặc thuộc kho khác.', 400);
  }
};

// Kiểm tra kệ và kho còn đủ chỗ không, tính cả phiếu nhập khác đang mở
const assertReceiptCapacity = async (receipt, toStore, snapshot, session) => {
  const addedByStorage = new Map();
  for (const line of toStore) {
    addToStorageChain(addedByStorage, snapshot.storageById, String(line.storageId), line.quantity);
  }
  for (const storage of snapshot.storageLocations) {
    const id = String(storage._id);
    if (!addedByStorage.has(id)) continue;
    const used = snapshot.usedByStorage.get(id) || 0;
    const limit = capacityOf(storage.maxCapacity);
    if (used + addedByStorage.get(id) > limit) {
      throw appError(`Không đủ sức chứa tại ${storage.code}: còn ${Math.max(0, limit - used)} cái.`, 409);
    }
  }
  const otherCommitted = await getOpenCommitment(receipt.locationId, receipt._id, session);
  const locationLimit = capacityOf(snapshot.location.maxCapacity);
  if (snapshot.used + otherCommitted + sum(toStore, 'quantity') > locationLimit) {
    const left = Math.max(0, locationLimit - snapshot.used - otherCommitted);
    throw appError(`Không đủ sức chứa toàn kho: còn ${left} cái.`, 409);
  }
};

// Tạo món mới trên kệ và ghi lịch sử cho từng món
const storeOnShelf = async ({ receipt, line, sku, user, session }) => {
  const itemCodes = await generateItemCodes(sku, line.quantity, session);
  const docs = inboundItemDocs({ line, locationId: receipt.locationId, itemCodes });
  const created = await createItems(docs, session);
  await recordItemMovements(created, { ...inboundMovement(receipt, line, user), quantityChange: 1 }, session);
};

const inboundMovement = (receipt, line, user) => ({
  variantId: line.detail.variantId,
  locationId: receipt.locationId,
  storageId: line.storageId,
  movementType: 'inbound',
  referenceType: 'inbound_receipt',
  referenceId: receipt._id,
  createdBy: user._id,
});

const saveDetailAllocations = async (lines, session) => {
  for (const { detail, allocations, damagedAllocations } of lines) {
    await InboundReceiptDetail.findByIdAndUpdate(detail._id, {
      $set: {
        storageId: allocations.length === 1 ? allocations[0].storageId : null,
        storageAllocations: allocations,
        damagedStorageAllocations: damagedAllocations,
      },
    }, { session });
  }
};

// Nhân viên xếp hàng lên kệ, đây là lúc tồn kho được cộng
// Đổi trạng thái phiếu trước để không cộng tồn cho phiếu vừa bị hủy
export const putawayReceipt = async (receiptId, payload, user) => {
  const session = await mongoose.startSession();
  let forwarded = null;
  try {
    await session.withTransaction(async () => {
      // Nếu có người hủy cùng lúc thì chỉ một bên lưu được
      const receipt = await InboundReceipt.findOneAndUpdate(
        { _id: receiptId, ...SUPPLIER_RECEIPT, status: RECEIPT_STATUS.APPROVED },
        { $set: { status: RECEIPT_STATUS.COMPLETED, putawayBy: user._id, putawayAt: new Date() } },
        { returnDocument: 'after', session },
      );
      if (!receipt) throw appError('Chỉ có thể sắp xếp kho cho phiếu đã được duyệt.', 409);
      if (String(receipt.assignedStaffId) !== String(user._id)) throw appError(NOT_ASSIGNED_MESSAGE, 403);
      const details = await InboundReceiptDetail.find({ receiptId }).session(session);
      const allocations = validatePutaway(payload, details.map((item) => String(item._id)));
      const { lines, toStore } = buildPutawayPlan(details, allocations);
      const snapshot = await getPhysicalCapacity(receipt.locationId, session);
      await assertShelvesValid(receipt, toStore, session);
      await assertReceiptCapacity(receipt, toStore, snapshot, session);
      const variants = await ProductVariant.find({
        _id: { $in: toStore.map((line) => line.detail.variantId) },
      })
        .select('sku')
        .session(session)
        .lean();
      const skuByVariant = new Map(variants.map((variant) => [String(variant._id), variant.sku]));
      for (const line of toStore) {
        const sku = skuByVariant.get(String(line.detail.variantId));
        await storeOnShelf({ receipt, line, sku, user, session });
      }
      await saveDetailAllocations(lines, session);
      // Phiếu nhập cho yêu cầu bổ sung thì chuyển tiếp luôn cho chi nhánh xin
      if (receipt.forTransferId) {
        forwarded = await forwardReceiptToBranch({ receipt, receiptDetails: details, session });
      }
    });
  } finally {
    await session.endSession();
  }
  // Về thiếu thì báo quản lý kho điều phối lại phần còn thiếu
  await notifyRequestReopened(forwarded?.reopened);

  // Hàng đã vào kho nên tính lại trạng thái hết hàng
  await refreshStockStatusOfReceipt(receiptId, 'putaway');

  return getInboundReceipt(receiptId);
};

// Hủy

// Hủy phiếu chưa xếp kho, chưa cộng tồn nên không phải trừ lại
export const cancelInboundReceipt = async (receiptId, payload, user) => {
  if (!mongoose.isValidObjectId(receiptId)) throw appError('Mã phiếu nhập không hợp lệ.');
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được hủy phiếu nhập.', 403);
  const { reason } = validateCancelReason(payload);
  const session = await mongoose.startSession();
  let cancelledReceipt = null;
  let dropped = [];
  try {
    await session.withTransaction(async () => {
      const cancelled = await InboundReceipt.findOneAndUpdate(
        { _id: receiptId, ...SUPPLIER_RECEIPT, status: { $in: OPEN_STATUSES } },
        {
          $set: {
            status: RECEIPT_STATUS.CANCELLED,
            cancelledBy: user._id,
            cancelledAt: new Date(),
            cancelReason: reason,
          },
        },
        { returnDocument: 'after', session },
      );
      cancelledReceipt = cancelled;
      // Phiếu nhập cho yêu cầu bổ sung thì bỏ phần của nó khỏi yêu cầu
      if (cancelled) {
        dropped = await dropCancelledReceipt({ receipt: cancelled, user }, session);
        return;
      }
      const exists = await InboundReceipt.exists({ _id: receiptId, ...SUPPLIER_RECEIPT }).session(session);
      if (!exists) throw appError('Không tìm thấy phiếu nhập.', 404);
      throw appError(
        'Chỉ hủy được phiếu nhập đang chờ nhận, đã ghi nhận hoặc đã duyệt nhưng chưa xếp kho.',
        409,
      );
    });
  } finally {
    await session.endSession();
  }

  // Hàng không về nữa nên tính lại trạng thái hết hàng
  await refreshStockStatusOfReceipt(receiptId, 'hủy phiếu nhập');
  await notifyShortageReceiptCancelled(cancelledReceipt, dropped);

  return getInboundReceipt(receiptId);
};
