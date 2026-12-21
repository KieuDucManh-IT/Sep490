// Phiếu điều chuyển hàng từ kho tổng về chi nhánh.
import { asyncHandler, ok } from './shared/http.js';
import * as transferService from '../../services/warehouse/stockTransferService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu điều chuyển đã tồn tại.' };

/**
 * Lấy ngữ cảnh thông tin chi nhánh và kho tổng để tạo yêu cầu điều chuyển hàng
 */
export const getBranchTransferContext = asyncHandler(async (req, res) => {
  const data = await transferService.getBranchTransferContext(req.user, req.query.branchId);
  ok(res, data);
}, errorOptions);

/**
 * Lấy danh sách phiếu điều chuyển và yêu cầu bổ sung hàng theo bộ lọc
 */
export const listStockTransfers = asyncHandler(async (req, res) => {
  const data = await transferService.listStockTransfers(req.user, req.query);
  ok(res, data);
}, errorOptions);

/**
 * Lấy danh sách nhân viên kho để phân công soạn hàng điều chuyển
 */
export const listTransferStaff = asyncHandler(async (_req, res) => {
  const data = await transferService.listWarehouseTransferStaff();
  ok(res, data);
}, errorOptions);

/**
 * Phân công nhân viên kho soạn hàng cho phiếu điều chuyển từ kho tổng
 */
export const assignTransferStaff = asyncHandler(async (req, res) => {
  const data = await transferService.assignTransferStaff(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Lấy danh sách kệ và các món hàng khả dụng hoặc đang giữ để soạn cho dòng điều chuyển
 */
export const getTransferPickShelves = asyncHandler(async (req, res) => {
  const data = await transferService.getTransferPickShelves(req.params.id, req.params.detailId, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Lưu các món hàng đã soạn để giữ chỗ cho phiếu điều chuyển trước khi xuất kho
 */
export const saveTransferPick = asyncHandler(async (req, res) => {
  const data = await transferService.saveTransferPick(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Tạo yêu cầu bổ sung điều chuyển hàng từ chi nhánh
 */
export const createTransferRequest = asyncHandler(async (req, res) => {
  const data = await transferService.createTransferRequest(req.body, req.user);
  ok(res, data, 201);
}, errorOptions);

/**
 * Lấy thông tin chi tiết một phiếu điều chuyển hàng hóa
 */
export const getStockTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.getStockTransfer(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xử lý từ chối yêu cầu bổ sung hàng chưa điều phối từ chi nhánh
 */
export const decideTransferRequest = asyncHandler(async (req, res) => {
  const data = await transferService.decideTransferRequest(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

// Chi nhánh lấy hàng xác nhận hoặc từ chối phiếu gom
export const decideSourceTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.decideSourceTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xác nhận xuất kho phiếu điều chuyển và thực hiện trừ tồn kho
 */
export const shipTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.shipTransfer(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xác nhận nhận hàng điều chuyển tại chi nhánh và mở phiếu chênh lệch nếu thiếu
 */
export const receiveTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.receiveTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Hủy yêu cầu điều chuyển bổ sung hàng khi chưa có phiếu xuất kho
 */
export const cancelTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.cancelTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
