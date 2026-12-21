// Gợi ý lấy hàng ở kệ nào khi xuất kho, ưu tiên đi ít kệ
// Chỉ là gợi ý, lúc lưu vẫn kiểm tra lại

const idOf = (value) => String(value?._id || value || '');
/**
 * Làm tròn xuống và ép giá trị số lượng thành số nguyên không âm
 */
const positive = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0);

// So sánh mã vị trí để sắp xếp
export const compareStorageCode = (a, b) => String(a || '').localeCompare(String(b || ''), 'vi', {
  numeric: true, sensitivity: 'base',
});

/**
 * So sánh hai kệ lưu trữ theo mã kệ tự nhiên và mã định danh
 */
const byCode = (a, b) =>
  compareStorageCode(a.storageCode, b.storageCode) || idOf(a.storageId).localeCompare(idOf(b.storageId));

// Chọn món cho một biến thể, kệ nào nhiều hàng thì lấy trước
export const suggestIndividualPicks = (items, needed) => {
  const want = positive(needed);
  if (!want) return { picks: [], shortage: 0 };
  const groups = new Map();
  for (const item of items || []) {
    const key = idOf(item.storageId);
    if (!key) continue;
    if (!groups.has(key)) {
      groups.set(key, { storageId: item.storageId, storageCode: item.storageCode, items: [] });
    }
    groups.get(key).items.push(item);
  }
  const ordered = [...groups.values()].sort((a, b) => b.items.length - a.items.length || byCode(a, b));
  const picks = [];
  let remaining = want;
  for (const group of ordered) {
    if (!remaining) break;
    const chosen = [...group.items]
      .sort((a, b) => compareStorageCode(a.itemCode, b.itemCode) || idOf(a._id).localeCompare(idOf(b._id)))
      .slice(0, remaining);
    picks.push({
      storageId: group.storageId,
      storageCode: group.storageCode,
      quantity: chosen.length,
      itemIds: chosen.map((item) => idOf(item._id)),
      itemCodes: chosen.map((item) => item.itemCode),
    });
    remaining -= chosen.length;
  }
  return { picks: picks.sort(byCode), shortage: remaining };
};

// Gợi ý cho cả phiếu, món đã gợi ý cho dòng trước thì dòng sau không dùng nữa
export const buildPickSuggestion = (lines, { itemsByVariant = new Map() } = {}) => {
  const usedItems = new Set();
  return (lines || []).map((line) => {
    const variantKey = idOf(line.variantId);
    const items = (itemsByVariant.get(variantKey) || []).filter((item) => !usedItems.has(idOf(item._id)));
    const result = suggestIndividualPicks(items, line.needed);
    result.picks.forEach((pick) => pick.itemIds.forEach((id) => usedItems.add(id)));
    return { detailId: line.detailId, variantId: line.variantId, needed: positive(line.needed), ...result };
  });
};
