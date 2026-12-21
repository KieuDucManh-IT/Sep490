// Quản lý kho điều phối: đơn khách cần gom hàng và yêu cầu bổ sung của chi nhánh dùng chung một màn
// Xem danh sách chờ, xem ma trận nơi lấy, xác nhận; đơn khách báo không còn nguồn, yêu cầu thì bỏ phần thiếu
// Chi nhánh lấy giảm hoặc từ chối phiếu thì nguồn quay lại chờ điều phối cho phần còn thiếu
// File này không import service điều chuyển để stockTransferService gọi ngược vào được
import mongoose from 'mongoose';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { assessRentalDispatch } from '../sale&rental/rental-fulfillment-assessment.js';
import { applyDueRentalLock, lockRentalSchedule, reserveLocalRentalLines } from './rental-deadline-stock.js';
import { validateDispatchConfirm } from '../../validations/warehouse/consolidationDispatchValidation.js';
import { buildConsolidationPlan } from './consolidationPlanRules.js';
import {
  DISPATCH_SOURCES, SUPPLIER, fail, isFulfillmentRental, missingForRental, orderSourceByModel, rentalDispatchLink,
} from './dispatchSources.js';
import {
  addTo, branchManagerOf, evaluateOrderProgress, holdPlanForOrder, holdSource, loadActiveLocations,
  loadSystemStock, notify, notifyConsolidationProgress, notifyWarehouseManagers, planRows, releaseOrderHolds,
} from './orderConsolidationService.js';
import {
  SUPPLIER_PARENT_FILTER, closeRequestIfDone, notifyRequester, supplierProgress,
} from './transferForwardService.js';
import { makeCode } from './shared/codes.js';
import { isWarehouseManagerOrAdmin, normalizeRole } from './shared/roles.js';
import { autoAssignTransferItems } from './transferAutoPick.js';

const KINDS = ['all', 'order', 'replenishment'];
/**
 * Trích xuất chuỗi ID từ đối tượng chứa trường _id hoặc giá trị ID trực tiếp
 */
const idOf = (value) => String(value?._id ?? value ?? '');

// Chỉ quản lý kho hoặc admin được điều phối
const assertDispatcher = (user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw fail(403, 'Chỉ quản lý kho tổng mới được điều phối gom hàng.', 'FORBIDDEN');
  }
};

// Đọc loại nguồn và id từ đường dẫn, groups giới hạn loại nào được dùng thao tác này
const readSource = (sourceType, id, groups = ['order', 'replenishment']) => {
  const source = DISPATCH_SOURCES[sourceType];
  if (!source || !groups.includes(source.group)) throw fail(400, 'Loại đơn không hợp lệ.', 'INVALID_INPUT');
  if (!mongoose.isValidObjectId(id)) throw fail(400, 'Mã đơn không hợp lệ.', 'INVALID_INPUT');
  return source;
};

// Khả dụng mỗi nơi cho các mẫu còn thiếu, cộng lại phần nguồn này đang giữ ở nơi đó
const availableFor = async (source, doc, variantIds, session = null) => {
  const deliveryId = idOf(source.deliveryLocationId(doc));
  const { stock, locations } = await loadSystemStock({
    variantIds, deliveryLocationId: deliveryId, ...source.period(doc),
  }, session);
  const held = await source.heldOf(doc, session);
  const sources = locations.filter((place) => place.locationId !== deliveryId);
  /**
   * Tính tồn khả dụng của biến thể tại kho bằng tồn trống cộng phần đang giữ
   */
  const availableOf = (variantId, locationId) => (stock[variantId]?.[locationId] || 0)
    + (held.get(`${locationId}|${variantId}`) || 0);
  return { stock, locations, sources, availableOf };
};

// Mã SKU và tên sản phẩm của các mẫu
const variantInfo = async (variantIds, session = null) => {
  const query = ProductVariant.find({ _id: { $in: variantIds } })
    .select('sku color size productId')
    .populate('productId', 'productCode name')
    .lean();
  if (session) query.session(session);
  return new Map((await query).map((row) => [idOf(row._id), row]));
};

// Lấy lý do theo từng đơn trên trang, rồi theo từng cặp nguồn và biến thể trong ma trận.
const decisionReasons = async (filter, session = null, groupByOrder = false) => {
  const transfers = await StockTransfer.find({ ...filter, sourceDecidedAt: { $ne: null } })
    .select('_id sourceOrderId fromLocationId sourceDecisionReason sourceDecidedAt')
    .sort({ sourceDecidedAt: -1, _id: -1 }).session(session).lean();
  if (!transfers.length) return new Map();
  const details = await StockTransferDetail.find({ transferId: { $in: transfers.map(row => row._id) } })
    .select('transferId variantId quantityApproved quantityRequested').session(session).lean();
  const byTransfer = new Map();
  for (const detail of details) {
    const id = idOf(detail.transferId);
    if (!byTransfer.has(id)) byTransfer.set(id, []);
    byTransfer.get(id).push(detail);
  }
  const groups = new Map();
  for (const transfer of transfers) {
    const orderId = groupByOrder ? idOf(transfer.sourceOrderId) : '';
    if (!groups.has(orderId)) groups.set(orderId, new Map());
    const reasons = groups.get(orderId);
    for (const detail of byTransfer.get(idOf(transfer)) || []) {
      const key = [idOf(transfer.fromLocationId), idOf(detail.variantId)].join('|');
      if (!reasons.has(key) && (detail.quantityApproved || 0) < detail.quantityRequested) {
        reasons.set(key, transfer.sourceDecisionReason);
      }
    }
  }
  return groups;
};

