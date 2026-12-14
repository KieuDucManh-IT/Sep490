import { Category } from '../../models/masterdata/Category.js';
import { validateCategory } from '../../validations/masterdata/categoryValidation.js';
import { createCrudService } from '../../generic/crudService.js';
import { appError as fail } from '../warehouse/shared/errors.js';

// Danh mục phẳng: tạo và sửa chỉ kiểm dữ liệu rồi lưu, loại mới để model tự gán
// parentCategoryId null và type lv1. Hai field này chỉ giữ cho dữ liệu cũ, không đọc nữa
export const categoryService = {
  ...createCrudService(Category, validateCategory),
  // Loại chưa xóa, sắp theo tên kiểu tiếng Việt để Á đứng cạnh A
  list: () => Category.find({ isDeleted: { $ne: true } }).collation({ locale: 'vi' }).sort({ name: 1 }).lean(),
  // Xóa mềm, loại đang có sản phẩm dùng thì không cho xóa
  remove: async (id) => {
    const { Product } = await import('../../models/masterdata/Product.js');
    if (await Product.exists({ categoryId: id, isDeleted: { $ne: true } })) {
      throw fail('Không thể xóa loại đang được sản phẩm sử dụng.');
    }
    return Category.findByIdAndUpdate(id, { $set: { isDeleted: true, status: 'inactive' } }, { returnDocument: 'after' });
  },
};
