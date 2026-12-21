import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  cancelStockRelocation, completeStockRelocation, createStockRelocation,
  getStockRelocation, listStockRelocations, listStockRelocationStaff, startStockRelocation,
} from '../../controllers/warehouse/stockRelocationController.js';

const router = express.Router();
router.use(authMiddleware);
router.get('/', requireRoles('warehouse_manager', 'warehouse_staff', 'admin'), listStockRelocations);
router.get('/staff', requireRoles('warehouse_manager', 'admin'), listStockRelocationStaff);
router.post('/', requireRoles('warehouse_manager', 'admin'), createStockRelocation);
router.get('/:id', requireRoles('warehouse_manager', 'warehouse_staff', 'admin'), getStockRelocation);
router.post('/:id/start', requireRoles('warehouse_staff', 'admin'), startStockRelocation);
router.post('/:id/complete', requireRoles('warehouse_staff', 'admin'), completeStockRelocation);
router.post('/:id/cancel', requireRoles('warehouse_manager', 'admin'), cancelStockRelocation);
export default router;