/**
 * Lấy map lý do điều phối lại theo từng đơn thuê cần gom hàng bổ sung
 */
const rentalReasonsByOrder = async (orders, session = null) => {
  const scopes = orders.filter(order => order.consolidation?.redispatch).map(order => {
    const ids = order.consolidation.redispatchTransferIds;
    return { sourceOrderId: order._id, ...(ids?.length && { _id: { $in: ids } }) };
  });
  if (!scopes.length) return new Map();
  return decisionReasons({ sourceOrderType: 'RentalOrder', $or: scopes }, session, true);
};

/**
 * Lấy map lý do điều phối lại cho một đơn thuê cụ thể
 */
export const rentalRedispatchReasons = async (order, session = null) =>
  (await rentalReasonsByOrder([order], session)).get(idOf(order)) || new Map();

/**
 * Kiểm tra chỉ quản lý kho được phép điều phối đơn thuê theo luồng fulfillment
 */
const assertRentalDispatcher = (doc, user) => {
  if (isFulfillmentRental(doc) && normalizeRole(user) !== 'warehousemanager') {
    throw fail(403, 'Chỉ quản lý Kho được điều phối đơn thuê.', 'ERR_FORBIDDEN');
  }
};

// Chỉ giữ bổ sung ở chi nhánh nhận cho đơn giữ ngay, trừ phần còn trên đường.
const reserveMissingLocal = (order, assessment, session) => {
  const lines = assessment.lines.map(line => ({
    variantId: line.variantId,
    quantity: Math.min(line.branchAvailable, line.quantity - line.outstandingInbound) - line.heldAtBranch,
  })).filter(line => line.quantity > 0);
  return reserveLocalRentalLines(order, lines, session);
};

/**
 * Tổng hợp tồn khả dụng tại các kho nguồn ngoài kho giao cho đơn thuê
 */
const rentalDispatchStock = async (order, session = null) => {
  const assessment = await assessRentalDispatch(order, session);
  const places = new Map();
  const stock = {};
  for (const line of assessment.lines) {
    stock[line.variantId] = {};
    for (const place of line.sources) {
      if (place.locationId === idOf(order.locationId)) continue;
      places.set(place.locationId, place);
      stock[line.variantId][place.locationId] = place.quantity;
    }
  }
  /**
   * Tra cứu tồn khả dụng của biến thể tại một vị trí trong bảng tồn điều phối
   */
  const availableOf = (variantId, locationId) => stock[variantId]?.[locationId] || 0;
  return { assessment, missing: missingForRental(assessment), sources: [...places.values()], stock, availableOf };
};

// Kho tổng đứng đầu, chi nhánh sắp theo tên
const byPlace = (a, b) => {
  if (a.type !== b.type) return a.type === 'warehouse' ? -1 : 1;
  return String(a.name).localeCompare(String(b.name), 'vi');
};

// Đơn khách luôn ở trên, trong mỗi loại thì chờ lâu nhất lên đầu
const byQueueOrder = (a, b) => {
  if (a.group !== b.group) return a.group === 'order' ? -1 : 1;
  return new Date(a.waitingSince) - new Date(b.waitingSince);
};

// Phiếu cha đã điều phối phần NCC mà chưa tạo đủ phiếu nhập, để nhắc quản lý kho tạo tiếp
// Gồm yêu cầu bổ sung của chi nhánh và phiếu NCC của đơn khách, kind lọc theo tab
const receiptReminders = async (kind = 'all') => {
  const byKind = kind === 'order' ? { sourceOrderId: { $ne: null } }
    : kind === 'replenishment' ? { sourceOrderId: null } : {};
  const requests = await StockTransfer.find({
    ...SUPPLIER_PARENT_FILTER, ...byKind, status: 'dispatched', 'dispatch.supplierPlanned.0': { $exists: true },
  })
    .select('transferCode toLocationId dispatch sourceOrderType sourceOrderId')
    .populate('toLocationId', 'code name')
    .populate('sourceOrderId', 'orderCode')
    .lean();
  const reminders = [];
  for (const request of requests) {
    const progress = await supplierProgress(request);
    if (progress.uncovered > 0) {
      reminders.push({
        _id: request._id, transferCode: request.transferCode, location: request.toLocationId,
        uncovered: progress.uncovered,
        orderCode: request.sourceOrderId?.orderCode || '',
        orderType: request.sourceOrderType || null,
      });
    }
  }
  return reminders;
};

