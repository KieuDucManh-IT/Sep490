// Kiểm tra một nơi / vị trí / biến thể còn hàng hay không, dùng khi chặn xóa
// Còn hàng là còn món chưa rời hệ thống (kể cả đang cho thuê, đang chuyển) hoặc số tồn trên balance còn > 0
import { InventoryBalance } from '../../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryItem } from '../../../models/warehouse/inventory/InventoryItem.js';

// Món đã bán, đã thanh lý hoặc đã mất thì không tính là còn hàng
export const IN_STOCK_ITEM_STATUSES = ['available', 'reserved', 'unavailable', 'maintenance', 'in_transit', 'renting'];

const BALANCE_HAS_STOCK = {
  $or: [
    { quantityOnHand: { $gt: 0 } },
    { quantityReserved: { $gt: 0 } },
    { quantityUnavailable: { $gt: 0 } },
    { quantityRenting: { $gt: 0 } },
  ],
};

/**
 * Gắn phiên transaction vào truy vấn Mongoose nếu có truyền vào session
 */
const withSession = (query, session) => (session ? query.session(session) : query);

// Có món hoặc balance nào khớp điều kiện không
const hasStock = async (filter, session) => {
  const [item, balance] = await Promise.all([
    withSession(InventoryItem.exists({ ...filter, status: { $in: IN_STOCK_ITEM_STATUSES } }), session),
    withSession(InventoryBalance.exists({ ...filter, ...BALANCE_HAS_STOCK }), session),
  ]);
  return Boolean(item || balance);
};

// Kho tổng hoặc kho cửa hàng còn hàng
export const hasStockAtLocation = (locationId, session = null) => hasStock({ locationId }, session);

// Một hoặc nhiều vị trí lưu trữ còn hàng
export const hasStockInStorage = (storageIds, session = null) => hasStock({ storageId: { $in: storageIds } }, session);

// Một hoặc nhiều biến thể còn hàng ở bất kỳ đâu
export const hasStockForVariants = async (variantIds, session = null) => {
  if (!variantIds.length) return false;
  return hasStock({ variantId: { $in: variantIds } }, session);
};
