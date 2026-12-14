// Điều chỉnh tồn ở kho tổng, phiếu được tạo ra sau khi duyệt kiểm kê
// Các bước: requested, approved rồi applied, hoặc bị rejected
// Áp dụng phiếu thì tồn mới thay đổi
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { StockAdjustment } from '../../models/warehouse/adjustment/StockAdjustment.js';
import { StockAdjustmentDetail } from '../../models/warehouse/adjustment/StockAdjustmentDetail.js';
import { StockRelocation } from '../../models/warehouse/transfer/StockRelocation.js';
import { StockRelocationDetail } from '../../models/warehouse/transfer/StockRelocationDetail.js';
import { createNotification } from '../system/notificationService.js';
import { recordStockMovement } from './inventoryLedgerService.js';
import { createItems, generateItemCodes, moveItem } from './itemStateService.js';
import { refreshOutOfStockStatus } from './productStockStatusService.js';
import {
  NOT_IN_STOCK_STATUSES,
  actionOfLine,
  adjustmentCapacityDeltas,
  capacityViolations,
} from './stocktakeApplyRules.js';
import { capacitySnapshot } from './shared/capacity.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import { parsePaging } from './shared/pagination.js';
import { isWarehouseManagerOrAdmin } from './shared/roles.js';

export const ADJUSTMENT_STATUS = {
  REQUESTED: 'requested',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  APPLIED: 'applied',
  CANCELLED: 'cancelled',
};

const adjustmentPopulation = [
  { path: 'locationId', select: 'code name' },
  { path: 'stocktakeId', select: 'stocktakeCode status' },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'approvedBy', select: 'FullName Email' },
];

// Lấy chi tiết của một hoặc nhiều phiếu
const findAdjustmentDetails = (adjustmentIds) => StockAdjustmentDetail.find({
  adjustmentId: { $in: adjustmentIds },
})
  .sort({ createdAt: 1 })
  .populate({
    path: 'variantId',
    select: 'sku productId',
    populate: { path: 'productId', select: 'productCode name' },
  })
  .populate('itemId', 'itemCode serialNumber status')
  .populate('storageId', 'code name type')
  .populate('toStorageId', 'code name type');

// Đọc phiếu

// Danh sách phiếu điều chỉnh, có gửi page hoặc limit thì mới phân trang
export const listStockAdjustments = async (query = {}) => {
  const filter = {};
  if (query.status && Object.values(ADJUSTMENT_STATUS).includes(query.status)) filter.status = query.status;
  const searchFilter = await buildSearchFilter(query.search, {
    codeField: 'adjustmentCode',
    locationFields: ['locationId'],
    userFields: ['createdBy', 'approvedBy'],
  });
  return listSlips({
    Model: StockAdjustment,
    filter: andFilter(filter, searchFilter),
    decorate: (find) => find.populate(adjustmentPopulation),
    paging: parsePaging(query),
    attachDetails: { findDetails: findAdjustmentDetails, parentField: 'adjustmentId' },
    summary: {
      DetailModel: StockAdjustmentDetail,
      parentField: 'adjustmentId',
      quantityField: 'quantityChange',
    },
  });
};

// Chi tiết phiếu điều chỉnh
export const getStockAdjustment = async (adjustmentId) => {
  if (!mongoose.Types.ObjectId.isValid(adjustmentId)) throw appError('Mã phiếu điều chỉnh không hợp lệ.');
  const adjustment = await StockAdjustment.findById(adjustmentId).populate(adjustmentPopulation);
  if (!adjustment) throw appError('Không tìm thấy phiếu điều chỉnh.', 404);
  return { ...adjustment.toObject(), items: await findAdjustmentDetails([adjustmentId]) };
};

// Tạo và duyệt

