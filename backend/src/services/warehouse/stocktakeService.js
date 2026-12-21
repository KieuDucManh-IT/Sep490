// Kiểm kê kho tổng, ghi lại thực tế từng món trên kệ
// Các bước: draft, in_progress, counted, approved, chưa duyệt thì còn hủy được
// Quản lý kho tạo và duyệt, nhân viên được giao thì đi kiểm rồi gửi kết quả
// Kiểm kê không đổi tồn, có lệch thì tạo phiếu điều chỉnh
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import { Product } from '../../models/masterdata/Product.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import User from '../../models/system/User.js';
import { Stocktake } from '../../models/warehouse/stocktake/Stocktake.js';
import { StocktakeDetail } from '../../models/warehouse/stocktake/StocktakeDetail.js';
import {
  validateCancelReason,
  validateCreateStocktakeInput,
  validateStocktakeCountInput,
} from '../../validations/warehouse/stockControlValidation.js';
import { assertCentralWarehouse } from './centralWarehouseService.js';
import { createAdjustmentFromStocktake, getStockAdjustment } from './stockAdjustmentService.js';
import {
  NOT_IN_STOCK_STATUSES,
  OUTCOMES,
  adjustmentLineFor,
  capacityDeltasOf,
  capacityViolations,
  planStocktakeLine,
  snapshotOf,
  summarizeOutcomes,
} from './stocktakeApplyRules.js';
import { filterRowsByLines, groupRowsToPairs, pairsOutOfScope, stocktakePairKey } from './stocktakeRules.js';
import { addToStorageChain, capacitySnapshot } from './shared/capacity.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import { parsePaging } from './shared/pagination.js';
import { WAREHOUSE_STAFF_ROLE_PATTERN, isWarehouseManagerOrAdmin, isWarehouseStaff } from './shared/roles.js';

export const STOCKTAKE_STATUS = {
  DRAFT: 'draft',
  IN_PROGRESS: 'in_progress',
  COUNTED: 'counted',
  APPROVED: 'approved',
  CANCELLED: 'cancelled',
};

const STAFF_NOT_ASSIGNED_MESSAGE = 'Phiếu kiểm kê này chưa được giao cho bạn.';

/**
 * Kiểm tra vị trí lưu trữ có nằm trong phạm vi kệ được chọn của phiếu kiểm kê
 */
const isStorageInScope = (storageId, scopedStorageIds) =>
  !scopedStorageIds || scopedStorageIds.has(String(storageId || ''));

/**
 * Kiểm tra phiếu kiểm kê có giới hạn phạm vi theo sản phẩm hoặc biến thể hay không
 */
const hasProductScopeOf = (stocktake) => stocktake.productIds?.length || stocktake.variantIds?.length;

// Lấy các vị trí cần kiểm, chọn khu thì kiểm luôn dãy và kệ bên trong
const storageScope = async (locationId, requestedIds) => {
  if (!requestedIds?.length) throw appError('Chọn ít nhất một vị trí lưu trữ để kiểm kê.');
  const all = await StorageLocation.find({ locationId, status: 'active' })
    .select('_id parentStorageId status')
    .lean();
  const allById = new Map(all.map((item) => [String(item._id), item]));
  const requested = [...new Set(requestedIds.map(String))];
  if (requested.some((id) =>
    !mongoose.Types.ObjectId.isValid(id) || !allById.has(id) || allById.get(id).status !== 'active')) {
    throw appError('Vị trí kiểm kê không thuộc kho hoặc không hoạt động.');
  }
  const selected = new Set(requested);
  const expanded = new Set(requested);
  for (const storage of all) {
    const ancestors = new Map();
    addToStorageChain(ancestors, allById, String(storage._id), 1);
    if ([...ancestors.keys()].some((id) => selected.has(id))) expanded.add(String(storage._id));
  }
  return { all, expanded };
};

