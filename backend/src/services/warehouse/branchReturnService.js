// Trả hàng từ chi nhánh về kho tổng
// Các bước: requested, approved, shipped, receipt_submitted, receipt_approved, completed
// Chi nhánh chọn món và gửi hàng, quản lý kho duyệt, nhân viên kho nhận rồi xếp lên kệ
// Món được giữ ngay khi tạo phiếu, gửi hàng thì trừ tồn chi nhánh, xếp kệ xong mới cộng vào kho tổng
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { Shop } from '../../models/shop/Shop.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import User from '../../models/system/User.js';
import { recordStockMovement } from './inventoryLedgerService.js';
import { openTransferDiscrepancies } from './stockDiscrepancyService.js';
import { lockItems, moveItem, moveItems } from './itemStateService.js';
import { refillOrderHolds } from './orderStockService.js';
import { getAvailable } from './balanceQueryService.js';
import {
  assertReturnItems, dispatchChangeOf, parseNeedsServiceReason, parseReturnLines, splitReturnItemIds,
} from './branchReturnRules.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import {
  WAREHOUSE_STAFF_ROLE_PATTERN,
  isBranchManager,
  isBranchManagerOrAdmin,
  isSameUser,
  isWarehouseManagerOrAdmin,
  isWarehouseStaff,
} from './shared/roles.js';
import { getCentralWarehouse } from './shared/locations.js';
import { addToStorageChain, capacitySnapshot } from './shared/capacity.js';
import { parsePaging } from './shared/pagination.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import { validateCancelReason } from '../../validations/warehouse/stockTransferValidation.js';

export const RETURN_STATUS = {
  REQUESTED: 'requested',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  SHIPPED: 'shipped',
  RECEIPT_SUBMITTED: 'receipt_submitted',
  RECEIPT_APPROVED: 'receipt_approved',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
};
const LISTABLE_STATUSES = Object.values(RETURN_STATUS);
const RETURN_DIRECTION = { direction: 'branch_to_central' };
const NOT_ASSIGNED_MESSAGE = 'Phiếu này chưa được giao cho bạn.';

/**
 * Kiểm tra giá trị có phải đối tượng thuần khác null và không phải mảng
 */
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/**
 * Kiểm tra giá trị là số nguyên đạt ngưỡng tối thiểu và báo lỗi nếu sai
 */
const integer = (value, label, min = 0) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min) {
    throw appError(`${label} phải là số nguyên từ ${min} trở lên.`);
  }
  return number;
};
/**
 * Nối thêm một dòng ghi chú kèm nhãn vào cuối ghi chú hiện tại
 */
const appendNote = (current, label, note) => `${current || ''}\n${label}: ${String(note).trim()}`.trim();

const population = [
  {
    path: 'fromLocationId',
    select: 'code name type shopId',
    populate: { path: 'shopId', select: 'name managerId' },
  },
  { path: 'toLocationId', select: 'code name type' },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'assignedStaffId', select: 'FullName Email' },
  { path: 'approvedBy', select: 'FullName Email' },
  { path: 'receiptApprovedBy', select: 'FullName Email' },
  { path: 'shippedBy', select: 'FullName Email' },
  { path: 'receivedBy', select: 'FullName Email' },
];

// Lấy chi tiết của một hoặc nhiều phiếu
const findDetails = (ids) => StockTransferDetail.find({ transferId: { $in: ids } })
  .sort({ createdAt: 1 })
  .populate({
    path: 'variantId',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'name productCode' },
  })
  .populate('itemIds', 'itemCode serialNumber status')
  .populate('receivedItemIds', 'itemCode serialNumber status')
  .populate('damagedItemIds', 'itemCode serialNumber status')
  .populate('putawayAllocations.storageId', 'code name type')
  .populate('discrepancyId', 'discrepancyCode status quantityMissing quantityResolved');

// Quyền và đọc phiếu

const branchLocationFor = async (branchId, user) => {
  const shops = await Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .select('_id')
    .lean();
  if (!shops.some((shop) => String(shop._id) === String(branchId))) {
    throw appError('Chi nhánh không thuộc quyền quản lý của bạn.', 403);
  }
  const locations = await InventoryLocation.find({ shopId: branchId, type: 'store', status: 'active' })
    .select('_id shopId code name')
    .lean();
  if (locations.length !== 1) throw appError('Chi nhánh phải có đúng một kho cửa hàng đang hoạt động.', 409);
  return locations[0];
};

