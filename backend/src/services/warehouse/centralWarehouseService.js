// Kiểm tra các nghiệp vụ chỉ làm ở kho tổng
import { appError } from './shared/errors.js';
import { getCentralWarehouse } from './shared/locations.js';

// Không phải kho tổng thì báo lỗi
export const assertCentralWarehouse = async (locationId, session = null) => {
  const warehouse = await getCentralWarehouse(session);
  if (String(warehouse._id) !== String(locationId)) {
    throw appError('Nghiệp vụ này chỉ được thực hiện tại kho tổng.', 409);
  }
  return warehouse;
};
