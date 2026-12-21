// Phiếu kiểm kê kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as stocktakeService from '../../services/warehouse/stocktakeService.js';

/**
 * Lấy danh sách nhân viên kho để phân công thực hiện kiểm kê
 */
export const listStocktakeStaff = asyncHandler(async (_req, res) => {
  const data = await stocktakeService.listWarehouseStaffForStocktake();
  ok(res, data);
});

/**
 * Lấy danh sách phiếu kiểm kê kho tổng theo phân quyền và bộ lọc
 */
export const listStocktakes = asyncHandler(async (req, res) => {
  const data = await stocktakeService.listStocktakes(req.user, req.query);
  ok(res, data);
});

/**
 * Xem trước danh sách mặt hàng dự kiến kiểm kê mà chưa lưu phiếu
 */
export const previewStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.previewStocktake(req.body);
  ok(res, data);
});

/**
 * Tạo mới phiếu kiểm kê nháp cho kho tổng
 */
export const createStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.createStocktake(req.body, req.user);
  ok(res, data, 201);
});

/**
 * Lấy thông tin chi tiết một phiếu kiểm kê kho tổng
 */
export const getStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.getStocktake(req.params.id, req.user);
  ok(res, data);
});

/**
 * Bắt đầu thực hiện kiểm kê và chụp trạng thái từng món hàng tại thời điểm đó
 */
export const startStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.startStocktake(req.params.id, req.user);
  ok(res, data);
});

/**
 * Lưu số lượng kiểm đếm thực tế cho các dòng trong phiếu kiểm kê
 */
export const countStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.recordStocktakeCounts(req.params.id, req.body, req.user);
  ok(res, data);
});

/**
 * Nộp kết quả kiểm kê đã hoàn tất tất cả các dòng lên quản lý duyệt
 */
export const submitStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.submitStocktake(req.params.id, req.user);
  ok(res, data);
});

/**
 * Duyệt kết quả kiểm kê và tạo phiếu điều chỉnh tồn cho các dòng bị lệch
 */
export const approveStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.approveStocktake(req.params.id, req.user);
  ok(res, data);
});

/**
 * Hủy phiếu kiểm kê kho tổng
 */
export const cancelStocktake = asyncHandler(async (req, res) => {
  const data = await stocktakeService.cancelStocktake(req.params.id, req.body, req.user);
  ok(res, data);
});