/**
 * Kiểm tra quyền xem phiếu trả hàng cho kho tổng, nhân viên hoặc quản lý chi nhánh
 */
const assertBranchAccess = async (transfer, user) => {
  if (isWarehouseManagerOrAdmin(user)) return;
  if (isWarehouseStaff(user) && isSameUser(transfer.assignedStaffId, user)) return;
  if (!isBranchManagerOrAdmin(user)) throw appError('Bạn không có quyền xem phiếu trả hàng.', 403);
  const branch = await InventoryLocation.findById(transfer.fromLocationId)
    .populate('shopId', 'managerId status isDeleted')
    .lean();
  const shop = branch?.shopId;
  const owned = shop
    && shop.status === 'ACTIVE'
    && !shop.isDeleted
    && String(shop.managerId) === String(user._id);
  if (!owned) throw appError('Phiếu không thuộc chi nhánh bạn quản lý.', 403);
};

/**
 * Xác minh nhân viên kho chỉ thao tác trên phiếu trả hàng được phân công cho mình
 */
const assertAssignedStaff = (transfer, user) => {
  if (isWarehouseStaff(user) && !isSameUser(transfer.assignedStaffId, user)) {
    throw appError(NOT_ASSIGNED_MESSAGE, 403);
  }
};

// Xem chi tiết phiếu trả hàng
export const getBranchReturn = async (id, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  const transfer = await StockTransfer.findOne({ _id: id, ...RETURN_DIRECTION }).populate(population);
  if (!transfer) throw appError('Không tìm thấy phiếu trả hàng.', 404);
  await assertBranchAccess(transfer, user);
  return { ...transfer.toObject(), items: await findDetails([id]) };
};

// Lấy phiếu đang ở đúng bước cần xử lý, không đúng thì báo lỗi
const loadReturnInStatus = async (id, status, session, message) => {
  const transfer = await StockTransfer.findOne({ _id: id, ...RETURN_DIRECTION, status }).session(session);
  if (!transfer) throw appError(message, 409);
  return transfer;
};

// Danh sách

const scopeFilterFor = async (user) => {
  if (isWarehouseStaff(user)) return { assignedStaffId: user._id };
  if (isWarehouseManagerOrAdmin(user)) return {};
  if (!isBranchManagerOrAdmin(user)) throw appError('Bạn không có quyền xem phiếu trả hàng.', 403);
  const shops = await Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .distinct('_id');
  return { fromLocationId: { $in: await InventoryLocation.find({ shopId: { $in: shops }, type: 'store' })
    .distinct('_id') } };
};

// Danh sách phiếu trả hàng, có gửi page hoặc limit thì mới phân trang
export const listBranchReturns = async (user, query = {}) => {
  const filter = { ...RETURN_DIRECTION };
  if (query.status && LISTABLE_STATUSES.includes(query.status)) filter.status = query.status;
  const scopeFilter = await scopeFilterFor(user);
  Object.assign(filter, scopeFilter);
  const searchFilter = await buildSearchFilter(query.search, {
    codeField: 'transferCode',
    locationFields: ['fromLocationId', 'toLocationId'],
    userFields: ['createdBy', 'assignedStaffId'],
  });
  return listSlips({
    Model: StockTransfer,
    filter: andFilter(filter, searchFilter),
    /**
     * Nạp các trường tham chiếu liên quan cho truy vấn danh sách phiếu trả hàng chi nhánh
     */
    decorate: (find) => find.populate(population),
    paging: parsePaging(query),
    attachDetails: { findDetails, parentField: 'transferId' },
    summary: {
      DetailModel: StockTransferDetail,
      parentField: 'transferId',
      quantityField: 'quantityRequested',
    },
  });
};

// Danh sách nhân viên kho để giao việc
export const listBranchReturnStaff = () => User.find({
  Role: WAREHOUSE_STAFF_ROLE_PATTERN,
  Status: /^active$/i,
})
  .select('FullName Email')
  .sort({ FullName: 1 })
  .lean();

// Tạo phiếu

const assertVariantsActive = (variants, expectedCount) => {
  /**
   * Kiểm tra biến thể thiếu sản phẩm cha, ngừng kinh doanh hoặc đã bị xóa
   */
  const inactive = (variant) =>
    !variant.productId || variant.productId.status !== 'active' || variant.productId.isDeleted;
  if (variants.length !== expectedCount || variants.some(inactive)) {
    throw appError('Có biến thể không tồn tại hoặc đã ngừng kinh doanh.');
  }
};

