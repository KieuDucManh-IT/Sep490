// Điều chuyển hàng từ kho tổng về chi nhánh
// Các bước: requested, approved, preparing, shipped, completed
// Chi nhánh gửi yêu cầu bổ sung (phiếu cha)
// Quản lý kho điều phối ở màn Điều phối gom hàng thành các phiếu con
// Nhân viên kho hoặc chi nhánh lấy soạn và xuất phiếu con, phiếu cha không soạn, xuất, nhận
// Xuất thì trừ kho tổng, nhận thì cộng chi nhánh, thiếu hàng thì mở phiếu chênh lệch
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { Shop } from '../../models/shop/Shop.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { StockDiscrepancy } from '../../models/warehouse/transfer/StockDiscrepancy.js';
import User from '../../models/system/User.js';
import { recordStockMovement } from './inventoryLedgerService.js';
import { openTransferDiscrepancies } from './stockDiscrepancyService.js';
import { adjustOrderReservation, moveItem, moveItems } from './itemStateService.js';
import { refillOrderHolds } from './orderStockService.js';
import { compareStorageCode } from './pickSuggestionRules.js';
import { autoAssignTransferItems } from './transferAutoPick.js';
import {
  isDispatchedSource, notifyConsolidationProgress, notifyWarehouseManagers,
  onOrderTransferCompleted, reconcileReceiptHolds,
} from './orderConsolidationService.js';
import { notifyRedispatch, reopenDispatch, supplierLinesOf } from './consolidationDispatchService.js';
import {
  REQUEST_FILTER, closeRequestIfDone, findLinkedDocuments, isDispatchRequest,
  missingOfRequest, notifyRequestReopened, reopenRequestDispatch, supplierProgress,
} from './transferForwardService.js';
import {
  closeRemainingHold, holdPickedItems, pickedItemIds, releaseAllHolds, undoPick,
} from './transferHoldService.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import {
  ROLES, WAREHOUSE_STAFF_ROLE_PATTERN, hasRole, isAdmin, isBranchManager, isBranchManagerOrAdmin,
  isSameUser, isWarehouseManagerOrAdmin, isWarehouseStaff,
} from './shared/roles.js';
import { getCentralWarehouse } from './shared/locations.js';
import { parsePaging, searchRegex } from './shared/pagination.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import {
  validateCreateTransferRequest,
  validateTransferDecision,
  validateTransferPick,
  validateTransferReceipt,
  validateCancelReason,
} from '../../validations/warehouse/stockTransferValidation.js';
import { validateSourceDecision } from '../../validations/warehouse/consolidationDispatchValidation.js';

export const TRANSFER_STATUS = {
  REQUESTED: 'requested',
  DISPATCHED: 'dispatched',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PREPARING: 'preparing',
  SHIPPED: 'shipped',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
};
const LISTABLE_STATUSES = Object.values(TRANSFER_STATUS);
// Phiếu trả hàng dùng chung bảng này nên phải lọc ra
const NOT_RETURN = { direction: { $ne: 'branch_to_central' } };
const PICKER_ROLES = [ROLES.WAREHOUSE_STAFF, ROLES.WAREHOUSE_MANAGER, ROLES.ADMIN];
const NOT_ASSIGNED_MESSAGE = 'Phiếu này chưa được giao cho bạn.';

/**
 * Nối thêm dòng ghi chú có nhãn vào nội dung ghi chú hiện tại của phiếu
 */
const appendNote = (current, label, note) => `${current || ''}\n${label}: ${note}`.trim();

const transferPopulation = [
  { path: 'fromLocationId', select: 'code name type' },
  {
    path: 'toLocationId',
    select: 'code name type shopId',
    populate: { path: 'shopId', select: 'name managerId' },
  },
  { path: 'createdBy', select: 'FullName Email' },
  { path: 'assignedStaffId', select: 'FullName Email' },
  { path: 'approvedBy', select: 'FullName Email' },
  { path: 'shippedBy', select: 'FullName Email' },
  { path: 'receivedBy', select: 'FullName Email' },
  { path: 'cancelledBy', select: 'FullName Email' },
  { path: 'sourceDecidedBy', select: 'FullName Email' },
  { path: 'parentTransferId', select: 'transferCode status' },
  { path: 'sourceOrderId', select: 'orderCode' },
];

// Lấy chi tiết của một hoặc nhiều phiếu
const findDetails = (transferIds) => StockTransferDetail.find({ transferId: { $in: transferIds } })
  .sort({ createdAt: 1 })
  .populate({
    path: 'variantId',
    select: 'sku size color productId',
    populate: { path: 'productId', select: 'productCode name' },
  })
  .populate('fromStorageId', 'code name type')
  .populate('itemIds', 'itemCode serialNumber status')
  // Danh sách lấy hàng hiện mã món và mã kệ
  .populate('pickAllocations.itemIds', 'itemCode serialNumber status')
  .populate('pickAllocations.storageId', 'code name')
  .populate('discrepancyId', 'discrepancyCode status quantityMissing quantityResolved');

/**
 * Lấy thông tin kho tổng duy nhất đang hoạt động phục vụ nghiệp vụ điều chuyển
 */
const centralWarehouse = () => getCentralWarehouse(null, {
  select: '_id code name',
  message: 'Hệ thống cần cấu hình đúng một kho tổng đang hoạt động trước khi điều chuyển hàng.',
});

// Chi nhánh và quyền xem

const getBranchShops = async (user) => {
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý chi nhánh mới có thể tạo yêu cầu bổ sung hàng.', 403);
  }
  return Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .select('_id name')
    .sort({ createdAt: 1, _id: 1 })
    .lean();
};

/**
 * Lấy kho cửa hàng duy nhất đang hoạt động của một chi nhánh cụ thể
 */
const getShopInventoryLocation = async (shopId) => {
  const locations = await InventoryLocation.find({ shopId, type: 'store', status: 'active' })
    .select('_id shopId code name')
    .lean();
  if (!locations.length) throw appError('Chi nhánh chưa được cấu hình kho cửa hàng.', 409);
  if (locations.length !== 1) throw appError('Chi nhánh phải có đúng một kho cửa hàng đang hoạt động.', 409);
  return locations[0];
};

// Lấy chi nhánh đang chọn, chưa chọn thì lấy chi nhánh đầu tiên có kho
const pickSelectedBranch = (branches, activeBranchId) => {
  const active = branches.find((shop) =>
    String(shop._id) === String(activeBranchId) && shop.inventoryLocation);
  if (active) return active;
  if (branches.length === 1 && branches[0].inventoryLocation) return branches[0];
  return branches.find((shop) => shop.inventoryLocation) || null;
};

// Lấy thông tin chi nhánh và kho tổng cho màn tạo yêu cầu
export const getBranchTransferContext = async (user, activeBranchId = '') => {
  const shops = await getBranchShops(user);
  let locations = [];
  if (shops.length) {
    locations = await InventoryLocation.find({
      shopId: { $in: shops.map((shop) => shop._id) },
      type: 'store',
      status: 'active',
    })
      .select('_id shopId code name')
      .lean();
  }
  const locationByShop = new Map(locations.map((location) => [String(location.shopId), location]));
  const branches = shops.map((shop) => ({
    ...shop,
    inventoryLocation: locationByShop.get(String(shop._id)) || null,
  }));
  return {
    branches,
    selectedBranch: pickSelectedBranch(branches, activeBranchId),
    centralWarehouse: await centralWarehouse(),
  };
};

