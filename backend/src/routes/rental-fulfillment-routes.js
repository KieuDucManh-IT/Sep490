import express from 'express';
import { authMiddleware } from '../middlewares/errorMiddleware.js';
import * as controller from '../controllers/sale&rental/rental-fulfillment-controller.js';

const router = express.Router();
router.use(authMiddleware);
router.get('/priority-audit', controller.listPriorityAudit);
router.get('/consolidation-requests', controller.listConsolidationRequests);
router.post('/:id/dispatch', controller.dispatchConsolidationRequest);
router.post('/:id/consolidation-request', controller.sendConsolidationRequest);
router.get('/:id', controller.getFulfillment);
router.post('/:id/approve', controller.approveFulfillment);
router.post('/:id/reject', controller.rejectFulfillment);
export default router;
