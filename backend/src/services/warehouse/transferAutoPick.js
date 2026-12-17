// Gán món cho phiếu điều chuyển ngay lúc duyệt và đổi món khi lấy hàng (TASK-032 B2)
// Kho tổng chọn món trên kệ theo gợi ý ít kệ nhất, chi nhánh không chia kệ nên chọn món cũ trước (FIFO)
// Món được gán chuyển sang reserved, heldBy = phiếu, ghi luôn vào pickAllocations
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { moveItems } from './itemStateService.js';
import { holdPickedItems, reopenPickedHold } from './transferHoldService.js';
import { suggestIndividualPicks } from './pickSuggestionRules.js';
import { appError } from './shared/errors.js';

const idOf = (value) => String(value?._id ?? value ?? '');
const fromStore = (transfer) => transfer.direction === 'branch_to_branch';
const allocatedOf = (detail) => (detail.pickAllocations || []).reduce((sum, row) => sum + row.quantity, 0);

export const SWAP_REASONS = Object.freeze(['not_found', 'damaged']);

// Kệ đang hoạt động của kho tổng, kèm mã để xếp thứ tự đi lấy
const activeShelves = async (locationId, session) => StorageLocation
  .find({ locationId, status: 'active', type: 'shelf' })
  .select('_id code')
  .session(session)
  .lean();

// Món available còn chọn được cho một mẫu, đã bỏ các món đã dùng
const freeItems = async ({ transfer, variantId, shelves, used }, session) => {
  const storageId = fromStore(transfer) ? null : { $in: shelves.map((shelf) => shelf._id) };
  const items = await InventoryItem.find({
    locationId: transfer.fromLocationId, variantId, status: 'available', storageId,
  })
    .select('_id itemCode storageId createdAt')
    .sort({ createdAt: 1, _id: 1 })
    .session(session)
    .lean();
  return items.filter((item) => !used.has(idOf(item._id)));
};

// Chọn món cho số còn thiếu của một dòng, trả về các ô phân bổ mới
const chooseItems = ({ transfer, items, shelves, needed }) => {
  if (fromStore(transfer)) {
    const chosen = items.slice(0, needed);
    const picks = chosen.length
      ? [{ storageId: null, quantity: chosen.length, itemIds: chosen.map((item) => item._id) }]
      : [];
    return { picks, shortage: needed - chosen.length };
  }
  const codeOf = new Map(shelves.map((shelf) => [idOf(shelf._id), shelf.code]));
  const rows = items.map((item) => ({ ...item, storageCode: codeOf.get(idOf(item.storageId)) || '' }));
  const result = suggestIndividualPicks(rows, needed);
  return {
    picks: result.picks.map((pick) => ({ storageId: pick.storageId, quantity: pick.quantity, itemIds: pick.itemIds })),
    shortage: result.shortage,
  };
};

// Gộp ô mới vào phân bổ sẵn có theo kệ
const mergeAllocations = (current, picks) => {
  const merged = (current || []).map((row) => ({
    storageId: row.storageId ?? null, quantity: row.quantity, itemIds: [...(row.itemIds || [])],
  }));
  for (const pick of picks) {
    const same = merged.find((row) => idOf(row.storageId) === idOf(pick.storageId));
    if (same) {
      same.quantity += pick.quantity;
      same.itemIds.push(...pick.itemIds);
    } else {
      merged.push({ ...pick, itemIds: [...pick.itemIds] });
    }
  }
  return merged;
};

const skuOf = async (variantId, session) => {
  const variant = await ProductVariant.findById(variantId).select('sku').session(session).lean();
  return variant?.sku || idOf(variantId);
};

// Gán món cho phần đã duyệt mà chưa có món của mọi dòng
// strict: thiếu món thì báo lỗi (chi nhánh lấy duyệt); không strict thì gán phần có, phần thiếu để soạn bù
export const autoAssignTransferItems = async (transfer, session, { strict = false } = {}) => {
  const details = await StockTransferDetail.find({ transferId: transfer._id }).sort({ createdAt: 1, _id: 1 })
    .session(session);
  const shelves = fromStore(transfer) ? [] : await activeShelves(transfer.fromLocationId, session);
  const used = new Set(details.flatMap((detail) => (detail.pickAllocations || [])
    .flatMap((row) => (row.itemIds || []).map(idOf))));
  const shortages = [];
  for (const detail of details) {
    const needed = (detail.quantityApproved || 0) - allocatedOf(detail);
    if (needed <= 0) continue;
    const items = await freeItems({ transfer, variantId: detail.variantId, shelves, used }, session);
    const { picks, shortage } = chooseItems({ transfer, items, shelves, needed });
    if (shortage > 0) {
      if (strict) {
        const sku = await skuOf(detail.variantId, session);
        const place = fromStore(transfer) ? 'Chi nhánh' : 'Kho tổng';
        throw appError(`${place} chỉ còn ${items.length} món dùng được cho mẫu ${sku}, không đủ ${needed} để giữ cho phiếu.`, 409);
      }
      shortages.push({ detailId: detail._id, variantId: detail.variantId, shortage });
    }
    if (!picks.length) continue;
    picks.forEach((pick) => pick.itemIds.forEach((itemId) => used.add(idOf(itemId))));
    // Chỉ giữ các món mới, món đã gán trước đó đang reserved rồi
    await holdPickedItems({ transfer, detail: { variantId: detail.variantId, pickAllocations: picks } }, session);
    detail.pickAllocations = mergeAllocations(detail.pickAllocations, picks);
    await detail.save({ session });
  }
  return { shortages };
};