// Tạo phiếu điều chỉnh từ các dòng lệch của kiểm kê
export const createAdjustmentFromStocktake = async (stocktake, lines, user, session) => {
  const [adjustment] = await StockAdjustment.create([{
    adjustmentCode: makeCode('DCK'),
    locationId: stocktake.locationId,
    stocktakeId: stocktake._id,
    reason: `Điều chỉnh từ kiểm kê ${stocktake.stocktakeCode}`,
    createdBy: user._id,
    status: ADJUSTMENT_STATUS.REQUESTED,
  }], { session });
  await StockAdjustmentDetail.insertMany(
    lines.map((line) => ({ ...line, adjustmentId: adjustment._id })),
    { session },
  );
  return adjustment;
};

// Id phiếu sai định dạng thì báo 400 thay vì để CastError thành 500
const assertAdjustmentId = (adjustmentId) => {
  if (!mongoose.isValidObjectId(adjustmentId)) throw appError('Mã phiếu điều chỉnh không hợp lệ.');
};

// Quản lý kho duyệt hoặc từ chối, chưa thay đổi tồn
export const decideStockAdjustment = async (adjustmentId, user, decision, note = '') => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được duyệt điều chỉnh.', 403);
  if (!['approve', 'reject'].includes(decision)) throw appError('Quyết định không hợp lệ.');
  assertAdjustmentId(adjustmentId);
  const adjustment = await StockAdjustment.findOne({
    _id: adjustmentId,
    status: ADJUSTMENT_STATUS.REQUESTED,
  });
  if (!adjustment) throw appError('Phiếu điều chỉnh không ở trạng thái chờ duyệt.', 409);
  const approve = decision === 'approve';
  adjustment.status = approve ? ADJUSTMENT_STATUS.APPROVED : ADJUSTMENT_STATUS.REJECTED;
  adjustment.approvedBy = user._id;
  adjustment.approvedAt = new Date();
  if (note) {
    adjustment.reason = `${adjustment.reason}\n${approve ? 'Duyệt' : 'Từ chối'}: ${String(note).trim()}`;
  }
  await adjustment.save();
  return getStockAdjustment(adjustmentId);
};

// Áp dụng

const OPEN_RELOCATION_STATUSES = ['assigned', 'in_progress'];

// Bỏ món ra khỏi phiếu chuyển kệ đang giữ nó
// Phiếu không còn món nào thì tự hủy
const releaseFromHoldingSlip = async (item, slipCode, session) => {
  const rows = await StockRelocationDetail.find({ itemIds: item._id }).session(session);
  const relocations = rows.length
    ? await StockRelocation.find({
      _id: { $in: rows.map((row) => row.relocationId) },
      status: { $in: OPEN_RELOCATION_STATUSES },
    })
      .session(session)
    : [];
  const relocation = relocations[0];
  const row = relocation && rows.find((line) => String(line.relocationId) === String(relocation._id));
  if (!row) {
    throw appError(
      `Món ${item.itemCode} đang giữ nhưng không tìm thấy phiếu kho đang giữ; báo quản lý kho đối soát tồn.`,
      409,
    );
  }
  if (row.quantity <= 1) await StockRelocationDetail.deleteOne({ _id: row._id }, { session });
  else await StockRelocationDetail.updateOne(
    { _id: row._id },
    { $pull: { itemIds: item._id }, $inc: { quantity: -1 } },
    { session },
  );
  const remaining = await StockRelocationDetail.countDocuments({ relocationId: relocation._id })
    .session(session);
  if (!remaining) {
    relocation.status = 'cancelled';
    relocation.cancelledAt = new Date();
    relocation.note = [relocation.note, `Tự hủy: món cuối cùng bị bỏ ra khi áp dụng điều chỉnh ${slipCode}.`]
      .filter(Boolean)
      .join('\n');
    await relocation.save({ session });
  }
  return {
    userIds: [relocation.assignedStaffId, relocation.createdBy].filter(Boolean).map(String),
    relocationId: relocation._id,
    relocationCode: relocation.relocationCode,
    itemCode: item.itemCode,
    cancelled: !remaining,
  };
};

