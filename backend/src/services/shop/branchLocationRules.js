/**
 * Dữ liệu kho cửa hàng (InventoryLocation) tạo cùng lúc với chi nhánh: mỗi chi nhánh một kho `store`.
 * Hàm thuần, không import model (có unit test).
 */

const MAX_ADDRESS = 500;

/** Mã kho: lấy từ _id của chi nhánh nên không trùng giữa các chi nhánh. */
export const branchLocationCode = (shopId) => `CN-${String(shopId).toUpperCase()}`;

/** Địa chỉ đầy đủ: số nhà, phường/xã, tỉnh/thành; bỏ phần đã có sẵn trong địa chỉ. */
export const branchLocationAddress = ({ address = '', ward = '', city = '' } = {}) => {
  const parts = [];
  for (const value of [address, ward, city]) {
    const part = String(value || '').trim();
    if (part && !parts.join(', ').toLowerCase().includes(part.toLowerCase())) parts.push(part);
  }
  return parts.join(', ').slice(0, MAX_ADDRESS);
};

export const buildBranchLocation = (shop) => ({
  code: branchLocationCode(shop._id),
  name: shop.name,
  type: 'store',
  address: branchLocationAddress(shop),
  shopId: shop._id,
  status: 'active',
});
