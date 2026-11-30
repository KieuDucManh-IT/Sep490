// Các hàm hỗ trợ chọn dòng kiểm kê, không đụng tới DB

// Khóa theo biến thể và vị trí
export const stocktakePairKey = (variantId, storageId) =>
  `${String(variantId?._id || variantId || '')}|${String(storageId?._id || storageId || '')}`;

// Chỉ giữ các dòng đã chọn, không chọn gì thì lấy hết
export const filterRowsByLines = (rows, lines) => {
  if (!Array.isArray(lines) || !lines.length) return rows;
  const wanted = new Set(lines.map((line) => stocktakePairKey(line.variantId, line.storageId)));
  return rows.filter((row) => wanted.has(stocktakePairKey(row.variantId, row.storageId)));
};

// Gom các món cùng biến thể và vị trí lại để xem trước
export const groupRowsToPairs = (rows) => {
  const pairs = new Map();
  for (const row of rows) {
    const key = stocktakePairKey(row.variantId, row.storageId);
    if (!pairs.has(key)) {
      pairs.set(key, {
        variantId: String(row.variantId),
        storageId: row.storageId ? String(row.storageId) : null,
        systemQuantity: 0,
      });
    }
    pairs.get(key).systemQuantity += Number(row.systemQuantity) || 0;
  }
  return [...pairs.values()];
};

// Tìm các dòng nằm ngoài phạm vi kiểm kê
export const pairsOutOfScope = (lines, {
  variantIds = null,
  storageIds = null,
} = {}) => lines.filter((line) => {
  if (variantIds && !variantIds.has(String(line.variantId))) return true;
  if (storageIds && !storageIds.has(String(line.storageId || ''))) return true;
  return false;
});