// Danh sách chờ điều phối, kind là all, order (đơn khách) hoặc replenishment (bổ sung chi nhánh)
export const getDispatchQueue = async (user, query = {}) => {
  assertDispatcher(user);
  const kind = KINDS.includes(query.kind) ? query.kind : 'all';
  const candidates = [];
  for (const source of Object.values(DISPATCH_SOURCES)) {
    if (kind !== 'all' && kind !== source.group) continue;
    for (const doc of await source.listPending()) {
      if (isFulfillmentRental(doc) && normalizeRole(user) !== 'warehousemanager') continue;
      candidates.push({ row: { ...source.summary(doc), group: source.group }, doc, source });
    }
  }
  candidates.sort((a, b) => byQueueOrder(a.row, b.row));
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageRows = candidates.slice((page - 1) * limit, page * limit);
  const reasons = await rentalReasonsByOrder(pageRows.filter(row => row.source.kind === 'rental').map(row => row.doc));
  const items = [];
  for (const { source, doc, row } of pageRows) {
    const reason = reasons.get(idOf(doc))?.values().next().value;
    if (reason) row.redispatchReason = reason;
    try {
      const missing = await source.missingOf(doc);
      items.push({ ...row, missingVariants: missing.size,
        missingQuantity: [...missing.values()].reduce((total, value) => total + value, 0) });
    } catch (error) {
      // Chi nhánh nhận đã đóng không được làm mất các đơn khác trên cùng trang.
      if (!isFulfillmentRental(doc) || error.code !== 'ERR_BRANCH_UNAVAILABLE') throw error;
      items.push({ ...row, missingVariants: null, missingQuantity: null,
        assessmentError: { code: error.code, message: error.message } });
    }
  }
  return {
    items,
    total: candidates.length,
    page,
    limit,
    receiptReminders: await receiptReminders(kind),
  };
};

// Ma trận điều phối: hàng là mẫu còn thiếu, cột là nơi lấy (yêu cầu bổ sung có thêm cột nhập NCC)
// Ô có gợi ý, số còn và lý do từ chối gần nhất
export const getDispatchMatrix = async ({ orderType, orderId, user }) => {
  assertDispatcher(user);
  const source = readSource(orderType, orderId);
  const doc = await source.load(orderId);
  assertRentalDispatcher(doc, user);
  const rental = isFulfillmentRental(doc) ? await rentalDispatchStock(doc) : null;
  const missing = rental?.missing || await source.missingOf(doc);
  const variantIds = [...missing.keys()];
  const { sources, availableOf } = rental || await availableFor(source, doc, variantIds);
  const places = await InventoryLocation.find({ _id: { $in: sources.map((place) => place.locationId) } })
    .select('code name type')
    .lean();
  const placeById = new Map(places.map((place) => [idOf(place._id), place]));
  const columns = sources
    .map((place) => ({
      locationId: place.locationId,
      type: place.type,
      latitude: place.latitude,
      longitude: place.longitude,
      ...placeById.get(place.locationId),
    }))
    .sort(byPlace);
  const reasons = rental ? await rentalRedispatchReasons(doc)
    : (await decisionReasons(source.reasonFilter(doc))).get('') || new Map();
  const delivery = await InventoryLocation.findById(source.deliveryLocationId(doc))
    .populate('shopId', 'latitude longitude')
    .select('code name type shopId')
    .lean();
  const deliveryLocation = {
    locationId: idOf(source.deliveryLocationId(doc)),
    type: delivery?.type,
    latitude: delivery?.shopId?.latitude,
    longitude: delivery?.shopId?.longitude,
  };
  const suggested = source.suggest({
    doc, missing, columns, availableOf, deliveryLocation,
    reasons: rental ? reasons : undefined,
  });
  const info = await variantInfo(variantIds);
  const deliverySummary = delivery && { _id: delivery._id, code: delivery.code, name: delivery.name };
  return {
    order: { ...source.summary(doc, rental ? reasons.values().next().value : undefined), location: deliverySummary, group: source.group },
    hasSupplierColumn: source.supplierAllowed(doc),
    columns: columns.map(({ locationId, code, name, type }) => ({ locationId, code, name, type })),
    rows: variantIds.map((variantId) => ({
      variantId,
      sku: info.get(variantId)?.sku || '',
      color: info.get(variantId)?.color || '',
      size: info.get(variantId)?.size || '',
      productName: info.get(variantId)?.productId?.name || '',
      missing: missing.get(variantId),
      cells: columns.map((column) => ({
        locationId: column.locationId,
        suggested: suggested.get(`${column.locationId}|${variantId}`) || 0,
        available: availableOf(variantId, column.locationId),
        reason: reasons.get(`${column.locationId}|${variantId}`) || '',
      })),
      supplierSuggested: source.supplierAllowed(doc) ? suggested.get(`${SUPPLIER}|${variantId}`) || 0 : 0,
    })),
  };
};

