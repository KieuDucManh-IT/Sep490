import express from 'express';
import { authMiddleware, requireRoles } from '../../middlewares/errorMiddleware.js';
import {
  createBranchReturn,
  cancelBranchReturn,
  decideBranchReturnReceipt,
  decideBranchReturn,
  dispatchBranchReturn,
  getBranchReturn,
  listBranchReturns,
  listBranchReturnStaff,
  markItemNeedsService,
  putawayBranchReturn,
  submitBranchReturnReceipt,
} from '../../controllers/warehouse/branchReturnController.js';

const router = express.Router();
router.use(authMiddleware);
router.get(
  '/',
  requireRoles('branch_manager', 'warehouse_manager', 'warehouse_staff', 'admin'),
  listBranchReturns,
);
router.get('/staff', requireRoles('warehouse_manager', 'admin'), listBranchReturnStaff);
router.post('/', requireRoles('branch_manager'), createBranchReturn);
// Chi nhánh báo một món đang sẵn sàng là cần xử lý; đặt trước các route '/:id'.
router.post('/items/:itemId/needs-service', requireRoles('branch_manager'), markItemNeedsService);
router.get(
  '/:id',
  requireRoles('branch_manager', 'warehouse_manager', 'warehouse_staff', 'admin'),
  getBranchReturn,
);
router.post('/:id/decision', requireRoles('warehouse_manager', 'admin'), decideBranchReturn);
router.post('/:id/dispatch', requireRoles('branch_manager'), dispatchBranchReturn);
router.post(
  '/:id/cancel',
  requireRoles('branch_manager', 'warehouse_manager', 'admin'),
  cancelBranchReturn,
);
router.post(
  '/:id/receive',
  requireRoles('warehouse_staff', 'warehouse_manager', 'admin'),
  submitBranchReturnReceipt,
);
router.post(
  '/:id/receipt-decision',
  requireRoles('warehouse_manager', 'admin'),
  decideBranchReturnReceipt,
);
router.post(
  '/:id/putaway',
  requireRoles('warehouse_staff', 'warehouse_manager', 'admin'),
  putawayBranchReturn,
);
export default router;
