// Quản lý kho và các vị trí trong kho
// Admin tạo và xóa kho, quản lý kho chỉ sửa kho tổng và các khu, dãy, kệ
// Sức chứa chỉ có ở khu, dãy, kệ; sức chứa của cấp cha phải đủ cho các cấp con
// Không xóa được kho hoặc vị trí còn hàng
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import {
  validateInventoryLocation,
  validateStorageLocation,
} from '../../validations/warehouse/locationValidation.js';
import User from '../../models/system/User.js';
import { Shop } from '../../models/shop/Shop.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { getCentralWarehouse } from './shared/locations.js';
import { isAdmin } from './shared/roles.js';
import { appError } from './shared/errors.js';
import { addToStorageChain } from './shared/capacity.js';
import { hasStockAtLocation, hasStockInStorage } from './shared/stockPresence.js';
import { pickCentralWarehouseChanges } from './locationRules.js';

/**
 * Tạo đối tượng lỗi xung đột sức chứa kèm mã trạng thái HTTP 409
 */
const capacityConflict = (message) => Object.assign(new Error(message), { statusCode: 409 });
/**
 * Chuẩn hóa giá trị sức chứa thành số nguyên không âm, mặc định bằng 0 nếu không hợp lệ
 */
const capacityOf = (value) => Number.isInteger(value) && value >= 0 ? value : 0;
/**
 * Tính tổng sức chứa tối đa của các vị trí lưu trữ con khớp bộ lọc
 */
const childCapacityTotal = async (filter) => {
  const children = await StorageLocation.find(filter).select('maxCapacity').lean();
  return children.reduce((total, child) => total + capacityOf(child.maxCapacity), 0);
};

// Tổng số hàng đang có trong kho
const onHandTotal = async (locationId) => {
  const [row] = await InventoryBalance.aggregate([
    { $match: { locationId } },
    { $group: { _id: null, total: { $sum: '$quantityOnHand' } } },
  ]);
  return Math.max(0, Number(row?.total) || 0);
};

// Thông tin kho tổng cho màn thiết lập
export const getCentralWarehouseSettings = async () => {
  const central = await getCentralWarehouse(null, {
    select: 'code name type address note status',
  });
  return { ...central, currentQuantity: await onHandTotal(central._id) };
};

// Thêm sửa xóa kho và cửa hàng
export const inventoryLocationService = {
  /**
   * Lấy danh sách toàn bộ kho và cửa hàng kèm thông tin người quản lý và chi nhánh
   */
  list: () =>
    InventoryLocation.find()
      .sort({ createdAt: -1 })
      .populate('managerId', 'FullName Email Role')
      .populate('shopId', 'name status isDeleted'),
  /**
   * Xác thực dữ liệu, kiểm tra ràng buộc kho tổng hoặc chi nhánh và tạo địa điểm kho mới
   */
  create: async (payload) => {
    const data = validateInventoryLocation(payload);
    await validateWarehouseManager(data.managerId);
    await assertSingleCentral(data);
    await validateShopLink(data);
    if (data.type === 'warehouse') data.shopId = null;
    return InventoryLocation.create(data);
  },
  // Quản lý kho chỉ sửa được vài thông tin của kho tổng, admin thì sửa được hết
  update: async (id, payload, user = null) => {
    const location = await InventoryLocation.findById(id);
    if (!location) return null;
    const managerOnly = user && !isAdmin(user);
    if (managerOnly && location.type !== 'warehouse') {
      throw appError(
        'Quản lý kho chỉ được sửa thông tin kho tổng. Kho chi nhánh do quản trị viên quản lý.',
        403,
      );
    }
    const input = managerOnly ? pickCentralWarehouseChanges(payload) : payload;
    const changes = validateInventoryLocation(input, location.toObject());
    await validateWarehouseManager(
      Object.hasOwn(changes, 'managerId') ? changes.managerId : location.managerId,
    );
    const candidate = { ...location.toObject(), ...changes };
    await assertSingleCentral(candidate, location._id);
    await validateShopLink(candidate, location._id);
    if (candidate.type === 'warehouse') changes.shopId = null;
    Object.assign(location, changes);
    return location.save();
  },
  /**
   * Xóa địa điểm kho hoặc cửa hàng sau khi kiểm tra không còn vị trí con và hàng tồn
   */
  remove: async (id) => {
    if (await StorageLocation.exists({ locationId: id })) {
      throw capacityConflict('Không thể xóa kho/cửa hàng khi vẫn còn vị trí lưu trữ bên trong.');
    }
    if (await hasStockAtLocation(id)) {
      throw capacityConflict('Không thể xóa kho/cửa hàng khi vẫn còn hàng tồn.');
    }
    return InventoryLocation.findByIdAndDelete(id);
  },
};