// Kiểm số quản lý kho gửi lên: nơi lấy hợp lệ, mẫu cần lấy, tổng mỗi mẫu đúng bằng số còn thiếu
// Dòng nhập NCC có ở yêu cầu bổ sung và đơn khách, trừ đơn thuê theo đợt gom
const checkAllocations = ({ allocations, missing, sources, info, allowSupplier }) => {
  const validPlaces = new Set(sources.map((place) => place.locationId));
  const totals = new Map();
  for (const row of allocations) {
    if (row.sourceType === SUPPLIER && !allowSupplier) {
      throw fail(400, 'Đơn này không nhập được từ nhà cung cấp.', 'INVALID_SOURCE');
    }
    if (row.sourceType !== SUPPLIER && !validPlaces.has(row.fromLocationId)) {
      throw fail(400, 'Nơi lấy hàng không hợp lệ hoặc đã ngừng hoạt động.', 'INVALID_SOURCE');
    }
    if (!missing.has(row.variantId)) throw fail(400, 'Có mẫu không cần gom thêm.', 'INVALID_VARIANT');
    totals.set(row.variantId, (totals.get(row.variantId) || 0) + row.quantity);
  }
  for (const [variantId, need] of missing) {
    if ((totals.get(variantId) || 0) !== need) {
      const sku = info.get(variantId)?.sku || variantId;
      throw fail(400, `Tổng số lấy của mẫu ${sku} phải bằng số còn thiếu (${need}).`, 'INVALID_TOTAL');
    }
  }
};

// Kiểm từng nơi lấy còn đủ hàng thật lúc xác nhận
const checkStockLeft = async ({ rows, stock, info }, session) => {
  const places = await InventoryLocation.find({ _id: { $in: rows.map((row) => row.fromLocationId) } })
    .select('name')
    .session(session)
    .lean();
  const names = new Map(places.map((place) => [idOf(place._id), place.name]));
  for (const row of rows) {
    const left = stock[row.variantId]?.[row.fromLocationId] || 0;
    if (left < row.quantity) {
      const sku = info.get(row.variantId)?.sku || row.variantId;
      const place = names.get(row.fromLocationId) || 'Nơi lấy';
      throw fail(400, `${place} chỉ còn ${left} cho mẫu ${sku}.`, 'NOT_ENOUGH');
    }
  }
};

// Tạo một phiếu lấy hàng cho một nơi lấy và giữ hàng theo id phiếu
// Kho tổng thì phiếu đã duyệt luôn, chi nhánh thì chờ chi nhánh lấy xác nhận
const createSourceTransfer = async ({ source, doc, fromLocationId, fromStore, items, user, session, consolidationRequestId, skipHold = false }) => {
  const now = new Date();
  const [transfer] = await StockTransfer.create([{
    transferCode: makeCode('DC'),
    direction: fromStore ? 'branch_to_branch' : 'central_to_branch',
    fromLocationId,
    toLocationId: source.deliveryLocationId(doc),
    createdBy: user._id,
    approvedBy: fromStore ? null : user._id,
    approvedAt: fromStore ? null : now,
    status: fromStore ? 'requested' : 'approved',
    ...source.linkFields(doc),
    consolidationRequestId,
  }], { session });
  await StockTransferDetail.insertMany(items.map((item) => ({
    transferId: transfer._id,
    variantId: item.variantId,
    quantityRequested: item.quantity,
    quantityApproved: fromStore ? 0 : item.quantity,
  })), { session });
  if (!skipHold) for (const item of items) {
    await holdSource({ orderId: transfer._id, fromLocationId, variantId: item.variantId, quantity: item.quantity, fromStore }, session);
  }
  // Kho tổng duyệt luôn nên gán món ngay theo kệ, phần chưa có món trên kệ thì soạn bù sau
  if (!fromStore && !skipHold) await autoAssignTransferItems(transfer, session);
  return transfer;
};

/**
 * Tạo phiếu chuyển kho nguồn gom hàng cho đơn thuê theo phân bổ đã chọn
 */
export const createRentalSourceTransfer = (order, allocation, user, session, consolidationRequestId, skipHold = false) =>
  createSourceTransfer({ source: orderSourceByModel('RentalOrder'), doc: order, ...allocation, user, session, consolidationRequestId, skipHold });

// Các mẫu còn chưa tạo phiếu nhập của yêu cầu, kèm tên mẫu để điền sẵn form tạo phiếu nhập
export const supplierLinesOf = async (request) => {
  const progress = await supplierProgress(request);
  const lines = progress.lines.filter((line) => line.uncovered > 0);
  const variants = await ProductVariant.find({ _id: { $in: lines.map((line) => line.variantId) } })
    .select('sku color size productId')
    .populate('productId', 'productCode name')
    .lean();
  const byId = new Map(variants.map((row) => [idOf(row._id), row]));
  return lines.map((line) => ({
    variantId: line.variantId, variant: byId.get(line.variantId) || null, quantityExpected: line.uncovered,
  }));
};