const stocktakePopulation = [
  { path: 'locationId', select: 'code name type' },
  { path: 'storageIds', select: 'code name type parentStorageId' },
  { path: 'productIds', select: 'productCode name' },
  {
    path: 'variantIds',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'productCode name' },
  },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'assignedStaffId', select: 'FullName Email' },
  { path: 'approvedBy', select: 'FullName Email' },
  { path: 'cancelledBy', select: 'FullName Email' },
];

// Lấy chi tiết của một hoặc nhiều phiếu
const findStocktakeDetails = (stocktakeIds) => StocktakeDetail.find({ stocktakeId: { $in: stocktakeIds } })
  .sort({ createdAt: 1 })
  .populate({
    path: 'variantId',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'productCode name' },
  })
  .populate('itemId', 'itemCode serialNumber status locationId storageId')
  .populate('storageId', 'code name type')
  .populate('foundStorageId', 'code name type')
  .populate('storageAtStart', 'code name type');

/**
 * Kiểm tra nhân viên kho có đúng là người được giao thực hiện phiếu kiểm kê
 */
const assertStaffAssigned = (stocktake, user) => {
  const assignedId = stocktake.assignedStaffId?._id || stocktake.assignedStaffId || '';
  if (isWarehouseStaff(user) && String(assignedId) !== String(user._id)) {
    throw appError(STAFF_NOT_ASSIGNED_MESSAGE, 403);
  }
};

// Chi tiết phiếu kiểm kê, nhân viên kho chỉ xem được phiếu giao cho mình
export const getStocktake = async (id, requester) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw appError('Mã phiếu kiểm kê không hợp lệ.');
  const stocktake = await Stocktake.findById(id).populate(stocktakePopulation);
  if (!stocktake) throw appError('Không tìm thấy phiếu kiểm kê.', 404);
  assertStaffAssigned(stocktake, requester);
  const items = await findStocktakeDetails([id]);
  const summary = stocktake.status === 'approved' ? summarizeOutcomes(items) : null;
  return { ...stocktake.toObject(), items, summary };
};

// Tạo phiếu

// Danh sách nhân viên kho để giao việc
export const listWarehouseStaffForStocktake = () => User.find({
  Role: WAREHOUSE_STAFF_ROLE_PATTERN,
  Status: /^active$/i,
})
  .select('FullName Email')
  .sort({ FullName: 1 })
  .lean();

// Sản phẩm và biến thể được chọn phải còn hoạt động
const assertScopeProductsActive = async (productIds, variantIds) => {
  if (productIds.length) {
    const count = await Product.countDocuments({
      _id: { $in: productIds },
      status: 'active',
      isDeleted: { $ne: true },
    });
    if (count !== productIds.length) {
      throw appError('Một hoặc nhiều sản phẩm không tồn tại hoặc đã ngừng hoạt động.');
    }
  }
  if (!variantIds.length) return;
  const rows = await ProductVariant.find({
    _id: { $in: variantIds },
    status: 'active',
    isDeleted: { $ne: true },
  })
    .select('productId')
    .lean();
  if (rows.length !== variantIds.length) {
    throw appError('Một hoặc nhiều biến thể không tồn tại hoặc đã ngừng hoạt động.');
  }
  const variantProductIds = [...new Set(rows.map((variant) => String(variant.productId)))];
  const activeProductCount = await Product.countDocuments({
    _id: { $in: variantProductIds },
    status: 'active',
    isDeleted: { $ne: true },
  });
  if (activeProductCount !== variantProductIds.length) {
    throw appError('Một hoặc nhiều sản phẩm chứa biến thể đã ngừng hoạt động.');
  }
};

// Kiểm tra phạm vi kiểm kê, dùng cho cả tạo phiếu và xem trước
const validateScope = async (payload) => {
  const input = validateCreateStocktakeInput(payload);
  const location = await InventoryLocation.findOne({ _id: input.locationId, status: 'active' }).lean();
  if (!location) throw appError('Kho/cửa hàng không tồn tại hoặc không hoạt động.');
  await assertCentralWarehouse(location._id);
  if (input.storageIds.length) await storageScope(input.locationId, input.storageIds);
  await assertScopeProductsActive(input.productIds, input.variantIds);
  return input;
};

