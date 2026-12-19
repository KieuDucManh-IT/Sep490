// Các loại nguồn cần quản lý kho điều phối: đơn mua, đơn thuê (gom hàng) và yêu cầu bổ sung của chi nhánh
// Mỗi loại cung cấp cùng một bộ hàm để màn điều phối dùng chung một luồng
// File này chỉ dùng model và service kho cấp thấp, không import service điều chuyển hay nhập kho
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { assessRentalDispatch, rentalSourcePriority } from '../sale&rental/rental-fulfillment-assessment.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import {
  addTo, evaluateOrderProgress, heldForOrder, missingOfOrder, releaseOrderHolds,
} from './orderConsolidationService.js';
import { REQUEST_FILTER, closeRequestIfDone, missingOfRequest } from './transferForwardService.js';

export const ORDER_PENDING_MESSAGE = 'Đơn không còn chờ điều phối.';
export const REQUEST_PENDING_MESSAGE = 'Yêu cầu không còn chờ điều phối.';
export const SUPPLIER = 'supplier';
const idOf = (value) => String(value?._id ?? value ?? '');
const dateOnly = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);
export const fail = (status, message, code) => Object.assign(new Error(message), {
  status, statusCode: status, code,
});
const withSession = (query, session) => (session ? query.session(session) : query);
export const isFulfillmentRental = doc => Boolean(doc?.fulfillment?.lockPhase || doc?.fulfillment?.approvedAt);
const batchOf = doc => doc.fulfillment?.consolidationRequests?.find(row => row.requestStatus === 'requested');
export const rentalDispatchLink = order => {
  const id = batchOf(order)?._id;
  return `/warehousemanager/consolidation-dispatch?open=rental:${order._id}`
    + (id ? `&consolidationRequestId=${id}` : '');
};
export const missingForRental = assessment => new Map(assessment.lines
  .filter(line => line.collectQuantity > 0).map(line => [line.variantId, line.collectQuantity]));

