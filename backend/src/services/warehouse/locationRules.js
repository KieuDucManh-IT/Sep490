// Quy tắc cho màn thiết lập kho tổng
import { appError } from './shared/errors.js';

// Các thông tin quản lý kho được sửa, kho không còn sức chứa (sức chứa chỉ ở khu / dãy / kệ)
export const CENTRAL_WAREHOUSE_EDITABLE_FIELDS = ['name', 'address', 'note'];
const REMOVED_FIELDS = ['maxCapacity'];

// Bỏ các thông tin không được phép sửa, riêng trường đã bỏ thì báo lỗi để client biết
export const pickCentralWarehouseChanges = (payload) => {
  const entries = Object.entries(payload && typeof payload === 'object' ? payload : {});
  const removed = entries.filter(([key]) => REMOVED_FIELDS.includes(key)).map(([key]) => key);
  if (removed.length) throw appError(`Trường không được hỗ trợ: ${removed.join(', ')}.`);
  return Object.fromEntries(entries.filter(([key]) => CENTRAL_WAREHOUSE_EDITABLE_FIELDS.includes(key)));
};