// Các dòng đã chọn phải nằm trong phạm vi
const assertLinesInScope = async (scope, lines) => {
  const selectedVariants = await resolveScopeVariants(scope, null);
  let expanded = null;
  if (scope.storageIds?.length) {
    ({ expanded } = await storageScope(scope.locationId, scope.storageIds.map(String)));
  }
  if (pairsOutOfScope(lines, { variantIds: selectedVariants, storageIds: expanded }).length) {
    throw appError('Có dòng hàng nằm ngoài phạm vi kiểm kê đã chọn.');
  }
  const variantIds = [...new Set(lines.map((line) => line.variantId))];
  const activeVariants = await ProductVariant.countDocuments({
    _id: { $in: variantIds },
    status: 'active',
    isDeleted: { $ne: true },
  });
  if (activeVariants !== variantIds.length) {
    throw appError('Có dòng hàng chứa biến thể không tồn tại hoặc đã ngừng hoạt động.');
  }
  const storageIds = [...new Set(lines.map((line) => line.storageId).filter(Boolean))];
  const activeStorages = await StorageLocation.countDocuments({
    _id: { $in: storageIds },
    locationId: scope.locationId,
    status: 'active',
  });
  if (activeStorages !== storageIds.length) {
    throw appError('Có dòng hàng chứa vị trí không thuộc kho hoặc không hoạt động.');
  }
};

// Tạo phiếu kiểm kê nháp, có thể chọn kiểm một số dòng thôi
export const createStocktake = async (payload, user) => {
  const scope = await validateScope(payload);
  const { locationId, scopeType, productIds, variantIds, storageIds, assignedStaffId, lines } = scope;
  if (lines) await assertLinesInScope(scope, lines);
  if (assignedStaffId) {
    const staffOk = await User.exists({
      _id: assignedStaffId,
      Role: WAREHOUSE_STAFF_ROLE_PATTERN,
      Status: /^active$/i,
    });
    if (!staffOk) throw appError('Nhân viên được giao không hợp lệ.');
  }
  const stocktake = await Stocktake.create({
    stocktakeCode: makeCode('KK'),
    locationId,
    scopeType,
    productIds,
    variantIds,
    storageIds,
    selectedLines: lines || [],
    createdBy: user._id,
    assignedStaffId,
    status: STOCKTAKE_STATUS.DRAFT,
  });
  return getStocktake(stocktake._id, user);
};

// Danh sách phiếu kiểm kê, nhân viên chỉ thấy phiếu của mình
// Có gửi page hoặc limit thì mới phân trang
export const listStocktakes = async (user, query = {}) => {
  const filter = {};
  if (query.status && Object.values(STOCKTAKE_STATUS).includes(query.status)) filter.status = query.status;
  if (isWarehouseStaff(user)) filter.assignedStaffId = user._id;
  const searchFilter = await buildSearchFilter(query.search, {
    codeField: 'stocktakeCode',
    locationFields: ['locationId'],
    userFields: ['createdBy', 'assignedStaffId'],
  });
  return listSlips({
    Model: Stocktake,
    filter: andFilter(filter, searchFilter),
    /**
     * Nạp thông tin liên kết cho truy vấn danh sách phiếu kiểm kê
     */
    decorate: (find) => find.populate(stocktakePopulation),
    paging: parsePaging(query),
    attachDetails: { findDetails: findStocktakeDetails, parentField: 'stocktakeId' },
    summary: { DetailModel: StocktakeDetail, parentField: 'stocktakeId', quantityField: 'systemQuantity' },
  });
};

