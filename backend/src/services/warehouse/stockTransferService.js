// Điều chuyển hàng từ kho tổng về chi nhánh
// Các bước: requested, approved, preparing, shipped, completed
// Chi nhánh gửi yêu cầu, quản lý kho duyệt, nhân viên kho soạn và xuất hàng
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
import { getAvailable, getBalances, sumAvailable } from './balanceQueryService.js';
import { buildPickSuggestion } from './pickSuggestionRules.js';
import { createSupplierReceiptInSession } from './inboundReceiptService.js';
import {
  notifyConsolidationProgress, onOrderTransferCompleted, releaseSourceStoreHold,
} from './orderConsolidationService.js';
import { notifyRedispatch, reopenDispatch } from './consolidationDispatchService.js';
import { markRestockRequested } from './productStockStatusService.js';
import {
  findLinkedDocuments, heldForTransfersByVariant, releaseTransferHold, shortageByVariant,
} from './transferForwardService.js';
import { makeCode } from './shared/codes.js';
import { appError } from './shared/errors.js';
import {
  ROLES, WAREHOUSE_STAFF_ROLE_PATTERN, hasRole, isAdmin, isBranchManager, isBranchManagerOrAdmin,
  isSameUser, isWarehouseManagerOrAdmin, isWarehouseStaff,
} from './shared/roles.js';
import { getCentralWarehouse } from './shared/locations.js';
import { assertBranchCapacity } from './shared/capacity.js';
import { parsePaging } from './shared/pagination.js';
import { andFilter, buildSearchFilter, listSlips } from './shared/listing.js';
import {
  validateCreateTransferRequest,
  validateTransferDecision,
  validateTransferPick,
  validateTransferReceipt,
  validateCancelReason,
  validateShortageApproval,
} from '../../validations/warehouse/stockTransferValidation.js';
import { validateSourceDecision } from '../../validations/warehouse/consolidationDispatchValidation.js';

export const TRANSFER_STATUS = {
  REQUESTED: 'requested',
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
  .populate('discrepancyId', 'discrepancyCode status quantityMissing quantityResolved');

const centralWarehouse = () => getCentralWarehouse(null, {
  select: '_id code name maxCapacity',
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

// Tab danh sách của chi nhánh: incoming là hàng về, outgoing là hàng phải gửi đi
const readTransferScope = (query = {}) => {
  if (query.scope == null || query.scope === '') return null;
  if (!TRANSFER_SCOPES.includes(query.scope)) throw appError('Tab danh sách không hợp lệ.', 400);
  return query.scope;
};

// Kho tổng chỉ thấy phiếu mình phải xử lý, nhân viên kho chỉ thấy phiếu được giao
// Chi nhánh thấy phiếu gửi về kho mình và phiếu gom hàng lấy từ kho mình, lọc theo tab nếu có
const scopeFilterFor = async (user, query = {}) => {
  if (isWarehouseStaff(user)) return { assignedStaffId: user._id, ...NOT_BRANCH_TO_BRANCH };
  if (isWarehouseManagerOrAdmin(user)) return NOT_BRANCH_TO_BRANCH;
  if (!isBranchManagerOrAdmin(user)) throw appError('Bạn không có quyền xem phiếu điều chuyển.', 403);
  const scope = readTransferScope(query);
  const shopIds = await Shop.find({ managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } })
    .distinct('_id');
  const locationIds = await InventoryLocation.find({ shopId: { $in: shopIds }, type: 'store' })
    .distinct('_id');
  const incoming = { toLocationId: { $in: locationIds } };
  const outgoing = { direction: 'branch_to_branch', fromLocationId: { $in: locationIds } };
  if (scope === 'incoming') return incoming;
  if (scope === 'outgoing') return outgoing;
  return { $or: [incoming, outgoing] };
};

// Danh sách phiếu điều chuyển, có gửi page hoặc limit thì mới phân trang
export const listStockTransfers = async (user, query = {}) => {
  const status = query.status && LISTABLE_STATUSES.includes(query.status) ? { status: query.status } : {};
  // Ghép bằng $and để điều kiện chiều phiếu của từng vai trò không đè lên NOT_RETURN
  const filter = andFilter({ ...NOT_RETURN, ...status }, await scopeFilterFor(user, query));
  const searchFilter = await buildSearchFilter(query.search, {
    codeField: 'transferCode',
    locationFields: ['fromLocationId', 'toLocationId'],
    userFields: ['createdBy', 'assignedStaffId'],
  });
  const result = await listSlips({
    Model: StockTransfer,
    filter: andFilter(filter, searchFilter),
    decorate: (find) => find.populate(transferPopulation),
    paging: parsePaging(query),
    attachDetails: { findDetails, parentField: 'transferId' },
    summary: {
      DetailModel: StockTransferDetail,
      parentField: 'transferId',
      quantityField: 'quantityRequested',
    },
  });
  return withDiscrepancyFlag(result);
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
        note: data.note,
      }], { session });
      transferId = transfer._id;
      await StockTransferDetail.insertMany(data.items.map((item) => ({ transferId, ...item })), { session });
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Duyệt

