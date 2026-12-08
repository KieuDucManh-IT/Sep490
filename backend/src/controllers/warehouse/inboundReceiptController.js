// Phiếu nhập kho từ nhà cung cấp.
import { asyncHandler, ok } from './shared/http.js';
import * as receiptService from '../../services/warehouse/inboundReceiptService.js';

export const listReceipts = asyncHandler(async (req, res) => {
  const data = await receiptService.listInboundReceipts(req.query, req.user);
  ok(res, data);
});

export const getReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.getInboundReceipt(req.params.id, req.user);
  ok(res, data);
});

export const createReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.createInboundReceipt(req.body, req.user._id);
  ok(res, data, 201);
});

export const checkReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.recordReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

export const decideReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.approveReceipt(req.params.id, req.user._id, req.body);
  ok(res, data);
});

export const putawayReceiptItems = asyncHandler(async (req, res) => {
  const data = await receiptService.putawayReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

export const cancelReceipt = asyncHandler(async (req, res) => {
  const data = await receiptService.cancelInboundReceipt(req.params.id, req.body, req.user);
  ok(res, data);
});

export const listWarehouseStaff = asyncHandler(async (_req, res) => {
  const data = await receiptService.listWarehouseStaff();
  ok(res, data);
});