// Lấy các biến thể cần kiểm
const resolveScopeVariants = async (stocktake, session) => {
  const selectedVariants = new Set((stocktake.variantIds || []).map(String));
  if (stocktake.productIds?.length) {
    const activeProductCount = await Product.countDocuments({
      _id: { $in: stocktake.productIds },
      status: 'active',
      isDeleted: { $ne: true },
    })
      .session(session);
    if (activeProductCount !== stocktake.productIds.length) {
      throw appError(
        'Một hoặc nhiều sản phẩm trong phạm vi đã ngừng hoạt động; hãy tạo lại phiếu với phạm vi mới.',
      );
    }
    const productVariants = await ProductVariant.find({
      productId: { $in: stocktake.productIds },
      status: 'active',
      isDeleted: { $ne: true },
    })
      .distinct('_id')
      .session(session);
    productVariants.forEach((id) => selectedVariants.add(String(id)));
  }
  if (!hasProductScopeOf(stocktake)) return null;
  if (selectedVariants.size === 0) {
    throw appError('Không tìm thấy biến thể đang hoạt động trong phạm vi sản phẩm đã chọn.');
  }
  const activeCount = await ProductVariant.countDocuments({
    _id: { $in: [...selectedVariants] },
    status: 'active',
    isDeleted: { $ne: true },
  })
    .session(session);
  if (activeCount !== selectedVariants.size) {
    throw appError(
      'Một hoặc nhiều biến thể trong phạm vi đã ngừng hoạt động; hãy tạo lại phiếu với phạm vi mới.',
    );
  }
  return selectedVariants;
};

// Lưu lại tình trạng từng món lúc bắt đầu kiểm
const buildSnapshotRows = async (stocktake, scopeFilter, session) => {
  const items = await InventoryItem.find({
    locationId: stocktake.locationId,
    status: { $nin: NOT_IN_STOCK_STATUSES },
    ...scopeFilter,
  })
    .session(session)
    .lean();
  return items.map((item) => ({
    stocktakeId: stocktake._id, variantId: item.variantId, itemId: item._id, storageId: item.storageId,
    systemQuantity: 1, countedQuantity: 0, isCounted: false, ...snapshotOf(item),
  }));
};

// Lấy các dòng cần kiểm, dùng cho cả lúc xem trước và lúc bắt đầu
const selectStocktakeRows = async (scope, session) => {
  let expanded = null;
  if (scope.storageIds?.length) {
    ({ expanded } = await storageScope(scope.locationId, scope.storageIds.map(String)));
  }
  const selectedVariants = await resolveScopeVariants(scope, session);
  const scopeFilter = {};
  if (selectedVariants) scopeFilter.variantId = { $in: [...selectedVariants] };
  if (expanded) scopeFilter.storageId = { $in: [...expanded] };
  const rows = await buildSnapshotRows(scope, scopeFilter, session);
  return filterRowsByLines(rows, scope.selectedLines);
};

/**
 * Tạo khóa sắp xếp danh sách xem trước kiểm kê theo mã kệ, tên sản phẩm và SKU
 */
const previewSortKey = (item) =>
  `${item.storage?.code || '~'}|${item.variant?.productId?.name || ''}|${item.variant?.sku || ''}`;

// Xem trước các dòng sẽ kiểm, chưa lưu gì
export const previewStocktake = async (payload) => {
  const scope = await validateScope({ ...(payload || {}), lines: undefined });
  const rows = await selectStocktakeRows(scope, null);
  const pairs = groupRowsToPairs(rows);
  const [variants, storages] = await Promise.all([
    ProductVariant.find({ _id: { $in: [...new Set(pairs.map((pair) => pair.variantId))] } })
      .select('sku size color productId')
      .populate('productId', 'productCode name')
      .lean(),
    StorageLocation.find({ _id: { $in: [...new Set(pairs.map((pair) => pair.storageId).filter(Boolean))] } })
      .select('code name type')
      .lean(),
  ]);
  const variantById = new Map(variants.map((row) => [String(row._id), row]));
  const storageById = new Map(storages.map((row) => [String(row._id), row]));
  const items = pairs.map((pair) => ({
    key: stocktakePairKey(pair.variantId, pair.storageId),
    ...pair,
    variant: variantById.get(pair.variantId) || null,
    storage: pair.storageId ? storageById.get(pair.storageId) || null : null,
  }));
  items.sort((left, right) => previewSortKey(left).localeCompare(previewSortKey(right), 'vi'));
  return { items, total: items.length };
};

