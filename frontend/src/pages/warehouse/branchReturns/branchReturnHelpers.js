/**
 * Hàm thuần cho luồng trả hàng chi nhánh → kho tổng:
 * requested → approved → shipped → receipt_submitted → receipt_approved → completed.
 * Mọi sản phẩm quản lý theo từng món (TASK-015): số lượng nhận / xếp kệ = số món.
 */
import { defaultReceipt } from '../../../components/warehouse/itemSelectionRules';
import { idOf } from '../shared/slipHelpers';

/** Dòng mới của phiếu trả (TASK-019): biến thể + món tại chi nhánh; `itemIds` là món đã tick. */
export const emptyReturnLine = (variantId, variant = null) => ({
  variantId, variant, items: [], itemIds: [], loading: false, error: '',
});

/**
 * Thêm hoặc bỏ mã món khỏi danh sách itemIds của một dòng phiếu trả hàng
 */
export const toggleReturnItem = (line, itemId, checked) => ({
  itemIds: checked ? [...new Set([...line.itemIds, itemId])] : line.itemIds.filter((id) => id !== itemId),
});

/** Số lượng hàng tốt cần xếp kệ của một dòng (thực nhận - hỏng). */
export const acceptedQuantity = (line) => Math.max(0, (line.quantityReceived || 0) - (line.quantityDamaged || 0));

/**
 * Tính tổng số lượng từ mảng các dòng phân bổ hoặc dòng hàng
 */
export const sumQuantity = (rows = []) => rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);

/** Kiểm tra phiếu trả trước khi gửi; trả message lỗi hoặc ''. */
export function validateCreateLines(branchId, lines) {
  if (!branchId) return 'Chọn chi nhánh hiện tại trên thanh điều hướng trước khi tạo phiếu.';
  if (!lines.length) return 'Hãy thêm ít nhất một mặt hàng cần trả.';
  if (lines.some((line) => !line.itemIds.length)) return 'Chọn ít nhất một món cho mỗi mặt hàng cần trả.';
  return '';
}

/**
 * Tạo payload gửi API tạo phiếu trả hàng gồm mã chi nhánh và danh sách món
 */
export const buildCreatePayload = (branchId, lines) => ({
  branchId,
  items: lines.map(({ variantId, itemIds }) => ({ variantId, itemIds })),
});

/** Tách món của dòng: món sẵn sàng và món cần xử lý (theo lúc chi nhánh tạo phiếu). */
export function splitNeedsService(line) {
  const needsService = new Set((line.needsServiceItemIds || []).map(idOf));
  const items = line.itemIds || [];
  return { ready: items.filter((item) => !needsService.has(idOf(item))), needsService: items.filter((item) => needsService.has(idOf(item))) };
}

/**
 * Kết quả nhận mặc định: giữ kết quả đã ghi; chưa có thì mọi món đã gửi là "Đạt",
 * riêng món cần xử lý được tick sẵn "Cần xử lý" (nhân viên đổi lại được).
 */
export const initialReceipt = (transfer) => Object.fromEntries((transfer.items || []).map((line) => {
  const receivedIds = (line.receivedItemIds || []).map(idOf);
  const entry = defaultReceipt({
    shippedIds: (line.itemIds || []).map(idOf), receivedIds, damagedIds: (line.damagedItemIds || []).map(idOf),
  });
  if (!receivedIds.length) entry.damagedItemIds = splitNeedsService(line).needsService.map(idOf);
  return [line._id, entry];
}));

/** Phân bổ kệ đã lưu, nếu chưa có thì một dòng trống chứa toàn bộ hàng tốt. */
export const initialAllocations = (transfer) => Object.fromEntries((transfer.items || []).map((line) => {
  const accepted = acceptedQuantity(line);
  const saved = (line.putawayAllocations || []).map((row) => ({
    storageId: idOf(row.storageId),
    quantity: String(row.quantity),
    itemIds: (row.itemIds || []).map(idOf),
  }));
  if (saved.length) return [line._id, saved];
  if (accepted) return [line._id, [{ storageId: '', quantity: String(accepted), itemIds: [] }]];
  return [line._id, []];
}));

/** Kết quả nhận: số nhận / hỏng = số món đã đánh dấu. */
export const buildReceiptItems = (transfer, receipt) => transfer.items.map((line) => {
  const data = receipt[line._id] || {};
  const receivedItemIds = data.receivedItemIds || [];
  const damagedItemIds = data.damagedItemIds || [];
  return {
    detailId: line._id,
    quantityReceived: receivedItemIds.length,
    quantityDamaged: damagedItemIds.length,
    receivedItemIds,
    damagedItemIds,
  };
});

/** Món tốt (đã nhận, không hỏng) của một dòng, theo thứ tự nhận. */
export const acceptedItems = (line) => {
  const damagedIds = new Set((line.damagedItemIds || []).map(idOf));
  return (line.receivedItemIds || []).filter((item) => !damagedIds.has(idOf(item)));
};

/**
 * Chia lần lượt các món tốt vào từng kệ theo số lượng nhập.
 * @returns {{ storageId: string, quantity: number, items: Array<object|string> }[]}
 */
export const splitAcceptedItems = (line, rows = []) => {
  const accepted = acceptedItems(line);
  let cursor = 0;
  return rows.map((row) => {
    const count = Math.max(0, Number(row.quantity) || 0);
    const items = accepted.slice(cursor, cursor + count);
    cursor += count;
    return { storageId: row.storageId, quantity: count, items };
  });
};

/** Xếp kệ: mỗi kệ nhận các món tốt theo thứ tự (itemIds bắt buộc). */
export const buildPutawayItems = (transfer, allocations) => transfer.items.map((line) => {
  const rows = (allocations[line._id] || []).filter((row) => row.storageId && Number(row.quantity) > 0);
  return {
    detailId: line._id,
    allocations: splitAcceptedItems(line, rows).map((row) => ({
      storageId: row.storageId, quantity: row.quantity, itemIds: row.items.map(idOf),
    })),
  };
});
