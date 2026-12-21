// Chỉ đọc: lịch sử một mã hàng (di chuyển, giặt / sửa, thuê) và sức chứa kho tổng.
// Gắn middleware theo từng route (không router.use) vì router được mount chung tiền tố '/warehouse'.
import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  centralCapacity, itemHistory, itemPerformanceDetail,
} from '../../controllers/warehouse/inventoryInsightController.js';

const router = express.Router();
const warehouseRoles = requireRoles('warehouse_manager', 'warehouse_staff');
router.get('/items/:id/history', authMiddleware, warehouseRoles, itemHistory);
router.get('/capacity', authMiddleware, warehouseRoles, centralCapacity);
// Lịch sử thuê có số tiền nên chỉ quản lý kho (admin tự qua)
const managerOnly = requireRoles('warehouse_manager');
router.get('/insights/item-performance/:itemId', authMiddleware, managerOnly, itemPerformanceDetail);
export default router;
