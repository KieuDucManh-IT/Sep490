import express from 'express';
import { authMiddleware, requireRole } from '../middlewares/errorMiddleware.js';
import { wrapLegacyAuthResponse, sendRequestError } from '../utils/errorContract.js';
import { createRequest, checkRequest, listRequests, getRequestById } from '../controllers/sale&rental/rentalRequestController.js';

const router = express.Router();
router.use(wrapLegacyAuthResponse);
router.use(authMiddleware, requireRole('customer'));
router.post('/', createRequest);
router.post('/check', checkRequest);
router.get('/', listRequests);
router.get('/:id', getRequestById);
router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  return sendRequestError(req, res, error);
});
export default router;
