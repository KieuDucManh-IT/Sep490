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
/**
 * Trích xuất chuỗi ID từ đối tượng có trường _id hoặc giá trị ID trực tiếp
 */
const idOf = (value) => String(value?._id ?? value ?? '');
/**
 * Chuyển đổi giá trị ngày sang chuỗi YYYY-MM-DD hoặc null nếu rỗng
 */
const dateOnly = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null);
/**
 * Tạo đối tượng lỗi kèm mã trạng thái HTTP và mã lỗi nghiệp vụ điều phối
 */
export const fail = (status, message, code) => Object.assign(new Error(message), {
  status, statusCode: status, code,
});
/**
 * Gắn phiên transaction MongoDB vào truy vấn Mongoose nếu có session truyền vào
 */
const withSession = (query, session) => (session ? query.session(session) : query);
/**
 * Kiểm tra đơn thuê có sử dụng luồng gom hàng fulfillment mới hay không
 */
export const isFulfillmentRental = doc => Boolean(doc?.fulfillment?.lockPhase || doc?.fulfillment?.approvedAt);
/**
 * Tìm đợt yêu cầu gom hàng đang ở trạng thái requested trong đơn thuê
 */
const batchOf = doc => doc.fulfillment?.consolidationRequests?.find(row => row.requestStatus === 'requested');
/**
 * Tạo đường dẫn tới màn hình điều phối gom hàng cho đơn thuê và đợt gom
 */
export const rentalDispatchLink = order => {
  const id = batchOf(order)?._id;
  return `/warehousemanager/consolidation-dispatch?open=rental:${order._id}`
    + (id ? `&consolidationRequestId=${id}` : '');
};
/**
 * Tạo map số lượng cần thu gom theo từng biến thể từ đánh giá đơn thuê
 */
export const missingForRental = assessment => new Map(assessment.lines
  .filter(line => line.collectQuantity > 0).map(line => [line.variantId, line.collectQuantity]));

// Bộ chuyển cho đơn mua hoặc đơn thuê đang chờ gom hàng
const orderSource = ({ kind, Model, modelName, statusField }) => {
  const pending = { [statusField]: 'awaiting_stock', 'consolidation.dispatchStatus': 'pending' };
  /**
   * Kiểm tra đơn bán hoặc đơn thuê có đang chờ điều phối gom hàng không
   */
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
    /**
     * Truy vấn danh sách đơn bán hoặc đơn thuê đang chờ điều phối gom hàng
     */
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
    /**
     * Tính map số lượng biến thể còn thiếu cần gom cho đơn bán hoặc đơn thuê
     */
    missingOf: async (doc, session) => isFulfillmentRental(doc)
      ? missingForRental(await assessRentalDispatch(doc, session)) : missingOfOrder(doc, session),
    /**
     * Trả về ID kho giao hàng của đơn bán hoặc đơn thuê
     */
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
    /**
     * Tạo bộ lọc tìm phiếu chuyển kho theo đơn nguồn để lấy lý do điều phối
     */
    reasonFilter: (doc) => ({ sourceOrderId: doc._id }),
    /**
     * Tạo dữ liệu tóm tắt đơn hàng chờ điều phối gồm mã đơn, đợt gom và thời gian chờ
     */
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
    /**
     * Giải phóng toàn bộ phần hàng đang giữ cho đơn bán hoặc đơn thuê
     */
    releaseHolds: (doc, session) => releaseOrderHolds(doc, session),
    /**
     * Tạo các trường liên kết đơn nguồn và ghi chú gom hàng cho phiếu chuyển kho
     */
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
/**
 * Kiểm tra yêu cầu bổ sung hàng có đang chờ điều phối hay không
 */
const isRequestPending = (doc) => {
  if (doc.status === 'requested') return !doc.dispatch?.status || doc.dispatch.status === 'pending';
  return doc.status === 'dispatched' && doc.dispatch?.status === 'pending';
};

// Bộ chuyển cho yêu cầu bổ sung hàng: không giữ hàng khi chờ, có thêm cột nhập NCC
const replenishmentSource = {
  kind: 'replenishment',
  group: 'replenishment',
  modelName: 'StockTransfer',
  /**
   * Cho phép nguồn yêu cầu bổ sung hàng được phân bổ nhập từ nhà cung cấp
   */
  supplierAllowed: () => true,
  isPending: isRequestPending,
  /**
   * Tải yêu cầu bổ sung hàng theo ID và kiểm tra còn đang chờ điều phối
   */
  load: async (id, session = null) => {
    const request = await withSession(StockTransfer.findOne({ _id: id, ...REQUEST_FILTER }), session);
    if (!request) throw fail(404, 'Không tìm thấy yêu cầu bổ sung.', 'REQUEST_NOT_FOUND');
    if (!isRequestPending(request)) throw fail(409, REQUEST_PENDING_MESSAGE, 'REQUEST_CHANGED');
    return request;
  },
  /**
   * Truy vấn danh sách yêu cầu bổ sung hàng đang chờ điều phối kèm kho nhận
   */
  listPending: () => StockTransfer.find(REQUEST_PENDING)
    .select('transferCode toLocationId dispatch status createdAt')
    .populate('toLocationId', 'code name')
    .lean(),
  /**
   * Tính map số lượng biến thể còn thiếu của yêu cầu bổ sung hàng
   */
  missingOf: (doc, session) => missingOfRequest(doc, session),
  /**
   * Trả về ID kho đích nhận hàng của yêu cầu bổ sung
   */
  deliveryLocationId: (doc) => doc.toLocationId,
  /**
   * Trả về đối tượng rỗng vì yêu cầu bổ sung không giới hạn theo kỳ thuê
   */
  period: () => ({}),
  /**
   * Trả về map rỗng do yêu cầu bổ sung không giữ tồn trước khi điều phối
   */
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
  /**
   * Tạo bộ lọc tìm các phiếu điều phối con của yêu cầu bổ sung để lấy lý do
   */
  reasonFilter: (doc) => ({ parentTransferId: doc._id, childKind: 'dispatch' }),
  /**
   * Tạo dữ liệu tóm tắt cho yêu cầu bổ sung hàng đang chờ điều phối
   */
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
  /**
   * Bỏ qua bước giải phóng hàng giữ vì yêu cầu bổ sung không giữ tồn trước
   */
  releaseHolds: async () => {},
  /**
   * Tạo các trường liên kết phiếu cha và ghi chú bổ sung cho phiếu chuyển kho con
   */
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
    /**
     * Xác định loại nguồn xuất của dòng kế hoạch điều phối là store hay central
     */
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