// Bắt đầu và ghi kết quả

// Bắt đầu kiểm kê và lưu lại tình trạng từng món, không khóa tồn
export const startStocktake = async (stocktakeId, user) => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được bắt đầu kiểm kê.', 403);
  if (!mongoose.Types.ObjectId.isValid(stocktakeId)) throw appError('Mã phiếu kiểm kê không hợp lệ.');
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const stocktake = await Stocktake.findOne({ _id: stocktakeId, status: STOCKTAKE_STATUS.DRAFT })
        .session(session);
      if (!stocktake) throw appError('Phiếu không ở trạng thái nháp.', 409);
      const startedAt = new Date();
      const snapshotRows = await selectStocktakeRows(stocktake, session);
      await StocktakeDetail.deleteMany({ stocktakeId }, { session });
      if (snapshotRows.length) await StocktakeDetail.insertMany(snapshotRows, { session });
      stocktake.status = STOCKTAKE_STATUS.IN_PROGRESS;
      stocktake.startedAt = startedAt;
      await stocktake.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getStocktake(stocktakeId, user);
};

/**
 * Kiểm tra quyền thực hiện kiểm đếm trên phiếu kiểm kê theo vai trò và người được giao
 */
const assertCanCount = (stocktake, user, noPermissionMessage) => {
  if (isWarehouseStaff(user) && String(stocktake.assignedStaffId || '') !== String(user._id)) {
    throw appError(STAFF_NOT_ASSIGNED_MESSAGE, 403);
  }
  if (!isWarehouseStaff(user) && !isWarehouseManagerOrAdmin(user)) throw appError(noPermissionMessage, 403);
};

// Ghi kết quả cho một dòng, món lạ mà chọn không thấy thì xóa dòng
const applyCountToDetail = async ({ detail, line, storageIds, user, timestamp }) => {
  const result = line.countedResult;
  if (detail.isExtra && result === 'not_found') {
    await StocktakeDetail.deleteOne({ _id: detail._id, isExtra: true });
    return;
  }
  const foundStorageId = line.foundStorageId ? String(line.foundStorageId) : null;
  if (foundStorageId && !storageIds.has(foundStorageId)) {
    throw appError('Kệ thực tế không thuộc kho hoặc không hoạt động.');
  }
  detail.countedResult = result;
  if (!detail.isExtra) detail.foundStorageId = result === 'not_found' ? null : foundStorageId;
  detail.countedQuantity = result === 'not_found' ? 0 : 1;
  detail.note = String(line.note || '').trim();
  detail.countedBy = user._id;
  detail.countedAt = timestamp;
  detail.isCounted = true;
  await detail.save();
};

// Kệ của món lạ phải nằm trong phạm vi kiểm
const assertShelfInScope = async (stocktake, storageId) => {
  if (!mongoose.Types.ObjectId.isValid(storageId)) throw appError('Chọn kệ đang kiểm cho món lạ.');
  const storageOk = await StorageLocation.exists({
    _id: storageId,
    locationId: stocktake.locationId,
    status: 'active',
  });
  if (!storageOk) throw appError('Vị trí lưu trữ không thuộc kho hoặc không hoạt động.');
  if (!stocktake.storageIds?.length) return;
  const { expanded } = await storageScope(stocktake.locationId, stocktake.storageIds.map(String));
  if (!isStorageInScope(storageId, expanded)) throw appError('Kệ của món lạ nằm ngoài phạm vi kiểm kê.');
};

