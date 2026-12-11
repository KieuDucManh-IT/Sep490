// Phiếu điều chuyển hàng từ kho tổng về chi nhánh.
import { asyncHandler, ok } from './shared/http.js';
import * as transferService from '../../services/warehouse/stockTransferService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu điều chuyển đã tồn tại.' };

export const getBranchTransferContext = asyncHandler(async (req, res) => {
  const data = await transferService.getBranchTransferContext(req.user, req.query.branchId);
  ok(res, data);
}, errorOptions);

export const listStockTransfers = asyncHandler(async (req, res) => {
  const data = await transferService.listStockTransfers(req.user, req.query);
  ok(res, data);
}, errorOptions);

export const listTransferStaff = asyncHandler(async (_req, res) => {
  const data = await transferService.listWarehouseTransferStaff();
  ok(res, data);
}, errorOptions);

export const approveWithShortageInbound = asyncHandler(async (req, res) => {
  const data = await transferService.approveWithShortageInbound(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const assignTransferStaff = asyncHandler(async (req, res) => {
  const data = await transferService.assignTransferStaff(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const getTransferPickCandidates = asyncHandler(async (req, res) => {
  const { detailId, storageId } = req.query;
  const data = await transferService.getTransferPickCandidates(req.params.id, detailId, storageId, req.user);
  ok(res, data);
}, errorOptions);

export const getTransferPickSuggestion = asyncHandler(async (req, res) => {
  const data = await transferService.getTransferPickSuggestion(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const saveTransferPick = asyncHandler(async (req, res) => {
  const data = await transferService.saveTransferPick(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const createTransferRequest = asyncHandler(async (req, res) => {
  const data = await transferService.createTransferRequest(req.body, req.user);
  ok(res, data, 201);
}, errorOptions);

export const getStockTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.getStockTransfer(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const decideTransferRequest = asyncHandler(async (req, res) => {
  const data = await transferService.decideTransferRequest(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

// Chi nhánh lấy hàng xác nhận hoặc từ chối phiếu gom
export const decideSourceTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.decideSourceTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const shipTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.shipTransfer(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const receiveTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.receiveTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const cancelTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.cancelTransfer(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
