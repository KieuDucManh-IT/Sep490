// Quản lý kho điều phối gom hàng: xem đơn chờ, xem ma trận nơi lấy, xác nhận hoặc báo không còn nguồn
// Chi nhánh lấy giảm hoặc từ chối phiếu thì đơn quay lại chờ điều phối cho phần còn thiếu
// File này không import service điều chuyển để stockTransferService gọi ngược vào được
import mongoose from 'mongoose';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { validateDispatchConfirm } from '../../validations/warehouse/consolidationDispatchValidation.js';
import { buildConsolidationPlan } from './consolidationPlanRules.js';
import {
  addTo, branchManagerOf, evaluateOrderProgress, heldForOrder, holdPlanForOrder, holdSource,
  loadActiveLocations, loadSystemStock, missingOfOrder, notify, notifyConsolidationProgress,
  notifyWarehouseManagers, planRows, releaseOrderHolds,
} from './orderConsolidationService.js';
import { makeCode } from './shared/codes.js';
import { isWarehouseManagerOrAdmin } from './shared/roles.js';

const TYPES = {
  sale: { Model: SalesOrder, modelName: 'SalesOrder', statusField: 'orderStatus' },
  rental: { Model: RentalOrder, modelName: 'RentalOrder', statusField: 'rentalStatus' },
};
const PENDING_MESSAGE = 'Đơn không còn chờ điều phối.';
const fail = (status, message, code) => Object.assign(new Error(message), {
  status, statusCode: status, code,
});
const idOf = (value) => String(value?._id ?? value ?? '');
const dateOnly = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);

// Chỉ quản lý kho hoặc admin được điều phối
const assertDispatcher = (user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw fail(403, 'Chỉ quản lý kho tổng mới được điều phối gom hàng.', 'FORBIDDEN');
  }
};

// Đọc loại đơn và id đơn từ đường dẫn
const readOrderRef = (orderType, orderId) => {
  const config = TYPES[orderType];
  if (!config) throw fail(400, 'Loại đơn không hợp lệ.', 'INVALID_INPUT');
  if (!mongoose.isValidObjectId(orderId)) throw fail(400, 'Mã đơn không hợp lệ.', 'INVALID_INPUT');
  return config;
};

// Đơn đang chờ điều phối: còn đợi hàng và dispatchStatus là pending
const isPending = (order, config) => order[config.statusField] === 'awaiting_stock'
  && order.consolidation?.dispatchStatus === 'pending';

// Lấy đơn đang chờ điều phối, không có thì 404, đổi trạng thái rồi thì 409
const loadPendingOrder = async (config, orderId, session = null) => {
  const query = config.Model.findById(orderId);
  if (session) query.session(session);
  const order = await query;
  if (!order) throw fail(404, 'Không tìm thấy đơn.', 'ORDER_NOT_FOUND');
  if (!isPending(order, config)) throw fail(409, PENDING_MESSAGE, 'ORDER_CHANGED');
  return order;
};

// Kỳ thuê của đơn thuê để tính khả dụng như lúc đặt
const rentalPeriod = (order) => ({ startDate: dateOnly(order.startDate), dueDate: dateOnly(order.dueDate) });

