// Lịch sử một món hàng và sức chứa kho tổng (chỉ đọc).
import { asyncHandler, ok } from './shared/http.js';
import * as insightService from '../../services/warehouse/inventoryInsightService.js';
import { getItemPerformanceDetail } from '../../services/warehouse/itemPerformanceService.js';

export const itemHistory = asyncHandler(async (req, res) => {
  const data = await insightService.getItemHistory(req.params.id, req.query);
  ok(res, data);
});

export const centralCapacity = asyncHandler(async (_req, res) => {
  const data = await insightService.getCentralCapacity();
  ok(res, data);
});

// Lịch sử thuê và hiệu quả cho thuê của một mã hàng (UC-58)
export const itemPerformanceDetail = asyncHandler(async (req, res) => {
  ok(res, await getItemPerformanceDetail(req.params.itemId, req.query, req.user));
});