// Các món đang nằm trong phiếu trả khác chưa gửi
const busyReturnItemIds = async (locationId, session) => {
  const openIds = await StockTransfer.find({
    ...RETURN_DIRECTION, fromLocationId: locationId, status: {
      $in: [RETURN_STATUS.REQUESTED, RETURN_STATUS.APPROVED],
    },
  }).distinct('_id').session(session);
  if (!openIds.length) return new Set();
  const details = await StockTransferDetail.find({ transferId: { $in: openIds } })
    .select('itemIds')
    .session(session)
    .lean();
  return new Set(details.flatMap((detail) => (detail.itemIds || []).map(String)));
};

// Giữ các món của một dòng, món cần xử lý thì chỉ khóa chứ không đổi trạng thái
// Phải kiểm tra tồn vì có thể một phần hàng đã dành cho đơn của khách
const holdReturnLine = async ({ branch, line, itemById, transferId, session }) => {
  const items = line.itemIds.map((itemId) => itemById.get(itemId));
  const availableItems = items.filter((item) => item.status === 'available');
  const needsServiceItems = items.filter((item) => item.status === 'unavailable');
  if (availableItems.length) {
    const available = await getAvailable({ locationId: branch._id, variantId: line.variantId }, session);
    if (available < availableItems.length) {
      throw appError(
        `Chi nhánh chỉ còn ${available} món khả dụng để trả (phần còn lại đang giữ cho đơn hàng).`,
        409,
      );
    }
  }
  const needsServiceItemIds = needsServiceItems.map((item) => item._id);
  await lockItems(needsServiceItems, session);
  await moveItems(availableItems, {
    status: 'reserved', hold: 1, heldBy: { type: 'branch_return', id: transferId },
  }, session);
  return { ...line, needsServiceItemIds };
};

