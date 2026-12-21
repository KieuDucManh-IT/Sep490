// Phiếu chênh lệch khi điều chuyển.
import { asyncHandler, ok } from './shared/http.js';
import * as discrepancyService from '../../services/warehouse/stockDiscrepancyService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu chênh lệch đã tồn tại.' };

/**
 * Lấy danh sách phiếu chênh lệch hàng hóa trong điều chuyển và trả hàng
 */
export const listDiscrepancies = asyncHandler(async (req, res) => {
  const data = await discrepancyService.listDiscrepancies(req.user, req.query);
  ok(res, data);
}, errorOptions);

/**
 * Đếm số lượng phiếu chênh lệch tồn kho để hiển thị trên thanh điều hướng
 */
export const countDiscrepancies = asyncHandler(async (req, res) => {
  const data = await discrepancyService.countDiscrepancies(req.user, req.query);
  ok(res, data);
}, errorOptions);

/**
 * Lấy thông tin chi tiết một phiếu chênh lệch hàng hóa
 */
export const getDiscrepancy = asyncHandler(async (req, res) => {
  const data = await discrepancyService.getDiscrepancy(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Ghi nhận kết luận xử lý hàng thiếu trên phiếu chênh lệch
 */
export const resolveDiscrepancy = asyncHandler(async (req, res) => {
  const data = await discrepancyService.resolveDiscrepancy(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
