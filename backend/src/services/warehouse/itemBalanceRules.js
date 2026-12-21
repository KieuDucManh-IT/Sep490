// Quy định món ở trạng thái nào thì tính vào cột nào của tồn kho
// Món còn trong kho tính vào onHand, hàng hỏng hoặc đang sửa tính thêm vào unavailable
// Món phiếu kho giữ và hàng khách đặt tính vào reserved, đang cho thuê tính vào renting
// Món đang vận chuyển, đã bán, thanh lý hoặc mất thì không tính
import { appError } from './shared/errors.js';

export const ON_HAND_STATUSES = Object.freeze(['available', 'reserved', 'unavailable', 'maintenance']);
export const UNAVAILABLE_STATUSES = Object.freeze(['unavailable', 'maintenance']);
export const OFF_HAND_STATUSES = Object.freeze(['in_transit', 'renting', 'disposed', 'sold', 'lost']);
export const BALANCE_FIELDS = Object.freeze([
  'quantityOnHand',
  'quantityReserved',
  'quantityUnavailable',
  'quantityRenting',
]);

// Lấy id dạng chuỗi
export const idOf = (value) => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object' && value._id && value._id !== value) return String(value._id);
  return String(value);
};

// Một món được tính vào những cột nào, trạng thái lạ thì báo lỗi
export const bucketOf = (status) => {
  if (ON_HAND_STATUSES.includes(status)) {
    return { onHand: 1, unavailable: UNAVAILABLE_STATUSES.includes(status) ? 1 : 0, renting: 0 };
  }
  if (status === 'renting') return { onHand: 0, unavailable: 0, renting: 1 };
  if (OFF_HAND_STATUSES.includes(status)) return { onHand: 0, unavailable: 0, renting: 0 };
  throw appError(`Trạng thái món hàng không hợp lệ: ${status}.`, 400);
};

/**
 * Tạo khóa định danh dòng tồn kho từ mã kho, mã vị trí lưu trữ và mã biến thể
 */
export const balanceKey = ({ locationId, storageId, variantId }) =>
  `${idOf(locationId)}|${idOf(storageId)}|${idOf(variantId)}`;

/**
 * Khởi tạo đối tượng dòng biến động tồn kho với các bộ đếm số lượng ban đầu bằng 0
 */
const emptyLine = ({ locationId, storageId, variantId }) => ({
  locationId, storageId: storageId ?? null, variantId,
  inc: { quantityOnHand: 0, quantityReserved: 0, quantityUnavailable: 0, quantityRenting: 0 },
});

/**
 * Cộng dồn lượng biến động vào đúng trường số lượng của dòng tồn kho tương ứng
 */
const addTo = (lines, ref, field, amount) => {
  if (!amount) return;
  const key = balanceKey(ref);
  if (!lines.has(key)) lines.set(key, emptyLine(ref));
  lines.get(key).inc[field] += amount;
};

/**
 * Phân bổ biến động tồn kho theo trạng thái món hàng vào các cột khả dụng, không khả dụng và đang thuê
 */
const addBucket = (lines, state, sign) => {
  const bucket = bucketOf(state.status);
  addTo(lines, state, 'quantityOnHand', sign * bucket.onHand);
  addTo(lines, state, 'quantityUnavailable', sign * bucket.unavailable);
  // Chi nhánh không chia kệ nên hàng đang thuê ghi vào dòng không có kệ
  addTo(lines, { ...state, storageId: null }, 'quantityRenting', sign * bucket.renting);
};

/**
 * Lọc bỏ các trường số lượng bằng 0 và các dòng biến động tồn kho rỗng
 */
const compactLines = (lines) => [...lines.values()]
  .map((line) => ({
    ...line,
    inc: Object.fromEntries(Object.entries(line.inc).filter(([, value]) => value !== 0)),
  }))
  .filter((line) => Object.keys(line.inc).length > 0);

