// Phiếu điều chỉnh tồn.
import { asyncHandler, ok } from './shared/http.js';
import * as adjustmentService from '../../services/warehouse/stockAdjustmentService.js';

export const listAdjustments = asyncHandler(async (req, res) => {
  const data = await adjustmentService.listStockAdjustments(req.query);
  ok(res, data);
});

export const getAdjustment = asyncHandler(async (req, res) => {
  const data = await adjustmentService.getStockAdjustment(req.params.id);
  ok(res, data);
});

export const decideAdjustment = asyncHandler(async (req, res) => {
  const { decision, note } = req.body;
  const data = await adjustmentService.decideStockAdjustment(req.params.id, req.user, decision, note);
  ok(res, data);
});

export const applyAdjustment = asyncHandler(async (req, res) => {
  const data = await adjustmentService.applyStockAdjustment(req.params.id, req.user);
  ok(res, data);
});
