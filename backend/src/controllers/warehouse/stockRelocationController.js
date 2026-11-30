// Phiếu di chuyển hàng giữa các kệ trong kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as relocationService from '../../services/warehouse/stockRelocationService.js';
import {
  validateCompleteStockRelocation,
  validateCreateStockRelocation,
} from '../../validations/warehouse/stockRelocationValidation.js';

const errorOptions = { duplicateMessage: 'Mã phiếu di chuyển đã tồn tại.' };

export const listStockRelocations = asyncHandler(async (req, res) => {
  const data = await relocationService.listStockRelocations(req.user, req.query);
  ok(res, data);
}, errorOptions);

export const listStockRelocationStaff = asyncHandler(async (_req, res) => {
  const data = await relocationService.listRelocationStaff();
  ok(res, data);
}, errorOptions);

export const getStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.getStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const createStockRelocation = asyncHandler(async (req, res) => {
  const validated = validateCreateStockRelocation(req.body);
  const data = await relocationService.createStockRelocation(req.body, req.user, validated);
  ok(res, data);
}, errorOptions);

export const startStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.startStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const completeStockRelocation = asyncHandler(async (req, res) => {
  const validated = validateCompleteStockRelocation(req.body);
  const data = await relocationService.completeStockRelocation(req.params.id, req.user, validated);
  ok(res, data);
}, errorOptions);

export const cancelStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.cancelStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);
