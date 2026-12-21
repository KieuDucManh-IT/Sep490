import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  approveStocktake,
  cancelStocktake,
  countStocktake,
  createStocktake,
  getStocktake,
  listStocktakeStaff,
  listStocktakes,
  previewStocktake,
  startStocktake,
  submitStocktake,
} from '../../controllers/warehouse/stocktakeController.js';
const router = express.Router();
router.use(authMiddleware);
router.get('/staff', requireRoles('warehouse_manager'), listStocktakeStaff);
router.get('/', requireRoles('warehouse_manager', 'warehouse_staff'), listStocktakes);
router.post('/', requireRoles('warehouse_manager'), createStocktake);
// Chỉ đọc; đặt trước '/:id' để không bị hiểu là mã phiếu.
router.post('/preview', requireRoles('warehouse_manager'), previewStocktake);
router.get('/:id', requireRoles('warehouse_manager', 'warehouse_staff'), getStocktake);
router.post('/:id/start', requireRoles('warehouse_manager'), startStocktake);
router.post('/:id/counts', requireRoles('warehouse_manager', 'warehouse_staff'), countStocktake);
router.post('/:id/submit', requireRoles('warehouse_manager', 'warehouse_staff'), submitStocktake);
router.post('/:id/approve', requireRoles('warehouse_manager'), approveStocktake);
router.post('/:id/cancel', requireRoles('warehouse_manager'), cancelStocktake);
export default router;
