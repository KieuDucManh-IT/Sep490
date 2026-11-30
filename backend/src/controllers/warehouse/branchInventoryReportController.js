// Báo cáo tồn kho của chi nhánh (quản lý chi nhánh chỉ xem chi nhánh mình).
import { asyncHandler, ok } from './shared/http.js';
import * as branchReportService from '../../services/warehouse/branchInventoryReportService.js';

export const branchInventoryReport = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchInventoryReport(req.user, req.query);
  ok(res, data);
});

export const branchInventoryReportDetails = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchInventoryItemDetails(req.user, req.query);
  ok(res, data);
});

export const branchAvailability = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchAvailability(req.user, req.query);
  ok(res, data);
});
