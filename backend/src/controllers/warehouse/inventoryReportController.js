// Báo cáo tồn kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as reportService from '../../services/warehouse/inventoryReportService.js';

/**
 * Trả về báo cáo tồn kho tổng hợp theo kho, kệ và mặt hàng
 */
export const inventoryReport = asyncHandler(async (req, res) => {
  const data = await reportService.getInventoryReport(req.query);
  ok(res, data);
});

/**
 * Lấy danh sách chi tiết từng món hàng của một sản phẩm hoặc biến thể trong báo cáo tồn
 */
export const inventoryReportDetails = asyncHandler(async (req, res) => {
  const data = await reportService.getIndividualItemDetails(req.query);
  ok(res, data);
});
