// Phiếu di chuyển hàng giữa các kệ trong kho tổng.
import { asyncHandler, ok } from './shared/http.js';
import * as relocationService from '../../services/warehouse/stockRelocationService.js';
import {
  validateCompleteStockRelocation,
  validateCreateStockRelocation,
} from '../../validations/warehouse/stockRelocationValidation.js';

const errorOptions = { duplicateMessage: 'Mã phiếu di chuyển đã tồn tại.' };

/**
 * Lấy danh sách phiếu chuyển kệ hàng hóa trong kho tổng
 */
export const listStockRelocations = asyncHandler(async (req, res) => {
  const data = await relocationService.listStockRelocations(req.user, req.query);
  ok(res, data);
}, errorOptions);

/**
 * Lấy danh sách nhân viên kho để giao thực hiện chuyển kệ
 */
export const listStockRelocationStaff = asyncHandler(async (_req, res) => {
  const data = await relocationService.listRelocationStaff();
  ok(res, data);
}, errorOptions);

/**
 * Lấy chi tiết một phiếu chuyển kệ trong kho tổng
 */
export const getStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.getStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Kiểm tra dữ liệu và tạo phiếu chuyển vị trí kệ trong kho tổng
 */
export const createStockRelocation = asyncHandler(async (req, res) => {
  const validated = validateCreateStockRelocation(req.body);
  const data = await relocationService.createStockRelocation(req.body, req.user, validated);
  ok(res, data);
}, errorOptions);

/**
 * Bắt đầu thực hiện phiếu chuyển kệ hàng hóa trong kho tổng
 */
export const startStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.startStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);

/**
 * Xác nhận hoàn tất chuyển hàng sang kệ mới theo dữ liệu kiểm tra
 */
export const completeStockRelocation = asyncHandler(async (req, res) => {
  const validated = validateCompleteStockRelocation(req.body);
  const data = await relocationService.completeStockRelocation(req.params.id, req.user, validated);
  ok(res, data);
}, errorOptions);

/**
 * Hủy phiếu chuyển kệ chưa hoàn thành và nhả các món hàng đang giữ
 */
export const cancelStockRelocation = asyncHandler(async (req, res) => {
  const data = await relocationService.cancelStockRelocation(req.params.id, req.user);
  ok(res, data);
}, errorOptions);