const rejectRequest = async (transfer, decision, user, session) => {
  transfer.status = TRANSFER_STATUS.REJECTED;
  transfer.approvedBy = user._id;
  transfer.approvedAt = new Date();
  if (decision.note) transfer.note = appendNote(transfer.note, 'Từ chối', decision.note);
  await transfer.save({ session });
};

// Duyệt yêu cầu và giao nhân viên soạn hàng, dùng chung cho duyệt thường và duyệt kèm phiếu nhập
const approveRequest = async ({ transfer, details, decision, user, session }) => {
  await loadActiveStaffOrThrow(decision.assignedStaffId, session);
  await saveApprovedQuantities({ transfer, details, lines: decision.items, session });
  transfer.status = TRANSFER_STATUS.APPROVED;
  transfer.assignedStaffId = decision.assignedStaffId;
  transfer.approvedBy = user._id;
  transfer.approvedAt = new Date();
  if (decision.note) transfer.note = appendNote(transfer.note, 'Duyệt', decision.note);
  await transfer.save({ session });
};

const loadActiveStaffOrThrow = async (staffId, session) => {
  const staff = await User.findOne({ _id: staffId, Role: WAREHOUSE_STAFF_ROLE_PATTERN, Status: /^active$/i })
    .session(session);
  if (!staff) throw appError('Nhân viên kho được giao không tồn tại hoặc đã ngừng hoạt động.', 400);
  return staff;
};

// Khả dụng kho tổng của một biến thể, trừ phần đang giữ cho phiếu chuyển tiếp khác
// Hai truy vấn chạy lần lượt vì trong cùng transaction không được chạy song song
const centralAvailableFor = async (transfer, variantId, session) => {
  const available = await getAvailable({ locationId: transfer.fromLocationId, variantId }, session);
  const held = await heldForTransfersByVariant({
    locationId: transfer.fromLocationId,
    variantIds: [variantId],
    exceptTransferId: transfer._id,
  }, session);
  return Math.max(0, available - (held.get(String(variantId)) || 0));
};

// Lưu số lượng duyệt, kho tổng phải còn đủ hàng
const saveApprovedQuantities = async ({ transfer, details, lines, session }) => {
  const byId = new Map(details.map((detail) => [String(detail._id), detail]));
  if (lines.length !== details.length || lines.some((item) => !byId.has(item.detailId))) {
    throw appError('Cần duyệt đầy đủ các dòng trong yêu cầu.');
  }
  let anyApproved = false;
  for (const line of lines) {
    const detail = byId.get(line.detailId);
    if (line.quantityApproved > detail.quantityRequested) {
      throw appError('Số lượng duyệt không được lớn hơn số lượng chi nhánh yêu cầu.');
    }
    if (line.quantityApproved > 0) {
      const available = await centralAvailableFor(transfer, detail.variantId, session);
      if (available < line.quantityApproved) {
        throw appError(`Kho tổng chỉ còn ${available} cái khả dụng cho biến thể này.`, 409);
      }
      anyApproved = true;
    }
    detail.quantityApproved = line.quantityApproved;
    detail.pickAllocations = [];
    await detail.save({ session });
  }
  if (!anyApproved) throw appError('Cần duyệt số lượng lớn hơn 0 cho ít nhất một mặt hàng.');
};

