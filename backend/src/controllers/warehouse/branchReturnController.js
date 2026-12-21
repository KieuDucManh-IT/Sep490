// Phiếu trả hàng từ chi nhánh về kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as branchReturnService from '../../services/warehouse/branchReturnService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu trả hàng đã tồn tại.' };

/**
 * Lấy danh sách phiếu trả hàng từ chi nhánh về kho tổng
 */
export const listBranchReturns = asyncHandler(async (req, res) => {
  const data = await branchReturnService.listBranchReturns(req.user, req.query);
  ok(res, data);
}, errorOptions);

/**
 * Lấy thông tin chi tiết một phiếu trả hàng từ chi nhánh về kho tổng
 */
export const getBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.getBranchReturn(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Lấy danh sách nhân viên kho để phân công tiếp nhận phiếu trả hàng chi nhánh
 */
export const listBranchReturnStaff = asyncHandler(async (_req, res) => {
  const data = await branchReturnService.listBranchReturnStaff();
  ok(res, data);
}, errorOptions);

/**
 * Tạo phiếu trả hàng từ chi nhánh về kho tổng và giữ các món được chọn
 */
export const createBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.createBranchReturn(req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Đánh dấu một món hàng tại chi nhánh cần bảo trì xử lý và ghi lịch sử
 */
export const markItemNeedsService = asyncHandler(async (req, res) => {
  const data = await branchReturnService.markItemNeedsService(req.params.itemId, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Duyệt hoặc từ chối toàn bộ phiếu trả hàng từ chi nhánh
 */
export const decideBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.decideBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xác nhận chi nhánh đã xuất gửi hàng trả về kho tổng
 */
export const dispatchBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.dispatchBranchReturn(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Hủy phiếu trả hàng chi nhánh chưa xuất gửi và nhả lại các món đang giữ
 */
export const cancelBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.cancelBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Ghi nhận số lượng hàng thực nhận khi kiểm phiếu trả từ chi nhánh
 */
export const submitBranchReturnReceipt = asyncHandler(async (req, res) => {
  const data = await branchReturnService.submitBranchReturnReceipt(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Duyệt kết quả kiểm nhận hàng trả chi nhánh hoặc yêu cầu kiểm lại
 */
export const decideBranchReturnReceipt = asyncHandler(async (req, res) => {
  const data = await branchReturnService.decideBranchReturnReceipt(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xếp hàng trả từ chi nhánh lên kệ kho tổng và mở phiếu chênh lệch nếu thiếu
 */
export const putawayBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.putawayBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