// Phần NCC của đơn khách thành phiếu cha (như yêu cầu bổ sung) gắn với đơn, chưa giữ hàng vì hàng chưa có
// Đơn đã có phiếu cha còn mở thì cộng dồn vào phiếu đó, không tạo phiếu thứ hai
const upsertOrderSupplierParent = async ({ source, doc, supplierRows, user }, session) => {
  const now = new Date();
  const lines = new Map();
  for (const row of supplierRows) addTo(lines, row.variantId, row.quantity);
  let parent = await StockTransfer.findOne({
    sourceOrderId: doc._id, sourceOrderType: source.modelName, parentTransferId: null,
    status: 'dispatched', 'dispatch.status': 'dispatched',
  }).session(session);
  if (!parent) {
    const central = await InventoryLocation.findOne({ type: 'warehouse', status: 'active' })
      .select('_id').session(session).lean();
    if (!central) throw fail(409, 'Chưa có kho tổng đang hoạt động để nhập hàng NCC.', 'NO_CENTRAL');
    [parent] = await StockTransfer.create([{
      transferCode: makeCode('YC'),
      direction: 'central_to_branch',
      fromLocationId: central._id,
      toLocationId: source.deliveryLocationId(doc),
      createdBy: user._id,
      approvedBy: user._id,
      approvedAt: now,
      status: 'dispatched',
      sourceOrderType: source.modelName,
      sourceOrderId: doc._id,
      dispatch: { status: 'dispatched', dispatchRequestedAt: now, supplierPlanned: [], plan: [] },
      note: `Nhập NCC cho đơn ${doc.orderCode}.`,
    }], { session });
  }
  const planned = new Map();
  for (const row of parent.dispatch.supplierPlanned || []) addTo(planned, row.variantId, row.quantity);
  for (const [variantId, quantity] of lines) addTo(planned, variantId, quantity);
  parent.dispatch.supplierPlanned = [...planned].map(([variantId, quantity]) => ({ variantId, quantity }));
  parent.dispatch.plan = [...lines].map(([variantId, quantity]) => ({
    variantId, fromLocationId: null, sourceType: SUPPLIER, quantity,
  }));
  parent.dispatch.dispatchedBy = user._id;
  parent.dispatch.dispatchedAt = now;
  await parent.save({ session });
  for (const [variantId, quantity] of lines) {
    const detail = await StockTransferDetail.findOne({ transferId: parent._id, variantId }).session(session);
    if (detail) {
      detail.quantityRequested += quantity;
      detail.quantityApproved = (detail.quantityApproved || 0) + quantity;
      await detail.save({ session });
    } else {
      await StockTransferDetail.create([{
        transferId: parent._id, variantId, quantityRequested: quantity, quantityApproved: quantity,
      }], { session });
    }
  }
  return parent;
};

