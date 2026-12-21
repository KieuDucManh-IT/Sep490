// Phiếu chênh lệch khi điều chuyển bị thiếu hàng
// Các bước: open, partially_resolved, resolved
// Phiếu tự mở khi nhận thiếu, quản lý kho sẽ kết luận là tìm thấy hay mất
// Trong lúc chờ thì món vẫn là đang vận chuyển
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import { StockDiscrepancy } from '../../models/warehouse/transfer/StockDiscrepancy.js';
import {
  discrepancyStatuses,
  validateResolveDiscrepancy,
} from '../../validations/warehouse/stockDiscrepancyValidation.js';
import { recordStockMovement } from './inventoryLedgerService.js';
import { moveItem, moveItems } from './itemStateService.js';
import { refillOrderHolds } from './orderStockService.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import { isBranchManager, isWarehouseManagerOrAdmin } from './shared/roles.js';
import { getCentralWarehouse } from './shared/locations.js';
import { capacitySnapshot } from './shared/capacity.js';
import { parsePaging } from './shared/pagination.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';

export const DISCREPANCY_STATUS = {
  OPEN: 'open',
  PARTIALLY_RESOLVED: 'partially_resolved',
  RESOLVED: 'resolved',
};
const UNRESOLVED_STATUSES = [DISCREPANCY_STATUS.OPEN, DISCREPANCY_STATUS.PARTIALLY_RESOLVED];
// Lọc các phiếu chưa kết luận xong
const PENDING_FILTER = 'pending';

/**
 * Trích xuất chuỗi định danh từ đối tượng bản ghi hoặc giá trị ID
 */
const idOf = (value) => String(value?._id || value || '');

const population = [
  { path: 'transferId', select: 'transferCode direction status' },
  { path: 'fromLocationId', select: 'code name type' },
  { path: 'toLocationId', select: 'code name type' },
  {
    path: 'variantId',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'productCode name' },
  },
  { path: 'itemIds', select: 'itemCode serialNumber status locationId storageId' },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'resolutions.resolvedBy', select: 'FullName Email' },
  { path: 'resolutions.targetLocationId', select: 'code name type' },
  { path: 'resolutions.targetStorageId', select: 'code name type' },
  { path: 'resolutions.itemIds', select: 'itemCode serialNumber' },
];

// Mở phiếu khi nhận thiếu

// Món đã xuất mà không thấy trong danh sách nhận
const findMissingItems = async (detail, missing, session) => {
  const received = new Set((detail.receivedItemIds || []).map(String));
  const missingIds = (detail.itemIds || []).map(String).filter((id) => !received.has(id));
  const items = await InventoryItem.find({ _id: { $in: missingIds }, status: 'in_transit' })
    .select('_id')
    .session(session)
    .lean();
  if (items.length !== missing) {
    throw appError('Số món thiếu không khớp với danh sách mã hàng đang điều chuyển.', 409);
  }
  return { itemIds: items.map((item) => item._id) };
};

// Mở phiếu chênh lệch cho các dòng bị thiếu
// Lúc xuất đã ghi lịch sử rồi nên ở đây không ghi nữa
export const openTransferDiscrepancies = async ({ transfer, details, user, session }) => {
  const created = [];
  for (const detail of details) {
    const missing = Number(detail.quantityMissing || 0);
    if (missing <= 0 || detail.discrepancyId) continue;
    const missingItems = await findMissingItems(detail, missing, session);
    const [discrepancy] = await StockDiscrepancy.create([{
      discrepancyCode: makeCode('CL'),
      transferId: transfer._id,
      transferDetailId: detail._id,
      direction: transfer.direction || 'central_to_branch',
      fromLocationId: transfer.fromLocationId,
      toLocationId: transfer.toLocationId,
      variantId: detail.variantId,
      quantityMissing: missing,
      ...missingItems,
      status: DISCREPANCY_STATUS.OPEN,
      createdBy: user._id,
    }], { session });
    detail.discrepancyId = discrepancy._id;
    await detail.save({ session });
    created.push(discrepancy);
  }
  return created;
};

// Xem / danh sách

const branchLocationIds = async (user) => {
  const shopIds = await Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .distinct('_id');
  if (!shopIds.length) return [];
  return InventoryLocation.find({ shopId: { $in: shopIds }, type: 'store' }).distinct('_id');
};

/**
 * Kiểm tra quyền xem phiếu chênh lệch theo vai trò hoặc phạm vi chi nhánh quản lý
 */
const assertCanView = async (discrepancy, user) => {
  if (isWarehouseManagerOrAdmin(user)) return;
  if (!isBranchManager(user)) throw appError('Bạn không có quyền xem phiếu chênh lệch.', 403);
  const locationIds = await branchLocationIds(user);
  const allowed = new Set(locationIds.map(String));
  const related = allowed.has(idOf(discrepancy.fromLocationId))
    || allowed.has(idOf(discrepancy.toLocationId));
  if (!related) throw appError('Phiếu chênh lệch không liên quan tới chi nhánh bạn quản lý.', 403);
};