// Báo cho người phụ trách biết món đã bị bỏ khỏi phiếu
const notifyReleasedHolds = async (releases, slipCode) => {
  for (const release of releases) {
    const removed =
      `Điều chỉnh ${slipCode}: món ${release.itemCode} đã bỏ khỏi phiếu ${release.relocationCode}`;
    const message = release.cancelled
      ? `${removed}; phiếu không còn món nên đã tự hủy.`
      : `${removed}. Vui lòng chọn món khác nếu cần.`;
    for (const userId of new Set(release.userIds)) {
      await createNotification({
        userId, title: 'Món bị bỏ khỏi phiếu di chuyển kệ', message, type: 'system',
        referenceType: 'StockRelocation', referenceId: release.relocationId,
      });
    }
  }
};

// Tính lại trạng thái hết hàng sau khi tồn thay đổi
const refreshStockStatusForVariants = async (variantIds) => {
  try {
    if (!variantIds?.length) return;
    const variants = await ProductVariant.find({ _id: { $in: variantIds } }).select('productId').lean();
    const productIds = [...new Set(variants.map((variant) => String(variant.productId)).filter(Boolean))];
    if (!productIds.length) return;
    refreshOutOfStockStatus(productIds)
      .catch((err) => console.error('[stockAdjustment] refresh lỗi:', err.message));
  } catch {
    // Lỗi ở đây không ảnh hưởng tới phiếu nên bỏ qua
  }
};

// Kiểm tra kệ có đủ chỗ sau khi điều chỉnh không
const assertAdjustmentCapacity = async (adjustment, details, session) => {
  const snapshot = await capacitySnapshot(adjustment.locationId, session, null);
  const violations = capacityViolations(snapshot, adjustmentCapacityDeltas(details));
  if (!violations.length) return;
  throw appError(`Điều chỉnh vượt sức chứa vị trí ${violations.map((row) => row.code).join(', ')}.`, 409);
};

const CHANGED_AFTER_APPROVAL =
  'Mã hàng cá thể đã thay đổi vị trí/trạng thái sau khi duyệt. Tạo lại phiếu kiểm kê.';

// Lấy mã cho món mới, chưa có mã thì tự sinh
const itemCodeForNewItem = async (detail, session) => {
  if (detail.itemCode) {
    if (await InventoryItem.exists({ itemCode: detail.itemCode }).session(session)) {
      throw appError(
        `Mã hàng ${detail.itemCode} đã tồn tại; `
          + 'hãy tạo lại phiếu kiểm kê và ghi món đó như món có mã trong hệ thống.',
        409,
      );
    }
    return detail.itemCode;
  }
  const variant = await ProductVariant.findById(detail.variantId).select('sku').session(session).lean();
  const [code] = await generateItemCodes(variant?.sku, 1, session);
  return code;
};

// Món phải còn giống lúc duyệt thì mới áp dụng được
const loadLineItem = async (adjustment, detail, session) => {
  const item = await InventoryItem.findById(detail.itemId).session(session);
  if (!item) throw appError(CHANGED_AFTER_APPROVAL, 409);
  const expectedStorageId = detail.action ? detail.expectedStorageId : detail.storageId;
  const sameStorage = String(item.storageId || '') === String(expectedStorageId || '');
  const matches = detail.action
    ? item.status === detail.expectedStatus
      && String(item.locationId) === String(detail.expectedLocationId)
      && sameStorage
    : String(item.locationId) === String(adjustment.locationId)
      && sameStorage
      && !NOT_IN_STOCK_STATUSES.includes(item.status);
  if (!matches) throw appError(CHANGED_AFTER_APPROVAL, 409);
  return item;
};

