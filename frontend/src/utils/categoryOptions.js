// Hàm thuần cho danh mục phẳng, không dùng JSX để test chạy được bằng node

// Id dạng chuỗi của loại, nhận cả object đã populate lẫn id thô
export const categoryIdOf = (value) => String(value?._id || value || '');

/**
 * Kiểm tra danh mục sản phẩm có đang hoạt động và chưa bị xóa mềm
 */
const isActive = (category) => category?.status === 'active' && category?.isDeleted !== true;

// Lựa chọn cho ô "Loại sản phẩm": mọi loại đang hoạt động, nhãn là tên, sắp theo tên
// Loại đang gắn sẵn nhưng đã ngừng hoạt động vẫn hiện để không mất lựa chọn cũ
export const categoryOptions = (categories = [], selectedIds = []) => {
  const options = categories.filter(isActive)
    .map((category) => ({ value: categoryIdOf(category), label: category.name }));
  const shown = new Set(options.map((option) => option.value));
  for (const id of selectedIds.map(categoryIdOf)) {
    if (shown.has(id)) continue;
    const category = categories.find((item) => categoryIdOf(item) === id);
    if (category) {
      options.push({ value: id, label: `${category.name} (ngừng hoạt động)` });
      shown.add(id);
    }
  }
  return options.sort((a, b) => a.label.localeCompare(b.label, 'vi'));
};
