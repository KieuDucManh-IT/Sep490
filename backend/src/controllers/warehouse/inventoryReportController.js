// Báo cáo tồn kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as reportService from '../../services/warehouse/inventoryReportService.js';

export const inventoryReport = asyncHandler(async (req, res) => {
  const data = await reportService.getInventoryReport(req.query);
  ok(res, data);
});

export const inventoryReportDetails = asyncHandler(async (req, res) => {
  const data = await reportService.getIndividualItemDetails(req.query);
  ok(res, data);
});
