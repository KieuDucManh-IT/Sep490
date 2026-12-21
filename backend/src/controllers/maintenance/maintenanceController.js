import {
  cancelMaintenance, completeMaintenance, createDisposal, createMaintenanceRecord, decideDisposal,
  getMaintenanceRecord, listDisposals, listMaintenanceCandidates, listMaintenanceRecords, listMaintenanceStaff, startMaintenance,
} from '../../services/maintenance/maintenanceService.js';
import {
  validateCancelMaintenance, validateCompleteMaintenance, validateCreateDisposal, validateCreateMaintenance, validateDecideDisposal,
} from '../../validations/maintenance/maintenanceValidation.js';

/**
 * Bọc hàm xử lý bất đồng bộ để trả kết quả JSON và bắt lỗi mã trạng thái hoặc trùng khóa
 */
const handle = (work) => async (req, res, next) => {
  try { res.json({ success: true, data: await work(req) }); }
  catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'Món hàng đã có phiếu đang mở.' });
    return next(error);
  }
};

/**
 * Lấy danh sách hiện vật đủ điều kiện đưa vào quy trình bảo trì
 */
export const listMaintenanceCandidateRows = handle((req) => listMaintenanceCandidates(req.user));
/**
 * Lấy danh sách nhân viên có thể được phân công xử lý phiếu bảo trì
 */
export const listMaintenanceStaffRows = handle((req) => listMaintenanceStaff(req.user));
/**
 * Lấy danh sách phiếu bảo trì có lọc tùy chọn theo trạng thái
 */
export const listMaintenanceRows = handle((req) => listMaintenanceRecords(req.user, { status: String(req.query.status || '') }));
/**
 * Lấy thông tin chi tiết của một phiếu bảo trì theo mã định danh
 */
export const getMaintenanceRow = handle((req) => getMaintenanceRecord(req.params.id, req.user));
/**
 * Kiểm tra dữ liệu đầu vào và tạo mới phiếu bảo trì trang phục
 */
export const createMaintenanceRow = handle((req) => createMaintenanceRecord(req.user, validateCreateMaintenance(req.body)));
/**
 * Chuyển trạng thái phiếu bảo trì sang đang thực hiện theo mã phiếu
 */
export const startMaintenanceRow = handle((req) => startMaintenance(req.params.id, req.user));
/**
 * Xác thực dữ liệu nghiệm thu và hoàn tất phiếu bảo trì trang phục
 */
export const completeMaintenanceRow = handle((req) => completeMaintenance(req.params.id, req.user, validateCompleteMaintenance(req.body)));
/**
 * Xác thực lý do và hủy bỏ phiếu bảo trì đang mở
 */
export const cancelMaintenanceRow = handle((req) => cancelMaintenance(req.params.id, req.user, validateCancelMaintenance(req.body)));
/**
 * Lấy danh sách phiếu đề xuất thanh lý trang phục theo bộ lọc trạng thái
 */
export const listDisposalRows = handle((req) => listDisposals(req.user, { status: String(req.query.status || '') }));
/**
 * Kiểm tra dữ liệu đầu vào và tạo phiếu đề xuất thanh lý hiện vật
 */
export const createDisposalRow = handle((req) => createDisposal(req.user, validateCreateDisposal(req.body)));
/**
 * Xác thực dữ liệu và phê duyệt hoặc từ chối phiếu thanh lý
 */
export const decideDisposalRow = handle((req) => decideDisposal(req.params.id, req.user, validateDecideDisposal(req.body)));
