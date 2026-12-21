// Muốn đổi trạng thái hay vị trí của món thì gọi file này
// Tồn kho được cập nhật theo luôn nên phải chạy trong transaction
import { InventoryItem as InventoryItemModel } from '../../models/warehouse/inventory/InventoryItem.js';
import {
  InventoryBalance as InventoryBalanceModel,
} from '../../models/warehouse/inventory/InventoryBalance.js';
import { StockMovement as StockMovementModel } from '../../models/warehouse/inventory/StockMovement.js';
import {
  assertBalanceInvariant, bucketOf, computeBalanceDeltas, idOf, mergeBalanceDeltas,
} from './itemBalanceRules.js';
import { HELD_BY_TYPES } from '../../models/warehouse/inventory/InventoryItem.js';
import { itemCodePattern, nextItemCodesFrom } from './itemCodeRules.js';
import { appError } from './shared/errors.js';

const STATE_FIELDS = ['status', 'locationId', 'storageId'];

/**
 * Trích xuất trạng thái hiện tại gồm kho, kệ, biến thể và tình trạng của món hàng
 */
const stateOf = (item) => ({
  locationId: item.locationId?._id ?? item.locationId,
  storageId: item.storageId?._id ?? item.storageId ?? null,
  variantId: item.variantId?._id ?? item.variantId,
  status: item.status,
});

/**
 * So sánh hai giá trị định danh sau khi chuẩn hóa về dạng chuỗi
 */
const sameId = (a, b) => idOf(a) === idOf(b);

// Chuẩn hóa người giữ món, thiếu loại hoặc id thì coi như không truyền
const heldByOf = (value) => {
  if (!value?.type || !value?.id) return null;
  if (!HELD_BY_TYPES.includes(value.type)) throw new Error(`heldBy.type không hợp lệ: ${value.type}.`);
  return { type: value.type, id: value.id?._id ?? value.id };
};

