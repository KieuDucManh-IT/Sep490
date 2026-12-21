import { z } from 'zod';
import { validateDispatchConfirm } from '../../validations/warehouse/consolidationDispatchValidation.js';
import * as service from '../../services/sale&rental/rental-fulfillment-service.js';

const approvalSchema = z.object({
  priorityReason: z.enum(['vip', 'high_value', 'owner_commitment', 'other']).optional(),
  priorityNote: z.string().trim().max(500).optional(),
  riskAccepted: z.boolean().optional(),
  assessmentFingerprint: z.string().trim().regex(/^[a-f0-9]{64}$/i),
}).strict();

/**
 * Bọc handler điều phối đơn thuê để trả JSON thành công hoặc bắt lỗi nghiệp vụ dưới 500
 */
const handle = operation => async (req, res, next) => {
  try { res.json({ success: true, data: await operation(req) }); }
  catch (error) {
    if (error.status && error.status < 500) return res.status(error.status).json({ success: false, message: error.message, code: error.code, details: error.details });
    next(error);
  }
};

/**
 * Lấy thông tin đánh giá tồn kho và trạng thái điều phối thực hiện của đơn thuê
 */
export const getFulfillment = handle(req => service.getFulfillment(req.params.id, req.user));
/**
 * Xác thực dữ liệu ưu tiên, dấu vân tay đánh giá và phê duyệt điều phối đơn thuê
 */
export const approveFulfillment = handle(req => {
  const parsed = approvalSchema.safeParse(req.body);
  if (!parsed.success) throw Object.assign(new Error('Thông tin phê duyệt không hợp lệ.'), { status: 422, statusCode: 422, code: 'ERR_VALIDATION' });
  return service.approveFulfillment(req.params.id, parsed.data, req.user);
});
/**
 * Từ chối thực hiện đơn thuê kèm lý do và dấu vân tay đánh giá tồn kho
 */
export const rejectFulfillment = handle(req => service.rejectFulfillment(req.params.id, req.body?.reason, req.user, req.body?.assessmentFingerprint));
/**
 * Lấy danh sách yêu cầu gom hàng đơn thuê theo quyền quản lý kho hoặc chi nhánh
 */
export const listConsolidationRequests = handle(req => service.listConsolidationRequests(req.user));
/**
 * Xác thực phân bổ nguồn hàng nếu có và duyệt điều phối đợt gom hàng đơn thuê
 */
export const dispatchConsolidationRequest = handle(req => service.dispatchConsolidationRequest(req.params.id, req.user,
  req.body?.consolidationRequestId, req.body?.allocations === undefined ? undefined : validateDispatchConfirm(req.body).allocations));
/**
 * Gửi yêu cầu gom hàng từ chi nhánh lên kho cho đơn thuê đã duyệt
 */
export const sendConsolidationRequest = handle(req => service.sendConsolidationRequest(req.params.id, req.user, req.body?.requestKey));
/**
 * Lấy nhật ký kiểm toán các quyết định ưu tiên điều phối đơn thuê
 */
export const listPriorityAudit = handle(req => service.listPriorityAudit(req.user, req.query));