// Áp dụng một dòng điều chỉnh và ghi lịch sử
// Nếu món đang bị phiếu khác giữ thì trả về thông tin để báo cho người phụ trách
const applyAdjustmentLine = async ({ adjustment, detail, user, session }) => {
  const action = actionOfLine(detail);
  const movement = (extra) => recordStockMovement({
    variantId: detail.variantId, locationId: adjustment.locationId, referenceType: 'stock_adjustment',
    referenceId: adjustment._id, createdBy: user._id, ...extra,
  }, session);
  if (action === 'create') {
    const storageId = detail.toStorageId || detail.storageId || null;
    const itemCode = await itemCodeForNewItem(detail, session);
    const [created] = await createItems([{
      variantId: detail.variantId,
      locationId: adjustment.locationId,
      storageId,
      itemCode,
      serialNumber: detail.serialNumber || undefined,
      status: detail.targetStatus || detail.itemStatus || 'available',
    }], session);
    detail.itemId = created._id;
    await detail.save({ session });
    await movement({ itemId: created._id, storageId, movementType: 'adjustment', quantityChange: 1 });
    return null;
  }
  const item = await loadLineItem(adjustment, detail, session);
  const from = item.storageId || null;
  if (!detail.action) {
    // Phiếu kiểu cũ chỉ có báo mất, món đang giữ thì phải nhả trước
    if (item.status === 'reserved') {
      throw appError(
        `Món ${item.itemCode} đang được giữ cho phiếu kho hoặc đơn hàng. `
          + 'Hãy nhả giữ trước khi áp dụng điều chỉnh.',
        409,
      );
    }
    await moveItem(item, { status: 'lost' }, session);
    await movement({ itemId: item._id, storageId: from, movementType: 'adjustment', quantityChange: -1 });
    return null;
  }
  const release = detail.releaseHold
    ? await releaseFromHoldingSlip(item, adjustment.adjustmentCode, session)
    : null;
  const change = {
    status: detail.targetStatus,
    locationId: detail.targetLocationId,
    storageId: detail.targetStorageId,
  };
  if (detail.warehouseHold) change.warehouseHold = detail.warehouseHold;
  await moveItem(item, change, session);
  const to = detail.targetStorageId || null;
  if (action === 'lost') await movement({
    itemId: item._id,
    storageId: from,
    movementType: 'adjustment',
    quantityChange: -1,
  });
  else if (action === 'found') await movement({
    itemId: item._id,
    storageId: to,
    movementType: 'adjustment',
    quantityChange: 1,
  });
  else if (String(from || '') !== String(to || '')) {
    await movement({ itemId: item._id, storageId: from, movementType: 'transfer_out', quantityChange: -1 });
    await movement({ itemId: item._id, storageId: to, movementType: 'transfer_in', quantityChange: 1 });
  }
  return release;
};

// Áp dụng phiếu đã duyệt, có một dòng lỗi thì không áp dụng dòng nào
export const applyStockAdjustment = async (adjustmentId, user) => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được áp dụng điều chỉnh.', 403);
  assertAdjustmentId(adjustmentId);
  const session = await mongoose.startSession();
  let releases = [];
  let adjustmentCode = '';
  let variantIds = [];
  try {
    await session.withTransaction(async () => {
      releases = [];
      const adjustment = await StockAdjustment.findOne({
        _id: adjustmentId,
        status: ADJUSTMENT_STATUS.APPROVED,
      })
        .session(session);
      if (!adjustment) throw appError('Phiếu điều chỉnh chưa được duyệt hoặc đã được áp dụng.', 409);
      adjustmentCode = adjustment.adjustmentCode;
      const details = await StockAdjustmentDetail.find({ adjustmentId })
        .sort({ createdAt: 1, _id: 1 })
        .session(session);
      await assertAdjustmentCapacity(adjustment, details, session);
      for (const detail of details) {
        if (
          detail.quantityAfter < 0
          || detail.quantityAfter !== detail.quantityBefore + detail.quantityChange
        ) {
          throw appError('Dữ liệu số lượng điều chỉnh không hợp lệ.');
        }
        const release = await applyAdjustmentLine({ adjustment, detail, user, session });
        if (release) releases.push(release);
      }
      variantIds = [...new Set(details.map((detail) => String(detail.variantId)))];
      adjustment.status = ADJUSTMENT_STATUS.APPLIED;
      await adjustment.save({ session });
    });
  } finally {
    await session.endSession();
  }
  await notifyReleasedHolds(
    releases,
    adjustmentCode,
  ).catch((error) => console.error('[điều chỉnh] thông báo lỗi:', error.message));
  await refreshStockStatusForVariants(variantIds);
  return getStockAdjustment(adjustmentId);
};
