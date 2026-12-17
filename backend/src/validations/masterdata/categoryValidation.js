import { validateInput } from '../../generic/inputValidation.js';

const fields = ['name', 'description', 'status', 'isDeleted'];
const rules = {
  name: { label: 'Tên loại', type: 'string', required: true, maxLength: 120 },
  description: { label: 'Mô tả', type: 'string', maxLength: 1000 },
  status: { label: 'Trạng thái', type: 'string', enum: ['active', 'inactive'] },
  isDeleted: { label: 'Đã xóa', type: 'boolean' },
};

// Kiểm dữ liệu tạo hoặc sửa loại sản phẩm
export const validateCategory = (payload, current) => validateInput(payload, current, fields, rules);
