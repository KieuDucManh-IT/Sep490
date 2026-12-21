// Kiểm dữ liệu điều phối gom hàng và bước chi nhánh lấy xác nhận phiếu
const badRequest = (message) => Object.assign(new Error(message), { status: 400, statusCode: 400 });
/**
 * Kiểm tra giá trị đầu vào có phải là object hợp lệ và không phải mảng hay không
 */
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/**
 * Kiểm tra và chuẩn hóa chuỗi MongoDB ObjectId 24 ký tự hex cho điều phối gom hàng
 */
const objectId = (value, label) => {
  const id = String(value || '');
  if (!/^[a-f\d]{24}$/i.test(id)) throw badRequest(`${label} không hợp lệ.`);
  return id;
};
/**
 * Ép kiểu và kiểm tra số lượng điều phối phải là số nguyên từ 0 trở lên
 */
const integer = (value, label) => {
  const number = Number(value);
  if (value === '' || value == null || !Number.isInteger(number) || number < 0) {
    throw badRequest(`${label} phải là số nguyên từ 0 trở lên.`);
  }
  return number;
};

// Quản lý kho xác nhận: allocations là [{ variantId, fromLocationId, quantity }]
// Dòng nhập NCC của yêu cầu bổ sung gửi sourceType 'supplier' và không có fromLocationId
export const validateDispatchConfirm = (payload) => {
  if (!isObject(payload) || !Array.isArray(payload.allocations)) {
    throw badRequest('Dữ liệu điều phối không hợp lệ.');
  }
  const allocations = payload.allocations.map((row) => {
    if (!isObject(row)) throw badRequest('Dòng điều phối không hợp lệ.');
    const supplier = row.sourceType === 'supplier';
    return {
      variantId: objectId(row.variantId, 'Biến thể'),
      fromLocationId: supplier ? null : objectId(row.fromLocationId, 'Nơi lấy hàng'),
      sourceType: supplier ? 'supplier' : 'location',
      quantity: integer(row.quantity, 'Số lượng lấy'),
    };
  });
  const keys = allocations.map((row) => `${row.fromLocationId || 'supplier'}|${row.variantId}`);
  if (new Set(keys).size !== keys.length) throw badRequest('Mỗi nơi lấy chỉ được nhập một lần cho một mẫu.');
  return { allocations };
};

// Chi nhánh lấy xác nhận (kèm số giao được từng dòng) hoặc từ chối cả phiếu
export const validateSourceDecision = (payload) => {
  if (!isObject(payload) || !['confirm', 'reject'].includes(payload.decision)) {
    throw badRequest('Quyết định không hợp lệ.');
  }
  if (payload.reason != null && typeof payload.reason !== 'string') throw badRequest('Lý do không hợp lệ.');
  const reason = String(payload.reason || '').trim();
  if (reason.length > 500) throw badRequest('Lý do tối đa 500 ký tự.');
  if (payload.decision === 'reject') return { decision: 'reject', items: [], reason };
  if (!Array.isArray(payload.items) || !payload.items.length) {
    throw badRequest('Cần nhập số giao được cho các dòng của phiếu.');
  }
  const items = payload.items.map((item) => {
    if (!isObject(item)) throw badRequest('Dòng xác nhận không hợp lệ.');
    return {
      detailId: objectId(item.detailId, 'Dòng điều chuyển'),
      quantityApproved: integer(item.quantityApproved, 'Số giao được'),
    };
  });
  if (new Set(items.map((item) => item.detailId)).size !== items.length) {
    throw badRequest('Dòng xác nhận bị trùng.');
  }
  return { decision: 'confirm', items, reason };
};
