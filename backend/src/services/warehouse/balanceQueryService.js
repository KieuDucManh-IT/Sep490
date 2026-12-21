// Các hàm đọc tồn kho, màn nào cần xem số lượng thì gọi ở đây
// Số lượng lấy từ InventoryBalance, muốn biết cụ thể món nào mới đọc InventoryItem
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';

/**
 * Chuyển giá trị thành số hữu hạn không âm và mặc định về 0 nếu sai
 */
const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
/**
 * Trích xuất chuỗi ID từ đối tượng có trường _id hoặc giá trị ID trực tiếp
 */
const idOf = (value) => String(value?._id || value || '');

// Hàm thuần

// Số còn dùng được của một dòng tồn, trừ hàng đang giữ và hàng hỏng
export const availableOf = (row) =>
  Math.max(0, num(row?.quantityOnHand) - num(row?.quantityReserved) - num(row?.quantityUnavailable));

// Cộng số còn dùng được của nhiều dòng
export const sumAvailable = (rows = []) => (rows || []).reduce((sum, row) => sum + availableOf(row), 0);

// Cộng số đang có trong kho, không tính hàng đang cho thuê
export const sumOnHand = (rows = []) => (rows || []).reduce((sum, row) => sum + num(row?.quantityOnHand), 0);

// Gom tồn theo biến thể rồi theo từng địa điểm
// Muốn chỉ tính một số địa điểm thì lọc trước khi gọi
export const sumByVariantLocation = (rows = []) => {
  const result = {};
  for (const row of rows || []) {
    const variantId = idOf(row?.variantId);
    const locationId = idOf(row?.locationId);
    if (!variantId || !locationId) continue;
    result[variantId] ??= { total: 0, byLocation: {} };
    const entry = result[variantId];
    entry.byLocation[locationId] ??= { onHand: 0, reserved: 0, unavailable: 0, available: 0, renting: 0 };
    const cell = entry.byLocation[locationId];
    const available = availableOf(row);
    cell.onHand += num(row.quantityOnHand);
    cell.reserved += num(row.quantityReserved);
    cell.unavailable += num(row.quantityUnavailable);
    cell.renting += num(row.quantityRenting);
    cell.available += available;
    entry.total += available;
  }
  return result;
};

// Báo lỗi khi số món tìm được không khớp với tồn, có ghi log để dò lại
export const stockMismatchError = ({
  locationId,
  storageId = null,
  variantId,
  expected,
  found,
  context = '',
} = {}) => {
  console.warn('[balanceQuery] Lệch tồn kho món/balance', {
    context,
    locationId: idOf(locationId),
    storageId: storageId
      ? idOf(storageId)
      : null, variantId: idOf(variantId), balanceAvailable: expected, itemsFound: found,
  });
  return Object.assign(new Error('Dữ liệu tồn kho chưa khớp, vui lòng báo quản lý kho'), {
    statusCode: 409, status: 409, code: 'ERR_STOCK_MISMATCH', details: {
      locationId: idOf(locationId),
      variantId: idOf(variantId),
      expected,
      found,
    },
  });
};

// Tạo điều kiện lọc cho InventoryBalance, tham số nào trống thì bỏ qua
export const balanceFilter = ({ locationIds, variantIds, storageIds } = {}) => {
  const filter = {};
  if (Array.isArray(locationIds)) filter.locationId = { $in: locationIds };
  if (Array.isArray(variantIds)) filter.variantId = { $in: variantIds };
  if (Array.isArray(storageIds)) filter.storageId = { $in: storageIds };
  return filter;
};

// Đọc DB

// Đọc các dòng tồn theo điều kiện, có thể lọc riêng kho tổng hoặc cửa hàng
// Truyền mảng rỗng thì hiểu là không có gì để tìm
export const getBalances = async ({
  locationIds,
  variantIds,
  storageIds,
  locationType,
} = {}, session = null) => {
  if ([locationIds, variantIds, storageIds].some((list) => Array.isArray(list) && !list.length)) return [];
  let ids = locationIds;
  if (locationType) {
    const locationQuery = InventoryLocation.find({
      type: locationType,
      status: 'active',
      ...(Array.isArray(locationIds) ? { _id: { $in: locationIds } } : {}),
    })
      .select('_id');
    if (session) locationQuery.session(session);
    const locations = await locationQuery.lean();
    ids = locations.map((row) => row._id);
    if (!ids.length) return [];
  }
  const query = InventoryBalance.find(balanceFilter({ locationIds: ids, variantIds, storageIds }));
  if (session) query.session(session);
  return query.lean();
};

// Số còn dùng được của một biến thể tại một nơi
export const getAvailable = async ({ locationId, variantId, storageIds } = {}, session = null) => {
  const filter = { locationIds: [locationId], variantIds: [variantId], storageIds };
  const balances = await getBalances(filter, session);
  return sumAvailable(balances);
};