// Kho cửa hàng nếu người dùng là quản lý của chi nhánh đó, không thì null
const ownedStoreLocation = async (locationId, user) => {
  const location = await InventoryLocation.findOne({ _id: locationId, type: 'store', status: 'active' })
    .populate('shopId', 'managerId status isDeleted name')
    .lean();
  const shop = location?.shopId;
  const owned = shop
    && shop.status === 'ACTIVE'
    && !shop.isDeleted
    && String(shop.managerId) === String(user._id);
  return owned ? location : null;
};

/**
 * Xác thực người dùng có quyền quản lý kho chi nhánh đang thao tác điều chuyển
 */
const assertBranchOwnsLocation = async (locationId, user) => {
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Bạn không có quyền tạo hoặc nhận yêu cầu điều chuyển.', 403);
  }
  const location = await ownedStoreLocation(locationId, user);
  if (!location) {
    throw appError(
      'Kho chi nhánh không tồn tại, không hoạt động hoặc không thuộc chi nhánh bạn quản lý.',
      403,
    );
  }
  return location;
};

// Phiếu chi nhánh sang chi nhánh không thuộc việc của kho tổng nên báo như không có phiếu
const canAccessTransfer = async (transfer, user) => {
  const centralSide = isWarehouseManagerOrAdmin(user) || isWarehouseStaff(user);
  if (centralSide && transfer.direction === 'branch_to_branch') {
    throw appError('Không tìm thấy yêu cầu điều chuyển.', 404);
  }
  if (isWarehouseManagerOrAdmin(user)) return;
  if (isWarehouseStaff(user) && isSameUser(transfer.assignedStaffId, user)) return;
  // Phiếu chi nhánh sang chi nhánh thì chi nhánh lấy hàng cũng được xem
  if (transfer.direction === 'branch_to_branch' && isBranchManager(user)
    && await ownedStoreLocation(transfer.fromLocationId, user)) return;
  await assertBranchOwnsLocation(transfer.toLocationId, user);
};

/**
 * Kiểm tra nhân viên kho hiện tại có phải người được phân công xử lý phiếu điều chuyển
 */
const assertAssignedStaff = (transfer, user) => {
  if (isWarehouseStaff(user) && !isSameUser(transfer.assignedStaffId, user)) {
    throw appError(NOT_ASSIGNED_MESSAGE, 403);
  }
};

// Chi tiết phiếu điều chuyển
export const getStockTransfer = async (transferId, user = null) => {
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const transfer = await StockTransfer.findOne({ _id: transferId, ...NOT_RETURN })
    .populate(transferPopulation);
  if (!transfer) throw appError('Không tìm thấy yêu cầu điều chuyển.', 404);
  if (user) await canAccessTransfer(transfer, user);
  const items = await findDetails([transferId]);
  const links = await findLinkedDocuments(transfer._id);
  return {
    ...transfer.toObject(),
    items,
    hasDiscrepancy: items.some((item) => item.discrepancyId),
    ...links,
    ...await requestProgressOf(transfer),
  };
};

// Tiến độ của yêu cầu bổ sung: phần còn chờ điều phối, phần NCC và các mẫu chưa tạo phiếu nhập
// Phiếu cha NCC của đơn khách (TASK-034) chỉ có phần NCC, không phải yêu cầu của chi nhánh
const requestProgressOf = async (transfer) => {
  const parent = transfer.direction === 'central_to_branch' && !transfer.parentTransferId
    && isDispatchRequest(transfer);
  if (!parent) return {};
  if (transfer.sourceOrderId) {
    const progress = await supplierProgress(transfer);
    return {
      isOrderSupplier: true,
      supplierProgress: progress,
      supplierLines: progress.uncovered && transfer.status === TRANSFER_STATUS.DISPATCHED
        ? await supplierLinesOf(transfer)
        : [],
    };
  }
  const missing = await missingOfRequest(transfer);
  const progress = await supplierProgress(transfer);
  return {
    isRequest: true,
    missingQuantity: [...missing.values()].reduce((total, value) => total + value, 0),
    supplierProgress: progress,
    supplierLines: progress.uncovered && transfer.status === TRANSFER_STATUS.DISPATCHED
      ? await supplierLinesOf(transfer)
      : [],
  };
};

// Đánh dấu phiếu nào có chênh lệch
export const withDiscrepancyFlag = async (result) => {
  const rows = Array.isArray(result) ? result : result.items;
  if (!rows.length) return result;
  const rowIds = rows.map((row) => row._id);
  const flaggedIds = await StockDiscrepancy.distinct('transferId', { transferId: { $in: rowIds } });
  const flagged = new Set(flaggedIds.map(String));
  const marked = rows.map((row) => ({
    ...(typeof row.toObject === 'function' ? row.toObject() : row),
    hasDiscrepancy: flagged.has(String(row._id)),
  }));
  return Array.isArray(result) ? marked : { ...result, items: marked };
};

// Danh sách

const TRANSFER_SCOPES = ['incoming', 'outgoing'];
const NOT_BRANCH_TO_BRANCH = { direction: { $ne: 'branch_to_branch' } };
// Phiếu cha: yêu cầu bổ sung của chi nhánh hoặc phiếu cha NCC của đơn khách (TASK-034)
// Phiếu gom của đơn không có dispatch.status nên không phải phiếu cha
const PARENT_CONDITIONS = [
  REQUEST_FILTER,
  { direction: 'central_to_branch', parentTransferId: null, 'dispatch.status': { $ne: null } },
];
const NOT_PARENT = { $nor: PARENT_CONDITIONS };
/**
 * Kiểm tra bản ghi điều chuyển có phải phiếu cha cần tính tiến độ tổng hợp hay không
 */
const isParentRow = (row) => row.direction === 'central_to_branch' && !row.parentTransferId
  && (!row.sourceOrderId || Boolean(row.dispatch?.status));

// Tab danh sách của chi nhánh: incoming là hàng về, outgoing là hàng phải gửi đi
const readTransferScope = (query = {}) => {
  if (query.scope == null || query.scope === '') return null;
  if (!TRANSFER_SCOPES.includes(query.scope)) throw appError('Tab danh sách không hợp lệ.', 400);
  return query.scope;
};

// Kho tổng chỉ thấy phiếu mình phải xử lý, nhân viên kho chỉ thấy phiếu được giao
// Chi nhánh thấy phiếu gửi về kho mình và phiếu gom hàng lấy từ kho mình, lọc theo tab nếu có
// Quản lý kho không thấy phiếu cha, phiếu cha đã nằm ở màn Điều phối gom hàng
// Tab Hàng về của chi nhánh chỉ hiện phiếu cha, phiếu con xem trong chi tiết phiếu cha
const branchLocationIds = async (user) => {
  const shopIds = await Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .distinct('_id');
  return InventoryLocation.find({ shopId: { $in: shopIds }, type: 'store' }).distinct('_id');
};

/**
 * Tạo bộ lọc phạm vi truy vấn phiếu điều chuyển phù hợp với vai trò người dùng
 */
