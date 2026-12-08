// Phiếu chênh lệch khi điều chuyển.
import { asyncHandler, ok } from './shared/http.js';
import * as discrepancyService from '../../services/warehouse/stockDiscrepancyService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu chênh lệch đã tồn tại.' };

export const listDiscrepancies = asyncHandler(async (req, res) => {
  const data = await discrepancyService.listDiscrepancies(req.user, req.query);
  ok(res, data);
}, errorOptions);

export const countDiscrepancies = asyncHandler(async (req, res) => {
  const data = await discrepancyService.countDiscrepancies(req.user, req.query);
  ok(res, data);
}, errorOptions);

export const getDiscrepancy = asyncHandler(async (req, res) => {
  const data = await discrepancyService.getDiscrepancy(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const resolveDiscrepancy = asyncHandler(async (req, res) => {
  const data = await discrepancyService.resolveDiscrepancy(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