// Bộ chuyển cho đơn mua hoặc đơn thuê đang chờ gom hàng
const orderSource = ({ kind, Model, modelName, statusField }) => {
  const pending = { [statusField]: 'awaiting_stock', 'consolidation.dispatchStatus': 'pending' };
  const isPending = doc => {
    if (doc.fulfillment?.lockPhase) return ['confirmed', 'awaiting_stock'].includes(doc[statusField]) && Boolean(batchOf(doc));
    if (doc[statusField] !== 'awaiting_stock') return false;
    return isFulfillmentRental(doc) ? doc.fulfillment.requestStatus === 'requested' : doc.consolidation?.dispatchStatus === 'pending';
  };
  return {
    kind,
    group: 'order',
    Model,
    modelName,
    statusField,
    // Đơn khách được nhập NCC (TASK-034), trừ đơn thuê theo đợt gom vì đợt gom duyệt ở module thuê
    supplierAllowed: doc => !doc?.fulfillment?.lockPhase,
    isPending,
    // Lấy đơn đang chờ điều phối, không có thì 404, đổi trạng thái rồi thì 409
    load: async (id, session = null) => {
      const order = await withSession(Model.findById(id), session);
      if (!order) throw fail(404, 'Không tìm thấy đơn.', 'ORDER_NOT_FOUND');
      if (!isPending(order)) throw fail(409, ORDER_PENDING_MESSAGE, 'ORDER_CHANGED');
      return order;
    },
    listPending: () => Model.find(kind === 'rental' ? { $or: [
      { ...pending, 'fulfillment.lockPhase': null, 'fulfillment.approvedAt': null },
      { rentalStatus: 'awaiting_stock', 'fulfillment.lockPhase': null,
        'fulfillment.approvedAt': { $ne: null }, 'fulfillment.requestStatus': 'requested' },
      { rentalStatus: { $in: ['confirmed', 'awaiting_stock'] }, 'fulfillment.lockPhase': { $ne: null },
        'fulfillment.consolidationRequests.requestStatus': 'requested' },
    ] } : pending)
      .select('orderCode orderStatus approvalDecision locationId consolidation createdAt startDate dueDate fulfillment.approvedAt fulfillment.requestedAt '
        + 'fulfillment.lockPhase fulfillment.lockDeadline fulfillment.consolidationRequests._id '
        + 'fulfillment.consolidationRequests.requestStatus fulfillment.consolidationRequests.requestedAt')
      .populate('locationId', 'code name')
      .lean(),
    missingOf: async (doc, session) => isFulfillmentRental(doc)
      ? missingForRental(await assessRentalDispatch(doc, session)) : missingOfOrder(doc, session),
    deliveryLocationId: (doc) => doc.locationId,
    // Đơn thuê tính khả dụng theo kỳ thuê như lúc đặt
    period: (doc) => (statusField === 'rentalStatus'
      ? { startDate: dateOnly(doc.startDate), dueDate: dateOnly(doc.dueDate) }
      : { protectSaleSources: doc.approvalDecision === 'accepted' }),
    // Phần đơn đang giữ ở từng nơi, cộng lại vào số còn để quản lý kho thấy đúng
    heldOf: (doc, session) => heldForOrder(doc._id, session),
    // Đơn thuê dùng khả dụng hiện tại. Đơn mua tiếp tục dùng kế hoạch giữ lúc đặt đơn.
    suggest: ({ doc, missing, columns, availableOf, reasons, deliveryLocation }) => {
      const suggested = new Map();
      if (isFulfillmentRental(doc)) {
        const sources = [...columns].sort(rentalSourcePriority(deliveryLocation));
        for (const [variantId, need] of missing) {
          let remaining = need;
          for (const source of sources) {
            const key = [source.locationId, variantId].join('|');
            if (reasons?.has(key)) continue;
            const quantity = Math.min(remaining, availableOf(variantId, source.locationId));
            if (quantity > 0) suggested.set(key, quantity);
            remaining -= quantity;
            if (!remaining) break;
          }
        }
        return suggested;
      }
      // Cột NCC của đơn khách luôn gợi ý 0, quản lý kho tự gõ
      for (const row of doc.consolidation?.plan || []) {
        if (row.sourceType === SUPPLIER || !row.fromLocationId) continue;
        addTo(suggested, `${idOf(row.fromLocationId)}|${idOf(row.variantId)}`, row.quantity);
      }
      return suggested;
    },
    reasonFilter: (doc) => ({ sourceOrderId: doc._id }),
    summary: (doc, redispatchReason = '') => {
      const redispatch = Boolean(doc.consolidation?.redispatch);
      const batch = batchOf(doc);
      return {
        _id: doc._id,
        orderType: kind,
        consolidationRequestId: batch?._id,
        ...(batch && { consolidationRequestNumber: doc.fulfillment.consolidationRequests.indexOf(batch) + 1 }),
        ...(kind === 'rental' && { dueDate: doc.dueDate || null, canMarkNoSource: !isFulfillmentRental(doc) }),
        orderCode: doc.orderCode,
        location: doc.locationId,
        redispatch,
        redispatchReason,
        waitingSince: batch?.requestedAt || doc.consolidation?.dispatchRequestedAt || doc.fulfillment?.requestedAt || doc.createdAt,
        startDate: doc.startDate || null,
      };
    },
    releaseHolds: (doc, session) => releaseOrderHolds(doc, session),
    linkFields: (doc) => ({
      sourceOrderType: modelName,
      sourceOrderId: doc._id,
      note: `Gom hàng cho đơn ${doc.orderCode}.`,
    }),
    // Ghi kết quả điều phối lên đơn, không còn gì phải lấy thì xét luôn đơn đã đủ hàng chưa
    onConfirmed: async (doc, { rows, supplierRows = [], transfers, user }, session) => {
      const redispatch = doc.consolidation.redispatch;
      doc.consolidation.dispatchStatus = 'confirmed';
      doc.consolidation.dispatchedBy = user._id;
      doc.consolidation.dispatchedAt = new Date();
      doc.consolidation.redispatch = false;
      // Phần NCC chỉ ghi ở plan, không đưa vào fulfillment.sources của đơn thuê
      doc.consolidation.plan = [
        ...rows.map(row => ({ ...row, sourceType: 'location' })),
        ...supplierRows.map(row => ({
          variantId: row.variantId, fromLocationId: null, sourceType: SUPPLIER, quantity: row.quantity,
        })),
      ];
      if (isFulfillmentRental(doc)) {
        doc.fulfillment.requestStatus = 'dispatched';
        doc.fulfillment.dispatchedAt = doc.consolidation.dispatchedAt;
        doc.fulfillment.dispatchedBy = user._id;
        if (!redispatch) doc.fulfillment.sources = [];
        for (const { fromLocationId, variantId, quantity } of rows) {
          const current = doc.fulfillment.sources.find(row => idOf(row.locationId) === fromLocationId
            && idOf(row.variantId) === variantId);
          if (current) current.quantity += quantity;
          else doc.fulfillment.sources.push({ locationId: fromLocationId, variantId, quantity });
        }
        doc.consolidation.redispatchTransferIds = undefined;
      }
      if (!transfers.length) await evaluateOrderProgress(doc, modelName, session);
      await doc.save({ session });
    },
  };
};

// Yêu cầu đang chờ điều phối: yêu cầu mới có dispatch.status pending, yêu cầu cũ chưa duyệt thì chưa có
const REQUEST_PENDING = {
  ...REQUEST_FILTER,
  $or: [
    { status: { $in: ['requested', 'dispatched'] }, 'dispatch.status': 'pending' },
    { status: 'requested', 'dispatch.status': null },
  ],
};
const isRequestPending = (doc) => {
  if (doc.status === 'requested') return !doc.dispatch?.status || doc.dispatch.status === 'pending';
  return doc.status === 'dispatched' && doc.dispatch?.status === 'pending';
};