// Tính tồn thay đổi bao nhiêu khi các món đổi trạng thái hoặc vị trí
// Không có trước nghĩa là món mới tạo, không có sau nghĩa là món bị xóa
// Có thể truyền thêm việc phiếu kho giữ hoặc nhả món
export const computeBalanceDeltas = (beforeStates = [], afterStates = [], holds = []) => {
  if (beforeStates.length !== afterStates.length) {
    throw new Error('computeBalanceDeltas: beforeStates và afterStates phải cùng độ dài.');
  }
  const lines = new Map();
  for (let index = 0; index < beforeStates.length; index += 1) {
    const before = beforeStates[index];
    const after = afterStates[index];
    const hold = Number(holds[index] || 0);
    if (![-1, 0, 1].includes(hold)) throw appError('warehouseHold chỉ nhận +1, -1 hoặc 0.', 400);
    if (before && after && idOf(before.variantId) !== idOf(after.variantId)) {
      throw appError('Không thể đổi biến thể của món hàng.', 400);
    }
    if (before) addBucket(lines, before, -1);
    if (after) addBucket(lines, after, 1);
    if (hold === 1) {
      if (!after || after.status !== 'reserved') {
        throw appError('Phiếu kho chỉ giữ được món ở trạng thái reserved.', 400);
      }
      addTo(lines, after, 'quantityReserved', 1);
    } else if (hold === -1) {
      if (!before || before.status !== 'reserved') {
        throw appError('Phiếu kho chỉ nhả được món đang ở trạng thái reserved.', 400);
      }
      addTo(lines, before, 'quantityReserved', -1);
    }
  }
  return compactLines(lines);
};

// Gộp thêm các thay đổi không gắn với món nào, ví dụ nhả hàng khách đặt
export const mergeBalanceDeltas = (...groups) => {
  const lines = new Map();
  for (const group of groups) {
    for (const row of group || []) {
      const inc = row.inc
        || Object.fromEntries(
          BALANCE_FIELDS.filter((field) => row[field]).map((field) => [field, row[field]]),
        );
      for (const [field, amount] of Object.entries(inc)) {
        if (!BALANCE_FIELDS.includes(field)) throw appError(`Cột balance không hợp lệ: ${field}.`, 400);
        addTo(lines, row, field, Number(amount) || 0);
      }
    }
  }
  return compactLines(lines);
};

// Kiểm tra dòng tồn có hợp lý không, sai thì trả về câu báo lỗi
export const checkBalanceInvariant = (row) => {
  /**
   * Đọc và chuẩn hóa giá trị số của một trường tồn kho từ dòng dữ liệu
   */
  const value = (field) => Number(row?.[field] || 0);
  const negative = BALANCE_FIELDS.filter((field) => value(field) < 0);
  if (negative.length) {
    return `Tồn kho không được âm (${negative.map((field) => `${field} = ${value(field)}`).join(', ')}).`;
  }
  if (value('quantityOnHand') < value('quantityReserved') + value('quantityUnavailable')) {
    return `Tồn thực tế (${value('quantityOnHand')}) nhỏ hơn số đang giữ (${value('quantityReserved')}) `
      + `cộng số không khả dụng (${value('quantityUnavailable')}).`;
  }
  return null;
};

// Dòng tồn sai thì báo lỗi luôn
export const assertBalanceInvariant = (row, label = '') => {
  const message = checkBalanceInvariant(row);
  if (message) {
    throw appError(
      `${label
        ? `${label}: `
        : ''}${message} Thao tác đã bị hủy, vui lòng tải lại hoặc báo quản lý kho đối soát tồn.`,
      409,
    );
  }
  return row;
};