// Quản lý chi nhánh tạo phiếu trả, món được giữ luôn
export const createBranchReturn = async (payload, user) => {
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý chi nhánh mới được tạo phiếu trả hàng.', 403);
  }
  const lines = parseReturnLines(payload);
  const [branch, central, variants] = await Promise.all([
    branchLocationFor(payload.branchId, user),
    getCentralWarehouse(null, {
      select: '_id code name',
      message: 'Hệ thống cần có đúng một kho tổng đang hoạt động.',
    }),
    ProductVariant.find({ _id: { $in: lines.map((line) => line.variantId) }, status: 'active' })
      .populate('productId', 'status isDeleted')
      .lean(),
  ]);
  assertVariantsActive(variants, lines.length);
  const session = await mongoose.startSession();
  let transferId;
  try {
    await session.withTransaction(async () => {
      const items = await InventoryItem.find({ _id: { $in: lines.flatMap((line) => line.itemIds) } })
        .session(session)
        .lean();
      const itemById = new Map(items.map((item) => [String(item._id), item]));
      const busyItemIds = await busyReturnItemIds(branch._id, session);
      assertReturnItems(lines, { itemById, locationId: branch._id, busyItemIds });
      const [transfer] = await StockTransfer.create([{
        transferCode: makeCode('TH'),
        ...RETURN_DIRECTION,
        fromLocationId: branch._id,
        toLocationId: central._id,
        createdBy: user._id,
        status: RETURN_STATUS.REQUESTED,
        note: String(payload.note || '').trim().slice(0, 1000),
      }], { session });
      transferId = transfer._id;
      const details = [];
      for (const line of lines) {
        const detail = await holdReturnLine({ branch, line, itemById, transferId, session });
        details.push(detail);
      }
      await StockTransferDetail.insertMany(details.map((detail) => ({ transferId, ...detail })), { session });
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(transferId, user);
};

// Món của phiếu chưa gửi

// Các món vẫn đang chờ gửi đúng như lúc tạo phiếu
const findWaitingItems = (transfer, detail, session) => {
  const { heldIds, needsServiceIds } = splitReturnItemIds(detail);
  return InventoryItem.find({
    locationId: transfer.fromLocationId,
    variantId: detail.variantId,
    $or: [
      { _id: { $in: heldIds }, status: 'reserved' },
      { _id: { $in: needsServiceIds }, status: 'unavailable' },
    ],
  }).session(session);
};

// Nhả món khi phiếu bị từ chối hoặc hủy, món cần xử lý thì để nguyên
const releaseReturnItems = async (transfer, session) => {
  const details = await StockTransferDetail.find({ transferId: transfer._id }).session(session);
  for (const detail of details) {
    const waiting = await findWaitingItems(transfer, detail, session);
    await moveItems(
      waiting.filter((item) => item.status === 'reserved'),
      { status: 'available', hold: -1 },
      session,
    );
  }
  // Món về lại chi nhánh thì giữ cho đơn thuê đang chờ (TASK-032 B5)
  await refillOrderHolds({ locationId: transfer.fromLocationId, variantIds: details.map((detail) => detail.variantId) }, session);
};

// Duyệt phiếu

const rejectReturn = async (transfer, payload, user, session) => {
  await releaseReturnItems(transfer, session);
  transfer.status = RETURN_STATUS.REJECTED;
  transfer.approvedBy = user._id;
  transfer.approvedAt = new Date();
  if (payload.note) transfer.note = appendNote(transfer.note, 'Từ chối', payload.note);
  await transfer.save({ session });
};

/**
 * Tìm nhân viên kho tổng đang hoạt động theo ID và báo lỗi nếu không hợp lệ
 */
const loadReturnStaffOrThrow = async (staffId, session) => {
  if (!mongoose.isValidObjectId(staffId)) throw appError('Chọn nhân viên kho tổng phụ trách nhận hàng.');
  const staff = await User.findOne({ _id: staffId, Role: WAREHOUSE_STAFF_ROLE_PATTERN, Status: /^active$/i })
    .session(session);
  if (!staff) throw appError('Nhân viên kho không tồn tại hoặc đã ngừng hoạt động.');
  return staff;
};

// Duyệt hết các món trong phiếu, món nào đã thay đổi thì không cho duyệt
const approveReturnLines = async (transfer, session) => {
  const details = await StockTransferDetail.find({ transferId: transfer._id }).session(session);
  if (!details.length || details.some((detail) => !detail.itemIds?.length)) {
    throw appError(
      'Phiếu tạo trước khi chọn đích danh món nên không duyệt được. '
        + 'Hãy từ chối hoặc hủy để chi nhánh tạo lại.',
      409,
    );
  }
  for (const detail of details) {
    const waiting = await findWaitingItems(transfer, detail, session);
    if (waiting.length !== detail.itemIds.length) {
      throw appError('Một số món trong phiếu đã thay đổi trạng thái hoặc vị trí, không thể duyệt.', 409);
    }
    detail.quantityApproved = detail.quantityRequested;
    await detail.save({ session });
  }
};

// Quản lý kho duyệt hoặc từ chối cả phiếu, không duyệt từng phần
export const decideBranchReturn = async (id, payload, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho tổng mới được duyệt phiếu trả.', 403);
  if (!['approve', 'reject'].includes(payload?.decision)) throw appError('Quyết định duyệt không hợp lệ.');
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await loadReturnInStatus(
        id,
        RETURN_STATUS.REQUESTED,
        session,
        'Phiếu không còn ở trạng thái chờ duyệt.',
      );
      if (payload.decision === 'reject') {
        await rejectReturn(transfer, payload, user, session);
        return;
      }
      const staff = await loadReturnStaffOrThrow(payload.assignedStaffId, session);
      await approveReturnLines(transfer, session);
      transfer.status = RETURN_STATUS.APPROVED;
      transfer.assignedStaffId = staff._id;
      transfer.approvedBy = user._id;
      transfer.approvedAt = new Date();
      if (payload.note) transfer.note = appendNote(transfer.note, 'Duyệt', payload.note);
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(id, user);
};

// Gửi hàng / hủy

const transferOutMovement = (transfer, detail, user, extra) => ({
  variantId: detail.variantId,
  locationId: transfer.fromLocationId,
  movementType: 'transfer_out',
  referenceType: 'stock_transfer',
  referenceId: transfer._id,
  createdBy: user._id,
  ...extra,
});

// Chuyển món sang đang vận chuyển và trừ tồn chi nhánh
const dispatchReturnItems = async ({ transfer, detail, quantity, user, session }) => {
  const waiting = await findWaitingItems(transfer, detail, session);
  if (waiting.length !== quantity) {
    throw appError('Một số món đã thay đổi trạng thái, không thể gửi phiếu.', 409);
  }
  await moveItems(waiting, dispatchChangeOf, session);
  for (const item of waiting) {
    await recordStockMovement(
      transferOutMovement(transfer, detail, user, { itemId: item._id, quantityChange: -1 }),
      session,
    );
  }
};

// Chi nhánh xác nhận đã gửi hàng về kho tổng
export const dispatchBranchReturn = async (id, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý chi nhánh mới xác nhận gửi hàng về kho tổng.', 403);
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await loadReturnInStatus(
        id,
        RETURN_STATUS.APPROVED,
        session,
        'Phiếu chưa được duyệt hoặc đã gửi hàng.',
      );
      await assertBranchAccess(transfer, user);
      const details = await StockTransferDetail.find({ transferId: id }).session(session);
      for (const detail of details) {
        const quantity = detail.quantityApproved || 0;
        if (!quantity) continue;
        await dispatchReturnItems({ transfer, detail, quantity, user, session });
        detail.quantityShipped = quantity;
        await detail.save({ session });
      }
      transfer.status = RETURN_STATUS.SHIPPED;
      transfer.shippedBy = user._id;
      transfer.shippedAt = new Date();
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(id, user);
};

// Gửi hàng rồi thì không hủy được nữa
export const CANCELLABLE_RETURN_STATUSES = Object.freeze([RETURN_STATUS.REQUESTED, RETURN_STATUS.APPROVED]);

// Quản lý kho hủy được mọi phiếu, quản lý chi nhánh chỉ hủy phiếu của mình
const assertCanCancelReturn = async (transfer, user) => {
  if (isWarehouseManagerOrAdmin(user)) return;
  if (!isBranchManager(user)) {
    throw appError('Chỉ quản lý chi nhánh tạo phiếu hoặc quản lý kho mới được hủy phiếu trả hàng.', 403);
  }
  if (!isSameUser(transfer.createdBy, user)) {
    throw appError('Chỉ quản lý chi nhánh đã tạo phiếu mới được hủy phiếu này.', 403);
  }
  await assertBranchAccess(transfer, user);
};

// Hủy phiếu khi chưa gửi hàng và nhả lại các món đang giữ
export const cancelBranchReturn = async (id, payload, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  const { reason } = validateCancelReason(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const current = await StockTransfer.findOne({ _id: id, ...RETURN_DIRECTION }).session(session);
      if (!current) throw appError('Không tìm thấy phiếu trả hàng.', 404);
      await assertCanCancelReturn(current, user);
      const previous = await StockTransfer.findOneAndUpdate(
        { _id: id, ...RETURN_DIRECTION, status: { $in: CANCELLABLE_RETURN_STATUSES } },
        {
          $set: {
            status: RETURN_STATUS.CANCELLED,
            cancelledBy: user._id,
            cancelledAt: new Date(),
            cancelReason: reason,
          },
        },
        { returnDocument: 'before', session },
      );
      if (!previous) {
        throw appError('Chỉ hủy được phiếu trả đang chờ duyệt hoặc đã duyệt nhưng chưa gửi hàng.', 409);
      }
      await releaseReturnItems(previous, session);
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(id, user);
};

// Chi nhánh báo món cần xử lý

// Món phải thuộc chi nhánh mà người này quản lý
const assertManagesItem = async (item, user, session) => {
  const location = await InventoryLocation.findById(item.locationId)
    .select('type shopId')
    .session(session)
    .lean();
  const owned = location?.type === 'store' && location.shopId && await Shop.exists({
    _id: location.shopId, managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true },
  }).session(session);
  if (!owned) throw appError('Món hàng không thuộc chi nhánh bạn quản lý.', 403);
};

// Chi nhánh báo một món cần xử lý, món sẽ không dùng được nữa
// Lý do lưu vào lịch sử của món
export const markItemNeedsService = async (itemId, payload, user) => {
  if (!isBranchManager(user)) throw appError('Chỉ quản lý chi nhánh mới được báo món cần xử lý.', 403);
  if (!mongoose.isValidObjectId(itemId)) throw appError('Mã món hàng không hợp lệ.');
  const reason = parseNeedsServiceReason(payload);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const item = await InventoryItem.findById(itemId).session(session).lean();
      if (!item) throw appError('Không tìm thấy món hàng.', 404);
      await assertManagesItem(item, user, session);
      if (item.status !== 'available') throw appError('Chỉ báo cần xử lý cho món đang sẵn sàng.', 409);
      const available = await getAvailable(
        { locationId: item.locationId, variantId: item.variantId },
        session,
      );
      if (available < 1) {
        throw appError(
          'Mọi món sẵn sàng của biến thể này đã được giữ cho đơn hàng, chưa thể báo cần xử lý.',
          409,
        );
      }
      await moveItem(item, { status: 'unavailable' }, session);
      await recordStockMovement({
        variantId: item.variantId,
        itemId: item._id,
        locationId: item.locationId,
        storageId: item.storageId || null,
        movementType: 'adjustment',
        quantityChange: 0,
        note: reason,
        createdBy: user._id,
      }, session);
      result = { _id: item._id, itemCode: item.itemCode, status: 'unavailable' };
    });
  } finally {
    await session.endSession();
  }
  return result;
};

