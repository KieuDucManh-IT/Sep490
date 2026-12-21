// Kiểm dữ liệu phiếu nhập kho.
const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });
/**
 * Kiểm tra chuỗi có đúng định dạng MongoDB ObjectId 24 ký tự hex hay không
 */
const isObjectId = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
/**
 * Kiểm tra giá trị số lượng nhập kho có phải là số nguyên không âm hay không
 */
const isQuantity = (value) => Number.isInteger(value) && value >= 0;

/**
 * Kiểm tra và chuẩn hóa dữ liệu tạo phiếu nhập kho gồm kho, nhà cung cấp, nhân viên và mặt hàng
 */
export const validateCreateInboundReceipt = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('Dữ liệu phiếu nhập không hợp lệ.');
  }
  if (!isObjectId(payload.locationId)) throw badRequest('Kho/cửa hàng không hợp lệ.');
  if (!isObjectId(payload.supplierId)) throw badRequest('Nhà cung cấp không hợp lệ.');
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    throw badRequest('Phiếu nhập cần ít nhất một mặt hàng.');
  }
  if (!isObjectId(payload.assignedStaffId)) {
    throw badRequest('Cần chỉ định một nhân viên kho để xử lý phiếu.');
  }
  /**
   * Kiểm tra một dòng mặt hàng nhập kho có thiếu biến thể, số lượng dương hoặc đơn giá hợp lệ không
   */
  const isInvalidItem = (item) => !item
    || !isObjectId(item.variantId)
    || !isQuantity(item.quantityExpected)
    || item.quantityExpected === 0
    || !Number.isFinite(item.unitCost)
    || item.unitCost < 0;
  if (payload.items.some(isInvalidItem)) {
    throw badRequest('Mỗi mặt hàng cần biến thể hợp lệ, số lượng nguyên dương và giá nhập không âm.');
  }
  if (payload.items.length > 200) throw badRequest('Phiếu nhập không được vượt quá 200 dòng hàng.');
  if (payload.note != null && (typeof payload.note !== 'string' || payload.note.length > 1000)) {
    throw badRequest('Ghi chú không hợp lệ.');
  }
  return {
    locationId: payload.locationId,
    supplierId: payload.supplierId,
    assignedStaffId: payload.assignedStaffId,
    items: payload.items.map(({
      variantId,
      quantityExpected,
      unitCost,
    }) => ({ variantId, quantityExpected, unitCost })),
    note: String(payload.note || '').trim(),
  };
};

/**
 * Kiểm tra kết quả kiểm nhận từng dòng hàng nhập kho về số lượng thực nhận, hàng hỏng và ghi chú
 */
export const validateReceiptCheck = (payload, detailIds) => {
  if (!Array.isArray(payload?.items) || payload.items.length !== detailIds.length) {
    throw badRequest('Cần ghi nhận đầy đủ tất cả dòng hàng của phiếu.');
  }
  const seen = new Set();
  const items = payload.items.map((item) => {
    if (!isObjectId(item?.detailId) || !detailIds.includes(item.detailId) || seen.has(item.detailId)) {
      throw badRequest('Dòng hàng ghi nhận không hợp lệ hoặc bị lặp.');
    }
    if (
      !isQuantity(item.quantityReceived)
      || !isQuantity(item.quantityDamaged)
      || item.quantityDamaged > item.quantityReceived
    ) {
      throw badRequest('Số lượng nhận/hỏng không hợp lệ; hàng hỏng không thể lớn hơn số lượng nhận.');
    }
    if (item.note != null && (typeof item.note !== 'string' || item.note.length > 500)) {
      throw badRequest('Ghi chú dòng hàng không hợp lệ.');
    }
    seen.add(item.detailId);
    return {
      detailId: item.detailId,
      quantityReceived: item.quantityReceived,
      quantityDamaged: item.quantityDamaged,
      note: String(item.note || '').trim(),
    };
  });
  return items;
};