const scopeFilterFor = async (user, query = {}) => {
  if (isWarehouseStaff(user)) return { filter: { assignedStaffId: user._id, ...NOT_BRANCH_TO_BRANCH } };
  if (isWarehouseManagerOrAdmin(user)) return { filter: { ...NOT_BRANCH_TO_BRANCH, ...NOT_PARENT } };
  if (!isBranchManagerOrAdmin(user)) throw appError('Bạn không có quyền xem phiếu điều chuyển.', 403);
  const scope = readTransferScope(query);
  const locationIds = await branchLocationIds(user);
  const incoming = { toLocationId: { $in: locationIds }, parentTransferId: null };
  const outgoing = { direction: 'branch_to_branch', fromLocationId: { $in: locationIds } };
  const branch = { incomingLocationIds: scope === 'outgoing' ? null : locationIds };
  if (scope === 'incoming') return { filter: incoming, ...branch };
  if (scope === 'outgoing') return { filter: outgoing, ...branch };
  return { filter: { $or: [incoming, outgoing] }, ...branch };
};

// Id phiếu cha có phiếu con khớp điều kiện, chỉ xét phiếu con gửi về kho của chi nhánh
const parentIdsOfChildren = (locationIds, condition) => StockTransfer.distinct('parentTransferId', {
  ...condition,
  parentTransferId: { $ne: null },
  toLocationId: { $in: locationIds },
});

// Gõ mã phiếu con ở tab Hàng về thì ra phiếu cha của nó
const withChildCodeSearch = async (searchFilter, search, locationIds) => {
  const regex = searchRegex(search);
  if (!searchFilter || !regex || !locationIds) return searchFilter;
  const parentIds = await parentIdsOfChildren(locationIds, { transferCode: regex });
  if (!parentIds.length) return searchFilter;
  return { $or: [...searchFilter.$or, { _id: { $in: parentIds } }] };
};

// Bộ lọc trạng thái riêng của tab Hàng về, tính theo phiếu cha
const INCOMING_STATES = ['waiting_dispatch', 'processing', 'incoming_goods', 'completed', 'closed'];
/**
 * Xây dựng điều kiện lọc trạng thái cho tab hàng về của quản lý chi nhánh
 */
const incomingStateFilter = async (state, locationIds) => {
  if (!state) return null;
  if (!INCOMING_STATES.includes(state)) throw appError('Trạng thái lọc không hợp lệ.', 400);
  if (state === 'waiting_dispatch') {
    return { $or: [{ status: TRANSFER_STATUS.REQUESTED }, { status: TRANSFER_STATUS.DISPATCHED, 'dispatch.status': 'pending' }] };
  }
  if (state === 'processing') {
    // Phiếu gom của đơn không có phiếu con, đang soạn thì cũng là đang xử lý
    return {
      $or: [
        { status: TRANSFER_STATUS.DISPATCHED, 'dispatch.status': { $ne: 'pending' } },
        { status: { $in: [TRANSFER_STATUS.APPROVED, TRANSFER_STATUS.PREPARING] } },
      ],
    };
  }
  if (state === 'incoming_goods') {
    const parentIds = await parentIdsOfChildren(locationIds || [], { status: TRANSFER_STATUS.SHIPPED });
    return { $or: [{ status: TRANSFER_STATUS.SHIPPED }, { _id: { $in: parentIds } }] };
  }
  if (state === 'completed') return { status: TRANSFER_STATUS.COMPLETED };
  return { status: { $in: [TRANSFER_STATUS.REJECTED, TRANSFER_STATUS.CANCELLED] } };
};

// Tiến độ của từng phiếu cha trong trang, tính một lần cho cả trang
// requested: số chi nhánh xin, shipped: đã xuất, received: đã nhận tốt, incoming: số phiếu con đang về
const withParentProgress = async (result) => {
  const rows = Array.isArray(result) ? result : result.items;
  const parentIds = rows.filter(isParentRow).map((row) => row._id);
  if (!parentIds.length) return result;
  const children = await StockTransfer.find({ parentTransferId: { $in: parentIds } })
    .select('parentTransferId status')
    .lean();
  const details = await StockTransferDetail.find({ transferId: { $in: [...parentIds, ...children.map((row) => row._id)] } })
    .select('transferId quantityRequested quantityShipped quantityReceived quantityDamaged')
    .lean();
  const byTransfer = groupBy(details, (row) => String(row.transferId));
  /**
   * Tính tổng một trường số lượng từ danh sách chi tiết của một phiếu điều chuyển
   */
  const sumOf = (id, pick) => (byTransfer.get(String(id)) || []).reduce((total, row) => total + pick(row), 0);
  const progress = new Map(parentIds.map((id) => [String(id), {
    requested: sumOf(id, (row) => row.quantityRequested || 0), shipped: 0, received: 0, incoming: 0,
  }]));
  for (const child of children) {
    const entry = progress.get(String(child.parentTransferId));
    if (CHILD_DONE_STATUSES.includes(child.status)) {
      entry.shipped += sumOf(child._id, (row) => row.quantityShipped || 0);
    }
    entry.received += sumOf(child._id, (row) => Math.max((row.quantityReceived || 0) - (row.quantityDamaged || 0), 0));
    if (child.status === TRANSFER_STATUS.SHIPPED) entry.incoming += 1;
  }
  const marked = rows.map((row) => (progress.has(String(row._id))
    ? { ...row, isParent: true, progress: progress.get(String(row._id)) }
    : row));
  return Array.isArray(result) ? marked : { ...result, items: marked };
};

// Danh sách phiếu điều chuyển, có gửi page hoặc limit thì mới phân trang
export const listStockTransfers = async (user, query = {}) => {
  const status = query.status && LISTABLE_STATUSES.includes(query.status) ? { status: query.status } : {};
  // Ghép bằng $and để điều kiện chiều phiếu của từng vai trò không đè lên NOT_RETURN
  const scope = await scopeFilterFor(user, query);
  const stateFilter = scope.incomingLocationIds
    ? await incomingStateFilter(query.state, scope.incomingLocationIds)
    : null;
  const filter = andFilter(andFilter({ ...NOT_RETURN, ...status }, scope.filter), stateFilter);
  const searchFilter = await withChildCodeSearch(await buildSearchFilter(query.search, {
    codeField: 'transferCode',
    locationFields: ['fromLocationId', 'toLocationId'],
    userFields: ['createdBy', 'assignedStaffId'],
  }), query.search, scope.incomingLocationIds);
  const result = await listSlips({
    Model: StockTransfer,
    filter: andFilter(filter, searchFilter),
    /**
     * Nạp các thông tin liên quan cho truy vấn danh sách phiếu điều chuyển
     */
    decorate: (find) => find.populate(transferPopulation),
    paging: parsePaging(query),
    attachDetails: { findDetails, parentField: 'transferId' },
    summary: {
      DetailModel: StockTransferDetail,
      parentField: 'transferId',
      quantityField: 'quantityRequested',
    },
  });
  return withParentProgress(await withDiscrepancyFlag(result));
};

// Danh sách nhân viên kho để giao việc
export const listWarehouseTransferStaff = () => User.find({
  Role: WAREHOUSE_STAFF_ROLE_PATTERN,
  Status: /^active$/i,
})
  .select('FullName Email')
  .sort({ FullName: 1 })
  .lean();

// Tạo yêu cầu

