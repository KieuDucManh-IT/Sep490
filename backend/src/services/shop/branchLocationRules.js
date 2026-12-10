/**
 * [UC-13] Quy tắc chuyển đổi dữ liệu giữa Chi nhánh (Shop) và Kho cửa hàng (InventoryLocation type: 'store').
 * Module thuần (không import model/DB) để tái sử dụng cho service, script backfill và unit test.
 */

const MAX_LOCATION_NAME = 160;
const MAX_LOCATION_ADDRESS = 500;

/** Sinh mã kho cửa hàng duy nhất theo _id chi nhánh (<= 60 ký tự). */
export const branchLocationCode = (shopId) => `CN-${String(shopId).toUpperCase()}`;

/** Chuẩn hóa tên kho cửa hàng theo giới hạn schema InventoryLocation (<= 160 ký tự). */
export const branchLocationName = (name) =>
  String(name || '').trim().slice(0, MAX_LOCATION_NAME);

/** Ghép địa chỉ đầy đủ từ [address, ward, city], loại bỏ phần trùng lặp và cắt tối đa 500 ký tự. */
export const branchLocationAddress = ({ address = '', ward = '', city = '' } = {}) => {
  const parts = [];
  for (const value of [address, ward, city]) {
    const part = String(value || '').trim();
    if (!part) continue;
    const joinedLower = parts.join(', ').toLowerCase();
    if (!joinedLower.includes(part.toLowerCase())) {
      parts.push(part);
    }
  }
  return parts.join(', ').slice(0, MAX_LOCATION_ADDRESS);
};

/** Ánh xạ trạng thái hoạt động của Shop sang trạng thái InventoryLocation ('active' | 'inactive'). */
export const toLocationStatus = (shopOrStatus) => {
  if (shopOrStatus && typeof shopOrStatus === 'object' && shopOrStatus.isDeleted === true) {
    return 'inactive';
  }
  const rawStatus = typeof shopOrStatus === 'string' ? shopOrStatus : shopOrStatus?.status;
  return String(rawStatus || '').trim().toUpperCase() === 'ACTIVE' ? 'active' : 'inactive';
};

/**
 * Tạo payload khởi tạo InventoryLocation loại 'store' từ document Shop mới tạo.
 * - maxCapacity: null (chi nhánh không giới hạn sức chứa / không chia StorageLocation).
 * - managerId: null (luồng kho kiểm soát quản lý kho tổng; quyền chi nhánh tra qua Shop.managerId).
 */
export const buildBranchLocation = (shop) => ({
  code: branchLocationCode(shop._id),
  name: branchLocationName(shop.name),
  type: 'store',
  address: branchLocationAddress(shop),
  maxCapacity: null,
  managerId: null,
  status: toLocationStatus(shop),
  shopId: shop._id,
});

/**
 * Tạo object $set đồng bộ các trường thay đổi từ Shop sang InventoryLocation liên kết.
 * Trả về null nếu không có trường liên quan nào thay đổi.
 */
export const buildBranchLocationSyncFields = ({
  shop,
  nameChanged = false,
  addressChanged = false,
  statusChanged = false,
} = {}) => {
  const patch = {};
  if (nameChanged) patch.name = branchLocationName(shop.name);
  if (addressChanged) patch.address = branchLocationAddress(shop);
  if (statusChanged) patch.status = toLocationStatus(shop);
  return Object.keys(patch).length > 0 ? patch : null;
};