// Hệ thống chỉ có một kho tổng đang hoạt động
const assertSingleCentral = async (candidate, currentId = null) => {
  if (candidate.type !== 'warehouse' || (candidate.status || 'active') !== 'active') return;
  const filter = { type: 'warehouse', status: 'active' };
  if (currentId) filter._id = { $ne: currentId };
  if (await InventoryLocation.exists(filter)) {
    throw appError('Hệ thống đã có kho tổng đang hoạt động.', 409);
  }
};

/**
 * Kiểm tra tính hợp lệ và tính duy nhất của chi nhánh liên kết với kho cửa hàng
 */
const validateShopLink = async (candidate, currentId = null) => {
  if (candidate.type === 'warehouse') return;
  if (!candidate.shopId) {
    throw Object.assign(new Error('Kho cửa hàng phải được liên kết với một chi nhánh.'), { statusCode: 400 });
  }
  const shop = await Shop.findOne({ _id: candidate.shopId, status: 'ACTIVE', isDeleted: { $ne: true } })
    .select('_id');
  if (!shop) {
    throw Object.assign(new Error(
      'Chi nhánh liên kết không tồn tại hoặc không hoạt động.',
    ), { statusCode: 400 });
  }
  if ((candidate.status || 'active') === 'active') {
    const duplicateFilter = { shopId: shop._id, type: 'store', status: 'active' };
    if (currentId) duplicateFilter._id = { $ne: currentId };
    if (await InventoryLocation.exists(duplicateFilter)) {
      throw Object.assign(new Error(
        'Chi nhánh này đã có một kho cửa hàng đang hoạt động.',
      ), { statusCode: 409 });
    }
  }
};

/**
 * Kiểm tra người quản lý được gán có phải tài khoản warehouse manager đang hoạt động
 */
const validateWarehouseManager = async (managerId) => {
  if (!managerId) return;
  const manager = await User.findOne({ _id: managerId, Role: /^warehouse_manager$/i, Status: /^active$/i })
    .select('_id');
  if (!manager) {
    throw Object.assign(
      new Error('Người quản lý phải là tài khoản warehouse manager đang hoạt động.'),
      { statusCode: 400 },
    );
  }
};

/**
 * Lấy danh sách toàn bộ vị trí lưu trữ trong kho kèm thông tin kho và vị trí cha
 */
const listStorageLocations = () =>
  StorageLocation.find().sort({ createdAt: -1 }).populate('locationId parentStorageId');
/**
 * Kiểm tra cấu trúc phân cấp Khu - Dãy - Kệ, mã tiền tố và ràng buộc sức chứa
 */
const validateParentAndCapacity = async (candidate, currentId = null) => {
  let parent;
  if (candidate.parentStorageId) {
    parent = await StorageLocation.findById(candidate.parentStorageId);
    if (!parent) throw Object.assign(new Error('Không tìm thấy vị trí cha.'), { statusCode: 400 });
    const validParentType = (candidate.type === 'row' && parent.type === 'zone')
      || (candidate.type === 'shelf' && parent.type === 'row');
    if (!validParentType) {
      throw Object.assign(new Error('Cấu trúc hợp lệ là Khu → Dãy → Kệ.'), { statusCode: 400 });
    }
    if (String(parent.locationId) !== String(candidate.locationId)) {
      throw Object.assign(new Error('Vị trí cha phải thuộc cùng kho/cửa hàng.'), { statusCode: 400 });
    }
    if (!candidate.code.startsWith(`${parent.code}-`)) {
      throw Object.assign(new Error(`Mã vị trí phải bắt đầu bằng ${parent.code}-.`), { statusCode: 400 });
    }
  } else if (!['zone', 'temporary_area'].includes(candidate.type)) {
    throw Object.assign(new Error('Dãy và kệ phải có vị trí cha.'), { statusCode: 400 });
  }

  const childrenFilter = { parentStorageId: currentId || candidate._id };
  const children = candidate._id
    ? await StorageLocation.find(childrenFilter).select('type code maxCapacity locationId').lean()
    : [];
  const childTypeByType = { zone: 'row', row: 'shelf' };
  const expectedChildType = childTypeByType[candidate.type] || null;
  if (children.some((child) => child.type !== expectedChildType)) {
    throw Object.assign(
      new Error('Không thể đổi loại vị trí khi cấu trúc con không còn phù hợp.'),
      { statusCode: 409 },
    );
  }
  if (children.some((child) => !child.code.startsWith(`${candidate.code}-`))) {
    throw Object.assign(
      new Error('Mã vị trí cha không thể đổi khi mã con chưa được cập nhật theo tiền tố mới.'),
      { statusCode: 409 },
    );
  }
  if (children.some((child) => String(child.locationId) !== String(candidate.locationId))) {
    throw Object.assign(
      new Error('Không thể chuyển vị trí cha sang kho/cửa hàng khác khi chưa chuyển các vị trí con.'),
      { statusCode: 409 },
    );
  }
  const childrenCapacity = children.reduce((total, child) => total + capacityOf(child.maxCapacity), 0);
  if (childrenCapacity > capacityOf(candidate.maxCapacity)) {
    throw capacityConflict(
      `Sức chứa của cha không được thấp hơn tổng sức chứa con (${childrenCapacity} cái).`,
    );
  }

  if (parent) {
    const siblingFilter = { parentStorageId: parent._id, _id: { $ne: currentId } };
    const siblingsCapacity = await childCapacityTotal(siblingFilter);
    if (siblingsCapacity + capacityOf(candidate.maxCapacity) > capacityOf(parent.maxCapacity)) {
      throw capacityConflict(
        `Sức chứa còn lại của cha là ${Math.max(0, parent.maxCapacity - siblingsCapacity)} cái.`,
      );
    }
  }
};

