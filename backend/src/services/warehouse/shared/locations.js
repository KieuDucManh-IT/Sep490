// Tìm kho tổng, hệ thống chỉ được có một kho tổng đang hoạt động
import { InventoryLocation } from '../../../models/warehouse/location/InventoryLocation.js';
import { appError } from './errors.js';

const DEFAULT_MISSING_MESSAGE = 'Chưa cấu hình kho tổng đang hoạt động.';
const DEFAULT_MULTIPLE_MESSAGE = 'Cần xác định duy nhất một kho tổng đang hoạt động trước khi tạo phiếu.';

// Lấy kho tổng, không có hoặc có nhiều hơn một thì báo lỗi
// Mỗi nơi gọi có thể truyền câu báo lỗi riêng
export const getCentralWarehouse = async (session = null, options = {}) => {
  const { message, missingMessage, multipleMessage, select } = options;
  let query = InventoryLocation.find({ type: 'warehouse', status: 'active' }).sort({ createdAt: 1, _id: 1 });
  if (select) query = query.select(select);
  const warehouses = await query.session(session || null).lean();
  if (!warehouses.length) throw appError(message || missingMessage || DEFAULT_MISSING_MESSAGE, 409);
  if (warehouses.length > 1) throw appError(message || multipleMessage || DEFAULT_MULTIPLE_MESSAGE, 409);
  return warehouses[0];
};