// Kiểm nhận tại kho tổng

// Ghép dữ liệu gửi lên với từng dòng của phiếu
const readLinesByDetail = (payload, details, invalidMessage, incompleteMessage) => {
  const lines = Array.isArray(payload?.items) ? payload.items : [];
  if (lines.some((line) => !isRecord(line) || !mongoose.isValidObjectId(line.detailId))) {
    throw appError(invalidMessage);
  }
  const byId = new Map(lines.map((line) => [String(line.detailId), line]));
  if (byId.size !== details.length || details.some((detail) => !byId.has(String(detail._id)))) {
    throw appError(incompleteMessage);
  }
  return byId;
};

// Kiểm tra danh sách món nhận và món hỏng
const readReceivedItemIds = (line, detail, quantityReceived, quantityDamaged) => {
  const receivedRaw = line.receivedItemIds ?? [];
  const damagedRaw = line.damagedItemIds ?? [];
  if (!Array.isArray(receivedRaw) || !Array.isArray(damagedRaw)) {
    throw appError('Danh sách món nhận/hỏng không hợp lệ.');
  }
  const receivedIds = [...new Set(receivedRaw.map(String))];
  const damagedIds = [...new Set(damagedRaw.map(String))];
  if (receivedIds.length !== receivedRaw.length || damagedIds.length !== damagedRaw.length) {
    throw appError('Danh sách món hàng không được trùng.');
  }
  const shippedIds = new Set((detail.itemIds || []).map(String));
  if (receivedIds.length !== quantityReceived || receivedIds.some((itemId) => !shippedIds.has(itemId))) {
    throw appError('Danh sách món nhận không khớp số lượng đã gửi.');
  }
  if (damagedIds.length !== quantityDamaged || damagedIds.some((itemId) => !receivedIds.includes(itemId))) {
    throw appError('Danh sách món hỏng không khớp số lượng nhận.');
  }
  return { receivedIds, damagedIds };
};