// Quản lý kho xác nhận nơi lấy, mọi bước trong một transaction, backend kiểm lại toàn bộ
// Nhả phần giữ theo id đơn (yêu cầu bổ sung không giữ), kiểm khả dụng thật rồi tạo phiếu và giữ theo id phiếu
// Yêu cầu bổ sung trả thêm supplierLines để mở form tạo phiếu nhập NCC đã điền sẵn
export const confirmDispatch = async ({ orderType, orderId, payload, user }) => {
  assertDispatcher(user);
  const source = readSource(orderType, orderId);
  const { allocations } = validateDispatchConfirm(payload);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const doc = await source.load(orderId, session);
      assertRentalDispatcher(doc, user);
      if (doc.fulfillment?.lockPhase) throw fail(409, 'Cần duyệt theo mã đợt gom đang chờ.', 'ERR_REQUEST_ID');
      const immediate = isFulfillmentRental(doc);
      if (immediate) {
        await lockRentalSchedule(doc, session);
        await source.releaseHolds(doc, session);
      }
      const rental = immediate ? await rentalDispatchStock(doc, session) : null;
      const deliveryId = idOf(source.deliveryLocationId(doc));
      const missing = rental?.missing || await source.missingOf(doc, session);
      const variantIds = [...missing.keys()];
      const info = await variantInfo(variantIds, session);
      const sources = rental?.sources || (await loadActiveLocations(session)).filter(place => place.locationId !== deliveryId);
      checkAllocations({ allocations, missing, sources, info, allowSupplier: source.supplierAllowed(doc) });
      if (!immediate) await source.releaseHolds(doc, session);
      const { stock } = rental || await loadSystemStock({
        variantIds, deliveryLocationId: deliveryId, ...source.period(doc),
      }, session);
      const positive = allocations.filter((row) => row.quantity > 0);
      const rows = positive.filter((row) => row.sourceType !== SUPPLIER)
        .map(({ variantId, fromLocationId, quantity }) => ({ variantId, fromLocationId, quantity }));
      const supplierRows = positive.filter((row) => row.sourceType === SUPPLIER);
      if (rental) {
        const declined = await rentalRedispatchReasons(doc, session);
        if (rows.some(row => declined.has([row.fromLocationId, row.variantId].join('|')))) {
          throw fail(422, 'Nguồn này đã giảm hoặc từ chối phiếu trong lần điều phối lại.', 'ERR_SOURCE_INACTIVE');
        }
        await reserveMissingLocal(doc, rental.assessment, session);
      }
      await checkStockLeft({ rows, stock, info }, session);
      const typeOf = new Map(sources.map((place) => [place.locationId, place.type]));
      const transfers = [];
      for (const fromLocationId of [...new Set(rows.map((row) => row.fromLocationId))]) {
        transfers.push(await createSourceTransfer({
          source,
          doc,
          fromLocationId,
          fromStore: typeOf.get(fromLocationId) === 'store',
          items: rows.filter((row) => row.fromLocationId === fromLocationId),
          user,
          session,
        }));
      }
      // Đơn khách: phần NCC thành phiếu cha gắn đơn, tạo trước khi xét tiến độ đơn
      const supplierRequest = source.group === 'order' && supplierRows.length
        ? await upsertOrderSupplierParent({ source, doc, supplierRows, user }, session)
        : null;
      await source.onConfirmed(doc, { rows, supplierRows, transfers, typeOf, user }, session);
      result = {
        doc, transfers, supplierRequest,
        supplierQuantity: supplierRows.reduce((sum, row) => sum + row.quantity, 0),
      };
    });
  } finally {
    await session.endSession();
  }
  await notifyDispatched(source, result);
  // Form phiếu nhập điền sẵn gắn vào phiếu cha: yêu cầu bổ sung là chính nó, đơn khách là phiếu cha NCC
  const supplierParent = source.group === 'order' ? result.supplierRequest : result.doc;
  const supplierLines = supplierParent ? await supplierLinesOf(supplierParent) : [];
  return {
    orderId: result.doc._id,
    transfers: result.transfers,
    supplierLines,
    supplierRequestId: supplierParent?._id || null,
  };
};

// Báo chi nhánh lấy có phiếu chờ xác nhận, báo chi nhánh nhận kho tổng đã điều phối
const notifyDispatched = async (source, { doc, transfers, supplierQuantity }) => {
  // Đơn khách có phần NCC thì báo khách đơn đang chờ nhập thêm hàng
  if (source.group === 'order' && supplierQuantity > 0) {
    await notify({
      userId: doc.customerId,
      title: 'Đơn đang chờ nhập thêm hàng',
      message: `Đơn ${doc.orderCode} đang chờ nhập thêm hàng từ nhà cung cấp. Cửa hàng sẽ báo khi đủ hàng.`,
      referenceType: source.modelName,
      referenceId: doc._id,
    });
  }
  const request = source.group === 'replenishment';
  const code = request ? doc.transferCode : doc.orderCode;
  const target = request ? `yêu cầu bổ sung ${code}` : `đơn ${code}`;
  if (isFulfillmentRental(doc) && !transfers.length) {
    if (doc.rentalStatus === 'confirmed') await notifyConsolidationProgress({ order: doc, outcome: 'ready' });
    await notify({
      userId: await branchManagerOf(doc.locationId), title: 'Kho đã xử lý yêu cầu gom',
      message: doc.rentalStatus === 'confirmed' ? `Đơn ${code} đã đủ hàng tại chi nhánh.`
        : `Đơn ${code} đã có đủ hàng đang về, không cần thêm phiếu.`,
      link: '/branch/stock-requests', referenceType: source.modelName, referenceId: doc._id,
    });
    return;
  }
  for (const transfer of transfers.filter((row) => row.direction === 'branch_to_branch')) {
    await notify({
      userId: await branchManagerOf(transfer.fromLocationId),
      title: 'Có phiếu gom hàng chờ xác nhận',
      message: `Phiếu ${transfer.transferCode} lấy hàng cho ${target}, vui lòng xác nhận số giao được.`,
      link: '/branch/stock-requests?tab=outgoing',
      referenceType: 'StockTransfer',
      referenceId: transfer._id,
    });
  }
  const supplierText = supplierQuantity ? `, nhập NCC ${supplierQuantity} món` : '';
  await notify({
    userId: await branchManagerOf(source.deliveryLocationId(doc)),
    title: request ? 'Kho tổng đã điều phối yêu cầu bổ sung' : 'Kho tổng đã điều phối đơn gom hàng',
    message: request
      ? `Yêu cầu ${code} được chia thành ${transfers.length} phiếu chuyển${supplierText}.`
      : `Đơn ${code} sẽ lấy hàng từ ${transfers.length} nơi${supplierText}, hàng đang về chi nhánh.`,
    link: '/branch/stock-requests',
    referenceType: request ? 'StockTransfer' : source.modelName,
    referenceId: doc._id,
  });
};