// Món mới phải thuộc phạm vi kiểm
const assertVariantInScope = (stocktake, variant, variantId) => {
  if (!variant || variant.status !== 'active') {
    throw appError('Biến thể của món mới không hợp lệ hoặc đã ngừng hoạt động.');
  }
  if (!hasProductScopeOf(stocktake)) return;
  const allowedByVariant = (stocktake.variantIds || []).some((id) => String(id) === variantId);
  const allowedByProduct = (stocktake.productIds
    || []).some((id) => String(id) === String(variant.productId?._id || variant.productId));
  if (!allowedByVariant && !allowedByProduct) {
    throw appError('Biến thể của món mới nằm ngoài phạm vi kiểm kê.');
  }
};

/**
 * Xác định kết quả kiểm đếm hợp lệ cho món hàng lạ phát sinh khi kiểm kê
 */
const extraResult = (entry) => (entry.countedResult === 'needs_service' ? 'needs_service' : 'ok');

// Món lạ đã có mã, có dòng rồi thì cập nhật, chưa có thì thêm dòng
const recordKnownExtra = async ({ stocktake, item, storageId, entry, user, timestamp }) => {
  const counted = {
    countedResult: extraResult(entry),
    countedQuantity: 1,
    countedBy: user._id,
    countedAt: timestamp,
    isCounted: true,
    note: String(entry.note || '').trim(),
  };
  const existing = await StocktakeDetail.findOne({ stocktakeId: stocktake._id, itemId: item._id });
  if (existing) {
    Object.assign(existing, counted, { foundStorageId: storageId });
    if (existing.isExtra) existing.storageId = storageId;
    await existing.save();
    return;
  }
  await StocktakeDetail.create({
    stocktakeId: stocktake._id,
    variantId: item.variantId,
    itemId: item._id,
    storageId,
    foundStorageId: storageId,
    systemQuantity: 0, isExtra: true, ...snapshotOf(item), ...counted,
  });
};

// Món chưa có mã, duyệt và áp dụng xong mới tạo món
const recordNewExtra = async ({ stocktake, entry, code, storageId, variants, user, timestamp }) => {
  const variantId = String(entry.variantId || '');
  if (!mongoose.Types.ObjectId.isValid(variantId)) {
    throw appError(`Mã ${code || '(trống)'} chưa có trong hệ thống: chọn biến thể để tạo món mới.`);
  }
  assertVariantInScope(stocktake, variants.find((row) => String(row._id) === variantId), variantId);
  if (code && await StocktakeDetail.exists({ stocktakeId: stocktake._id, countedItemCode: code })) {
    throw appError(`Mã hàng ${code} đã được ghi nhận trong phiếu.`);
  }
  await StocktakeDetail.create({
    stocktakeId: stocktake._id, variantId, itemId: null, storageId, foundStorageId: storageId,
    systemQuantity: 0, countedQuantity: 1, isExtra: true, countedResult: extraResult(entry),
    countedBy: user._id, countedAt: timestamp, isCounted: true,
    countedItemCode: code || null,
    countedSerialNumber: String(entry.serialNumber || '').trim() || null,
    note: String(entry.note || '').trim(),
  });
};

// Ghi nhận món lạ gặp trên kệ
const recordFoundExtra = async ({ stocktake, entry, variants, user, timestamp }) => {
  const storageId = entry.storageId ? String(entry.storageId) : '';
  await assertShelfInScope(stocktake, storageId);
  const code = String(entry.itemCode || '').trim();
  if (code.length > 100) throw appError('Mã hàng tối đa 100 ký tự.');
  const item = code ? await InventoryItem.findOne({ itemCode: code }).lean() : null;
  if (item) {
    await recordKnownExtra({ stocktake, item, storageId, entry, user, timestamp });
    return;
  }
  await recordNewExtra({ stocktake, entry, code, storageId, variants, user, timestamp });
};