/**
 * Kiểm tra số lượng nhận, hàng hỏng và lưu danh sách món nhận cho dòng phiếu trả
 */
const recordReceiptLine = async ({ detail, line, session }) => {
  const quantityReceived = integer(line.quantityReceived, 'Số lượng nhận');
  const quantityDamaged = integer(line.quantityDamaged || 0, 'Số lượng hỏng');
  if (quantityReceived > detail.quantityShipped || quantityDamaged > quantityReceived) {
    throw appError('Số lượng nhận hoặc hỏng vượt số lượng đã gửi.');
  }
  const { receivedIds, damagedIds } = readReceivedItemIds(line, detail, quantityReceived, quantityDamaged);
  detail.receivedItemIds = receivedIds;
  detail.damagedItemIds = damagedIds;
  detail.quantityReceived = quantityReceived;
  detail.quantityDamaged = quantityDamaged;
  detail.quantityMissing = detail.quantityShipped - quantityReceived;
  await detail.save({ session });
};

// Nhân viên kho ghi số nhận thực tế, lúc này chưa cộng tồn
export const submitBranchReturnReceipt = async (id, payload, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  if (!(isWarehouseStaff(user) || isWarehouseManagerOrAdmin(user))) {
    throw appError('Chỉ nhân viên kho tổng mới ghi nhận hàng trả. ', 403);
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await loadReturnInStatus(
        id,
        RETURN_STATUS.SHIPPED,
        session,
        'Phiếu chưa được gửi từ chi nhánh hoặc đã ghi nhận.',
      );
      assertAssignedStaff(transfer, user);
      const details = await StockTransferDetail.find({ transferId: id }).session(session);
      const byId = readLinesByDetail(
        payload,
        details,
        'Dòng nhận hàng không hợp lệ.',
        'Cần ghi nhận đầy đủ các dòng hàng trong phiếu.',
      );
      for (const detail of details) {
        const line = byId.get(String(detail._id));
        await recordReceiptLine({ detail, line, session });
      }
      transfer.status = RETURN_STATUS.RECEIPT_SUBMITTED;
      transfer.receivedBy = user._id;
      transfer.receivedAt = new Date();
      transfer.receiptApprovedBy = null;
      transfer.receiptApprovedAt = null;
      if (payload.note) transfer.note = appendNote(transfer.note, 'Ghi nhận nhận hàng', payload.note);
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(id, user);
};

// Xóa kết quả đã ghi để nhân viên kiểm lại
const resetReceiptResult = async (transfer, id) => {
  transfer.status = RETURN_STATUS.SHIPPED;
  transfer.receivedBy = null;
  transfer.receivedAt = null;
  const details = await StockTransferDetail.find({ transferId: id });
  for (const detail of details) {
    detail.quantityReceived = 0;
    detail.quantityDamaged = 0;
    detail.quantityMissing = 0;
    detail.receivedItemIds = [];
    detail.damagedItemIds = [];
    await detail.save();
  }
};

// Quản lý kho duyệt kết quả kiểm nhận hoặc yêu cầu kiểm lại
export const decideBranchReturnReceipt = async (id, payload, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho tổng mới duyệt kết quả nhận hàng.', 403);
  }
  if (!['approve', 'reject'].includes(payload?.decision)) throw appError('Quyết định duyệt không hợp lệ.');
  const transfer = await StockTransfer.findOne({
    _id: id,
    ...RETURN_DIRECTION,
    status: RETURN_STATUS.RECEIPT_SUBMITTED,
  });
  if (!transfer) throw appError('Phiếu chưa có kết quả nhận hàng chờ duyệt.', 409);
  const approve = payload.decision === 'approve';
  if (approve) transfer.status = RETURN_STATUS.RECEIPT_APPROVED;
  else await resetReceiptResult(transfer, id);
  transfer.receiptApprovedBy = user._id;
  transfer.receiptApprovedAt = new Date();
  if (payload.note) {
    transfer.note = appendNote(
      transfer.note,
      approve ? 'Duyệt nhận hàng' : 'Yêu cầu kiểm nhận lại',
      payload.note,
    );
  }
  await transfer.save();
  return getBranchReturn(id, user);
};

