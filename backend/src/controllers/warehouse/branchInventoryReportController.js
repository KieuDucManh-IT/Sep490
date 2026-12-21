// Báo cáo tồn kho của chi nhánh (quản lý chi nhánh chỉ xem chi nhánh mình).
import { asyncHandler, ok } from './shared/http.js';
import * as branchReportService from '../../services/warehouse/branchInventoryReportService.js';

/**
 * Trả về báo cáo tồn kho theo biến thể tại chi nhánh được phân quyền
 */
export const branchInventoryReport = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchInventoryReport(req.user, req.query);
  ok(res, data);
});

/**
 * Lấy danh sách chi tiết từng món hàng tồn kho của một biến thể tại chi nhánh
 */
export const branchInventoryReportDetails = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchInventoryItemDetails(req.user, req.query);
  ok(res, data);
});

/**
 * Tra cứu nhanh số lượng tồn khả dụng của nhiều biến thể cùng lúc tại chi nhánh
 */
export const branchAvailability = asyncHandler(async (req, res) => {
  const data = await branchReportService.getBranchAvailability(req.user, req.query);
  ok(res, data);
});
