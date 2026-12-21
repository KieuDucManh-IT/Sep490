import {
  getRentalOrders,
  getRentalOrderById,
  getSalesOrders,
  getSalesOrderById,
  getOrderMetrics,
  getCustomerRentalOrders,
  getCustomerSalesOrders,
  createCustomerRentalOrder,
} from '../../services/order/orderMonitoringService.js';

/**
 * Trả phản hồi JSON lỗi theo mã trạng thái nghiệp vụ hoặc chuyển tiếp cho middleware xử lý lỗi
 */
const handleError = (error, res, next) => {
  const status = error.statusCode || error.status;
  if (status) {
    return res.status(status).json({
      success: false,
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.details ? { details: error.details } : {}),
    });
  }
  return next(error);
};

/**
 * Lấy danh sách đơn thuê theo dõi kèm phân trang, phạm vi quyền và hàng đợi xử lý
 */
export const getRentalOrdersHandler = async (req, res, next) => {
  try {
    const result = await getRentalOrders(req.user, req.query);
    return res.json({
      success: true,
      data: result.orders,
      pagination: result.pagination,
      scope: result.scope,
      ...(result.worklist && { worklist: result.worklist }),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy thông tin chi tiết một đơn thuê phục vụ giám sát đơn hàng
 */
export const getRentalOrderByIdHandler = async (req, res, next) => {
  try {
    const result = await getRentalOrderById(req.user, req.params.id);
    return res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy danh sách đơn mua theo dõi kèm phân trang, phạm vi quyền và hàng đợi xử lý
 */
export const getSalesOrdersHandler = async (req, res, next) => {
  try {
    const result = await getSalesOrders(req.user, req.query);
    return res.json({
      success: true,
      data: result.orders,
      pagination: result.pagination,
      scope: result.scope,
      ...(result.worklist && { worklist: result.worklist }),
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy thông tin chi tiết một đơn mua phục vụ giám sát đơn hàng
 */
export const getSalesOrderByIdHandler = async (req, res, next) => {
  try {
    const result = await getSalesOrderById(req.user, req.params.id);
    return res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy các chỉ số thống kê tổng hợp đơn mua và đơn thuê theo bộ lọc truy vấn
 */
export const getOrderMetricsHandler = async (req, res, next) => {
  try {
    const result = await getOrderMetrics(req.user, req.query);
    return res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy danh sách đơn thuê thuộc về khách hàng đang đăng nhập
 */
export const getCustomerRentalOrdersHandler = async (req, res, next) => {
  try {
    const orders = await getCustomerRentalOrders(req.user, req.query);
    return res.json({
      success: true,
      data: orders,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Lấy danh sách đơn mua thuộc về khách hàng đang đăng nhập
 */
export const getCustomerSalesOrdersHandler = async (req, res, next) => {
  try {
    const orders = await getCustomerSalesOrders(req.user, req.query);
    return res.json({
      success: true,
      data: orders,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

/**
 * Tạo đơn thuê hoặc tiếp nhận đơn mua cho khách hàng và hỗ trợ phát lại idempotency
 */
export const createCustomerRentalOrderHandler = async (req, res, next) => {
  try {
    const order = await createCustomerRentalOrder(req.user, req.body);
    return res.status(order.replayed ? 200 : 201).json({
      success: true,
      message: order.salesOrder && !order.rentalOrder ? 'Đã tiếp nhận đơn mua.' : 'Đặt đơn thuê thành công!',
      data: order,
    });
  } catch (error) {
    handleError(error, res, next);
  }
};

