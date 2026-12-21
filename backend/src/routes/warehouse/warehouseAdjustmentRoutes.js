import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  applyAdjustment,
  decideAdjustment,
  getAdjustment,
  listAdjustments,
} from '../../controllers/warehouse/stockAdjustmentController.js';
const router = express.Router();
router.use(authMiddleware);
router.get('/', requireRoles('warehouse_manager'), listAdjustments);
router.get('/:id', requireRoles('warehouse_manager'), getAdjustment);
router.post('/:id/decision', requireRoles('warehouse_manager'), decideAdjustment);
router.post('/:id/apply', requireRoles('warehouse_manager'), applyAdjustment);
export default router;