const pickRequestShop = (shops, branchId) => {
  let shop = null;
  if (branchId) shop = shops.find((row) => String(row._id) === branchId);
  else if (shops.length === 1) shop = shops[0];
  if (!shop) {
    throw appError(
      'Không xác định được chi nhánh đang thao tác. Hãy chọn chi nhánh trong thanh điều hướng rồi thử lại.',
      409,
    );
  }
  return shop;
};

/**
 * Kiểm tra toàn bộ biến thể điều chuyển đều tồn tại và thuộc sản phẩm đang kinh doanh
 */
const assertVariantsActive = (variants, expectedCount) => {
  const invalid = variants.length !== expectedCount
    || variants.some((variant) => !variant.productId || variant.productId.status !== 'active');
  if (invalid) throw appError('Có biến thể không tồn tại hoặc đã ngừng kinh doanh.');
};

// Quản lý chi nhánh tạo yêu cầu bổ sung hàng
export const createTransferRequest = async (payload, user) => {
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý chi nhánh mới có thể tạo yêu cầu bổ sung hàng.', 403);
  }
  const data = validateCreateTransferRequest(payload);
  const shops = await getBranchShops(user);
  const shop = pickRequestShop(shops, data.branchId);
  const [central, branch, variants] = await Promise.all([
    centralWarehouse(),
    getShopInventoryLocation(shop._id),
    ProductVariant.find({ _id: { $in: data.items.map((item) => item.variantId) }, status: 'active' })
      .populate('productId', 'status')
      .lean(),
  ]);
  assertVariantsActive(variants, data.items.length);
  const session = await mongoose.startSession();
  let transferId;
  try {
    await session.withTransaction(async () => {
      const [transfer] = await StockTransfer.create([{
        transferCode: makeCode('DC'),
        fromLocationId: central._id,
        toLocationId: branch._id,
        createdBy: user._id,
        status: TRANSFER_STATUS.REQUESTED,
        dispatch: { status: 'pending', dispatchRequestedAt: new Date() },
        note: data.note,
      }], { session });
      transferId = transfer._id;
      await StockTransferDetail.insertMany(data.items.map((item) => ({ transferId, ...item })), { session });
    });
  } finally {
    await session.endSession();
  }
  const created = await getStockTransfer(transferId, user);
  await notifyWarehouseManagers({
    title: 'Có yêu cầu bổ sung chờ điều phối',
    message: `Chi nhánh ${shop.name} gửi yêu cầu ${created.transferCode}, vui lòng điều phối nơi lấy hàng.`,
    link: '/warehousemanager/consolidation-dispatch',
    referenceType: 'StockTransfer',
    referenceId: transferId,
  });
  return created;
};

// Từ chối

// Từ chối yêu cầu chưa điều phối, yêu cầu đóng luôn
const rejectRequest = async (transfer, decision, user, session) => {
  transfer.status = TRANSFER_STATUS.REJECTED;
  transfer.approvedBy = user._id;
  transfer.approvedAt = new Date();
  if (transfer.dispatch?.status) transfer.dispatch.status = 'closed';
  if (decision.note) transfer.note = appendNote(transfer.note, 'Từ chối', decision.note);
  await transfer.save({ session });
};

/**
 * Tìm nhân viên kho đang hoạt động theo mã hoặc báo lỗi nếu không hợp lệ
 */
const loadActiveStaffOrThrow = async (staffId, session) => {
  const staff = await User.findOne({ _id: staffId, Role: WAREHOUSE_STAFF_ROLE_PATTERN, Status: /^active$/i })
    .session(session);
  if (!staff) throw appError('Nhân viên kho được giao không tồn tại hoặc đã ngừng hoạt động.', 400);
  return staff;
};

// Quản lý kho từ chối yêu cầu bổ sung chưa điều phối
// Duyệt thì làm ở màn Điều phối gom hàng nên gửi approve sẽ báo 409
export const decideTransferRequest = async (transferId, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho tổng mới được duyệt yêu cầu điều chuyển.', 403);
  }
  if (payload?.decision === 'approve') {
    throw appError('Yêu cầu bổ sung được xử lý ở màn Điều phối gom hàng.', 409);
  }
  const decision = validateTransferDecision(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...REQUEST_FILTER,
        status: TRANSFER_STATUS.REQUESTED,
      })
        .session(session);
      if (!transfer) throw appError('Yêu cầu không còn ở trạng thái chờ duyệt.', 409);
      await rejectRequest(transfer, decision, user, session);
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Chi nhánh lấy hàng xác nhận phiếu gom

// Số giao được của từng dòng: từ chối thì mọi dòng bằng 0, xác nhận thì phải gửi đủ dòng
const sourceApprovedQuantities = (details, data) => {
  if (data.decision === 'reject') return new Map(details.map((detail) => [String(detail._id), 0]));
  const byId = new Map(details.map((detail) => [String(detail._id), detail]));
  if (data.items.length !== details.length || data.items.some((item) => !byId.has(item.detailId))) {
    throw appError('Cần nhập số giao được cho đầy đủ các dòng trong phiếu.');
  }
  for (const item of data.items) {
    if (item.quantityApproved > byId.get(item.detailId).quantityRequested) {
      throw appError('Số giao được không được lớn hơn số yêu cầu.');
    }
  }
  return new Map(data.items.map((item) => [item.detailId, item.quantityApproved]));
};

// Nhả phần chi nhánh lấy không giao: giảm quantityReserved và giảm bản ghi giữ hàng theo id phiếu
const releaseSourceCut = async ({ transfer, detail, quantity }, session) => {
  const row = await adjustOrderReservation({
    locationId: transfer.fromLocationId, variantId: detail.variantId, quantity: -quantity,
  }, session);
  if (!row) throw appError('Số giữ hàng ở chi nhánh không khớp, vui lòng báo quản lý kho.', 409);
  const holds = await InventoryReservation.find({
    orderType: 'transfer', status: 'active', orderId: transfer._id, variantId: detail.variantId,
  }).session(session);
  let left = quantity;
  for (const hold of holds) {
    if (left <= 0) break;
    const taken = Math.min(left, hold.quantity);
    hold.quantity -= taken;
    if (hold.quantity <= 0) {
      hold.quantity = taken;
      hold.status = 'released';
    }
    left -= taken;
    await hold.save({ session });
  }
};

// Phần bị giảm làm đơn hoặc yêu cầu bổ sung quay lại chờ quản lý kho điều phối
const reopenAfterCut = async ({ transfer, details, excluded, reason }, session) => {
  if (transfer.sourceOrderId) {
    const order = await reopenDispatch({
      orderType: transfer.sourceOrderType,
      orderId: transfer.sourceOrderId,
      consolidationRequestId: transfer.consolidationRequestId,
      transferId: transfer._id,
      sourceDecision: { locationId: transfer.fromLocationId, details },
      excluded,
    }, session);
    return { order };
  }
  const parent = await StockTransfer.findById(transfer.parentTransferId).session(session);
  const request = await reopenRequestDispatch(parent, `Phiếu ${transfer.transferCode}: ${reason}`, session);
  return { request };
};