// Quản lý kho duyệt và giao nhân viên, hoặc từ chối
// Phiếu chi nhánh sang chi nhánh do chi nhánh lấy xác nhận nên không lọt vào đây
export const decideTransferRequest = async (transferId, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho tổng mới được duyệt yêu cầu điều chuyển.', 403);
  }
  const decision = validateTransferDecision(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...NOT_RETURN,
        $and: [NOT_BRANCH_TO_BRANCH],
        status: TRANSFER_STATUS.REQUESTED,
      })
        .session(session);
      if (!transfer) throw appError('Yêu cầu không còn ở trạng thái chờ duyệt.', 409);
      if (decision.decision === 'reject') {
        await rejectRequest(transfer, decision, user, session);
        return;
      }
      const details = await StockTransferDetail.find({ transferId }).session(session);
      await approveRequest({ transfer, details, decision, user, session });
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Duyệt phần đang có kèm tạo phiếu nhập cho phần thiếu, tất cả trong một transaction
// Dòng của phiếu nhập chỉ được là biến thể đang thiếu, hàng nhập về sẽ được chuyển tiếp cho chi nhánh
export const approveWithShortageInbound = async (transferId, payload, user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho tổng mới được duyệt yêu cầu điều chuyển.', 403);
  }
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const data = validateShortageApproval(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...NOT_RETURN,
        $and: [NOT_BRANCH_TO_BRANCH],
        status: TRANSFER_STATUS.REQUESTED,
      })
        .session(session);
      if (!transfer) throw appError('Yêu cầu không còn ở trạng thái chờ duyệt.', 409);
      const details = await StockTransferDetail.find({ transferId }).session(session);
      const lines = [];
      for (const detail of details) {
        const available = await centralAvailableFor(transfer, detail.variantId, session);
        lines.push({
          detailId: String(detail._id),
          quantityApproved: Math.min(detail.quantityRequested, available),
        });
      }
      if (!lines.some((line) => line.quantityApproved > 0)) {
        throw appError('Kho tổng chưa có hàng cho yêu cầu này. Hãy tạo phiếu nhập riêng.', 409);
      }
      const decision = { assignedStaffId: data.assignedStaffId, items: lines, note: data.note };
      await approveRequest({ transfer, details, decision, user, session });
      const shortage = shortageByVariant(details);
      if (data.items.some((item) => !shortage.has(item.variantId))) {
        throw appError('Phiếu nhập chỉ được gồm các mặt hàng đang thiếu của yêu cầu.');
      }
      await createSupplierReceiptInSession({
        payload: {
          locationId: String(transfer.fromLocationId),
          supplierId: data.supplierId,
          assignedStaffId: data.receiverStaffId,
          items: data.items,
          note: data.receiptNote,
        },
        userId: user._id,
        forTransferId: transfer._id,
      }, session);
    });
  } finally {
    await session.endSession();
  }
  // Hàng sắp về nên cho hiện lại sản phẩm với khách, giống tạo phiếu nhập thường
  await markRestockRequested(data.items.map((item) => item.variantId));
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

// Quản lý chi nhánh lấy hàng (hoặc admin) xác nhận số giao được từng dòng, hoặc từ chối cả phiếu
// Có dòng bị giảm thì bắt buộc có lý do; phần giảm được nhả và đơn quay lại chờ quản lý kho điều phối
export const decideSourceTransfer = async (transferId, payload, user) => {
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const data = validateSourceDecision(payload);
  const sourceTransfer = { _id: transferId, direction: 'branch_to_branch', sourceOrderId: { $ne: null } };
  const found = await StockTransfer.findOne(sourceTransfer).select('fromLocationId').lean();
  if (!found) throw appError('Không tìm thấy phiếu gom hàng.', 404);
  if (!isAdmin(user) && !(isBranchManager(user) && await ownedStoreLocation(found.fromLocationId, user))) {
    throw appError('Chỉ quản lý chi nhánh lấy hàng mới được xác nhận phiếu này.', 403);
  }
  const session = await mongoose.startSession();
  let transfer = null;
  let reopened = null;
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
      if (reduced) {
        reopened = await reopenDispatch({
          orderType: transfer.sourceOrderType, orderId: transfer.sourceOrderId, excluded,
        }, session);
      }
    });
  } finally {
    await session.endSession();
  }
  await notifyRedispatch(reopened, transfer);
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

// Quản lý kho giao nhân viên soạn hàng cho phiếu gom hàng từ kho tổng của đơn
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
      sourceOrderId: { $ne: null },
      status: TRANSFER_STATUS.APPROVED,
    },
    { $set: { assignedStaffId: staff._id } },
    { returnDocument: 'after' },
  );
  if (!updated) throw appError('Chỉ giao nhân viên cho phiếu gom hàng từ kho tổng đang chờ soạn.', 409);
  return getStockTransfer(transferId, user);
};

