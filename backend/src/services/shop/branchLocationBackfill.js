import { buildBranchLocation } from './branchLocationRules.js';

/**
 * [UC-13] Lọc các chi nhánh chưa bị xóa mềm nhưng chưa có bất kỳ InventoryLocation (type: 'store') nào liên kết.
 */
export const findShopsMissingStoreLocation = ({ shops = [], storeLocations = [] } = {}) => {
  const linkedShopIds = new Set(
    (storeLocations || [])
      .map((loc) => (loc?.shopId ? String(loc.shopId._id || loc.shopId) : ''))
      .filter(Boolean)
  );

  return (shops || []).filter((shop) => {
    if (!shop?._id || shop.isDeleted === true) return false;
    return !linkedShopIds.has(String(shop._id));
  });
};

/**
 * [UC-13] Tạo bù InventoryLocation (type: 'store') cho các Shop cũ chưa có kho liên kết.
 * Mặc định chạy dryRun = true để kiểm tra trước; truyền dryRun = false để ghi vào DB (idempotent).
 */
export const runBranchLocationBackfill = async ({
  ShopModel,
  LocationModel,
  dryRun = true,
  clearCache = null,
} = {}) => {
  if (!ShopModel || !LocationModel) {
    throw new Error('ShopModel và LocationModel là bắt buộc khi chạy backfill kho chi nhánh.');
  }

  const [shops, storeLocations] = await Promise.all([
    ShopModel.find({ isDeleted: { $ne: true } })
      .select('_id name address ward city status isDeleted')
      .sort({ createdAt: 1, _id: 1 })
      .lean(),
    LocationModel.find({ type: 'store', shopId: { $ne: null } })
      .select('_id shopId code status')
      .lean(),
  ]);

  const missingShops = findShopsMissingStoreLocation({ shops, storeLocations });
  const candidates = missingShops.map((shop) => buildBranchLocation(shop));

  if (dryRun) {
    return {
      dryRun: true,
      totalShops: shops.length,
      missingCount: candidates.length,
      createdCount: 0,
      skippedCount: 0,
      candidates,
      createdIds: [],
    };
  }

  const existingCodes = new Set(
    (storeLocations || []).map((loc) => String(loc?.code || '').trim().toUpperCase()).filter(Boolean)
  );

  let createdCount = 0;
  let skippedCount = 0;
  const createdIds = [];

  for (const candidate of candidates) {
    const codeKey = String(candidate.code || '').trim().toUpperCase();
    if (existingCodes.has(codeKey)) {
      skippedCount += 1;
      continue;
    }

    try {
      const created = await LocationModel.create(candidate);
      const createdDoc = Array.isArray(created) ? created[0] : created;
      if (createdDoc?._id) createdIds.push(createdDoc._id);
      existingCodes.add(codeKey);
      createdCount += 1;
    } catch (err) {
      if (err?.code === 11000) {
        skippedCount += 1;
        continue;
      }
      throw err;
    }
  }

  if (createdCount > 0 && typeof clearCache === 'function') {
    clearCache();
  }

  return {
    dryRun: false,
    totalShops: shops.length,
    missingCount: candidates.length,
    createdCount,
    skippedCount,
    candidates,
    createdIds,
  };
};