// Món thay cho món bị đổi: người dùng chọn, hoặc tự chọn ưu tiên cùng kệ rồi tới món cũ nhất
const pickReplacement = async ({ transfer, detail, oldItem, newItemId }, session) => {
  const shelves = fromStore(transfer) ? [] : await activeShelves(transfer.fromLocationId, session);
  const used = new Set((detail.pickAllocations || []).flatMap((row) => (row.itemIds || []).map(idOf)));
  const items = await freeItems({ transfer, variantId: detail.variantId, shelves, used }, session);
  if (newItemId) {
    const chosen = items.find((item) => idOf(item._id) === idOf(newItemId));
    if (!chosen) throw appError('Món thay thế không còn sẵn sàng hoặc không cùng mẫu, cùng nơi lấy.', 409);
    return chosen;
  }
  return items.find((item) => idOf(item.storageId) === idOf(oldItem.storageId)) || items[0] || null;
};

// Bỏ món khỏi ô phân bổ, ô hết món thì xóa
const withoutItem = (allocations, itemId) => allocations
  .map((row) => {
    if (!(row.itemIds || []).some((id) => idOf(id) === idOf(itemId))) return row;
    return { storageId: row.storageId ?? null, quantity: row.quantity - 1, itemIds: row.itemIds.filter((id) => idOf(id) !== idOf(itemId)) };
  })
  .filter((row) => row.quantity > 0);

// Đổi một món trong danh sách lấy hàng khi không tìm thấy hoặc món hỏng
// Món cũ chuyển sang unavailable (không ghi mất), quản lý kho kiểm sau; món mới thay vào đúng ô kệ của nó
// Hết món thay thì dòng thiếu một món, phần giữ theo số được mở lại để soạn bù
export const swapPickedItem = async ({ transfer, detail, itemId, reason, newItemId }, session) => {
  const inList = (detail.pickAllocations || []).some((row) => (row.itemIds || []).some((id) => idOf(id) === idOf(itemId)));
  if (!inList) throw appError('Món này không nằm trong danh sách lấy hàng của dòng.', 409);
  const oldItem = await InventoryItem.findOne({
    _id: itemId, status: 'reserved', 'heldBy.type': 'transfer', 'heldBy.id': transfer._id,
  }).session(session);
  if (!oldItem) throw appError('Món này không còn giữ cho phiếu, vui lòng tải lại.', 409);
  const replacement = await pickReplacement({ transfer, detail, oldItem, newItemId }, session);
  // Món cũ rời khỏi phiếu trước để món mới dùng phần giữ của nó
  await moveItems([oldItem], { status: 'unavailable', hold: -1 }, session);
  let allocations = withoutItem(detail.pickAllocations || [], itemId);
  if (replacement) {
    await holdPickedItems({
      transfer,
      detail: { variantId: detail.variantId, pickAllocations: [{ itemIds: [replacement._id] }] },
      skipNumberHold: true,
    }, session);
    allocations = mergeAllocations(allocations, [{
      storageId: replacement.storageId ?? null, quantity: 1, itemIds: [replacement._id],
    }]);
  } else {
    await reopenPickedHold({ transfer, variantId: detail.variantId }, session);
  }
  detail.pickAllocations = allocations;
  await detail.save({ session });
  return {
    reason,
    oldItem: { _id: oldItem._id, itemCode: oldItem.itemCode },
    newItem: replacement ? { _id: replacement._id, itemCode: replacement.itemCode } : null,
  };
};

// Chỉ đọc: mỗi dòng còn thiếu bao nhiêu món chưa gán và nơi lấy còn bao nhiêu món rảnh (dùng cho script migration)
export const planAutoAssign = async (transfer, session = null) => {
  const details = await StockTransferDetail.find({ transferId: transfer._id }).session(session).lean();
  const shelves = fromStore(transfer) ? [] : await activeShelves(transfer.fromLocationId, session);
  const used = new Set(details.flatMap((detail) => (detail.pickAllocations || [])
    .flatMap((row) => (row.itemIds || []).map(idOf))));
  const lines = [];
  for (const detail of details) {
    const needed = (detail.quantityApproved || 0) - allocatedOf(detail);
    if (needed <= 0) continue;
    const items = await freeItems({ transfer, variantId: detail.variantId, shelves, used }, session);
    lines.push({ detailId: detail._id, variantId: detail.variantId, needed, free: items.length });
  }
  return lines;
};