// Truyền model vào để lúc test thay được bằng model giả
export const createItemStateService = ({ InventoryItem, InventoryBalance, hasRentingColumn } = {}) => {
  /**
   * Kiểm tra schema tồn kho có hỗ trợ cột số lượng đang cho thuê hay không
   */
  const rentingEnabled = () => (typeof hasRentingColumn === 'function'
    ? hasRentingColumn()
    : hasRentingColumn ?? Boolean(InventoryBalance?.schema?.path?.('quantityRenting')));

  /**
   * Xác thực sự tồn tại của phiên transaction MongoDB trước khi cập nhật trạng thái món hàng
   */
  const requireSession = (session) => {
    if (!session) throw new Error('itemStateService phải chạy trong transaction: thiếu session.');
  };

  // Cộng trừ tồn rồi kiểm tra lại, sai thì hủy cả transaction
  const applyDeltas = async (deltas, session) => {
    requireSession(session);
    const renting = rentingEnabled();
    const rows = [];
    for (const delta of deltas) {
      const inc = { ...delta.inc };
      if (!renting) delete inc.quantityRenting;
      if (!Object.keys(inc).length) continue;
      const row = await InventoryBalance.findOneAndUpdate(
        { locationId: delta.locationId, storageId: delta.storageId ?? null, variantId: delta.variantId },
        { $inc: inc },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true, session },
      );
      const plain = typeof row?.toObject === 'function' ? row.toObject() : row;
      assertBalanceInvariant(plain, 'Tồn kho của biến thể');
      rows.push(plain);
    }
    return rows;
  };

  // Đổi trạng thái hoặc vị trí của nhiều món một lúc
  // Món phải được đọc trong cùng session, vừa bị người khác đổi thì báo lỗi
  // hold (tên cũ warehouseHold) là 1 khi bắt đầu giữ món, là -1 khi nhả ra, dùng cho cả phiếu kho lẫn đơn
  // Chuyển món sang reserved phải truyền heldBy để biết giữ cho ai, rời reserved thì tự bỏ heldBy
  // Các thay đổi không gắn với món nào (giữ theo số của đơn) thì cộng trừ thêm bằng adjustments
  const moveItems = async (items, changes = {}, session, { adjustments = [] } = {}) => {
    requireSession(session);
    const list = (items || []).filter(Boolean);
    const befores = [];
    const afters = [];
    const holds = [];
    const writes = [];
    for (const item of list) {
      const change = (typeof changes === 'function' ? changes(item) : changes) || {};
      const before = stateOf(item);
      const after = { ...before };
      if (change.status !== undefined) after.status = change.status;
      if (change.locationId !== undefined) after.locationId = change.locationId;
      if (change.storageId !== undefined) after.storageId = change.storageId || null;
      bucketOf(after.status);
      const $set = {};
      const $unset = {};
      if (after.status !== before.status) $set.status = after.status;
      if (!sameId(after.locationId, before.locationId)) $set.locationId = after.locationId;
      if (!sameId(after.storageId, before.storageId)) $set.storageId = after.storageId;
      const heldBy = heldByOf(change.heldBy);
      if (after.status === 'reserved') {
        // Lỗi lập trình chứ không phải lỗi người dùng nên ném Error thường
        if (before.status !== 'reserved' && !heldBy) {
          throw new Error(`moveItems: chuyển món ${item.itemCode || item._id} sang reserved phải truyền heldBy.`);
        }
        if (heldBy) $set.heldBy = heldBy;
      } else if (before.status === 'reserved' || item.heldBy) {
        $unset.heldBy = '';
      }
      befores.push(before);
      afters.push(after);
      holds.push(change.hold ?? change.warehouseHold ?? 0);
      writes.push({ item, before, $set, $unset });
    }
    const deltas = mergeBalanceDeltas(computeBalanceDeltas(befores, afters, holds), adjustments);

    for (const { item, before, $set, $unset } of writes) {
      if (!Object.keys($set).length && !Object.keys($unset).length) continue;
      const update = {};
      if (Object.keys($set).length) update.$set = $set;
      if (Object.keys($unset).length) update.$unset = $unset;
      const result = await InventoryItem.updateOne(
        {
          _id: item._id,
          status: before.status,
          locationId: before.locationId,
          storageId: before.storageId ?? null,
        },
        update,
        { session, runValidators: true },
      );
      if ((result?.matchedCount ?? result?.n ?? 0) !== 1) {
        throw appError(
          `Món hàng ${item.itemCode || item._id} vừa thay đổi trạng thái hoặc vị trí, vui lòng tải lại.`,
          409,
        );
      }
      for (const field of STATE_FIELDS) if (field in $set) item[field] = $set[field];
      if ('heldBy' in $set) item.heldBy = $set.heldBy;
      if ('heldBy' in $unset) item.heldBy = null;
    }
    await applyDeltas(deltas, session);
    return list;
  };

  /**
   * Cập nhật trạng thái hoặc vị trí cho một món hàng đơn lẻ trong transaction
   */
  const moveItem = async (item, changes, session, options) =>
    (await moveItems([item], changes, session, options))[0];

  // Khóa món lại chứ không đổi gì, tránh hai phiếu cùng chọn một món
  const lockItems = async (items, session) => {
    requireSession(session);
    for (const item of items || []) {
      const { status, locationId, storageId } = stateOf(item);
      const result = await InventoryItem.updateOne(
        { _id: item._id, status, locationId, storageId },
        { $set: { updatedAt: new Date() } },
        { session, timestamps: false },
      );
      if ((result?.matchedCount ?? result?.n ?? 0) !== 1) {
        throw appError(
          `Món hàng ${item.itemCode || item._id} vừa thay đổi trạng thái hoặc vị trí, vui lòng tải lại.`,
          409,
        );
      }
    }
  };

  // Tạo món mới và cộng tồn
  const createItems = async (docs, session) => {
    requireSession(session);
    if (!docs?.length) return [];
    for (const doc of docs) bucketOf(doc.status || 'available');
    const created = await InventoryItem.insertMany(
      docs.map((doc) => ({ status: 'available', storageId: null, ...doc })),
      { session },
    );
    const deltas = computeBalanceDeltas(created.map(() => null), created.map(stateOf));
    await applyDeltas(deltas, session);
    return created;
  };

  // Sinh mã cho món mới
  // Hai người tạo cùng lúc có thể trùng mã, khi đó DB sẽ chặn
  const generateItemCodes = async (sku, count, session) => {
    if (!sku) throw new Error('generateItemCodes cần SKU của biến thể.');
    if (!count) return [];
    const rows = await InventoryItem.find({ itemCode: itemCodePattern(sku) })
      .select('itemCode')
      .session(session || null)
      .lean();
    return nextItemCodesFrom(sku, count, rows.map((row) => row.itemCode));
  };

  // Giữ hoặc nhả hàng khách đặt tại chi nhánh, lúc này chưa chọn món cụ thể
  // Số dương là giữ thêm, số âm là nhả, không đủ thì trả về null
  const adjustOrderReservation = async ({ locationId, variantId, quantity }, session) => {
    requireSession(session);
    const amount = Number(quantity) || 0;
    if (!amount) return null;
    const filter = orderReservationFilter({ locationId, variantId, quantity: amount });
    const row = await InventoryBalance.findOneAndUpdate(
      filter,
      { $inc: { quantityReserved: amount } },
      { returnDocument: 'after', session },
    );
    if (!row) return null;
    const plain = typeof row.toObject === 'function' ? row.toObject() : row;
    assertBalanceInvariant(plain, 'Tồn kho chi nhánh');
    return plain;
  };

  return {
    moveItems, moveItem, lockItems, createItems, applyDeltas, generateItemCodes, adjustOrderReservation,
  };
};

// Điều kiện để giữ hoặc nhả được hàng khách đặt
export const orderReservationFilter = ({ locationId, variantId, quantity }) => {
  const filter = { locationId, storageId: null, variantId };
  if (quantity > 0) {
    filter.$expr = {
      $gte: [
        {
          $subtract: [
            { $ifNull: ['$quantityOnHand', 0] },
            { $add: [{ $ifNull: ['$quantityReserved', 0] }, { $ifNull: ['$quantityUnavailable', 0] }] },
          ],
        },
        quantity,
      ],
    };
  } else {
    filter.quantityReserved = { $gte: -quantity };
  }
  return filter;
};

// Mỗi món ghi một dòng lịch sử để sau này xem lại được
export const itemMovementDocs = (items, movement) => {
  const sign = Number(movement.quantityChange) < 0 ? -1 : 1;
  return (items || []).filter(Boolean).map((item) => ({
    ...movement,
    variantId: movement.variantId ?? (item.variantId?._id ?? item.variantId),
    itemId: item._id,
    quantityChange: sign,
  }));
};

// Ghi lịch sử cho nhiều món
export const recordItemMovements = async (items, movement, session) => {
  if (!session) throw new Error('recordItemMovements phải chạy trong transaction: thiếu session.');
  const docs = itemMovementDocs(items, movement);
  if (!docs.length) return [];
  return StockMovementModel.insertMany(docs, { session });
};

const defaultService = createItemStateService({
  InventoryItem: InventoryItemModel,
  InventoryBalance: InventoryBalanceModel,
});
// Các hàm dùng chung cho cả hệ thống
export const {
  moveItems, moveItem, lockItems, createItems, generateItemCodes, adjustOrderReservation,
} = defaultService;
export const applyItemBalanceDeltas = defaultService.applyDeltas;