// Quản lý chi nhánh lấy hàng (hoặc admin) xác nhận số giao được từng dòng, hoặc từ chối cả phiếu
// Dùng cho phiếu gom của đơn và phiếu con của yêu cầu bổ sung
// Có dòng bị giảm thì bắt buộc có lý do; phần giảm được nhả và nguồn quay lại chờ quản lý kho điều phối
export const decideSourceTransfer = async (transferId, payload, user) => {
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const data = validateSourceDecision(payload);
  const sourceTransfer = {
    _id: transferId,
    direction: 'branch_to_branch',
    $or: [{ sourceOrderId: { $ne: null } }, { childKind: 'dispatch' }],
  };
  const found = await StockTransfer.findOne(sourceTransfer).select('fromLocationId').lean();
  if (!found) throw appError('Không tìm thấy phiếu gom hàng.', 404);
  if (!isAdmin(user) && !(isBranchManager(user) && await ownedStoreLocation(found.fromLocationId, user))) {
    throw appError('Chỉ quản lý chi nhánh lấy hàng mới được xác nhận phiếu này.', 403);
  }
  const session = await mongoose.startSession();
  let transfer = null;
  let reopened = {};
  try {
    await session.withTransaction(async () => {
      transfer = await StockTransfer.findOne({ ...sourceTransfer, status: TRANSFER_STATUS.REQUESTED })
        .session(session);
      if (!transfer) throw appError('Phiếu không còn chờ chi nhánh xác nhận.', 409);
      const details = await StockTransferDetail.find({ transferId }).session(session);
      const approvedOf = sourceApprovedQuantities(details, data);
      const reduced = details.some((detail) => approvedOf.get(String(detail._id)) < detail.quantityRequested);
      if (reduced && !data.reason) throw appError('Nhập lý do khi giảm số hoặc từ chối phiếu.');
      const excluded = new Map();
      for (const detail of details) {
        const approved = approvedOf.get(String(detail._id));
        const cut = detail.quantityRequested - approved;
        if (cut > 0) {
          await releaseSourceCut({ transfer, detail, quantity: cut }, session);
          excluded.set(String(detail.variantId), new Set([String(transfer.fromLocationId)]));
        }
        detail.quantityApproved = approved;
        await detail.save({ session });
      }
      const now = new Date();
      const anyApproved = details.some((detail) => detail.quantityApproved > 0);
      transfer.status = anyApproved ? TRANSFER_STATUS.APPROVED : TRANSFER_STATUS.REJECTED;
      if (anyApproved) {
        transfer.approvedBy = user._id;
        transfer.approvedAt = now;
      }
      transfer.sourceDecidedBy = user._id;
      transfer.sourceDecidedAt = now;
      transfer.sourceDecisionReason = data.reason;
      await transfer.save({ session });
      if (anyApproved) await autoAssignTransferItems(transfer, session, { strict: true });
      if (reduced) reopened = await reopenAfterCut({ transfer, details, excluded, reason: data.reason }, session);
    });
  } finally {
    await session.endSession();
  }
  await notifyRedispatch(reopened.order, transfer);
  await notifyRequestReopened(reopened.request);
  return getStockTransfer(transferId, user);
};

// Soạn hàng

const assertCanPick = (user, message) => {
  if (!hasRole(user, PICKER_ROLES)) throw appError(message, 403);
};

// Ai được soạn và xuất phiếu: phiếu chi nhánh sang chi nhánh là quản lý chi nhánh lấy hàng,
// còn lại là nhân viên kho được giao hoặc quản lý kho
const assertCanPickTransfer = async (transfer, user, message) => {
  if (transfer.direction === 'branch_to_branch') {
    if (!isBranchManager(user) || !await ownedStoreLocation(transfer.fromLocationId, user)) {
      throw appError(message, 403);
    }
    return;
  }
  assertCanPick(user, message);
  assertAssignedStaff(transfer, user);
};

// Quản lý kho giao nhân viên soạn hàng cho phiếu lấy hàng từ kho tổng do điều phối tạo
export const assignTransferStaff = async (transferId, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) throw appError('Chỉ quản lý kho tổng mới được giao nhân viên.', 403);
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  if (!mongoose.isValidObjectId(payload?.assignedStaffId)) {
    throw appError('Chọn nhân viên kho phụ trách soạn và xuất hàng.');
  }
  const staff = await loadActiveStaffOrThrow(payload.assignedStaffId, null);
  const updated = await StockTransfer.findOneAndUpdate(
    {
      _id: transferId,
      direction: 'central_to_branch',
      $or: [{ sourceOrderId: { $ne: null } }, { childKind: 'dispatch' }],
      status: TRANSFER_STATUS.APPROVED,
    },
    { $set: { assignedStaffId: staff._id } },
    { returnDocument: 'after' },
  );
  if (!updated) throw appError('Chỉ giao nhân viên cho phiếu gom hàng từ kho tổng đang chờ soạn.', 409);
  return getStockTransfer(transferId, user);
};

// Soạn được khi phiếu đã duyệt hoặc đang soạn (soạn lại)
const PICKABLE_STATUSES = [TRANSFER_STATUS.APPROVED, TRANSFER_STATUS.PREPARING];

/**
 * Nhóm danh sách phần tử thành Map theo khóa tạo bởi hàm trích xuất
 */
const groupBy = (rows, keyOf) => rows.reduce((map, row) => {
  const key = keyOf(row);
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(row);
  return map;
}, new Map());

// Kệ và món của một dòng cho màn soạn hàng, chỉ đọc
// Món đang giữ cho phiếu này thì held = true, món rảnh held = false, món giữ cho nơi khác không trả về
// Kho tổng nhóm theo kệ đang hoạt động, chi nhánh lấy không chia kệ nên chỉ có một nhóm
export const getTransferPickShelves = async (transferId, detailId, user) => {
  if (!mongoose.isValidObjectId(transferId) || !mongoose.isValidObjectId(detailId)) {
    throw appError('Mã phiếu hoặc dòng hàng không hợp lệ.');
  }
  const transfer = await StockTransfer.findOne({ _id: transferId, ...NOT_RETURN })
    .select('_id status direction fromLocationId assignedStaffId')
    .lean();
  if (!transfer) throw appError('Không tìm thấy phiếu điều chuyển.', 404);
  await assertCanPickTransfer(transfer, user, 'Bạn không có quyền soạn hàng.');
  if (!PICKABLE_STATUSES.includes(transfer.status)) {
    throw appError('Phiếu chưa ở trạng thái chờ soạn hàng.', 409);
  }
  const detail = await StockTransferDetail.findOne({ _id: detailId, transferId })
    .select('_id variantId quantityApproved pickAllocations')
    .lean();
  if (!detail) throw appError('Không tìm thấy dòng hàng.', 404);
  const fromStore = transfer.direction === 'branch_to_branch';
  const shelves = fromStore ? [] : await StorageLocation
    .find({ locationId: transfer.fromLocationId, status: 'active', type: 'shelf' })
    .select('_id code name')
    .lean();
  const base = { detailId: detail._id, quantityApproved: detail.quantityApproved || 0 };
  if (!fromStore && !shelves.length) return { ...base, shelves: [] };
  // Món trong pickAllocations là dữ liệu cũ có thể chưa có heldBy
  const ownHeld = {
    status: 'reserved',
    $or: [
      { 'heldBy.type': 'transfer', 'heldBy.id': transfer._id },
      { _id: { $in: pickedItemIds([detail]) } },
    ],
  };
  const items = await InventoryItem.find({
    locationId: transfer.fromLocationId,
    variantId: detail.variantId,
    storageId: fromStore ? null : { $in: shelves.map((shelf) => shelf._id) },
    $or: [{ status: 'available' }, ownHeld],
  })
    .select('_id itemCode serialNumber storageId status')
    .lean();
  /**
   * Chuyển đổi bản ghi món hàng sang dữ liệu hiển thị cho màn hình soạn hàng
   */
  const toRow = (item) => ({
    _id: item._id, itemCode: item.itemCode, serialNumber: item.serialNumber, held: item.status === 'reserved',
  });
  /**
   * Sắp xếp hai món hàng theo mã cá thể theo thứ tự tự nhiên
   */
  const byCode = (a, b) => compareStorageCode(a.itemCode, b.itemCode);
  if (fromStore) {
    return { ...base, shelves: items.length ? [{ storageId: null, code: '', name: '', items: items.map(toRow).sort(byCode) }] : [] };
  }
  const byShelf = groupBy(items, (item) => String(item.storageId));
  return {
    ...base,
    shelves: shelves
      .filter((shelf) => byShelf.has(String(shelf._id)))
      .sort((a, b) => compareStorageCode(a.code, b.code))
      .map((shelf) => ({
        storageId: shelf._id,
        code: shelf.code,
        name: shelf.name,
        items: byShelf.get(String(shelf._id)).map(toRow).sort(byCode),
      })),
  };
};

