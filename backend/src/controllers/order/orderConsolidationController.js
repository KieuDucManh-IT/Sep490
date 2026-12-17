// API gom hàng cho đơn: xem trước, xem phiếu gom của đơn, xử lý đơn thiếu hàng, điều phối của quản lý kho
import mongoose from 'mongoose';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import { settleConsolidationShortage } from '../../services/sale&rental/consolidationShortageService.js';
import { previewSaleStock } from '../../services/sale&rental/sale-stock.js';
import {
  confirmDispatch, dropShortage, getDispatchMatrix, getDispatchQueue, markNoSource,
} from '../../services/warehouse/consolidationDispatchService.js';
import {
  findOrderTransfers, previewConsolidation, shortageOfOrder, supplierWaitingOfOrder,
} from '../../services/warehouse/orderConsolidationService.js';
import { isWarehouseManagerOrAdmin } from '../../services/warehouse/shared/roles.js';

const ORDER_MODELS = { sale: SalesOrder, rental: RentalOrder };
const fail = (status, message) => Object.assign(new Error(message), { status, statusCode: status });
const idOf = (value) => String(value?._id ?? value ?? '');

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

// Khách chủ đơn, quản lý chi nhánh giao hoặc quản lý kho được xem phiếu gom của đơn
const assertCanViewOrder = async (order, user) => {
  if (idOf(order.customerId) === idOf(user._id) || isWarehouseManagerOrAdmin(user)) return;
  const location = await InventoryLocation.findById(order.locationId).select('shopId').lean();
  const shop = location?.shopId ? await Shop.findById(location.shopId).select('managerId').lean() : null;
  if (idOf(shop?.managerId) !== idOf(user._id)) throw fail(403, 'Bạn không có quyền xem đơn này.');
};

// GET /orders/consolidation/:orderType/:id
export const getOrderConsolidationHandler = handle(async (req) => {
  const Model = ORDER_MODELS[req.params.orderType];
  if (!Model) throw fail(400, 'Loại đơn không hợp lệ.');
  if (!mongoose.isValidObjectId(req.params.id)) throw fail(400, 'Mã đơn không hợp lệ.');
  const order = await Model.findById(req.params.id).select('customerId locationId consolidation').lean();
  if (!order) throw fail(404, 'Không tìm thấy đơn.');
  await assertCanViewOrder(order, req.user);
  const transfers = await findOrderTransfers(order._id);
  const { short } = await shortageOfOrder(order, null);
  const detailModel = req.params.orderType === 'sale' ? SalesOrderDetail : RentalOrderDetail;
  const parentField = req.params.orderType === 'sale' ? 'salesOrderId' : 'rentalOrderId';
  const details = await detailModel.find({ [parentField]: order._id }).select('variantId quantity').lean();
  return {
    consolidation: order.consolidation || { required: false },
    transfers,
    items: details.map(row => ({ variantId: row.variantId, quantity: row.quantity })),
    shortage: [...short].map(([variantId, missing]) => ({ variantId, missing })),
    // Phần kho tổng đã đặt NCC cho đơn, chưa về kho tổng
    supplierWaiting: await supplierWaitingOfOrder(order._id),
  };
});

// POST /orders/consolidation/:orderType/:id/settle với body { decision: 'partial' | 'cancel' }
export const settleConsolidationHandler = handle((req) => settleConsolidationShortage({
  orderType: req.params.orderType,
  orderId: req.params.id,
  decision: req.body?.decision,
  customerConfirmed: req.body?.customerConfirmed === true,
  agreementNote: req.body?.agreementNote,
  agreedQuantities: req.body?.agreedQuantities,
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
