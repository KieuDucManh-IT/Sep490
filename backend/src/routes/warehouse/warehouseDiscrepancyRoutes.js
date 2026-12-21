import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  countDiscrepancies, getDiscrepancy, listDiscrepancies, resolveDiscrepancy,
} from '../../controllers/warehouse/stockDiscrepancyController.js';

const router = express.Router();
router.use(authMiddleware);
router.get('/', requireRoles('warehouse_manager', 'branch_manager', 'admin'), listDiscrepancies);
// Đặt trước '/:id' để "count" không bị hiểu là id phiếu.
router.get('/count', requireRoles('warehouse_manager', 'branch_manager', 'admin'), countDiscrepancies);
router.get('/:id', requireRoles('warehouse_manager', 'branch_manager', 'admin'), getDiscrepancy);
router.post('/:id/resolve', requireRoles('warehouse_manager', 'admin'), resolveDiscrepancy);

export default router;
