// API gom hàng cho đơn: xem trước, xem phiếu gom của đơn, xử lý đơn thiếu hàng, điều phối của quản lý kho
import mongoose from 'mongoose';
import { settleConsolidationShortage, getOrderConsolidation } from '../../services/sale&rental/consolidationShortageService.js';
import { previewSaleStock } from '../../services/sale&rental/sale-stock.js';
import {
  confirmDispatch, dropShortage, getDispatchMatrix, getDispatchQueue, markNoSource,
} from '../../services/warehouse/consolidationDispatchService.js';
import { previewConsolidation } from '../../services/warehouse/orderConsolidationService.js';

/**
 * Tạo đối tượng lỗi kèm mã trạng thái HTTP để dừng xử lý và trả phản hồi lỗi
 */
const fail = (status, message) => Object.assign(new Error(message), { status, statusCode: status });

// Trả lỗi nghiệp vụ dạng JSON, lỗi khác để middleware xử lý
const handle = (work) => async (req, res, next) => {
  try {
    res.json({ success: true, data: await work(req) });
  } catch (error) {
    const status = error.statusCode || error.status;
    if (!status) return next(error);
    return res.status(status)
      .json({ success: false, message: error.message, code: error.code, details: error.details });
  }
};

// Kiểm dữ liệu xem trước gom hàng
const readPreviewInput = (body = {}) => {
  if (!['sale', 'rental'].includes(body.orderType)) throw fail(400, 'Loại đơn không hợp lệ.');
  if (!mongoose.isValidObjectId(body.locationId)) throw fail(400, 'Chi nhánh không hợp lệ.');
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 50) throw fail(400, 'Danh sách sản phẩm không hợp lệ.');
  for (const item of items) {
    if (!mongoose.isValidObjectId(item?.variantId) || !Number.isInteger(Number(item.quantity))
      || Number(item.quantity) < 1) {
      throw fail(400, 'Biến thể hoặc số lượng không hợp lệ.');
    }
  }
  if (body.orderType === 'rental' && (!body.startDate || !body.dueDate)) {
    throw fail(400, 'Vui lòng chọn ngày nhận và ngày trả.');
  }
  return {
    locationId: body.locationId,
    items: items.map((item) => ({ variantId: item.variantId, quantity: Number(item.quantity) })),
    startDate: body.orderType === 'rental' ? body.startDate : null,
    dueDate: body.orderType === 'rental' ? body.dueDate : null,
  };
};

// POST /orders/consolidation-preview, chỉ đọc
export const previewConsolidationHandler = handle((req) => {
  const input = readPreviewInput(req.body);
  return req.body.orderType === 'sale' ? previewSaleStock(input) : previewConsolidation(input);
});

// GET /orders/consolidation/:orderType/:id
export const getOrderConsolidationHandler = handle(req => getOrderConsolidation({
  orderType: req.params.orderType, orderId: req.params.id, user: req.user,
}));

// POST /orders/consolidation/:orderType/:id/settle với body { decision: 'partial' | 'cancel' }
export const settleConsolidationHandler = handle((req) => settleConsolidationShortage({
  orderType: req.params.orderType,
  orderId: req.params.id,
  decision: req.body?.decision,
  reason: req.body?.reason,
  customerConfirmed: req.body?.customerConfirmed === true,
  agreementNote: req.body?.agreementNote,
  agreedQuantities: req.body?.agreedQuantities,
  expectedTotalAmount: req.body?.expectedTotalAmount,
  user: req.user,
}));

// GET /orders/consolidation-dispatch, đơn chờ quản lý kho điều phối
export const getDispatchQueueHandler = handle((req) => getDispatchQueue(req.user, req.query));

// GET /orders/consolidation-dispatch/:orderType/:id, ma trận nơi lấy của một đơn
export const getDispatchMatrixHandler = handle((req) => getDispatchMatrix({
  orderType: req.params.orderType, orderId: req.params.id, user: req.user,
}));

// POST /orders/consolidation-dispatch/:orderType/:id/confirm với body { allocations }
export const confirmDispatchHandler = handle((req) => confirmDispatch({
  orderType: req.params.orderType, orderId: req.params.id, payload: req.body, user: req.user,
}));

// POST /orders/consolidation-dispatch/:orderType/:id/no-source
export const markNoSourceHandler = handle((req) => markNoSource({
  orderType: req.params.orderType, orderId: req.params.id, user: req.user,
}));

// POST /orders/consolidation-dispatch/replenishment/:id/drop với body { reason }, bỏ phần thiếu của yêu cầu
export const dropShortageHandler = handle((req) => dropShortage({
  requestId: req.params.id, payload: req.body, user: req.user,
}));
