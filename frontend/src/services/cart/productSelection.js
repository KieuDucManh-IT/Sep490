/**
 * Chuẩn hóa chuỗi đầu vào bằng cách cắt khoảng trắng hai đầu và chuyển về chữ thường
 */
const norm = value => String(value || '').trim().toLowerCase();
/**
 * So sánh sắp xếp bản ghi ảnh ưu tiên ảnh chính trước rồi đến thứ tự hiển thị tăng dần
 */
const byPrimaryThenOrder = (a, b) => Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary))
  || (Number(a.displayOrder) || 0) - (Number(b.displayOrder) || 0);
/**
 * Ảnh theo màu (TASK-007): ảnh của màu đang chọn → ảnh chung (color null) → product.images/product.image.
 * `size` giữ lại để không phải sửa nơi gọi; ảnh dùng chung cho mọi size của một màu.
 */
export const selectionImages = (product, size, color) => {
  const records = product?.imageRecords || [];
  const byColor = norm(color) ? records.filter(r => r.color && norm(r.color) === norm(color)) : [];
  const common = records.filter(r => !r.color);
  const chosen = (byColor.length ? byColor : common).slice().sort(byPrimaryThenOrder);
  const urls = chosen.length ? chosen.map(r => r.imageUrl) : [...(product?.images || []), product?.image];
  return [...new Set(urls.filter(u => typeof u === 'string' && u.trim()))];
};
/**
 * Lọc danh sách biến thể sản phẩm còn hoạt động và chưa bị đánh dấu xóa mềm
 */
export const activeVariants = product => (product?.variants || []).filter(v => !v.isDeleted && norm(v.status) !== 'inactive');
/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-024 */
/**
 * Tìm biến thể đang hoạt động khớp chính xác kích thước và màu sắc sau khi chuẩn hóa chữ
 */
export const matchVariant = (product, size, color) => activeVariants(product).find(v => norm(v.size) === norm(size) && norm(v.color) === norm(color)) || null;
/**
 * Lấy số lượng tồn kho của một biến thể tại chi nhánh hoặc trả về null nếu không hợp lệ
 */
export const variantStock = (branch, variantId) => {
  const qty = branch?.variantQuantities?.[String(variantId)];
  return typeof qty === 'number' && Number.isFinite(qty) && qty >= 0 ? qty : null;
};
/**
 * TASK-011: khả dụng của biến thể từ `product.variantAvailability` (API đọc InventoryBalance, chỉ chi nhánh).
 * Có `locationId` → số của chi nhánh đó; không có → tổng mọi chi nhánh. API cũ chưa có field → null (chưa xác định).
 */
export const variantAvailableQty = (product, variantId, locationId = '') => {
  const availability = product?.variantAvailability;
  if (!availability || typeof availability !== 'object') return null;
  const entry = availability[String(variantId)];
  if (!entry) return 0;
  const qty = locationId ? entry.byLocation?.[String(locationId)]?.available : entry.total;
  return Number.isFinite(Number(qty)) ? Math.max(0, Number(qty)) : 0;
};
/** Nút size/màu bấm được khi biến thể tồn tại và còn khả dụng (null = API chưa trả số → không chặn). */
export const variantSelectable = (product, variant, locationId = '') => {
  if (!variant) return false;
  const qty = variantAvailableQty(product, variant._id, locationId);
  return qty === null || qty > 0;
};
/**
 * Trích xuất giá bán, giá thuê theo ngày và tiền cọc của biến thể kèm giá trị dự phòng từ sản phẩm
 */
export const variantPricing = (product, variant) => variant?.pricing || {
  salePrice: Number(variant?.attributes?.salePrice ?? variant?.attributes?.price ?? product?.salePrice ?? product?.price ?? 0),
  rentalPricePerDay: Number(variant?.attributes?.rentalPricePerDay ?? product?.rentalPricePerDay ?? 0),
  deposit: Number(variant?.attributes?.deposit ?? product?.deposit ?? 0),
};