// Khả dụng mỗi nơi cho các mẫu còn thiếu, cộng lại phần đơn này đang giữ ở nơi đó
const availableForOrder = async (order, variantIds, session = null) => {
  const { stock, locations } = await loadSystemStock({
    variantIds, deliveryLocationId: order.locationId, ...rentalPeriod(order),
  }, session);
  const held = await heldForOrder(order._id, session);
  const sources = locations.filter((place) => place.locationId !== idOf(order.locationId));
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

// Lý do giảm hoặc từ chối gần nhất của từng nơi cho từng mẫu, khóa là "nơi|biến thể"
const latestReasons = async (orderId) => {
  const transfers = await StockTransfer.find({ sourceOrderId: orderId, sourceDecidedAt: { $ne: null } })
    .select('_id fromLocationId status sourceDecisionReason sourceDecidedAt')
    .sort({ sourceDecidedAt: 1 })
    .lean();
  const details = await StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .lean();
  const reasons = new Map();
  for (const transfer of transfers) {
    for (const detail of details.filter((row) => idOf(row.transferId) === idOf(transfer._id))) {
      if ((detail.quantityApproved || 0) < (detail.quantityRequested || 0)) {
        const key = `${idOf(transfer.fromLocationId)}|${idOf(detail.variantId)}`;
        reasons.set(key, transfer.sourceDecisionReason);
      }
    }
  }
  return reasons;
};

// Kho tổng đứng đầu, chi nhánh sắp theo tên
const byPlace = (a, b) => {
  if (a.type !== b.type) return a.type === 'warehouse' ? -1 : 1;
  return String(a.name).localeCompare(String(b.name), 'vi');
};

// Danh sách đơn chờ điều phối, đơn chờ lâu nhất lên đầu
export const getDispatchQueue = async (user, query = {}) => {
  assertDispatcher(user);
  const rows = [];
  for (const [orderType, config] of Object.entries(TYPES)) {
    const orders = await config.Model.find({
      [config.statusField]: 'awaiting_stock',
      'consolidation.dispatchStatus': 'pending',
    })
      .select('orderCode locationId consolidation createdAt startDate dueDate')
      .populate('locationId', 'code name')
      .lean();
    for (const order of orders) {
      const missing = await missingOfOrder(order);
      rows.push({
        orderType,
        _id: order._id,
        orderCode: order.orderCode,
        location: order.locationId,
        missingVariants: missing.size,
        missingQuantity: [...missing.values()].reduce((total, value) => total + value, 0),
        waitingSince: order.consolidation.dispatchRequestedAt || order.createdAt,
        redispatch: Boolean(order.consolidation.redispatch),
        startDate: order.startDate || null,
      });
    }
  }
  rows.sort((a, b) => new Date(a.waitingSince) - new Date(b.waitingSince));
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    total: rows.length,
    page,
    limit,
  };
};

// Ma trận điều phối: hàng là mẫu còn thiếu, cột là nơi lấy, ô có gợi ý, số còn và lý do từ chối
export const getDispatchMatrix = async ({ orderType, orderId, user }) => {
  assertDispatcher(user);
  const config = readOrderRef(orderType, orderId);
  const order = await loadPendingOrder(config, orderId);
  const missing = await missingOfOrder(order);
  const variantIds = [...missing.keys()];
  const { sources, availableOf } = await availableForOrder(order, variantIds);
  const places = await InventoryLocation.find({ _id: { $in: sources.map((place) => place.locationId) } })
    .select('code name type')
    .lean();
  const placeById = new Map(places.map((place) => [idOf(place._id), place]));
  const columns = sources
    .map((place) => ({ locationId: place.locationId, type: place.type, ...placeById.get(place.locationId) }))
    .sort(byPlace);
  const suggested = new Map();
  for (const row of order.consolidation.plan || []) {
    const key = `${idOf(row.fromLocationId)}|${idOf(row.variantId)}`;
    suggested.set(key, (suggested.get(key) || 0) + row.quantity);
  }
  const reasons = await latestReasons(order._id);
  const info = await variantInfo(variantIds);
  const delivery = await InventoryLocation.findById(order.locationId).select('code name').lean();
  return {
    order: {
      _id: order._id,
      orderType,
      orderCode: order.orderCode,
      location: delivery,
      redispatch: Boolean(order.consolidation.redispatch),
      waitingSince: order.consolidation.dispatchRequestedAt || order.createdAt,
      startDate: order.startDate || null,
    },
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
    })),
  };
};

