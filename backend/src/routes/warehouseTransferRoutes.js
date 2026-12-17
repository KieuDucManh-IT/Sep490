import express from 'express';
import { authMiddleware, requireRoles } from '../middlewares/errorMiddleware.js';
import {
  createTransferRequest,
  decideTransferRequest,
  decideSourceTransfer,
  assignTransferStaff,
  getBranchTransferContext,
  getStockTransfer,
  listStockTransfers,
  listTransferStaff,
  getTransferPickCandidates,
  getTransferPickSuggestion,
  saveTransferPick,
  swapTransferItem,
  receiveTransfer,
  shipTransfer,
  cancelTransfer,
} from '../controllers/warehouse/stockTransferController.js';

const router = express.Router();
router.use(authMiddleware);
router.get('/branch-context', requireRoles('branch_manager'), getBranchTransferContext);
router.get('/staff', requireRoles('warehouse_manager'), listTransferStaff);
router.get(
  '/',
  requireRoles('branch_manager', 'warehouse_manager', 'warehouse_staff'),
  listStockTransfers,
);
router.post('/requests', requireRoles('branch_manager'), createTransferRequest);
router.get(
  '/:id',
  requireRoles('branch_manager', 'warehouse_manager', 'warehouse_staff'),
  getStockTransfer,
);
router.get(
  '/:id/pick-candidates',
  requireRoles('warehouse_staff', 'warehouse_manager', 'branch_manager'),
  getTransferPickCandidates,
);
router.get(
  '/:id/pick-suggestion',
  requireRoles('warehouse_staff', 'warehouse_manager', 'branch_manager'),
  getTransferPickSuggestion,
);
router.post(
  '/:id/pick',
  requireRoles('warehouse_staff', 'warehouse_manager', 'branch_manager'),
  saveTransferPick,
);
router.post(
  '/:id/pick-swap',
  requireRoles('warehouse_staff', 'warehouse_manager', 'branch_manager'),
  swapTransferItem,
);
router.post('/:id/decision', requireRoles('warehouse_manager'), decideTransferRequest);
router.post('/:id/source-decision', requireRoles('branch_manager'), decideSourceTransfer);
router.post(
  '/:id/ship',
  requireRoles('warehouse_staff', 'warehouse_manager', 'branch_manager'),
  shipTransfer,
);
router.post('/:id/assign-staff', requireRoles('warehouse_manager'), assignTransferStaff);
router.post('/:id/receive', requireRoles('branch_manager'), receiveTransfer);
router.post('/:id/cancel', requireRoles('warehouse_manager', 'branch_manager'), cancelTransfer);

export default router;