// Một món chỉ được nằm ở một ô phân bổ, kể cả giữa các dòng
const assertNoDuplicateItems = (lines) => {
  const seen = new Set();
  for (const line of lines) {
    for (const allocation of line.allocations) {
      for (const itemId of allocation.itemIds) {
        if (seen.has(String(itemId))) throw appError('Một món chỉ được chọn một lần.');
        seen.add(String(itemId));
      }
    }
  }
};

// Các món đã chọn nhưng không còn lấy được nữa
const unavailableItemCodes = async (itemIds, place, session) => {
  const okItems = await InventoryItem.find({ _id: { $in: itemIds }, ...place, status: 'available' })
    .select('_id')
    .session(session)
    .lean();
  const okIds = new Set(okItems.map((item) => String(item._id)));
  const missing = itemIds.filter((id) => !okIds.has(String(id)));
  const rows = await InventoryItem.find({ _id: { $in: missing } }).select('itemCode').session(session).lean();
  return rows.map((item) => item.itemCode).filter(Boolean);
};

// Kiểm tra kệ và món nhân viên chọn
const checkPickAllocation = async ({ transfer, detail, allocation, session }) => {
  let storageCode = 'chưa gán vị trí';
  if (allocation.storageId) {
    const shelf = await StorageLocation.findOne({
      _id: allocation.storageId,
      locationId: transfer.fromLocationId,
      status: 'active',
    })
      .select('code')
      .session(session)
      .lean();
    if (!shelf) throw appError('Vị trí xuất không thuộc kho tổng hoặc đã ngừng hoạt động.');
    storageCode = shelf.code;
  }
  const place = {
    locationId: transfer.fromLocationId,
    storageId: allocation.storageId,
    variantId: detail.variantId,
  };
  if (allocation.itemIds.length !== allocation.quantity) {
    throw appError('Chọn đúng số món hàng cho từng vị trí.');
  }
  const count = await InventoryItem.countDocuments({
    _id: { $in: allocation.itemIds },
    ...place,
    status: 'available',
  })
    .session(session);
  if (count !== allocation.quantity) {
    // Gợi ý có thể đã cũ nên báo rõ món nào không còn
    const codes = await unavailableItemCodes(allocation.itemIds, place, session);
    const which = codes.length ? `: ${codes.join(', ')}` : '';
    throw appError(`Một số món hàng tại ${storageCode} đã thay đổi vị trí hoặc trạng thái${which}.`, 409);
  }
};

// Nhân viên lưu các món đã soạn, chưa trừ tồn nhưng giữ từng món (reserved) để phiếu khác không lấy mất
// Soạn lại khi đang soạn thì nhả các món cũ trước rồi giữ các món mới
export const saveTransferPick = async (transferId, payload, user) => {
  const data = validateTransferPick(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...NOT_RETURN,
        status: { $in: PICKABLE_STATUSES },
      })
        .session(session);
      if (!transfer) throw appError('Phiếu chưa ở trạng thái chờ soạn hàng.', 409);
      await assertCanPickTransfer(transfer, user, 'Bạn không có quyền soạn hàng.');
      if (data.partial && !transfer.sourceOrderId) {
        throw appError('Chỉ phiếu gom hàng của đơn mới được xuất phần đang có.');
      }
      const details = await StockTransferDetail.find({ transferId }).session(session);
      const byId = new Map(details.map((line) => [String(line._id), line]));
      const approvedCount = details.filter((line) => line.quantityApproved > 0).length;
      const missingLine = data.items.length !== approvedCount && !data.partial;
      if (missingLine || data.items.some((line) => !byId.has(line.detailId))) {
        throw appError('Phân bổ đầy đủ các dòng hàng đã duyệt.');
      }
      assertNoDuplicateItems(data.items);
      await undoPick(transfer, details, session);
      for (const detail of details) detail.pickAllocations = [];
      // Phiếu gom xuất thiếu thì các dòng không có mặt trong danh sách coi như không xuất món nào
      transfer.shortShipReason = data.partial ? data.reason : '';
      for (const line of data.items) {
        const detail = byId.get(line.detailId);
        const allocated = line.allocations.reduce((sum, row) => sum + row.quantity, 0);
        if (data.partial ? allocated > detail.quantityApproved : allocated !== detail.quantityApproved) {
          throw appError('Tổng số lượng các vị trí phải bằng số lượng được duyệt.');
        }
        for (const allocation of line.allocations) {
          await checkPickAllocation({ transfer, detail, allocation, session });
        }
        detail.pickAllocations = line.allocations;
        await holdPickedItems({ transfer, detail }, session);
      }
      for (const detail of details) await detail.save({ session });
      transfer.status = TRANSFER_STATUS.PREPARING;
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Xuất kho

// Chuyển món đã soạn (reserved) sang đang vận chuyển và bỏ giữ món
// Chỉ nhận món đang giữ cho chính phiếu này; món chưa có heldBy là dữ liệu cũ trước khi backfill
// Phiếu soạn trước khi có giữ món thì món còn available, vẫn xuất được để chạy hết dữ liệu cũ
const moveShippedItemsToInTransit = async ({ transfer, detail, allocation, storageId, user, session }) => {
  const items = await InventoryItem.find({
    _id: { $in: allocation.itemIds },
    locationId: transfer.fromLocationId,
    storageId,
    variantId: detail.variantId,
    $or: [
      { status: 'available' },
      { status: 'reserved', 'heldBy.id': transfer._id },
      { status: 'reserved', heldBy: null },
    ],
  }).session(session);
  const sameState = new Set(items.map((item) => item.status)).size <= 1;
  if (items.length !== allocation.quantity || !sameState) {
    throw appError('Một số món hàng đã thay đổi vị trí hoặc trạng thái.', 409);
  }
  // Món rời kệ nên bỏ storageId, kệ cũ không bị coi là còn hàng trong lúc vận chuyển
  await moveItems(items, (item) => ({
    status: 'in_transit',
    storageId: null,
    warehouseHold: item.status === 'reserved' ? -1 : 0,
  }), session);

  for (const item of items) {
    await recordStockMovement({
      variantId: detail.variantId,
      itemId: item._id,
      locationId: transfer.fromLocationId,
      storageId,
      movementType: 'transfer_out',
      quantityChange: -1,
      referenceType: 'stock_transfer',
      referenceId: transfer._id,
      createdBy: user._id,
    }, session);
  }
  return items.map((item) => item._id);
};

