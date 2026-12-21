import * as rentalRequestService from '../../services/sale&rental/rentalRequestService.js';
import { sendRequestError } from '../../utils/errorContract.js';

const customer = (req) => {
  if (!req.user?._id) throw Object.assign(new Error('Vui lòng đăng nhập.'), { status: 401, code: 'ERR_UNAUTHORIZED' });
  const role = String(req.user.Role || req.user.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
  if (role !== 'customer') throw Object.assign(new Error('Chức năng chỉ dành cho khách hàng.'), { status: 403, code: 'ERR_FORBIDDEN' });
  return req.user._id;
};

export async function createRequest(req, res) {
  try {
    const customerId = customer(req);
    const service = req.deps?.rentalRequestService || rentalRequestService;
    // Chủ đơn lấy từ phiên đăng nhập. Không cho khách gửi customerId để đặt hoặc trừ ví của tài khoản khác.
    if (Object.hasOwn(req.body || {}, 'customerId')) throw Object.assign(new Error('Payload không hợp lệ.'), { status: 400, code: 'ERR_VALIDATION_FAILED' });
    const data = await service.createRentalRequest({ ...req.body, customerId });
    return res.status(201).json({ success: true, data });
  } catch (error) { return sendRequestError(req, res, error); }
}
export async function listRequests(req, res) {
  try {
    const customerId = customer(req);
    const service = req.deps?.rentalRequestService || rentalRequestService;
    const result = await service.listRentalRequests({ customerId, requestKey: req.query?.requestKey, page: req.query?.page, limit: req.query?.limit });
    return res.status(200).json({ success: true, data: result.items,
      pagination: { page: result.page, limit: result.limit, total: result.total, totalPages: Math.max(1, Math.ceil(result.total / result.limit)) } });
  } catch (error) { return sendRequestError(req, res, error); }
}
export async function checkRequest(req, res) {
  try {
    const customerId = customer(req);
    const service = req.deps?.rentalRequestService || rentalRequestService;
    if (Object.hasOwn(req.body || {}, 'customerId')) throw Object.assign(new Error('Payload không hợp lệ.'), { code: 'ERR_VALIDATION_FAILED' });
    return res.status(200).json({ success: true, data: await service.checkRentalRequest({ ...req.body, customerId }) });
  } catch (error) { return sendRequestError(req, res, error); }
}
export async function getRequestById(req, res) {
  try {
    const customerId = customer(req);
    const service = req.deps?.rentalRequestService || rentalRequestService;
    return res.status(200).json({ success: true, data: await service.getRentalRequestById({ orderId: req.params.id, customerId }) });
  } catch (error) { return sendRequestError(req, res, error); }
}
