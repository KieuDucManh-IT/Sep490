// Phiếu điều chỉnh tồn.
import { asyncHandler, ok } from './shared/http.js';
import * as adjustmentService from '../../services/warehouse/stockAdjustmentService.js';

/**
 * Lấy danh sách phiếu điều chỉnh tồn kho
 */
export const listAdjustments = asyncHandler(async (req, res) => {
  const data = await adjustmentService.listStockAdjustments(req.query);
  ok(res, data);
});

/**
 * Lấy thông tin chi tiết một phiếu điều chỉnh tồn kho
 */
export const getAdjustment = asyncHandler(async (req, res) => {
  const data = await adjustmentService.getStockAdjustment(req.params.id);
  ok(res, data);
});

/**
 * Duyệt hoặc từ chối phiếu điều chỉnh tồn kho kèm ghi chú
 */
export const decideAdjustment = asyncHandler(async (req, res) => {
  const { decision, note } = req.body;
  const data = await adjustmentService.decideStockAdjustment(req.params.id, req.user, decision, note);
  ok(res, data);
});

/**
 * Áp dụng phiếu điều chỉnh tồn kho đã duyệt để cập nhật số liệu tồn thực tế
 */
export const applyAdjustment = asyncHandler(async (req, res) => {
  const data = await adjustmentService.applyStockAdjustment(req.params.id, req.user);
  ok(res, data);
});
