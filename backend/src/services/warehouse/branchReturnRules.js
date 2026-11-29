// TASK-019 — Hàm thuần cho phiếu trả hàng chi nhánh → kho tổng (không import model, có unit test).
// Chi nhánh chọn đích danh món: món `available` (giữ ngay khi tạo phiếu) hoặc `unavailable` (món cần xử lý).
import { appError } from './shared/errors.js';

/** Trạng thái món được chọn để trả về kho tổng. */
export const RETURNABLE_ITEM_STATUSES = Object.freeze(['available', 'unavailable']);
export const MAX_NEEDS_SERVICE_REASON = 500;

const OBJECT_ID = /^[a-f\d]{24}$/i;
const validId = (value) => OBJECT_ID.test(String(value ?? ''));
const idOf = (value) => String(value?._id ?? value ?? '');

/** Đọc các dòng gửi lên: mỗi biến thể một dòng, mỗi dòng ít nhất một món, món không trùng trong cả phiếu. */
export const parseReturnLines = (payload) => {
  if (!payload || !validId(payload.branchId) || !Array.isArray(payload.items) || !payload.items.length) {
    throw appError('Chọn chi nhánh và ít nhất một mặt hàng cần trả.');
  }
  const seenVariants = new Set();
  const seenItems = new Set();
  return payload.items.map((line) => {
    if (!validId(line?.variantId)) throw appError('Biến thể trong phiếu trả không hợp lệ.');
    const variantId = String(line.variantId).toLowerCase();
    if (seenVariants.has(variantId)) throw appError('Mỗi biến thể chỉ được xuất hiện một lần trong phiếu.');
    seenVariants.add(variantId);
    if (!Array.isArray(line.itemIds) || !line.itemIds.length) throw appError('Chọn ít nhất một món cho mỗi mặt hàng cần trả.');
    if (line.itemIds.some((itemId) => !validId(itemId))) throw appError('Danh sách món trả không hợp lệ.');
    const itemIds = line.itemIds.map((itemId) => String(itemId).toLowerCase());
    for (const itemId of itemIds) {
      if (seenItems.has(itemId)) throw appError('Mỗi món chỉ được chọn một lần trong phiếu trả.');
      seenItems.add(itemId);
    }
    return { variantId, itemIds, quantityRequested: itemIds.length, note: String(line.note || '').trim().slice(0, 500) };
  });
};

/**
 * Mã các món không trả được: không tồn tại, khác kho chi nhánh, khác biến thể của dòng, sai trạng thái,
 * hoặc đang thuộc phiếu trả khác đang mở (`busyItemIds`).
 */
export const invalidReturnItems = (lines, { itemById, locationId, busyItemIds = new Set() }) => {
  const invalid = [];
  for (const line of lines) {
    for (const itemId of line.itemIds) {
      const item = itemById.get(itemId);
      const ok = item
        && idOf(item.locationId) === idOf(locationId)
        && idOf(item.variantId) === line.variantId
        && RETURNABLE_ITEM_STATUSES.includes(item.status)
        && !busyItemIds.has(itemId);
      if (!ok) invalid.push(item?.itemCode || itemId);
    }
  }
  return invalid;
};

export const assertReturnItems = (lines, context) => {
  const invalid = invalidReturnItems(lines, context);
  if (invalid.length) throw appError(`Món ${invalid.join(', ')} không còn sẵn sàng hoặc đang thuộc phiếu trả khác.`, 409);
};

/** Tách món của một dòng phiếu: món đang giữ (`reserved`) và món cần xử lý (`unavailable`). Dòng cũ không có món cần xử lý. */
export const splitReturnItemIds = (detail) => {
  const needsService = new Set((detail.needsServiceItemIds || []).map(idOf));
  const all = (detail.itemIds || []).map(idOf);
  return { heldIds: all.filter((id) => !needsService.has(id)), needsServiceIds: all.filter((id) => needsService.has(id)) };
};

/** Thay đổi của món khi chi nhánh gửi hàng: món đang giữ thì nhả giữ, món cần xử lý không có giữ chỗ. */
export const dispatchChangeOf = (item) => ({ status: 'in_transit', warehouseHold: item.status === 'reserved' ? -1 : 0 });

/** Lý do chi nhánh báo món cần xử lý: bắt buộc, 1–500 ký tự. */
export const parseNeedsServiceReason = (payload) => {
  const raw = payload?.reason;
  if (raw != null && typeof raw !== 'string') throw appError('Lý do không hợp lệ.');
  const reason = String(raw || '').trim();
  if (!reason) throw appError('Vui lòng nhập lý do món cần xử lý.');
  if (reason.length > MAX_NEEDS_SERVICE_REASON) throw appError(`Lý do tối đa ${MAX_NEEDS_SERVICE_REASON} ký tự.`);
  return reason;
};