// Các món có thể lấy ở một kệ
export const getTransferPickCandidates = async (transferId, detailId, storageId, user) => {
  const transfer = await StockTransfer.findOne({ _id: transferId, ...NOT_RETURN });
  if (!transfer) throw appError('Không tìm thấy phiếu điều chuyển.', 404);
  await assertCanPickTransfer(transfer, user, 'Bạn không có quyền soạn hàng.');
  if (transfer.status !== TRANSFER_STATUS.APPROVED) {
    throw appError('Phiếu chưa ở trạng thái chờ soạn hàng.', 409);
  }
  const detail = await StockTransferDetail.findOne({ _id: detailId, transferId });
  if (!detail) throw appError('Không tìm thấy dòng hàng.', 404);
  let storage = null;
  if (storageId && storageId !== 'none') storage = storageId;
  if (
    storage
    && !await StorageLocation.exists({ _id: storage, locationId: transfer.fromLocationId, status: 'active' })
  ) {
    throw appError('Vị trí không thuộc kho tổng hoặc đã ngừng hoạt động.');
  }
  const place = { locationId: transfer.fromLocationId, storageId: storage, variantId: detail.variantId };
  return InventoryItem.find({ ...place, status: 'available' })
    .select('_id itemCode serialNumber status')
    .sort({ createdAt: 1 })
    .lean();
};

// Chỉ các bước này mới cần gợi ý
const SUGGESTION_STATUSES = [TRANSFER_STATUS.REQUESTED, TRANSFER_STATUS.APPROVED, TRANSFER_STATUS.PREPARING];

const groupBy = (rows, keyOf) => rows.reduce((map, row) => {
  const key = keyOf(row);
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(row);
  return map;
}, new Map());