// Danh sách phân bổ kệ `[{ storageId, quantity }]`: kệ hợp lệ, số nguyên dương, không lặp kệ.
const parseAllocations = (list) => {
  const seenStorage = new Set();
  return list.map((allocation) => {
    if (
      !isObjectId(allocation?.storageId)
      || !isQuantity(allocation.quantity)
      || allocation.quantity === 0
      || seenStorage.has(allocation.storageId)
    ) {
      throw badRequest('Mỗi phân bổ cần một kệ hợp lệ, số lượng nguyên dương và không được lặp kệ.');
    }
    seenStorage.add(allocation.storageId);
    return { storageId: allocation.storageId, quantity: allocation.quantity };
  });
};

// Phân bổ xếp kệ cho từng dòng phiếu nhập.
// - `allocations`: kệ cho phần nhận tốt (thực nhận − hỏng).
// - `damagedAllocations`: kệ cho phần hỏng, bỏ trống nếu dòng không có hàng hỏng.
//   Hàng hỏng cũng sinh món (`unavailable`) và nằm trên kệ như hàng thường.
export const validatePutaway = (payload, detailIds) => {
  if (!Array.isArray(payload?.items) || payload.items.length !== detailIds.length) {
    throw badRequest('Cần phân bổ đầy đủ tất cả dòng hàng của phiếu.');
  }
  const seen = new Set();
  return payload.items.map((item) => {
    if (!isObjectId(item?.detailId) || !detailIds.includes(item.detailId) || seen.has(item.detailId)) {
      throw badRequest('Dòng hàng phân bổ không hợp lệ hoặc bị lặp.');
    }
    if (!Array.isArray(item.allocations)) throw badRequest('Mỗi dòng hàng cần có danh sách vị trí phân bổ.');
    if (item.damagedAllocations != null && !Array.isArray(item.damagedAllocations)) {
      throw badRequest('Danh sách vị trí cho hàng hỏng không hợp lệ.');
    }
    seen.add(item.detailId);
    return {
      detailId: item.detailId,
      allocations: parseAllocations(item.allocations),
      damagedAllocations: parseAllocations(item.damagedAllocations || []),
    };
  });
};

/**
 * Kiểm tra và chuẩn hóa lý do hủy phiếu nhập kho không rỗng và tối đa 500 ký tự
 */
export const validateCancelReason = (payload) => {
  const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.reason : undefined;
  if (raw != null && typeof raw !== 'string') throw badRequest('Lý do hủy phiếu không hợp lệ.');
  const reason = String(raw || '').trim();
  if (!reason) throw badRequest('Vui lòng nhập lý do hủy phiếu.');
  if (reason.length > 500) throw badRequest('Lý do hủy phiếu tối đa 500 ký tự.');
  return { reason };
};

export const RECEIPT_DECISIONS = ['approve', 'recount'];

// Quyết định của quản lý kho với phiếu đã ghi nhận: 'approve' (cho xếp kệ) hoặc 'recount' (kiểm nhận lại).
// 'recount' bắt buộc lý do, tối đa 500 ký tự (đọc `reason`, không có thì đọc `note`).
export const validateReceiptDecision = (payload) => {
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  if (body.decision === 'reject') {
    throw badRequest('Không còn hỗ trợ từ chối phiếu nhập. Hãy dùng "Yêu cầu kiểm nhận lại" hoặc hủy phiếu.');
  }
  if (!RECEIPT_DECISIONS.includes(body.decision)) throw badRequest('Quyết định không hợp lệ.');
  if (body.decision === 'approve') return { decision: 'approve' };
  const raw = body.reason ?? body.recountReason ?? body.note;
  if (raw != null && typeof raw !== 'string') throw badRequest('Lý do kiểm nhận lại không hợp lệ.');
  const reason = String(raw || '').trim();
  if (!reason) throw badRequest('Vui lòng nhập lý do yêu cầu kiểm nhận lại.');
  if (reason.length > 500) throw badRequest('Lý do kiểm nhận lại tối đa 500 ký tự.');
  return { decision: 'recount', reason };
};