// Quản lý kho báo không còn nguồn cho toàn bộ phần còn thiếu của đơn khách
// Ghi unsourced, nhả phần giữ theo id đơn; mọi phiếu đã nhận xong thì bật shortage ngay, không thì chờ
export const markNoSource = async ({ orderType, orderId, user }) => {
  assertDispatcher(user);
  const source = readSource(orderType, orderId, ['order']);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const order = await source.load(orderId, session);
      assertRentalDispatcher(order, user);
      if (isFulfillmentRental(order)) throw fail(409, 'Yêu cầu gom còn thiếu nguồn phải tiếp tục chờ.', 'ERR_REQUEST_STATE');
      const missing = await source.missingOf(order, session);
      const unsourced = new Map();
      for (const row of order.consolidation.unsourced || []) addTo(unsourced, row.variantId, row.quantity);
      for (const [variantId, quantity] of missing) addTo(unsourced, variantId, quantity);
      await releaseOrderHolds(order, session);
      order.consolidation.unsourced = [...unsourced]
        .map(([variantId, quantity]) => ({ variantId, quantity }));
      order.consolidation.dispatchStatus = 'no_source';
      order.consolidation.dispatchedBy = user._id;
      order.consolidation.dispatchedAt = new Date();
      order.consolidation.redispatch = false;
      order.consolidation.plan = [];
      const outcome = await evaluateOrderProgress(order, source.modelName, session);
      await order.save({ session });
      result = { order, outcome };
    });
  } finally {
    await session.endSession();
  }
  await notifyConsolidationProgress(result);
  return { orderId: result.order._id, outcome: result.outcome };
};

// Quản lý kho bỏ toàn bộ phần còn thiếu của yêu cầu bổ sung đang chờ điều phối lại, bắt buộc có lý do
// Phần bỏ ghi vào dropped, yêu cầu về đã điều phối rồi xét tự đóng, báo chi nhánh xin
export const dropShortage = async ({ requestId, payload, user }) => {
  assertDispatcher(user);
  const source = readSource('replenishment', requestId, ['replenishment']);
  if (payload?.reason != null && typeof payload.reason !== 'string') throw fail(400, 'Lý do không hợp lệ.');
  const reason = String(payload?.reason || '').trim();
  if (!reason) throw fail(400, 'Nhập lý do bỏ phần thiếu.', 'INVALID_INPUT');
  if (reason.length > 500) throw fail(400, 'Lý do tối đa 500 ký tự.', 'INVALID_INPUT');
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const request = await source.load(requestId, session);
      if (request.status !== 'dispatched') {
        throw fail(409, 'Yêu cầu chưa điều phối lần nào, hãy dùng "Từ chối yêu cầu".', 'REQUEST_CHANGED');
      }
      const missing = await source.missingOf(request, session);
      const now = new Date();
      const dropped = [...missing].map(([variantId, quantity]) => ({
        variantId, quantity, reason, droppedBy: user._id, droppedAt: now,
      }));
      request.dispatch.dropped = [...(request.dispatch.dropped || []), ...dropped];
      request.dispatch.status = 'dispatched';
      request.dispatch.redispatch = false;
      request.dispatch.redispatchReason = '';
      await request.save({ session });
      await closeRequestIfDone(request, session);
      result = { request, quantity: dropped.reduce((sum, row) => sum + row.quantity, 0) };
    });
  } finally {
    await session.endSession();
  }
  await notifyRequester(result.request._id, {
    title: 'Kho tổng bỏ phần thiếu của yêu cầu bổ sung',
    message: `Yêu cầu ${result.request.transferCode}: ${result.quantity} món sẽ không được giao. `
      + `Lý do: ${reason}.`,
  });
  return { requestId: result.request._id, dropped: result.quantity };
};