// Xếp hàng lên kệ

// Kiểm tra kệ và các món được xếp vào kệ đó
const checkPutawayAllocation = ({ allocation, detail, snapshot }) => {
  if (!mongoose.isValidObjectId(allocation.storageId)) throw appError('Chọn kệ hợp lệ trong kho tổng.');
  const rawItemIds = allocation.itemIds ?? [];
  if (!Array.isArray(rawItemIds)) throw appError('Danh sách món hàng theo kệ không hợp lệ.');
  const storage = snapshot.storageById.get(String(allocation.storageId));
  if (!storage || storage.type !== 'shelf' || storage.status !== 'active') {
    throw appError('Vị trí xếp phải là kệ đang hoạt động thuộc kho tổng.');
  }
  const ids = [...new Set(rawItemIds.map(String))];
  if (ids.length !== rawItemIds.length) throw appError('Món hàng không được phân bổ trùng kệ.');
  const received = detail.receivedItemIds.map(String);
  const damaged = detail.damagedItemIds.map(String);
  const wrongItem = ids.some((itemId) => !received.includes(itemId) || damaged.includes(itemId));
  if (ids.length !== allocation.quantity || wrongItem) {
    throw appError('Chọn đúng số món đạt chất lượng cho từng kệ.');
  }
  return { storage, itemIds: ids };
};

// Kiểm tra cách xếp của một dòng và tính số hàng thêm vào từng kệ
const planPutawayLine = ({ detail, line, sku, snapshot, storageAdds }) => {
  if (!Array.isArray(line.allocations)) throw appError('Danh sách vị trí xếp hàng không hợp lệ.');
  if (line.allocations.some((allocation) => !isRecord(allocation))) {
    throw appError('Phân bổ kệ không hợp lệ.');
  }
  const accepted = detail.quantityReceived - detail.quantityDamaged;
  const allocated = line.allocations.reduce((sum, row) => sum + integer(row.quantity, 'Số lượng xếp', 1), 0);
  if (allocated !== accepted) {
    throw appError(`Số lượng phân bổ cho ${sku || 'mặt hàng'} phải bằng số lượng hàng đạt (${accepted}).`);
  }
  const assignedItems = [];
  for (const allocation of line.allocations) {
    const { storage, itemIds } = checkPutawayAllocation({ allocation, detail, snapshot });
    assignedItems.push(...itemIds);
    addToStorageChain(storageAdds, snapshot.storageById, String(storage._id), allocation.quantity);
  }
  if (new Set(assignedItems).size !== assignedItems.length || assignedItems.length !== accepted) {
    throw appError('Mỗi món đạt chất lượng cần được gán đúng một kệ.');
  }
  detail.putawayAllocations = line.allocations.map((row) => ({
    storageId: row.storageId,
    quantity: Number(row.quantity),
    itemIds: row.itemIds || [],
  }));
};

