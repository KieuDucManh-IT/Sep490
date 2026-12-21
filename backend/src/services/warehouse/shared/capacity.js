// Tính sức chứa của khu, dãy, kệ khi đưa hàng vào kho; kho tổng và kho cửa hàng không có sức chứa
// Tồn đã khớp với số món nên không cần đếm món nữa
import { InventoryBalance } from '../../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryLocation } from '../../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../../models/warehouse/location/StorageLocation.js';

/**
 * Chuẩn hóa giá trị số lượng thành số không âm, trả về 0 nếu nhỏ hơn hoặc rỗng
 */
const positive = (value) => Math.max(0, value || 0);

// Cộng số lượng cho kệ và các cấp cha của nó, có chặn vòng lặp
export const addToStorageChain = (totals, storageById, storageId, quantity) => {
  let current = storageById.get(String(storageId));
  const visited = new Set();
  while (current && !visited.has(String(current._id))) {
    const key = String(current._id);
    visited.add(key);
    totals.set(key, (totals.get(key) || 0) + quantity);
    current = current.parentStorageId ? storageById.get(String(current.parentStorageId)) : null;
  }
};

/**
 * Tính tổng hàng đang chứa của toàn kho và cộng dồn sức chứa lên từng cấp vị trí cha
 */
const sumUsedByStorage = (balances, storageById) => {
  let used = 0;
  const usedWithAncestors = new Map();
  for (const balance of balances) {
    const quantity = positive(balance.quantityOnHand);
    used += quantity;
    if (balance.storageId) {
      addToStorageChain(usedWithAncestors, storageById, String(balance.storageId), quantity);
    }
  }
  return { used, usedWithAncestors };
};

// Tính số đang chứa của cả kho và của từng vị trí (đã cộng lên cấp cha)
export const capacitySnapshot = async (locationId, session) => {
  const [location, storages, balances] = await Promise.all([
    InventoryLocation.findById(locationId).session(session).lean(),
    StorageLocation.find({ locationId }).session(session).lean(),
    InventoryBalance.find({ locationId }).select('storageId quantityOnHand').session(session).lean(),
  ]);
  const storageById = new Map(storages.map((row) => [String(row._id), row]));
  const { used, usedWithAncestors } = sumUsedByStorage(balances, storageById);
  return { location, storages, storageById, used, usedWithAncestors };
};