// Thử cộng phần thay đổi vào tồn xem có lỗi không, dùng khi viết test
export const applyBalanceDeltas = (rowsByKey, deltas) => {
  const next = new Map([...rowsByKey].map(([key, row]) => [key, { ...row }]));
  for (const delta of deltas) {
    const key = balanceKey(delta);
    const row = next.get(key)
      || {
        locationId: delta.locationId,
        storageId: delta.storageId ?? null,
        variantId: delta.variantId,
        quantityOnHand: 0,
        quantityReserved: 0,
        quantityUnavailable: 0,
        quantityRenting: 0,
      };
    for (const [field, amount] of Object.entries(delta.inc)) row[field] = Number(row[field] || 0) + amount;
    next.set(key, row);
  }
  for (const delta of deltas) assertBalanceInvariant(next.get(balanceKey(delta)));
  return next;
};

// Đối soát (thuần)

// Tính tồn mong đợi từ số món, số đang giữ và số khách đặt
export const computeExpectedBalances = ({ statusCounts = [], heldCounts = [], orderReserved = [] } = {}) => {
  const lines = new Map();
  for (const row of statusCounts) {
    const count = Number(row.count || 0);
    if (!count) continue;
    const bucket = bucketOf(row.status);
    addTo(lines, row, 'quantityOnHand', bucket.onHand * count);
    addTo(lines, row, 'quantityUnavailable', bucket.unavailable * count);
    addTo(lines, { ...row, storageId: null }, 'quantityRenting', bucket.renting * count);
    // Món đã rời kho thì không tạo dòng trống
  }
  for (const row of heldCounts) addTo(lines, row, 'quantityReserved', Number(row.count || 0));
  for (const row of orderReserved) {
    addTo(lines, { ...row, storageId: null }, 'quantityReserved', Number(row.quantity || 0));
  }
  const expected = new Map();
  for (const [key, line] of lines) {
    expected.set(key, {
      locationId: line.locationId,
      storageId: line.storageId,
      variantId: line.variantId,
      ...line.inc,
    });
  }
  return expected;
};

// So tồn mong đợi với tồn đang lưu, trả về các dòng lệch cần sửa hoặc xóa
export const diffBalances = (expectedByKey, actualRows, fields = [
  'quantityOnHand',
  'quantityReserved',
  'quantityUnavailable',
]) => {
  const actualByKey = new Map();
  for (const row of actualRows) {
    const key = balanceKey(row);
    const current = actualByKey.get(key);
    // Bình thường không trùng, cộng lại để nếu có trùng thì vẫn thấy
    if (current) for (const field of fields) {
      current[field] = Number(current[field] || 0) + Number(row[field] || 0);
    }
    else actualByKey.set(key, { ...row });
  }
  const keys = new Set([...expectedByKey.keys(), ...actualByKey.keys()]);
  const mismatches = [];
  const upserts = [];
  const deletes = [];
  for (const key of [...keys].sort()) {
    const expected = expectedByKey.get(key);
    const actual = actualByKey.get(key);
    const ref = expected || actual;
    /**
     * Lấy giá trị số của một trường tồn kho kỳ vọng khi đối soát chênh lệch
     */
    const expectedValue = (field) => Number(expected?.[field] || 0);
    /**
     * Lấy giá trị số của một trường tồn kho thực tế khi đối soát chênh lệch
     */
    const actualValue = (field) => Number(actual?.[field] || 0);
    const changed = fields.filter((field) => expectedValue(field) !== actualValue(field));
    for (const field of changed) {
      mismatches.push({
        key,
        locationId: ref.locationId,
        storageId: ref.storageId ?? null,
        variantId: ref.variantId,
        field,
        actual: actualValue(field),
        expected: expectedValue(field),
      });
    }
    const allZero = fields.every((field) => expectedValue(field) === 0);
    if (allZero) {
      if (actual) deletes.push(key);
      continue;
    }
    if (changed.length || !actual) {
      upserts.push({
        key,
        locationId: ref.locationId,
        storageId: ref.storageId ?? null,
        variantId: ref.variantId,
        set: Object.fromEntries(fields.map((field) => [field, expectedValue(field)])),
      });
    }
  }
  return { mismatches, upserts, deletes };
};
