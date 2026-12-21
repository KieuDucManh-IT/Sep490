/**
 * Sales Order Controller
 * Tiếp nhận HTTP requests, kiểm tra quyền truy cập và điều phối Sales Order Service
 */

import * as salesOrderService from '../../services/sale&rental/salesOrderService.js';
import { cancelSalesOrderSchema } from '../../validations/sale&rental/salesOrderValidation.js';

/**
 * Xác thực khách hàng, kiểm tra dữ liệu đầu vào và hủy đơn mua của chính chủ
 */
export const cancelOrder = async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ success: false, message: 'Bạn cần đăng nhập để hủy đơn mua.' });
    if (String(req.user.Role || req.user.role || '').trim().toLowerCase() !== 'customer') {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', message: 'Chỉ khách hàng sở hữu đơn được hủy đơn mua.' });
    }
    const parsed = cancelSalesOrderSchema.safeParse({ orderId: req.params.id, cancelReason: req.body?.cancelReason });
    if (!parsed.success) return res.status(400).json({ success: false, code: 'INVALID_INPUT', message: parsed.error.issues.map((issue) => issue.message).join('; ') });
    const service = req?.deps?.salesOrderService || salesOrderService;
    const data = await service.cancelSalesOrder({ ...parsed.data, user: req.user });
    return res.status(200).json({ success: true, message: 'Hủy đơn mua thành công.', data });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    return next(error);
  }
};

/**
 * Chuẩn hóa tên vai trò người dùng về chữ thường và bỏ khoảng trắng hoặc dấu nối
 */
const normalizedRole = (user) => String(user?.role || user?.Role || '')
  .trim()
  .toLowerCase()
  .replace(/[\s_-]/g, '');

/**
 * Kiểm tra phiên đăng nhập và vai trò khách hàng cho các thao tác đơn mua
 */
const ensureCustomer = (req, res) => {
  if (!req.user) {
    res.status(401).json({
      success: false,
      message: 'Bạn cần đăng nhập để xem lịch sử đơn mua',
    });
    return false;
  }

  if (normalizedRole(req.user) !== 'customer') {
    res.status(403).json({
      success: false,
      message: 'Lịch sử đơn mua chỉ dành cho khách hàng',
    });
    return false;
  }

  return true;
};

/**
 * Tạo đơn mua hàng cho khách và hỗ trợ trả lại đơn cũ nếu trùng khóa idempotency
 */
export const createOrder = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    if (!ensureCustomer(req, res)) return;
    const customerId = req.user._id;
    const {
      requestKey,
      locationId,
      items,
      note,
      paymentMethod = 'cod',
      shippingAddress,
      expectedTotalAmount,
      waitConsent,
    } = req.body || {};

    const result = await service.createSalesOrder({
      customerId,
      createdBy: customerId,
      requestKey,
      locationId,
      items,
      note,
      paymentMethod,
      shippingAddress,
      expectedTotalAmount,
      waitConsent,
    });

    return res.status(result.replayed ? 200 : 201).json({
      success: true,
      message: result.replayed ? 'Đã tìm thấy đơn mua.' : 'Đơn đang chờ cửa hàng xác nhận.',
      replayed: result.replayed === true,
      data: result.order,
      items: result.items,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
        code: error.code,
        details: error.details,
      });
    }
    next(error);
  }
};

/**
 * Bọc thao tác đọc thông tin thanh toán đơn mua kèm kiểm tra khách hàng và tắt cache
 */
const checkoutRead = operation => async (req, res, next) => {
  try {
    if (!ensureCustomer(req, res)) return;
    res.set('Cache-Control', 'no-store');
    const data = await operation(req.body);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message, code: error.code, details: error.details });
    return next(error);
  }
};

export const checkoutBranches = checkoutRead(salesOrderService.getSaleCheckoutBranches);
export const previewCheckout = checkoutRead(salesOrderService.previewSaleCheckout);

/**
 * Truy xuất đơn mua theo khóa yêu cầu idempotency của khách hàng và không lưu bộ nhớ đệm
 */