// Tạo điều kiện lọc, chi nhánh chỉ thấy phiếu của mình
const buildListFilter = async (user, { status = '', search = '' } = {}) => {
  const filter = {};
  if (status === PENDING_FILTER) filter.status = { $in: UNRESOLVED_STATUSES };
  else if (status && discrepancyStatuses.includes(status)) filter.status = status;
  if (!isWarehouseManagerOrAdmin(user)) {
    if (!isBranchManager(user)) throw appError('Bạn không có quyền xem phiếu chênh lệch.', 403);
    const locationIds = await branchLocationIds(user);
    filter.$or = [{ fromLocationId: { $in: locationIds } }, { toLocationId: { $in: locationIds } }];
  }
  const searchFilter = await buildSearchFilter(search, {
    codeField: 'discrepancyCode',
    locationFields: ['fromLocationId', 'toLocationId'],
    userFields: ['createdBy'],
  });
  return andFilter(filter, searchFilter);
};

// Danh sách phiếu chênh lệch, có gửi page hoặc limit thì mới phân trang
export const listDiscrepancies = async (user, query = {}) => {
  const filter = await buildListFilter(user, query);
  return listSlips({
    Model: StockDiscrepancy,
    filter,
    /**
     * Nạp thông tin tham chiếu và chuyển kết quả phiếu chênh lệch sang đối tượng thuần
     */
    decorate: (find) => find.populate(population).lean(),
    paging: parsePaging(query),
  });
};

// Đếm phiếu để hiện số ở sidebar
export const countDiscrepancies = async (user, query = {}) => {
  const filter = await buildListFilter(user, query);
  return { count: await StockDiscrepancy.countDocuments(filter) };
};

// Chi tiết phiếu chênh lệch
export const getDiscrepancy = async (id, user) => {
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu chênh lệch không hợp lệ.');
  const discrepancy = await StockDiscrepancy.findById(id).populate(population).lean();
  if (!discrepancy) throw appError('Không tìm thấy phiếu chênh lệch.', 404);
  await assertCanView(discrepancy, user);
  return discrepancy;
};

// Kết luận phiếu

const loadOpenDiscrepancyOrThrow = async (id, session) => {
  const discrepancy = await StockDiscrepancy.findOne({ _id: id, status: { $in: UNRESOLVED_STATUSES } })
    .session(session);
  if (discrepancy) return discrepancy;
  if (!await StockDiscrepancy.exists({ _id: id }).session(session)) {
    throw appError('Không tìm thấy phiếu chênh lệch.', 404);
  }
  throw appError('Phiếu chênh lệch đã được kết luận xong.', 409);
};

// Món kết luận phải thuộc phiếu và chưa được kết luận trước đó
const pickResolutionQuantity = (discrepancy, data) => {
  if (!data.itemIds.length) throw appError('Chọn các món hàng cần kết luận.');
  const resolvedIds = new Set(discrepancy.resolutions.flatMap((row) => row.itemIds.map(String)));
  const allowed = new Set(discrepancy.itemIds.map(String));
  if (data.itemIds.some((itemId) => !allowed.has(itemId) || resolvedIds.has(itemId))) {
    throw appError('Có món hàng không thuộc phiếu chênh lệch hoặc đã được kết luận.', 409);
  }
  if (data.quantity != null && data.quantity !== data.itemIds.length) {
    throw appError('Số lượng phải bằng số món đã chọn.');
  }
  const picked = { itemIds: data.itemIds, quantity: data.itemIds.length };
  const remaining = discrepancy.quantityMissing - discrepancy.quantityResolved;
  if (picked.quantity > remaining) {
    throw appError(`Số lượng kết luận vượt số còn đang điều tra (${remaining}).`, 409);
  }
  return picked;
};

// Tránh hai người cùng kết luận một lúc
const claimResolution = async ({ discrepancy, data, picked, user, session }) => {
  const nextResolved = discrepancy.quantityResolved + picked.quantity;
  let nextStatus = DISCREPANCY_STATUS.PARTIALLY_RESOLVED;
  if (nextResolved >= discrepancy.quantityMissing) nextStatus = DISCREPANCY_STATUS.RESOLVED;
  const resolution = {
    outcome: data.outcome,
    quantity: picked.quantity,
    itemIds: picked.itemIds,
    targetLocationId: data.targetLocationId || null,
    targetStorageId: data.targetStorageId || null,
    responsibleParty: data.responsibleParty || null,
    note: data.note || '',
    resolvedBy: user._id,
    resolvedAt: new Date(),
  };
  const claimed = await StockDiscrepancy.findOneAndUpdate(
    {
      _id: discrepancy._id,
      status: { $in: UNRESOLVED_STATUSES },
      quantityResolved: discrepancy.quantityResolved,
    },
    { $set: { quantityResolved: nextResolved, status: nextStatus }, $push: { resolutions: resolution } },
    { returnDocument: 'after', session },
  );
  if (!claimed) throw appError('Phiếu chênh lệch vừa được người khác cập nhật. Hãy tải lại phiếu.', 409);
};