// Xem tồn kho tổng và gợi ý nên lấy hàng ở kệ nào, chỉ đọc chứ không giữ hàng
export const getTransferPickSuggestion = async (transferId, user) => {
  if (!mongoose.isValidObjectId(transferId)) throw appError('Mã phiếu điều chuyển không hợp lệ.');
  const transfer = await StockTransfer.findOne({ _id: transferId, ...NOT_RETURN })
    .select('_id status direction fromLocationId assignedStaffId')
    .lean();
  if (!transfer) throw appError('Không tìm thấy phiếu điều chuyển.', 404);
  await assertCanPickTransfer(transfer, user, 'Bạn không có quyền xem gợi ý lấy hàng.');
  if (!SUGGESTION_STATUSES.includes(transfer.status)) {
    throw appError('Phiếu không còn ở bước duyệt / soạn hàng.', 409);
  }
  const details = await StockTransferDetail.find({ transferId })
    .sort({ createdAt: 1 })
    .select('_id variantId quantityRequested quantityApproved')
    .lean();
  const fromId = transfer.fromLocationId;
  const variantIds = [...new Set(details.map((detail) => String(detail.variantId)))];
  const [storages, balances, heldByOthers] = await Promise.all([
    StorageLocation.find({ locationId: fromId, status: 'active' }).select('_id code name type').lean(),
    getBalances({ locationIds: [fromId], variantIds }),
    heldForTransfersByVariant({ locationId: fromId, variantIds, exceptTransferId: transfer._id }),
  ]);
  const storageById = new Map(storages.map((storage) => [String(storage._id), storage]));
  const shelfIds = storages.filter((storage) => storage.type === 'shelf').map((storage) => storage._id);
  // Chi nhánh không chia kệ nên lấy món không có kệ, kho tổng chỉ lấy món đang nằm trên kệ
  const fromStore = transfer.direction === 'branch_to_branch';
  let items = [];
  if (variantIds.length && (shelfIds.length || fromStore)) {
    items = await InventoryItem.find({
      locationId: fromId,
      variantId: { $in: variantIds },
      storageId: fromStore ? null : { $in: shelfIds },
      status: 'available',
    }).select('_id itemCode variantId storageId').lean();
  }
  const withCode = (row) => ({ ...row, storageCode: storageById.get(String(row.storageId))?.code || '' });
  const balancesByVariant = groupBy(balances, (row) => String(row.variantId));
  const neededOf = (detail) => (transfer.status === TRANSFER_STATUS.REQUESTED
    ? detail.quantityRequested : detail.quantityApproved) || 0;
  const lines = details.map((detail) => ({
    detailId: String(detail._id),
    variantId: String(detail.variantId),
    needed: neededOf(detail),
  }));
  const itemRows = items.map((item) => withCode({ ...item, storageId: String(item.storageId) }));
  const suggestion = buildPickSuggestion(lines, {
    itemsByVariant: groupBy(itemRows, (item) => String(item.variantId)),
  });
  return {
    status: transfer.status,
    lines: suggestion.map((line) => ({
      ...line,
      centralAvailable: Math.max(
        0,
        sumAvailable(balancesByVariant.get(line.variantId) || []) - (heldByOthers.get(line.variantId) || 0),
      ),
      picks: line.picks.map((pick) => ({
        ...pick,
        storageName: storageById.get(String(pick.storageId))?.name || '',
      })),
    })),
  };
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

// Nhân viên lưu các món đã soạn, chưa trừ tồn
export const saveTransferPick = async (transferId, payload, user) => {
  const data = validateTransferPick(payload);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const transfer = await StockTransfer.findOne({
        _id: transferId,
        ...NOT_RETURN,
        status: TRANSFER_STATUS.APPROVED,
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
      // Phiếu gom xuất thiếu thì các dòng không có mặt trong danh sách coi như không xuất món nào
      if (data.partial) {
        for (const detail of details) detail.pickAllocations = [];
        transfer.shortShipReason = data.reason;
      }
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
        await detail.save({ session });
      }
      if (data.partial) {
        const picked = new Set(data.items.map((line) => line.detailId));
        for (const detail of details.filter((row) => !picked.has(String(row._id)))) {
          await detail.save({ session });
        }
      }
      transfer.status = TRANSFER_STATUS.PREPARING;
      await transfer.save({ session });
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Xuất kho

// Chuyển món sang đang vận chuyển
const moveShippedItemsToInTransit = async ({ transfer, detail, allocation, storageId, user, session }) => {
  const items = await InventoryItem.find({
    _id: { $in: allocation.itemIds },
    locationId: transfer.fromLocationId,
    storageId,
    variantId: detail.variantId,
    status: 'available',
  }).session(session);
  if (items.length !== allocation.quantity) {
    throw appError('Một số món hàng đã thay đổi vị trí hoặc trạng thái.', 409);
  }
  await moveItems(items, { status: 'in_transit' }, session);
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
      // Nhả phần giữ ở chi nhánh lấy trước khi trừ tồn, nếu không balance sẽ có số giữ lớn hơn số đang có
      await releaseSourceStoreHold(transfer, details, session);
      for (const detail of details) {
        await shipDetailLine({ transfer, detail, user, session });
      }
      // Phiếu chuyển tiếp hoặc phiếu gom đã xuất thì phần giữ hàng coi như đã dùng
      await releaseTransferHold(transfer._id, 'consumed', session);
    });
  } finally {
    await session.endSession();
  }
  return getStockTransfer(transferId, user);
};

// Hủy

// Hủy phiếu khi chưa xuất, chi nhánh chỉ hủy được lúc còn chờ duyệt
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
        .select('toLocationId status sourceOrderId')
        .session(session)
        .lean();
      if (!current) throw appError('Không tìm thấy phiếu điều chuyển.', 404);
      if (current.sourceOrderId) {
        throw appError('Phiếu gom hàng của đơn chỉ hủy được khi hủy đơn.', 409);
      }
      if (!manager) await assertBranchOwnsLocation(current.toLocationId, user);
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
        await releaseTransferHold(cancelled._id, 'released', session);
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

// Tính số hàng nhận thêm để kiểm tra chỗ chứa
const incomingQuantities = (receipt, detailById) => receipt.items
  .map((line) => {
    const detail = detailById.get(line.detailId);
    return {
      variantId: detail.variantId,
      quantity: Math.max(0, line.quantityReceived - detail.quantityReceived),
    };
  })
  .filter((line) => line.quantity > 0);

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
      await assertBranchCapacity(destination, incomingQuantities(receipt, detailById), session);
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
      if (receipt.complete && transfer.sourceOrderId) {
        const received = await StockTransferDetail.find({ transferId }).session(session);
        consolidation = await onOrderTransferCompleted({ transfer, details: received, session });
      }
    });
  } finally {
    await session.endSession();
  }
  await notifyConsolidationProgress(consolidation);
  return getStockTransfer(transferId, user);
};