// Kệ và các cấp cha còn đủ chỗ cho hàng trả về
const assertPutawayCapacity = (snapshot, storageAdds) => {
  for (const [storageId, added] of storageAdds) {
    const storage = snapshot.storageById.get(storageId);
    const used = snapshot.usedWithAncestors.get(storageId) || 0;
    if (storage?.maxCapacity != null && used + added > storage.maxCapacity) {
      throw appError(`Không đủ sức chứa tại ${storage.code}.`, 409);
    }
  }
};

/**
 * Tạo dữ liệu biến động nhập chuyển kho cho dòng phiếu trả hàng về kho tổng
 */
const transferInMovement = (transfer, detail, user, extra) => ({
  variantId: detail.variantId,
  locationId: transfer.toLocationId,
  movementType: 'transfer_in',
  referenceType: 'stock_transfer',
  referenceId: transfer._id,
  createdBy: user._id,
  ...extra,
});

// Đưa món vào kho tổng, món tốt lên kệ còn món hỏng thì không có kệ
const putawayReturnItems = async ({ transfer, detail, line, user, session }) => {
  const shelfByItem = new Map(
    line.allocations.flatMap((row) => (row.itemIds || []).map((itemId) => [String(itemId), row.storageId])),
  );
  const received = new Set(detail.receivedItemIds.map(String));
  const damaged = new Set(detail.damagedItemIds.map(String));
  for (const itemId of received) {
    const item = await InventoryItem.findOne({
      _id: itemId,
      status: 'in_transit',
      locationId: transfer.fromLocationId,
    })
      .session(session);
    if (!item) throw appError('Một món hàng không còn ở trạng thái đang điều chuyển.', 409);
    let change = {
      locationId: transfer.toLocationId,
      storageId: shelfByItem.get(itemId),
      status: 'available',
    };
    if (damaged.has(itemId)) {
      change = { locationId: transfer.toLocationId, storageId: null, status: 'unavailable' };
    }
    await moveItem(item, change, session);
    await recordStockMovement(transferInMovement(transfer, detail, user, {
      itemId: item._id, storageId: item.storageId, quantityChange: 1,
    }), session);
  }
};

// Xếp hàng trả về lên kệ, kiểm tra đủ chỗ rồi mới đổi món
// Dòng nào thiếu hàng thì mở phiếu chênh lệch
export const putawayBranchReturn = async (id, payload, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu trả hàng không hợp lệ.');
  if (!(isWarehouseStaff(user) || isWarehouseManagerOrAdmin(user))) {
    throw appError('Bạn không có quyền xếp hàng trả vào kho.', 403);
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await loadReturnInStatus(
        id,
        RETURN_STATUS.RECEIPT_APPROVED,
        session,
        'Kết quả nhận hàng chưa được quản lý kho duyệt.',
      );
      assertAssignedStaff(transfer, user);
      const details = await StockTransferDetail.find({ transferId: id }).session(session);
      const byId = readLinesByDetail(
        payload,
        details,
        'Dòng phân bổ vị trí không hợp lệ.',
        'Cần phân bổ vị trí cho toàn bộ mặt hàng.',
      );
      const snapshot = await capacitySnapshot(transfer.toLocationId, session, transfer._id);
      if (!snapshot.location) throw appError('Không tìm thấy kho tổng.', 404);
      const variants = await ProductVariant.find({ _id: { $in: details.map((detail) => detail.variantId) } })
        .select('sku')
        .session(session)
        .lean();
      const skuById = new Map(variants.map((variant) => [String(variant._id), variant.sku]));
      const storageAdds = new Map();
      for (const detail of details) {
        const line = byId.get(String(detail._id));
        planPutawayLine({ detail, line, sku: skuById.get(String(detail.variantId)), snapshot, storageAdds });
      }
      assertPutawayCapacity(snapshot, storageAdds);
      for (const detail of details) {
        await putawayReturnItems({ transfer, detail, line: byId.get(String(detail._id)), user, session });
        await detail.save({ session });
      }
      await openTransferDiscrepancies({ transfer, details, user, session });
      transfer.status = RETURN_STATUS.COMPLETED;
      transfer.putawayBy = user._id;
      transfer.putawayAt = new Date();
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getBranchReturn(id, user);
};