// Món bị mất, tồn đã trừ lúc xuất nên không trừ nữa
const writeOffLostItems = async (itemIds, session) => {
  const items = await InventoryItem.find({ _id: { $in: itemIds }, status: 'in_transit' }).session(session);
  if (items.length !== itemIds.length) {
    throw appError('Một số món hàng không còn ở trạng thái đang điều tra.', 409);
  }
  await moveItems(items, { status: 'lost' }, session);
};

// Chọn nơi nhập lại hàng, kho tổng thì phải chọn kệ
const resolveTarget = async (discrepancy, data, session) => {
  const target = await InventoryLocation.findOne({ _id: data.targetLocationId, status: 'active' })
    .session(session)
    .lean();
  if (!target) throw appError('Nơi nhập lại không tồn tại hoặc đã ngừng hoạt động.');
  if (target.type === 'warehouse') {
    const centralMessage = 'Hệ thống cần đúng một kho tổng đang hoạt động để nhập lại hàng.';
    const central = await getCentralWarehouse(session, { select: '_id', message: centralMessage });
    if (String(central._id) !== String(target._id)) throw appError(centralMessage, 409);
    if (!mongoose.isValidObjectId(data.targetStorageId)) {
      throw appError('Nhập lại vào kho tổng phải chọn kệ.');
    }
    return { location: target, central: true };
  }
  if (String(target._id) !== idOf(discrepancy.toLocationId)) {
    throw appError('Chỉ nhập lại vào nơi nhận ban đầu hoặc kho tổng.');
  }
  if (data.targetStorageId) throw appError('Nhập lại về chi nhánh không chọn kệ.');
  return { location: target, central: false };
};

/**
 * Kiểm tra kệ kho tổng và các cấp cha còn đủ sức chứa trước khi nhập lại hàng
 */
const assertCentralShelfCapacity = async (location, storageId, quantity, session) => {
  const snapshot = await capacitySnapshot(location._id, session, null);
  const storage = snapshot.storageById.get(String(storageId));
  if (!storage || storage.type !== 'shelf' || storage.status !== 'active') {
    throw appError('Vị trí nhập lại phải là kệ đang hoạt động thuộc kho tổng.');
  }
  let cursor = storage;
  const visited = new Set();
  while (cursor && !visited.has(String(cursor._id))) {
    const key = String(cursor._id);
    visited.add(key);
    const used = snapshot.usedWithAncestors.get(key) || 0;
    if (cursor.maxCapacity != null && used + quantity > cursor.maxCapacity) {
      throw appError(`Không đủ sức chứa tại ${cursor.code}.`, 409);
    }
    cursor = cursor.parentStorageId ? snapshot.storageById.get(String(cursor.parentStorageId)) : null;
  }
};

// Nhập lại món tìm thấy
const restoreFoundItems = async ({ itemIds, location, storageId, movementBase, session }) => {
  for (const itemId of itemIds) {
    const item = await InventoryItem.findOne({ _id: itemId, status: 'in_transit' }).session(session);
    if (!item) throw appError('Một số món hàng không còn ở trạng thái đang điều tra.', 409);
    await moveItem(item, { status: 'available', locationId: location._id, storageId }, session);
    await recordStockMovement({ ...movementBase, itemId: item._id, quantityChange: 1 }, session);
  }
};

/**
 * Nhập lại các món hàng tìm thấy vào kho tổng hoặc chi nhánh và bổ sung giữ hàng nếu cần
 */
const restockFoundGoods = async ({ discrepancy, data, picked, user, session }) => {
  const { location, central } = await resolveTarget(discrepancy, data, session);
  const storageId = central ? data.targetStorageId : null;
  if (central) await assertCentralShelfCapacity(location, storageId, picked.quantity, session);

  const movementBase = {
    variantId: discrepancy.variantId,
    locationId: location._id,
    storageId,
    movementType: 'transfer_in',
    referenceType: 'stock_discrepancy',
    referenceId: discrepancy._id,
    createdBy: user._id,
  };
  await restoreFoundItems({ itemIds: picked.itemIds, location, storageId, movementBase, session });
  // Món tìm thấy nhập về chi nhánh thì giữ cho đơn thuê đang chờ (TASK-032 B5)
  if (!central) await refillOrderHolds({ locationId: location._id, variantIds: [discrepancy.variantId] }, session);
};

// Quản lý kho kết luận hàng thiếu, có thể kết luận nhiều lần
export const resolveDiscrepancy = async (id, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho tổng mới được kết luận phiếu chênh lệch.', 403);
  }
  if (!mongoose.isValidObjectId(id)) throw appError('Mã phiếu chênh lệch không hợp lệ.');
  const data = validateResolveDiscrepancy(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const discrepancy = await loadOpenDiscrepancyOrThrow(id, session);
      const picked = pickResolutionQuantity(discrepancy, data);
      await claimResolution({ discrepancy, data, picked, user, session });
      if (data.outcome === 'lost') {
        await writeOffLostItems(picked.itemIds, session);
        return;
      }
      await restockFoundGoods({ discrepancy, data, picked, user, session });
    });
  } finally {
    await session.endSession();
  }
  return getDiscrepancy(id, user);
};