// Nhân viên lưu kết quả kiểm, lưu nhiều lần được
export const recordStocktakeCounts = async (stocktakeId, payload, user) => {
  const stocktake = await Stocktake.findById(stocktakeId);
  if (!stocktake || stocktake.status !== STOCKTAKE_STATUS.IN_PROGRESS) {
    throw appError('Phiếu kiểm kê không còn nhận số đếm.', 409);
  }
  assertCanCount(stocktake, user, 'Bạn không có quyền ghi nhận kiểm kê.');
  const { items: lines, newItems } = validateStocktakeCountInput(payload);
  const details = await StocktakeDetail.find({ stocktakeId });
  const detailById = new Map(details.map((detail) => [String(detail._id), detail]));
  const activeStorageIds = await StorageLocation.find({ locationId: stocktake.locationId, status: 'active' })
    .distinct('_id');
  const storageIds = new Set(activeStorageIds.map(String));
  const variantIds = [
    ...new Set(newItems.map((item) => String(item.variantId || ''))),
  ].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const variants = variantIds.length
    ? await ProductVariant.find({ _id: { $in: variantIds } }).select('productId status').lean()
    : [];
  const timestamp = new Date();
  for (const line of lines) {
    const detail = detailById.get(String(line.detailId || ''));
    if (!detail) throw appError('Có dòng đếm không thuộc phiếu kiểm kê này.');
    await applyCountToDetail({ detail, line, storageIds, user, timestamp });
  }
  for (const entry of newItems) {
    await recordFoundExtra({ stocktake, entry, variants, user, timestamp });
  }
  return getStocktake(stocktakeId, user);
};

// Gửi kết quả cho quản lý, phải kiểm hết các dòng
export const submitStocktake = async (stocktakeId, user) => {
  const stocktake = await Stocktake.findById(stocktakeId);
  if (!stocktake || stocktake.status !== STOCKTAKE_STATUS.IN_PROGRESS) {
    throw appError('Phiếu kiểm kê không ở trạng thái đang kiểm.', 409);
  }
  assertCanCount(stocktake, user, 'Bạn không có quyền gửi kết quả kiểm kê.');
  const uncounted = await StocktakeDetail.countDocuments({ stocktakeId, isCounted: false });
  if (uncounted) throw appError(`Còn ${uncounted} dòng chưa được kiểm đếm.`);
  // Kiểm tra lại trạng thái lúc cập nhật, phòng khi phiếu vừa bị hủy
  const updated = await Stocktake.findOneAndUpdate(
    { _id: stocktakeId, status: STOCKTAKE_STATUS.IN_PROGRESS },
    { $set: { status: STOCKTAKE_STATUS.COUNTED, completedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!updated) throw appError('Phiếu kiểm kê không ở trạng thái đang kiểm.', 409);
  return getStocktake(stocktakeId, user);
};

// Hủy kiểm kê, không khóa tồn nên không cần nhả gì
export const cancelStocktake = async (stocktakeId, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được hủy phiếu kiểm kê.', 403);
  if (!mongoose.Types.ObjectId.isValid(stocktakeId)) throw appError('Mã phiếu kiểm kê không hợp lệ.');
  const { reason } = validateCancelReason(payload);
  const cancellable = [STOCKTAKE_STATUS.DRAFT, STOCKTAKE_STATUS.IN_PROGRESS, STOCKTAKE_STATUS.COUNTED];
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const cancelled = await Stocktake.findOneAndUpdate(
        { _id: stocktakeId, status: { $in: cancellable } },
        {
          $set: {
            status: STOCKTAKE_STATUS.CANCELLED,
            cancelledBy: user._id,
            cancelledAt: new Date(),
            cancelReason: reason,
          },
        },
        { returnDocument: 'after', session },
      );
      if (cancelled) return;
      const exists = await Stocktake.exists({ _id: stocktakeId }).session(session);
      if (!exists) throw appError('Không tìm thấy phiếu kiểm kê.', 404);
      throw appError('Chỉ hủy được phiếu kiểm kê ở trạng thái nháp, đang kiểm hoặc đã đếm xong.', 409);
    });
  } finally {
    await session.endSession();
  }
  return getStocktake(stocktakeId, user);
};