/**
 * Xuất kho và chuyển sang trạng thái đang vận chuyển cho một dòng chi tiết điều chuyển
 */
const shipDetailLine = async ({ transfer, detail, user, session }) => {
  const allocations = detail.pickAllocations || [];
  const allocated = allocations.reduce((sum, allocation) => sum + allocation.quantity, 0);
  // Phiếu gom đã ghi lý do xuất thiếu thì xuất đúng số đã soạn, còn lại phải đủ số được duyệt
  const quantity = transfer.shortShipReason ? allocated : detail.quantityApproved || 0;
  if (!quantity) return;
  if (allocated !== quantity) throw appError('Phân bổ vị trí không khớp số lượng được duyệt.', 409);
  const itemIds = [];
  for (const allocation of allocations) {
    const storageId = allocation.storageId || null;
    const moved = await moveShippedItemsToInTransit({
      transfer, detail, allocation, storageId, user, session,
    });
    itemIds.push(...moved);
  }
  detail.itemIds = itemIds;
  detail.quantityShipped = quantity;
  await detail.save({ session });
};

// Xác nhận xuất kho, lúc này mới trừ tồn kho tổng
export const shipTransfer = async (transferId, user) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // Đổi trạng thái trước, phòng khi phiếu vừa bị hủy hoặc đã xuất
      const transfer = await StockTransfer.findOneAndUpdate(
        { _id: transferId, ...NOT_RETURN, status: TRANSFER_STATUS.PREPARING },
        { $set: { status: TRANSFER_STATUS.SHIPPED, shippedBy: user._id, shippedAt: new Date() } },
        { returnDocument: 'after', session },
      );
      if (!transfer) throw appError('Phiếu chưa được phân bổ vị trí, đã xuất hàng hoặc đã bị hủy.', 409);
      await assertCanPickTransfer(transfer, user, 'Bạn không có quyền xác nhận xuất hàng.');
      const details = await StockTransferDetail.find({ transferId }).session(session);
      // Phần giữ theo số còn lại (thường là 0, hoặc phần không soạn của phiếu xuất thiếu) coi như đã dùng
      // Đóng trước khi trừ tồn, nếu không balance chi nhánh sẽ có số giữ lớn hơn số đang có
      await closeRemainingHold(transfer, 'consumed', session);
      for (const detail of details) {
        await shipDetailLine({ transfer, detail, user, session });
      }
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Hủy

const REQUEST_CANCEL_STATUSES = [TRANSFER_STATUS.REQUESTED, TRANSFER_STATUS.DISPATCHED];
const CHILD_DONE_STATUSES = [TRANSFER_STATUS.SHIPPED, TRANSFER_STATUS.COMPLETED];
const CHILD_CLOSED_STATUSES = [
  TRANSFER_STATUS.CANCELLED, TRANSFER_STATUS.REJECTED, TRANSFER_STATUS.COMPLETED,
];

// Hủy yêu cầu bổ sung và các phiếu con chưa xuất, nhả hàng đang giữ
// Phiếu nhập NCC đã tạo vẫn giữ, hàng về thành tồn kho tổng vì yêu cầu đã hủy
const cancelRequestWithChildren = async ({ transferId, reason, user }, session) => {
  const children = await StockTransfer.find({ parentTransferId: transferId }).session(session);
  if (children.some((child) => CHILD_DONE_STATUSES.includes(child.status))) {
    throw appError('Yêu cầu đã có phiếu con xuất kho nên không thể hủy.', 409);
  }
  const now = new Date();
  const cancelled = await StockTransfer.findOneAndUpdate(
    { _id: transferId, ...REQUEST_FILTER, status: { $in: REQUEST_CANCEL_STATUSES } },
    {
      $set: {
        status: TRANSFER_STATUS.CANCELLED,
        cancelledBy: user._id,
        cancelledAt: now,
        cancelReason: reason,
        'dispatch.status': 'closed',
      },
    },
    { returnDocument: 'after', session },
  );
  if (!cancelled) throw appError('Chỉ hủy được yêu cầu đang chờ điều phối hoặc đã điều phối.', 409);
  for (const child of children.filter((row) => !CHILD_CLOSED_STATUSES.includes(row.status))) {
    const details = await StockTransferDetail.find({ transferId: child._id }).session(session);
    await releaseAllHolds(child, details, session);
    child.status = TRANSFER_STATUS.CANCELLED;
    child.cancelledBy = user._id;
    child.cancelledAt = now;
    child.cancelReason = `Hủy theo yêu cầu ${cancelled.transferCode}`;
    await child.save({ session });
  }
};

