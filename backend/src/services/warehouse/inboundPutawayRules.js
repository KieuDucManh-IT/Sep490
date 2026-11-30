// Tính toán cho bước xếp hàng nhập lên kệ, không đụng tới DB
// Hàng hỏng cũng xếp lên kệ và chiếm chỗ như hàng thường

const sumQuantity = (rows) => rows.reduce((total, row) => total + (row.quantity || 0), 0);

// Trạng thái của món mới tạo
export const INBOUND_ITEM_STATE = Object.freeze({
  good: Object.freeze({ status: 'available' }),
  damaged: Object.freeze({ status: 'unavailable' }),
});

// Tách số hàng tốt và số hàng hỏng của một dòng
export const receivedParts = (detail) => {
  const received = Math.max(0, Number(detail.quantityReceived) || 0);
  const damaged = Math.min(received, Math.max(0, Number(detail.quantityDamaged) || 0));
  return { good: received - damaged, damaged };
};

// Ghép kệ đã chọn với từng dòng phiếu và kiểm tra tổng số lượng
// Tổng phải khớp với số hàng tốt và số hàng hỏng
export const buildPutawayPlan = (details, allocations, labelOf = (detail) => String(detail.variantId)) => {
  const byDetail = new Map(allocations.map((item) => [String(item.detailId), item]));
  const lines = details.map((detail) => {
    const entry = byDetail.get(String(detail._id)) || {};
    return {
      detail,
      allocations: entry.allocations || [],
      damagedAllocations: entry.damagedAllocations || [],
    };
  });
  for (const line of lines) {
    const parts = receivedParts(line.detail);
    if (sumQuantity(line.allocations) !== parts.good) {
      throw Object.assign(
        new Error(
          `Tổng số lượng phân bổ cho ${labelOf(line.detail)} `
        + `phải bằng số lượng hàng đạt chất lượng (${parts.good}).`,
        ),
        { statusCode: 400 },
      );
    }
    if (sumQuantity(line.damagedAllocations) !== parts.damaged) {
      throw Object.assign(
        new Error(
          `Tổng số lượng phân bổ hàng hỏng cho ${labelOf(line.detail)} `
        + `phải bằng số lượng hỏng (${parts.damaged}).`,
        ),
        { statusCode: 400 },
      );
    }
  }
  const toStore = lines.flatMap((line) => [
    ...line.allocations.map((allocation) => ({ detail: line.detail, ...allocation, damaged: false })),
    ...line.damagedAllocations.map((allocation) => ({ detail: line.detail, ...allocation, damaged: true })),
  ]);
  return { lines, toStore };
};

// Chuẩn bị dữ liệu món mới cho một kệ
export const inboundItemDocs = ({ line, locationId, itemCodes }) => {
  const state = line.damaged ? INBOUND_ITEM_STATE.damaged : INBOUND_ITEM_STATE.good;
  return itemCodes.slice(0, line.quantity).map((itemCode) => ({
    variantId: line.detail.variantId,
    locationId,
    storageId: line.storageId,
    inboundReceiptDetail: line.detail._id,
    itemCode,
    ...state,
  }));
};