// Kiểm số quản lý kho gửi lên: nơi lấy hợp lệ, mẫu cần gom, tổng mỗi mẫu đúng bằng số còn thiếu
const checkAllocations = ({ allocations, missing, sources, info }) => {
  const validPlaces = new Set(sources.map((place) => place.locationId));
  const totals = new Map();
  for (const row of allocations) {
    if (!validPlaces.has(row.fromLocationId)) {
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

// Tạo một phiếu gom cho một nơi lấy và giữ hàng theo id phiếu
// Kho tổng thì phiếu đã duyệt luôn, chi nhánh thì chờ chi nhánh lấy xác nhận
const createSourceTransfer = async ({ order, config, fromLocationId, fromStore, items, user, session }) => {
  const now = new Date();
  const [transfer] = await StockTransfer.create([{
    transferCode: makeCode('DC'),
    direction: fromStore ? 'branch_to_branch' : 'central_to_branch',
    fromLocationId,
    toLocationId: order.locationId,
    createdBy: user._id,
    approvedBy: fromStore ? null : user._id,
    approvedAt: fromStore ? null : now,
    status: fromStore ? 'requested' : 'approved',
    sourceOrderType: config.modelName,
    sourceOrderId: order._id,
    note: `Gom hàng cho đơn ${order.orderCode}.`,
  }], { session });
  await StockTransferDetail.insertMany(items.map((item) => ({
    transferId: transfer._id,
    variantId: item.variantId,
    quantityRequested: item.quantity,
    quantityApproved: fromStore ? 0 : item.quantity,
  })), { session });
  for (const item of items) {
    await holdSource({
      orderId: transfer._id, fromLocationId, variantId: item.variantId, quantity: item.quantity, fromStore,
    }, session);
  }
  return transfer;
};

// Quản lý kho xác nhận nơi lấy, mọi bước trong một transaction, backend kiểm lại toàn bộ
// Nhả phần giữ theo id đơn, kiểm khả dụng thật rồi tạo phiếu và giữ hàng theo id phiếu
export const confirmDispatch = async ({ orderType, orderId, payload, user }) => {
  assertDispatcher(user);
  const config = readOrderRef(orderType, orderId);
  const { allocations } = validateDispatchConfirm(payload);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const order = await loadPendingOrder(config, orderId, session);
      const missing = await missingOfOrder(order, session);
      const variantIds = [...missing.keys()];
      const info = await variantInfo(variantIds, session);
      const locations = await loadActiveLocations(session);
      const sources = locations.filter((place) => place.locationId !== idOf(order.locationId));
      checkAllocations({ allocations, missing, sources, info });
      await releaseOrderHolds(order, session);
      const { stock } = await loadSystemStock({
        variantIds, deliveryLocationId: order.locationId, ...rentalPeriod(order),
      }, session);
      const rows = allocations.filter((row) => row.quantity > 0);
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
      const typeOf = new Map(sources.map((place) => [place.locationId, place.type]));
      const transfers = [];
      for (const fromLocationId of [...new Set(rows.map((row) => row.fromLocationId))]) {
        transfers.push(await createSourceTransfer({
          order,
          config,
          fromLocationId,
          fromStore: typeOf.get(fromLocationId) === 'store',
          items: rows.filter((row) => row.fromLocationId === fromLocationId),
          user,
          session,
        }));
      }
      order.consolidation.dispatchStatus = 'confirmed';
      order.consolidation.dispatchedBy = user._id;
      order.consolidation.dispatchedAt = new Date();
      order.consolidation.redispatch = false;
      order.consolidation.plan = rows;
      // Không còn gì phải lấy thì xét luôn đơn đã đủ hàng chưa
      if (!transfers.length) await evaluateOrderProgress(order, config.modelName, session);
      await order.save({ session });
      result = { order, transfers };
    });
  } finally {
    await session.endSession();
  }
  await notifyDispatched(result.order, result.transfers);
  return { orderId: result.order._id, transfers: result.transfers };
};

