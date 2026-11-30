// Phiếu kiểm kê kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as stocktakeService from '../../services/warehouse/stocktakeService.js';

export const listStocktakeStaff = asyncHandler(async (_req, res) => {
  const data = await stocktakeService.listWarehouseStaffForStocktake();
  ok(res, data);
});

export const listStocktakes = asyncHandler(async (req, res) => {
  const data = await stocktakeService.listStocktakes(req.user, req.query);
  ok(res, data);
});

export const previewStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.previewStocktake(req.body);
  ok(res, data);
});

export const createStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.createStocktake(req.body, req.user);
  ok(res, data, 201);
});

export const getStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.getStocktake(req.params.id, req.user);
  ok(res, data);
});

export const startStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.startStocktake(req.params.id, req.user);
  ok(res, data);
});

export const countStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.recordStocktakeCounts(req.params.id, req.body, req.user);
  ok(res, data);
});

export const submitStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.submitStocktake(req.params.id, req.user);
  ok(res, data);
});

export const approveStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.approveStocktake(req.params.id, req.user);
  ok(res, data);
});

export const cancelStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.cancelStocktake(req.params.id, req.body, req.user);
  ok(res, data);
});