// Số hàng đang chứa ở một vị trí, tính cả các vị trí con
const storedInStorage = async (storage) => {
  const storages = await StorageLocation.find({ locationId: storage.locationId })
    .select('_id parentStorageId')
    .lean();
  const storageById = new Map(storages.map((row) => [String(row._id), row]));
  const balances = await InventoryBalance.find({ locationId: storage.locationId, storageId: { $ne: null } })
    .select('storageId quantityOnHand')
    .lean();
  const totals = new Map();
  for (const row of balances) {
    addToStorageChain(totals, storageById, String(row.storageId), Math.max(0, row.quantityOnHand || 0));
  }
  return totals.get(String(storage._id)) || 0;
};

// Không giảm sức chứa xuống dưới số hàng đang chứa
const assertCapacityCoversStock = async (storage, nextCapacity) => {
  if (nextCapacity == null) return;
  const stored = await storedInStorage(storage);
  if (nextCapacity < stored) {
    throw capacityConflict(
      `Sức chứa mới (${nextCapacity}) nhỏ hơn số hàng đang chứa tại ${storage.code} (${stored}).`,
    );
  }
};

// Thêm sửa xóa vị trí trong kho tổng
export const storageLocationService = {
  list: listStorageLocations,
  // Vị trí luôn thuộc kho tổng nên không lấy kho do client gửi lên
  create: async (payload) => {
    const central = await getCentralWarehouse(null, { select: '_id' });
    const data = validateStorageLocation({ ...(payload || {}), locationId: String(central._id) });
    await validateParentAndCapacity(data);
    return StorageLocation.create(data);
  },
  /**
   * Cập nhật thông tin vị trí lưu trữ thuộc kho tổng sau khi kiểm tra phân cấp và sức chứa
   */
  update: async (id, payload) => {
    const storage = await StorageLocation.findById(id);
    if (!storage) return null;
    const central = await getCentralWarehouse(null, { select: '_id' });
    if (String(storage.locationId) !== String(central._id)) {
      throw appError('Vị trí này không thuộc kho tổng nên không sửa được ở đây.', 409);
    }
    const changes = validateStorageLocation(
      { ...(payload || {}), locationId: String(central._id) },
      storage.toObject(),
    );
    const candidate = { ...storage.toObject(), ...changes, _id: storage._id };
    if (candidate.parentStorageId && String(candidate.parentStorageId) === String(storage._id)) {
      throw Object.assign(new Error('Vị trí không thể là cha của chính nó.'), { statusCode: 400 });
    }
    await validateParentAndCapacity(candidate, storage._id);
    if (Object.hasOwn(changes, 'maxCapacity') && changes.maxCapacity !== storage.maxCapacity) {
      await assertCapacityCoversStock(storage, changes.maxCapacity);
    }
    Object.assign(storage, changes);
    return storage.save();
  },
  /**
   * Xóa vị trí lưu trữ sau khi xác nhận không còn vị trí con và hàng tồn
   */
  remove: async (id) => {
    if (await StorageLocation.exists({ parentStorageId: id })) {
      throw capacityConflict('Hãy xóa các dãy/kệ bên trong trước khi xóa vị trí này.');
    }
    if (await hasStockInStorage([id])) throw capacityConflict('Không thể xóa vị trí khi vẫn còn hàng.');
    return StorageLocation.findByIdAndDelete(id);
  },
};