// Hủy phiếu khi chưa xuất, chi nhánh chỉ hủy được lúc còn chờ duyệt
// Yêu cầu bổ sung thì chi nhánh xin hoặc quản lý kho hủy được khi chưa có phiếu con xuất kho
// Phiếu gom của đơn và phiếu con của yêu cầu không hủy riêng
export const cancelTransfer = async (transferId, payload, user) => {
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const manager = isWarehouseManagerOrAdmin(user);
  if (!manager && !isBranchManager(user)) throw appError('Bạn không có quyền hủy phiếu điều chuyển.', 403);
  const { reason } = validateCancelReason(payload);
  let allowedStatuses = [TRANSFER_STATUS.REQUESTED];
  if (manager) {
    allowedStatuses = [TRANSFER_STATUS.REQUESTED, TRANSFER_STATUS.APPROVED, TRANSFER_STATUS.PREPARING];
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const current = await StockTransfer.findOne({ _id: transferId, ...NOT_RETURN })
        .select('toLocationId status sourceOrderId childKind dispatch')
        .session(session)
        .lean();
      if (!current) throw appError('Không tìm thấy phiếu điều chuyển.', 404);
      if (current.sourceOrderId) {
        throw appError('Phiếu gom hàng của đơn chỉ hủy được khi hủy đơn.', 409);
      }
      if (isDispatchedSource(current) || current.childKind === 'forward') {
        throw appError('Phiếu con của yêu cầu bổ sung chỉ hủy được khi hủy yêu cầu.', 409);
      }
      if (!manager) await assertBranchOwnsLocation(current.toLocationId, user);
      if (isDispatchRequest(current)) {
        await cancelRequestWithChildren({ transferId, reason, user }, session);
        return;
      }
      const cancelled = await StockTransfer.findOneAndUpdate(
        { _id: transferId, ...NOT_RETURN, status: { $in: allowedStatuses } },
        {
          $set: {
            status: TRANSFER_STATUS.CANCELLED,
            cancelledBy: user._id,
            cancelledAt: new Date(),
            cancelReason: reason,
          },
        },
        { returnDocument: 'after', session },
      );
      if (cancelled) {
        const details = await StockTransferDetail.find({ transferId: cancelled._id }).session(session);
        await releaseAllHolds(cancelled, details, session);
        return;
      }
      if (manager) {
        throw appError(
          'Chỉ hủy được phiếu đang chờ duyệt, đã duyệt hoặc đang soạn hàng. Phiếu có thể vừa được xuất kho.',
          409,
        );
      }
      throw appError('Chi nhánh chỉ hủy được yêu cầu đang chờ duyệt.', 409);
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Nhận hàng

const checkReceiptQuantities = (line, detail) => {
  if (line.quantityReceived < detail.quantityReceived || line.quantityReceived > detail.quantityShipped) {
    throw appError('Số lượng nhận phải từ số đã nhận trước đó đến số lượng đã xuất.');
  }
  if (line.quantityDamaged < detail.quantityDamaged || line.quantityDamaged > line.quantityReceived) {
    throw appError('Số lượng hỏng không hợp lệ.');
  }
};

// Món nhận phải thuộc phiếu và đúng số lượng
// Món đã nhận lần trước thì không được bỏ ra
const checkReceivedItemIds = (line, detail) => {
  const shippedIds = new Set(detail.itemIds.map(String));
  const receivedIds = new Set(line.receivedItemIds);
  const damagedIds = new Set(line.damagedItemIds);
  const previousReceived = (detail.receivedItemIds || []).map(String);
  const previousDamaged = (detail.damagedItemIds || []).map(String);
  if (receivedIds.size !== line.quantityReceived || [...receivedIds].some((id) => !shippedIds.has(id))) {
    throw appError('Danh sách mã cá thể nhận không khớp số lượng hoặc phiếu xuất.');
  }
  if (damagedIds.size !== line.quantityDamaged || [...damagedIds].some((id) => !receivedIds.has(id))) {
    throw appError('Danh sách mã cá thể hỏng không hợp lệ.');
  }
  if (previousReceived.some((id) => !receivedIds.has(id))) {
    throw appError('Không thể bỏ mã hàng đã xác nhận nhận ở lần trước.');
  }
  if (previousDamaged.some((id) => !line.damagedItemIds.includes(id))) {
    throw appError('Không thể bỏ trạng thái hỏng đã ghi nhận ở lần trước.');
  }
};

// Cộng món mới nhận vào chi nhánh, món nhận rồi thì chỉ cập nhật nếu báo hỏng
const receiveIndividualItems = async ({ transfer, detail, line, previous, destination, user, session }) => {
  for (const itemId of line.receivedItemIds) {
    const isDamaged = line.damagedItemIds.includes(itemId);
    const alreadyReceived = previous.received.has(itemId);
    if (alreadyReceived && (!isDamaged || previous.damaged.has(itemId))) continue;
    let item;
    if (alreadyReceived) {
      item = await InventoryItem.findOne({ _id: itemId, locationId: destination._id, status: 'available' })
        .session(session);
    } else {
      item = await InventoryItem.findOne({
        _id: itemId,
        locationId: transfer.fromLocationId,
        status: 'in_transit',
      })
        .session(session);
    }
    if (!item) throw appError('Một mã hàng cá thể không còn ở trạng thái/vị trí dự kiến.', 409);
    const change = { status: isDamaged ? 'unavailable' : 'available' };
    if (!alreadyReceived) Object.assign(change, { locationId: destination._id, storageId: null });
    await moveItem(item, change, session);
    if (alreadyReceived) continue;
    await recordStockMovement({
      variantId: detail.variantId,
      itemId: item._id,
      locationId: destination._id,
      movementType: 'transfer_in',
      quantityChange: 1,
      referenceType: 'stock_transfer',
      referenceId: transfer._id,
      createdBy: user._id,
    }, session);
  }
};

/**
 * Kiểm tra, cập nhật số lượng nhận, hàng hỏng và trạng thái từng món khi chi nhánh nhận hàng
 */
const receiveDetailLine = async ({ transfer, detail, line, receipt, destination, user, session }) => {
  checkReceiptQuantities(line, detail);
  checkReceivedItemIds(line, detail);
  const previous = {
    received: new Set((detail.receivedItemIds || []).map(String)),
    damaged: new Set((detail.damagedItemIds || []).map(String)),
  };
  detail.quantityReceived = line.quantityReceived;
  detail.quantityDamaged = line.quantityDamaged;
  detail.quantityMissing = receipt.complete ? detail.quantityShipped - line.quantityReceived : 0;
  detail.receivedItemIds = line.receivedItemIds;
  detail.damagedItemIds = line.damagedItemIds;
  await detail.save({ session });
  await receiveIndividualItems({ transfer, detail, line, previous, destination, user, session });
};

// Chi nhánh nhận hàng, có thể nhận nhiều lần
// Chốt phiếu mà còn thiếu thì mở phiếu chênh lệch
export const receiveTransfer = async (transferId, payload, user) => {
  if (!isBranchManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý chi nhánh mới được xác nhận nhận hàng.', 403);
  }
  const receipt = validateTransferReceipt(payload);
  const session = await mongoose.startSession();
  let consolidation = null;
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...NOT_RETURN,
        status: TRANSFER_STATUS.SHIPPED,
      })
        .session(session);
      if (!transfer) throw appError('Phiếu chưa được xuất từ kho tổng hoặc đã hoàn tất nhận hàng.', 409);
      const destination = await assertBranchOwnsLocation(transfer.toLocationId, user);
      const details = await StockTransferDetail.find({ transferId }).session(session);
      const detailById = new Map(details.map((detail) => [String(detail._id), detail]));
      if (
        receipt.items.length !== details.length
        || receipt.items.some((line) => !detailById.has(line.detailId))
      ) {
        throw appError('Cần xác nhận đầy đủ các dòng hàng trong phiếu.');
      }
      if (transfer.sourceOrderId) await reconcileReceiptHolds(transfer, details, receipt, session);
      for (const line of receipt.items) {
        const detail = detailById.get(line.detailId);
        await receiveDetailLine({ transfer, detail, line, receipt, destination, user, session });
      }
      if (receipt.complete) {
        await openTransferDiscrepancies({ transfer, details, user, session });
        transfer.status = TRANSFER_STATUS.COMPLETED;
        transfer.receivedBy = user._id;
        transfer.receivedAt = new Date();
      }
      if (receipt.note) transfer.note = appendNote(transfer.note, 'Nhận hàng', receipt.note);
      await transfer.save({ session });
      if (transfer.sourceOrderId) {
        const received = await StockTransferDetail.find({ transferId }).session(session);
        consolidation = await onOrderTransferCompleted({ transfer, details: received, session });
      }
      // Ưu tiên đơn của phiếu trước khi bù phần giữ cho đơn thuê khác.
      if (!transfer.sourceOrderId || receipt.complete || consolidation || transfer.sourceOrderType === 'RentalOrder') {
        await refillOrderHolds({
          locationId: transfer.toLocationId,
          variantIds: receipt.items.map((line) => detailById.get(line.detailId).variantId),
        }, session);
      }
      // Nhận xong phiếu con thì xét yêu cầu bổ sung đã xong hết chưa
      if (receipt.complete && transfer.parentTransferId) {
        await closeRequestIfDone(transfer.parentTransferId, session);
      }
    });
  } finally {
    await session.endSession();
  }
  await notifyConsolidationProgress(consolidation);
  return getStockTransfer(transferId, user);
};