// Chi nhánh lấy giảm hoặc từ chối phiếu gom của đơn: đơn quay lại chờ điều phối cho phần còn thiếu
// Lập lại gợi ý, bỏ chi nhánh giao và các nơi vừa từ chối mẫu đó, giữ hàng theo id đơn
// excluded là Map biến thể → Set nơi đã từ chối
export const reopenDispatch = async ({ orderType, orderId, consolidationRequestId, transferId,
  sourceDecision, excluded = new Map() }, session) => {
  const source = orderSourceByModel(orderType);
  const target = source ? await source.Model.findById(orderId).session(session) : null;

  if (isFulfillmentRental(target)) {
    const autoLock = Boolean(target.fulfillment.lockPhase);
    if (!['confirmed', 'awaiting_stock'].includes(target.rentalStatus)) return null;
    const requests = target.fulfillment.consolidationRequests || [];
    const origin = requests.find(row => idOf(row._id) === idOf(consolidationRequestId));
    if (autoLock && (!origin || origin.requestStatus === 'cancelled')) return null;
    if (!autoLock && (target.rentalStatus !== 'awaiting_stock'
      || !['requested', 'dispatched'].includes(target.fulfillment.requestStatus))) return null;

    // Tuần tự hóa các quyết định đồng thời, kể cả khi không còn thiếu sau lần tính này.
    await lockRentalSchedule(target, session);
    const assessment = await assessRentalDispatch(target, session);
    if (!autoLock) {
      await reserveMissingLocal(target, assessment, session);
      // Giữ lượng đã được nguồn chấp thuận trên lịch sử của yêu cầu giữ ngay.
      if (sourceDecision) {
        const cuts = new Map(sourceDecision.details.map(line => [idOf(line.variantId),
          line.quantityRequested - line.quantityApproved]));
        for (const row of target.fulfillment.sources) {
          if (idOf(row.locationId) === idOf(sourceDecision.locationId)) {
            row.quantity -= cuts.get(idOf(row.variantId)) || 0;
          }
        }
        target.fulfillment.sources = target.fulfillment.sources.filter(row => row.quantity > 0);
      }
    }
    const pending = requests.find(row => row.requestStatus === 'requested');
    if (!missingForRental(assessment).size) {
      if (pending) {
        pending.requestStatus = 'dispatched';
        pending.dispatchedAt = new Date();
      }
      target.fulfillment.requestStatus = 'dispatched';
      target.consolidation.dispatchStatus = 'confirmed';
      target.consolidation.redispatch = false;
      target.consolidation.redispatchTransferIds = undefined;
      if (autoLock) await applyDueRentalLock(target, session);
      else await evaluateOrderProgress(target, orderType, session);
      await target.save({ session });
      return null;
    }

    // Giữ nguyên snapshot và liên kết phiếu cũ. Kho xử lý toàn bộ phần thiếu trong một đợt.
    if (autoLock) (pending || origin).requestStatus = 'requested';
    const ids = target.consolidation.redispatchTransferIds || [];
    if (transferId && !ids.some(id => idOf(id) === idOf(transferId))) {
      target.consolidation.redispatchTransferIds = [...ids, transferId];
    }
    target.fulfillment.requestStatus = 'requested';
    target.consolidation.dispatchStatus = 'pending';
    target.consolidation.redispatch = true;
    target.consolidation.dispatchRequestedAt = new Date();
    await target.save({ session });
    return target;
  }

  if (!target || target[source.statusField] !== 'awaiting_stock') return null;
  await releaseOrderHolds(target, session);
  const missing = await source.missingOf(target, session);
  if (target.approvalDecision === 'accepted' && !missing.size) {
    await evaluateOrderProgress(target, orderType, session);
    await target.save({ session });
    return null;
  }
  let rows = [];
  if (missing.size && target.approvalDecision !== 'accepted') {
    const variantIds = [...missing.keys()];
    const { stock, locations } = await loadSystemStock({
      variantIds, deliveryLocationId: target.locationId, ...source.period(target),
    }, session);
    for (const variantId of variantIds) {
      const row = stock[variantId] || {};
      row[idOf(target.locationId)] = 0;
      for (const locationId of excluded.get(variantId) || []) row[locationId] = 0;
      stock[variantId] = row;
    }
    const lines = variantIds.map((variantId) => ({ variantId, quantity: missing.get(variantId) }));
    const plan = buildConsolidationPlan({ lines, deliveryLocationId: target.locationId, stock, locations });
    rows = planRows(plan);
    await holdPlanForOrder({ order: target, rows, locations }, session);
  }
  target.consolidation.dispatchStatus = 'pending';
  target.consolidation.redispatch = true;
  target.consolidation.plan = rows;
  target.consolidation.dispatchRequestedAt = new Date();
  await target.save({ session });
  return target;
};

// Báo quản lý kho đơn cần điều phối lại kèm lý do của chi nhánh lấy
export const notifyRedispatch = async (order, transfer) => {
  if (!order) return;
  await notifyWarehouseManagers({
    title: 'Đơn cần điều phối lại',
    message: `Phiếu ${transfer.transferCode} của đơn ${order.orderCode} bị giảm hoặc từ chối. `
      + `Lý do: ${transfer.sourceDecisionReason || 'không có'}.`,
    link: order.rentalStatus ? rentalDispatchLink(order) : '/warehousemanager/consolidation-dispatch',
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
  });
};

// Phiếu nhập NCC của đơn về thiếu hoặc bị hủy: báo quản lý kho đơn đã quay lại hàng chờ
export const notifySupplierRedispatch = async (order, reason) => {
  if (!order) return;
  await notifyWarehouseManagers({
    title: 'Đơn cần điều phối lại',
    message: `Đơn ${order.orderCode} còn thiếu hàng. Lý do: ${reason}.`,
    link: order.rentalStatus ? rentalDispatchLink(order) : '/warehousemanager/consolidation-dispatch',
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
  });
};
