import express from 'express';
import { authMiddleware, requireExactRole, requireRoles } from '../middlewares/errorMiddleware.js';
import {
  getRentalOrdersHandler,
  getRentalOrderByIdHandler,
  getSalesOrdersHandler,
  getSalesOrderByIdHandler,
  getOrderMetricsHandler,
  getCustomerRentalOrdersHandler,
  getCustomerSalesOrdersHandler,
  createCustomerRentalOrderHandler,
} from '../controllers/order/orderMonitoringController.js';
import {
  confirmDispatchHandler,
  dropShortageHandler,
  getDispatchMatrixHandler,
  getDispatchQueueHandler,
  getOrderConsolidationHandler,
  markNoSourceHandler,
  previewConsolidationHandler,
  settleConsolidationHandler,
} from '../controllers/order/orderConsolidationController.js';

const router = express.Router();

router.use(authMiddleware);

// Endpoints dành cho Khách hàng
router.get('/my-rentals', getCustomerRentalOrdersHandler);
router.get('/my-sales', getCustomerSalesOrdersHandler);
router.post('/checkout', createCustomerRentalOrderHandler);

// Gom hàng từ nơi khác khi chi nhánh giao không đủ tồn
router.post('/consolidation-preview', previewConsolidationHandler);
router.get('/consolidation/:orderType/:id', getOrderConsolidationHandler);
router.post('/consolidation/:orderType/:id/settle', settleConsolidationHandler);

// Quản lý kho điều phối nơi lấy hàng cho đơn cần gom
const dispatcher = requireRoles('warehouse_manager');
router.get('/consolidation-dispatch', dispatcher, getDispatchQueueHandler);
router.get('/consolidation-dispatch/:orderType/:id', dispatcher, getDispatchMatrixHandler);
router.post('/consolidation-dispatch/:orderType/:id/confirm', dispatcher, confirmDispatchHandler);
router.post('/consolidation-dispatch/:orderType/:id/no-source', dispatcher, markNoSourceHandler);
router.post('/consolidation-dispatch/replenishment/:id/drop', dispatcher, dropShortageHandler);

// Tất cả endpoints dưới đây yêu cầu role giám sát (không cho Admin bypass)
router.use(requireExactRole('branch_manager', 'shop_owner', 'owner'));

// Giám sát Đơn Thuê
router.get('/rentals', getRentalOrdersHandler);
router.get('/rentals/:id', getRentalOrderByIdHandler);

// Giám sát Đơn Bán
router.get('/sales', getSalesOrdersHandler);
router.get('/sales/:id', getSalesOrderByIdHandler);

// Thống kê Metrics & KPIs
router.get('/metrics', getOrderMetricsHandler);

export default router;