// Duyệt kiểm kê

// Kiểm tra trước xem có vượt sức chứa không, lúc áp dụng sẽ kiểm lại
const assertStocktakeCapacity = async (stocktake, plans, session) => {
  const snapshot = await capacitySnapshot(stocktake.locationId, session, null);
  const violations = capacityViolations(snapshot, capacityDeltasOf(plans));
  if (!violations.length) return;
  const text = violations.map((row) => `${row.code} (${row.projected}/${row.maxCapacity})`).join(', ');
  throw appError(
    `Không duyệt được: vượt sức chứa tại ${text}. Hãy chọn kệ khác cho các món chuyển kệ / món lạ.`,
    409,
  );
};

// Quản lý duyệt kết quả kiểm kê, chỗ này chưa đổi tồn
// Dòng nào lệch thì đưa vào phiếu điều chỉnh, món đã thay đổi thì bỏ qua
export const approveStocktake = async (stocktakeId, user) => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho mới được duyệt kiểm kê.', 403);
  if (!mongoose.Types.ObjectId.isValid(stocktakeId)) throw appError('Mã phiếu kiểm kê không hợp lệ.');
  const session = await mongoose.startSession();
  let adjustmentId = null;
  try {
    await session.withTransaction(async () => {
      adjustmentId = null;
      // Đổi trạng thái trước để không bị vừa duyệt vừa hủy
      const stocktake = await Stocktake.findOneAndUpdate(
        { _id: stocktakeId, status: STOCKTAKE_STATUS.COUNTED },
        { $set: { status: STOCKTAKE_STATUS.APPROVED, approvedBy: user._id } },
        { returnDocument: 'after', session },
      );
      if (!stocktake) throw appError('Phiếu kiểm kê chưa gửi kết quả, đã được xử lý hoặc đã bị hủy.', 409);
      const details = await StocktakeDetail.find({ stocktakeId })
        .sort({ createdAt: 1, _id: 1 })
        .session(session);
      if (details.some((detail) => !detail.isCounted)) {
        throw appError('Tất cả dòng phải được kiểm đếm trước khi duyệt.');
      }
      const itemIds = details.map((detail) => detail.itemId).filter(Boolean);
      const items = await InventoryItem.find({ _id: { $in: itemIds } }).session(session).lean();
      const itemById = new Map(items.map((item) => [String(item._id), item]));
      /**
       * Tra cứu đối tượng món hàng tương ứng với một dòng chi tiết kiểm kê
       */
      const itemOf = (detail) => (detail.itemId ? itemById.get(String(detail.itemId)) || null : null);
      const context = { locationId: stocktake.locationId };
      const plans = details.map((detail) => planStocktakeLine(detail, itemOf(detail), context));
      await assertStocktakeCapacity(stocktake, plans, session);
      const lines = [];
      for (let index = 0; index < details.length; index += 1) {
        const detail = details[index];
        const plan = plans[index];
        detail.appliedOutcome = plan.outcome;
        detail.skippedReason = plan.skippedReason || null;
        await detail.save({ session });
        const line = plan.outcome === OUTCOMES.SKIPPED
          ? null
          : adjustmentLineFor(detail, itemOf(detail), plan);
        if (line) lines.push(line);
      }
      if (lines.length) {
        const adjustment = await createAdjustmentFromStocktake(stocktake, lines, user, session);
        adjustmentId = adjustment._id;
      }
    });
  } finally {
    await session.endSession();
  }
  const stocktake = await getStocktake(stocktakeId, user);
  const adjustment = adjustmentId ? await getStockAdjustment(adjustmentId) : null;
  return { stocktake, summary: stocktake.summary, adjustment };
};
