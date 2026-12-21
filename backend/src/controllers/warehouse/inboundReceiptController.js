// Phiếu nhập kho từ nhà cung cấp.
import { asyncHandler, ok } from './shared/http.js';
import * as receiptService from '../../services/warehouse/inboundReceiptService.js';

/**
 * Lấy danh sách phiếu nhập kho theo bộ lọc và phân quyền nhân viên
 */
export const listReceipts = asyncHandler(async (req, res) => {
  const data = await receiptService.listInboundReceipts(req.query, req.user);
  ok(res, data);
});

/**
 * Lấy thông tin chi tiết một phiếu nhập kho
 */
export const getReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.getInboundReceipt(req.params.id, req.user);
  ok(res, data);
});

/**
 * Tạo mới phiếu nhập kho từ nhà cung cấp
 */
export const createReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.createInboundReceipt(req.body, req.user._id);
  ok(res, data, 201);
});

/**
 * Ghi nhận số lượng hàng nhận và hàng hỏng khi kiểm phiếu nhập kho
 */
export const checkReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.recordReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

/**
 * Duyệt phiếu nhập kho hoặc yêu cầu nhân viên kiểm nhận lại
 */
export const decideReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.approveReceipt(req.params.id, req.user._id, req.body);
  ok(res, data);
});

/**
 * Xếp hàng từ phiếu nhập đã duyệt lên kệ và cộng tồn kho tổng
 */
export const putawayReceiptItems = asyncHandler(async (req, res) => {
  const data = await receiptService.putawayReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

/**
 * Hủy phiếu nhập kho khi chưa thực hiện xếp hàng lên kệ
 */
export const cancelReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.cancelInboundReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

/**
 * Lấy danh sách nhân viên kho phục vụ phân công kiểm nhập hàng
 */
export const listWarehouseStaff = asyncHandler(async (_req, res) => {
  const data = await receiptService.listWarehouseStaff();
  ok(res, data);
});
