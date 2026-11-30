// Phiếu trả hàng từ chi nhánh về kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as branchReturnService from '../../services/warehouse/branchReturnService.js';

const errorOptions = { duplicateMessage: 'Mã phiếu trả hàng đã tồn tại.' };

export const listBranchReturns = asyncHandler(async (req, res) => {
  const data = await branchReturnService.listBranchReturns(req.user, req.query);
  ok(res, data);
}, errorOptions);

export const getBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.getBranchReturn(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const listBranchReturnStaff = asyncHandler(async (_req, res) => {
  const data = await branchReturnService.listBranchReturnStaff();
  ok(res, data);
}, errorOptions);

export const createBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.createBranchReturn(req.body, req.user);
  ok(res, data);
}, errorOptions);

export const markItemNeedsService = asyncHandler(async (req, res) => {
  const data = await branchReturnService.markItemNeedsService(req.params.itemId, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const decideBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.decideBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const dispatchBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.dispatchBranchReturn(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

export const cancelBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.cancelBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const submitBranchReturnReceipt = asyncHandler(async (req, res) => {
  const data = await branchReturnService.submitBranchReturnReceipt(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const decideBranchReturnReceipt = asyncHandler(async (req, res) => {
  const data = await branchReturnService.decideBranchReturnReceipt(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);

export const putawayBranchReturn = asyncHandler(async (req, res) => {
  const data = await branchReturnService.putawayBranchReturn(req.params.id, req.body, req.user);
  ok(res, data);
}, errorOptions);