// Bộ chuyển cho yêu cầu bổ sung hàng: không giữ hàng khi chờ, có thêm cột nhập NCC
const replenishmentSource = {
  kind: 'replenishment',
  group: 'replenishment',
  modelName: 'StockTransfer',
  supplierAllowed: () => true,
  isPending: isRequestPending,
  load: async (id, session = null) => {
    const request = await withSession(StockTransfer.findOne({ _id: id, ...REQUEST_FILTER }), session);
    if (!request) throw fail(404, 'Không tìm thấy yêu cầu bổ sung.', 'REQUEST_NOT_FOUND');
    if (!isRequestPending(request)) throw fail(409, REQUEST_PENDING_MESSAGE, 'REQUEST_CHANGED');
    return request;
  },
  listPending: () => StockTransfer.find(REQUEST_PENDING)
    .select('transferCode toLocationId dispatch status createdAt')
    .populate('toLocationId', 'code name')
    .lean(),
  missingOf: (doc, session) => missingOfRequest(doc, session),
  deliveryLocationId: (doc) => doc.toLocationId,
  period: () => ({}),
  heldOf: async () => new Map(),
  // Kho tổng lấy tối đa số đang có, phần còn lại điền vào cột nhập NCC
  suggest: ({ missing, columns, availableOf }) => {
    const suggested = new Map();
    const central = columns.find((column) => column.type === 'warehouse');
    for (const [variantId, need] of missing) {
      const fromCentral = central ? Math.min(need, availableOf(variantId, central.locationId)) : 0;
      if (fromCentral > 0) suggested.set(`${central.locationId}|${variantId}`, fromCentral);
      if (need > fromCentral) suggested.set(`${SUPPLIER}|${variantId}`, need - fromCentral);
    }
    return suggested;
  },
  reasonFilter: (doc) => ({ parentTransferId: doc._id, childKind: 'dispatch' }),
  summary: (doc) => ({
    _id: doc._id,
    orderType: 'replenishment',
    orderCode: doc.transferCode,
    location: doc.toLocationId,
    status: doc.status,
    redispatch: Boolean(doc.dispatch?.redispatch),
    redispatchReason: doc.dispatch?.redispatchReason || '',
    waitingSince: doc.dispatch?.dispatchRequestedAt || doc.createdAt,
    startDate: null,
  }),
  releaseHolds: async () => {},
  linkFields: (doc) => ({
    parentTransferId: doc._id,
    childKind: 'dispatch',
    note: `Bổ sung hàng cho yêu cầu ${doc.transferCode}.`,
  }),
  // Cộng dồn phần NCC, yêu cầu chuyển sang đã điều phối rồi xét tự đóng
  onConfirmed: async (doc, { rows, supplierRows, typeOf, user }, session) => {
    const planned = new Map();
    for (const row of doc.dispatch?.supplierPlanned || []) addTo(planned, row.variantId, row.quantity);
    for (const row of supplierRows) addTo(planned, row.variantId, row.quantity);
    const now = new Date();
    if (doc.status === 'requested') {
      doc.approvedBy = user._id;
      doc.approvedAt = now;
    }
    doc.status = 'dispatched';
    doc.dispatch.status = 'dispatched';
    doc.dispatch.dispatchedBy = user._id;
    doc.dispatch.dispatchedAt = now;
    doc.dispatch.redispatch = false;
    doc.dispatch.redispatchReason = '';
    if (!doc.dispatch.dispatchRequestedAt) doc.dispatch.dispatchRequestedAt = doc.createdAt;
    doc.dispatch.supplierPlanned = [...planned]
      .filter(([, quantity]) => quantity > 0)
      .map(([variantId, quantity]) => ({ variantId, quantity }));
    const placeType = (row) => (typeOf.get(row.fromLocationId) === 'store' ? 'store' : 'central');
    doc.dispatch.plan = [
      ...rows.map((row) => ({ ...row, sourceType: placeType(row) })),
      ...supplierRows.map((row) => ({
        variantId: row.variantId, fromLocationId: null, sourceType: SUPPLIER, quantity: row.quantity,
      })),
    ];
    await doc.save({ session });
    await closeRequestIfDone(doc, session);
  },
};

export const DISPATCH_SOURCES = {
  sale: orderSource({ kind: 'sale', Model: SalesOrder, modelName: 'SalesOrder', statusField: 'orderStatus' }),
  rental: orderSource({
    kind: 'rental', Model: RentalOrder, modelName: 'RentalOrder', statusField: 'rentalStatus',
  }),
  replenishment: replenishmentSource,
};

// Bộ chuyển của đơn theo tên model lưu trên phiếu gom (SalesOrder, RentalOrder)
export const orderSourceByModel = (modelName) => [DISPATCH_SOURCES.sale, DISPATCH_SOURCES.rental]
  .find((source) => source.modelName === modelName) || null;
