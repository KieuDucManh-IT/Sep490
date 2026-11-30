// Lịch sử một món hàng và sức chứa kho tổng (chỉ đọc).
import { asyncHandler, ok } from './shared/http.js';
import * as insightService from '../../services/warehouse/inventoryInsightService.js';

export const itemHistory = asyncHandler(async (req, res) => {
  const data = await insightService.getItemHistory(req.params.id, req.query);
  ok(res, data);
});

export const centralCapacity = asyncHandler(async (_req, res) => {
  const data = await insightService.getCentralCapacity();
  ok(res, data);
});
