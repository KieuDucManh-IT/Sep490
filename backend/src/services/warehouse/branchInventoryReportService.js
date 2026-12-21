// Báo cáo tồn kho cho quản lý chi nhánh
// Dùng lại báo cáo của kho tổng nhưng chỉ lấy kho của chi nhánh đó
import mongoose from 'mongoose';
import { Shop } from '../../models/shop/Shop.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { getIndividualItemDetails, getInventoryReport } from './inventoryReportService.js';
import { availableOf, getBalances } from './balanceQueryService.js';

import { appError } from './shared/errors.js';
import { isBranchManager } from './shared/roles.js';

/**
 * Xác thực quyền quản lý chi nhánh và lấy chi nhánh cùng kho cửa hàng duy nhất
 */
const getManagedBranchLocation = async (user, branchId = '') => {
  if (!isBranchManager(user)) throw appError('Chỉ quản lý chi nhánh mới được xem tồn kho chi nhánh.', 403);
  if (branchId && !mongoose.isValidObjectId(branchId)) throw appError('Chi nhánh không hợp lệ.');
  const shopFilter = { managerId: user._id, status: 'ACTIVE', isDeleted: { $ne: true } };
  if (branchId) shopFilter._id = branchId;
  const shop = await Shop.findOne(shopFilter)
    .sort({ createdAt: 1, _id: 1 })
    .select('_id name code managerId')
    .lean();
  if (!shop) throw appError('Không tìm thấy chi nhánh đang hoạt động được giao cho tài khoản này.', 403);
  const locations = await InventoryLocation.find({ shopId: shop._id, type: 'store', status: 'active' })
    .select('_id code name type shopId')
    .lean();
  if (locations.length !== 1) {
    throw appError(
      locations.length
        ? 'Chi nhánh cần có đúng một kho cửa hàng đang hoạt động.'
        : 'Kho cửa hàng chưa được liên kết với chi nhánh. Hãy liên kết Shop trong danh mục Kho / cửa hàng.',
      409,
    );
  }
  return { shop, location: locations[0] };
};

// Báo cáo tồn theo biến thể của chi nhánh
export const getBranchInventoryReport = async (user, { branchId = '' } = {}) => {
  const { shop, location } = await getManagedBranchLocation(user, branchId);
  const report = await getInventoryReport({
    locationId: String(location._id),
    storageLevel: 'shelf',
    itemLevel: 'variant',
  });
  return { ...report, branch: { _id: shop._id, name: shop.name }, location };
};

// Xem từng món của một mặt hàng tại chi nhánh
export const getBranchInventoryItemDetails = async (user, query) => {
  const { location } = await getManagedBranchLocation(user, query.branchId || '');
  return getIndividualItemDetails({ ...query, locationId: String(location._id) });
};

// Lấy tồn của nhiều biến thể cùng lúc để hiện ở form chọn hàng
// Tối đa 200 biến thể, không có tồn thì trả 0
export const getBranchAvailability = async (user, { branchId = '', variantIds = '' } = {}) => {
  const ids = [...new Set((Array.isArray(variantIds) ? variantIds : String(variantIds || '').split(','))
    .map((id) => String(id).trim()).filter(Boolean))];
  if (ids.length > 200) throw appError('Tối đa 200 biến thể mỗi lần.');
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw appError('Biến thể không hợp lệ.');
  const { location } = await getManagedBranchLocation(user, branchId);
  const availability = Object.fromEntries(ids.map((id) => [id, 0]));
  const balances = ids.length ? await getBalances({ locationIds: [location._id], variantIds: ids }) : [];
  for (const row of balances) availability[String(row.variantId)] += availableOf(row);
  return { locationId: location._id, availability };
};