export const getByRequestKey = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    if (!ensureCustomer(req, res)) return;
    res.set?.('Cache-Control', 'no-store');
    const order = await service.getSalesOrderByRequestKey({ customerId: req.user._id, requestKey: req.query?.requestKey });
    return res.status(200).json({ success: true, data: order });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    return next(error);
  }
};

/**
 * Lấy danh sách đơn mua có phân trang và lọc trạng thái cho khách hàng hiện tại
 */
export const getMyOrders = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    if (!ensureCustomer(req, res)) return;

    const customerId = req.user._id;
    const { page, limit, status, orderStatus, historyStatus } = req.query;

    const result = await service.getMySalesOrders({
      customerId,
      page,
      limit,
      orderStatus: orderStatus || status,
      ...(historyStatus !== undefined ? { historyStatus } : {}),
    });

    return res.status(200).json({
      success: true,
      data: result.orders,
      pagination: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  }
};

/**
 * Lấy thông tin chi tiết một đơn mua thuộc về khách hàng đang đăng nhập
 */
export const getOrderById = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    if (!ensureCustomer(req, res)) return;

    const { id } = req.params;
    const order = await service.getSalesOrderById(id, req.user);

    return res.status(200).json({
      success: true,
      data: order,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  }
};

/**
 * Lấy thông tin kiểm tra tồn kho và điều phối xử lý cho đơn mua hàng
 */
export const getSalesFulfillment = async (req, res, next) => {
  try { const service = req?.deps?.salesOrderService || salesOrderService; return res.status(200).json({ success: true, data: await service.getSalesFulfillment(req.params.id, req.user) }); }
  catch (error) { if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message }); return next(error); }
};

/**
 * Phê duyệt đơn mua hàng dựa trên thông tin xác nhận và người dùng thực hiện
 */
export const approveSalesOrder = async (req, res, next) => {
  try { const service = req?.deps?.salesOrderService || salesOrderService; return res.status(200).json({ success: true, data: await service.approveSalesOrder(req.params.id, { ...req.body, user: req.user }) }); }
  catch (error) { if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message }); return next(error); }
};

/**
 * Hủy bỏ đơn mua hàng đã được phê duyệt trước đó kèm lý do hủy
 */
export const cancelApprovedSalesOrder = async (req, res, next) => {
  try { const service = req?.deps?.salesOrderService || salesOrderService; return res.status(200).json({ success: true, data: await service.cancelApprovedSalesOrder(req.params.id, { reason: req.body?.reason, user: req.user }) }); }
  catch (error) { if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message }); return next(error); }
};

/**
 * Từ chối đơn mua hàng kèm lý do và dấu vân tay đánh giá tồn kho
 */
export const rejectSalesOrder = async (req, res, next) => {
  try { const service = req?.deps?.salesOrderService || salesOrderService; return res.status(200).json({ success: true, data: await service.rejectSalesOrder(req.params.id, { reason: req.body?.reason, assessmentFingerprint: req.body?.assessmentFingerprint, user: req.user }) }); }
  catch (error) { if (error.status) return res.status(error.status).json({ success: false, code: error.code, message: error.message }); return next(error); }
};

/**
 * Lấy danh sách đơn mua theo chi nhánh kèm bộ lọc trạng thái, thanh toán, từ khóa và phân trang
 */
export const getBranchOrders = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    const locationId = req.params.locationId || req.query.locationId;
    const { page, limit, orderStatus, paymentStatus, paymentMethod, search } = req.query;

    const result = await service.getBranchSalesOrders({
      locationId,
      page,
      limit,
      orderStatus,
      paymentStatus,
      paymentMethod,
      search,
    });

    return res.status(200).json({
      success: true,
      data: result.orders,
      pagination: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  }
};

/**
 * Cập nhật trạng thái xử lý của đơn mua hàng kèm ghi chú nhân viên
 */
export const updateOrderStatus = async (req, res, next) => {
  const service = req?.deps?.salesOrderService || salesOrderService;
  try {
    const { id } = req.params;
    const { orderStatus, note } = req.body;

    const updatedOrder = await service.updateSalesOrderStatus({
      orderId: id,
      orderStatus,
      note,
      user: req.user,
    });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật trạng thái đơn mua thành công',
      data: updatedOrder,
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    next(error);
  }
};
