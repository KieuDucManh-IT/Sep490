import { z } from 'zod';
import { validateDispatchConfirm } from '../../validations/warehouse/consolidationDispatchValidation.js';
import * as service from '../../services/sale&rental/rental-fulfillment-service.js';

const approvalSchema = z.object({
  priorityReason: z.enum(['vip', 'high_value', 'owner_commitment', 'other']).optional(),
  priorityNote: z.string().trim().max(500).optional(),
  riskAccepted: z.boolean().optional(),
  // BM gửi lại mã của bản đánh giá đã xem để dịch vụ phát hiện thay đổi trước khi duyệt.
  assessmentFingerprint: z.string().trim().regex(/^[a-f0-9]{64}$/i),
}).strict();

const handle = operation => async (req, res, next) => {
  try { res.json({ success: true, data: await operation(req) }); }
  catch (error) {
    if (error.status && error.status < 500) return res.status(error.status).json({ success: false, message: error.message, code: error.code, details: error.details });
    next(error);
  }
};

export const getFulfillment = handle(req => service.getFulfillment(req.params.id, req.user));
export const approveFulfillment = handle(req => {
  const parsed = approvalSchema.safeParse(req.body);
  if (!parsed.success) throw Object.assign(new Error('Thông tin phê duyệt không hợp lệ.'), { status: 422, statusCode: 422, code: 'ERR_VALIDATION' });
  return service.approveFulfillment(req.params.id, parsed.data, req.user);
});
export const rejectFulfillment = handle(req => service.rejectFulfillment(req.params.id, req.body?.reason, req.user, req.body?.assessmentFingerprint));
export const listConsolidationRequests = handle(req => service.listConsolidationRequests(req.user));
export const dispatchConsolidationRequest = handle(req => service.dispatchConsolidationRequest(req.params.id, req.user,
  req.body?.consolidationRequestId, req.body?.allocations === undefined ? undefined : validateDispatchConfirm(req.body).allocations));
export const sendConsolidationRequest = handle(req => service.sendConsolidationRequest(req.params.id, req.user, req.body?.requestKey));
export const listPriorityAudit = handle(req => service.listPriorityAudit(req.user, req.query));