// Báo chi nhánh lấy có phiếu chờ xác nhận và chi nhánh giao kho tổng đã điều phối
const notifyDispatched = async (order, transfers) => {
  for (const transfer of transfers.filter((row) => row.direction === 'branch_to_branch')) {
    await notify({
      userId: await branchManagerOf(transfer.fromLocationId),
      title: 'Có phiếu gom hàng chờ xác nhận',
      message: `Phiếu ${transfer.transferCode} lấy hàng cho đơn ${order.orderCode}, `
        + 'vui lòng xác nhận số giao được.',
      link: '/branch/stock-requests?tab=outgoing',
      referenceType: 'StockTransfer',
      referenceId: transfer._id,
    });
  }
  await notify({
    userId: await branchManagerOf(order.locationId),
    title: 'Kho tổng đã điều phối đơn gom hàng',
    message: `Đơn ${order.orderCode} sẽ lấy hàng từ ${transfers.length} nơi, hàng đang về chi nhánh.`,
    link: '/branch/stock-requests',
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
  });
};

// Quản lý kho báo không còn nguồn cho toàn bộ phần còn thiếu
// Ghi unsourced, nhả phần giữ theo id đơn; mọi phiếu đã nhận xong thì bật shortage ngay, không thì chờ
export const markNoSource = async ({ orderType, orderId, user }) => {
  assertDispatcher(user);
  const config = readOrderRef(orderType, orderId);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const order = await loadPendingOrder(config, orderId, session);
      const missing = await missingOfOrder(order, session);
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
      const outcome = await evaluateOrderProgress(order, config.modelName, session);
      await order.save({ session });
      result = { order, outcome };
    });
  } finally {
    await session.endSession();
  }
  await notifyConsolidationProgress(result);
  return { orderId: result.order._id, outcome: result.outcome };
};

// Chi nhánh lấy giảm hoặc từ chối: đơn quay lại chờ điều phối cho phần còn thiếu
// Lập lại gợi ý, bỏ chi nhánh giao và các nơi vừa từ chối mẫu đó, giữ hàng theo id đơn
// excluded là Map biến thể → Set nơi đã từ chối
export const reopenDispatch = async ({ orderType, orderId, excluded = new Map() }, session) => {
  const config = Object.values(TYPES).find((row) => row.modelName === orderType);
  const order = config ? await config.Model.findById(orderId).session(session) : null;
  if (!order || order[config.statusField] !== 'awaiting_stock') return null;
  await releaseOrderHolds(order, session);
  const missing = await missingOfOrder(order, session);
  let rows = [];
  if (missing.size) {
    const variantIds = [...missing.keys()];
    const { stock, locations } = await loadSystemStock({
      variantIds, deliveryLocationId: order.locationId, ...rentalPeriod(order),
    }, session);
    for (const variantId of variantIds) {
      const row = stock[variantId] || {};
      row[idOf(order.locationId)] = 0;
      for (const locationId of excluded.get(variantId) || []) row[locationId] = 0;
      stock[variantId] = row;
    }
    const lines = variantIds.map((variantId) => ({ variantId, quantity: missing.get(variantId) }));
    const plan = buildConsolidationPlan({ lines, deliveryLocationId: order.locationId, stock, locations });
    rows = planRows(plan);
    await holdPlanForOrder({ order, rows, locations }, session);
  }
  order.consolidation.dispatchStatus = 'pending';
  order.consolidation.redispatch = true;
  order.consolidation.plan = rows;
  order.consolidation.dispatchRequestedAt = new Date();
  await order.save({ session });
  return order;
};

// Báo quản lý kho đơn cần điều phối lại kèm lý do của chi nhánh lấy
export const notifyRedispatch = async (order, transfer) => {
  if (!order) return;
  await notifyWarehouseManagers({
    title: 'Đơn cần điều phối lại',
    message: `Phiếu ${transfer.transferCode} của đơn ${order.orderCode} bị giảm hoặc từ chối. `
      + `Lý do: ${transfer.sourceDecisionReason || 'không có'}.`,
    link: '/warehousemanager/consolidation-dispatch',
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
  });
};
