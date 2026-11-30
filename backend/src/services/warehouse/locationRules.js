// Quy tắc cho màn thiết lập kho tổng
import { appError } from './shared/errors.js';

// Các thông tin quản lý kho được sửa
export const CENTRAL_WAREHOUSE_EDITABLE_FIELDS = ['name', 'address', 'maxCapacity', 'note'];

// Bỏ các thông tin không được phép sửa
export const pickCentralWarehouseChanges = (payload) => Object.fromEntries(
  Object.entries(payload && typeof payload === 'object' ? payload : {})
    .filter(([key]) => CENTRAL_WAREHOUSE_EDITABLE_FIELDS.includes(key)),
);

// Sức chứa mới không được nhỏ hơn số đang chứa hoặc tổng sức chứa các khu
export const assertWarehouseCapacity = ({ maxCapacity, currentQuantity = 0, childrenCapacity = 0 }) => {
  if (!Number.isInteger(maxCapacity) || maxCapacity <= 0) {
    throw appError('Sức chứa tối đa phải là số nguyên dương.', 400);
  }
  if (maxCapacity < currentQuantity) {
    throw appError(
      `Sức chứa tối đa không được nhỏ hơn số lượng đang chứa trong kho tổng (${currentQuantity} cái).`,
      409,
    );
  }
  if (maxCapacity < childrenCapacity) {
    throw appError(`Sức chứa tối đa phải từ ${childrenCapacity} cái trở lên để chứa các khu hiện có.`, 409);
  }
};
