import { validateInput } from '../../generic/inputValidation.js';

const fields = ['name', 'description', 'status', 'isDeleted'];
const rules = {
  name: { label: 'Tên loại', type: 'string', required: true, maxLength: 120 },
  description: { label: 'Mô tả', type: 'string', maxLength: 1000 },
  status: { label: 'Trạng thái', type: 'string', enum: ['active', 'inactive'] },
  isDeleted: { label: 'Đã xóa', type: 'boolean' },
};

// Danh mục phẳng nên loại cha và cấp không còn dùng, client cũ gửi lên thì bỏ qua
const IGNORED_FIELDS = ['parentCategoryId', 'type'];

const withoutIgnored = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !IGNORED_FIELDS.includes(key)));
};

// Kiểm dữ liệu tạo hoặc sửa loại sản phẩm
export const validateCategory = (payload, current) => validateInput(withoutIgnored(payload), current, fields, rules);
