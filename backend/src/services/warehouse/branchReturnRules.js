// Các hàm kiểm tra cho phiếu trả hàng từ chi nhánh về kho tổng, không đụng tới DB
import { appError } from './shared/errors.js';

// Chỉ món ở các trạng thái này mới được trả về kho tổng
export const RETURNABLE_ITEM_STATUSES = Object.freeze(['available', 'unavailable']);
export const MAX_NEEDS_SERVICE_REASON = 500;

const OBJECT_ID = /^[a-f\d]{24}$/i;
/**
 * Kiểm tra giá trị đầu vào có khớp định dạng chuỗi MongoDB ObjectId hợp lệ hay không
 */
const isObjectId = (value) => OBJECT_ID.test(String(value ?? ''));
/**
 * Trích xuất chuỗi ID chuẩn hóa từ đối tượng có _id hoặc giá trị ID gốc
 */
const idOf = (value) => String(value?._id ?? value ?? '');

// Đọc danh sách hàng gửi lên, không cho trùng biến thể hay trùng món
export const parseReturnLines = (payload) => {
  if (!payload || !isObjectId(payload.branchId) || !Array.isArray(payload.items) || !payload.items.length) {
    throw appError('Chọn chi nhánh và ít nhất một mặt hàng cần trả.');
  }
  const seenVariants = new Set();
  const seenItems = new Set();
  return payload.items.map((line) => {
    if (!isObjectId(line?.variantId)) throw appError('Biến thể trong phiếu trả không hợp lệ.');
    const variantId = String(line.variantId).toLowerCase();
    if (seenVariants.has(variantId)) throw appError('Mỗi biến thể chỉ được xuất hiện một lần trong phiếu.');
    seenVariants.add(variantId);
    if (!Array.isArray(line.itemIds) || !line.itemIds.length) {
      throw appError('Chọn ít nhất một món cho mỗi mặt hàng cần trả.');
    }
    if (line.itemIds.some((itemId) => !isObjectId(itemId))) throw appError('Danh sách món trả không hợp lệ.');
    const itemIds = line.itemIds.map((itemId) => String(itemId).toLowerCase());
    for (const itemId of itemIds) {
      if (seenItems.has(itemId)) throw appError('Mỗi món chỉ được chọn một lần trong phiếu trả.');
      seenItems.add(itemId);
    }
    return {
      variantId,
      itemIds,
      quantityRequested: itemIds.length,
      note: String(line.note || '').trim().slice(0, 500),
    };
  });
};

// Tìm các món không trả được, ví dụ khác kho, sai trạng thái hoặc đang nằm ở phiếu khác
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

// Có món không trả được thì báo lỗi kèm mã món
export const assertReturnItems = (lines, context) => {
  const invalid = invalidReturnItems(lines, context);
  if (invalid.length) {
    throw appError(`Món ${invalid.join(', ')} không còn sẵn sàng hoặc đang thuộc phiếu trả khác.`, 409);
  }
};

// Tách món đang giữ và món cần xử lý của một dòng
export const splitReturnItemIds = (detail) => {
  const needsService = new Set((detail.needsServiceItemIds || []).map(idOf));
  const all = (detail.itemIds || []).map(idOf);
  return {
    heldIds: all.filter((id) => !needsService.has(id)),
    needsServiceIds: all.filter((id) => needsService.has(id)),
  };
};

// Món thay đổi thế nào khi chi nhánh gửi hàng đi
export const dispatchChangeOf = (item) => ({
  status: 'in_transit',
  storageId: null,
  warehouseHold: item.status === 'reserved' ? -1 : 0,
});

// Lý do báo món cần xử lý, bắt buộc nhập
export const parseNeedsServiceReason = (payload) => {
  const raw = payload?.reason;
  if (raw != null && typeof raw !== 'string') throw appError('Lý do không hợp lệ.');
  const reason = String(raw || '').trim();
  if (!reason) throw appError('Vui lòng nhập lý do món cần xử lý.');
  if (reason.length > MAX_NEEDS_SERVICE_REASON) {
    throw appError(`Lý do tối đa ${MAX_NEEDS_SERVICE_REASON} ký tự.`);
  }
  return reason;
};
