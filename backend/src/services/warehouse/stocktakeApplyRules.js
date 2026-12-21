// Tính xem mỗi dòng kiểm kê cần xử lý thế nào khi duyệt, không đụng tới DB
// Món có mặt thì giữ nguyên hoặc chuyển về đúng kệ, món cần xử lý thì thành unavailable
// Món không thấy thì ghi mất, món lạ thì nhận lại hoặc tạo mới
// Món nào đã thay đổi trong lúc kiểm thì bỏ qua và ghi lý do

export const COUNT_RESULTS = Object.freeze(['ok', 'needs_service', 'not_found']);
// Món ở các trạng thái này mới được kiểm kê
export const IN_STOCK_STATUSES = Object.freeze(['available', 'reserved', 'unavailable', 'maintenance']);
export const NOT_IN_STOCK_STATUSES = Object.freeze(['disposed', 'renting', 'in_transit', 'sold', 'lost']);

export const OUTCOMES = Object.freeze({
  UNCHANGED: 'unchanged',
  NEEDS_SERVICE: 'needs_service',
  LOST: 'lost',
  FOUND: 'found',
  CREATED: 'created',
  RELOCATED: 'relocated',
  SKIPPED: 'skipped',
});

const STATUS_TEXT = {
  available: 'sẵn sàng', reserved: 'đang giữ', unavailable: 'cần xử lý', maintenance: 'đang giặt/sửa',
  in_transit: 'đang điều chuyển',
  renting: 'đang cho thuê',
  sold: 'đã bán',
  disposed: 'đã thanh lý',
  lost: 'mất',
};
/**
 * Chuyển mã trạng thái món hàng sang nhãn tiếng Việt để hiển thị thông báo kiểm kê
 */
const statusText = (status) => STATUS_TEXT[status] || status || 'không rõ';

/**
 * Trích xuất chuỗi định danh từ đối tượng bản ghi hoặc giá trị ID
 */
const idOf = (value) => String(value?._id ?? value ?? '');
/**
 * So sánh hai định danh có trùng nhau sau khi chuẩn hóa sang chuỗi hay không
 */
const sameId = (left, right) => idOf(left) === idOf(right);
/**
 * Tạo kết quả bỏ qua dòng kiểm kê kèm lý do giải thích
 */
const skip = (reason) => ({ outcome: OUTCOMES.SKIPPED, skippedReason: reason });

// Món giữ cho đơn khách thì kiểm kê không tự nhả, phải đổi món ở đơn trước
const ORDER_HOLDS = Object.freeze(['sale', 'rental']);
/**
 * Kiểm tra món hàng có đang ở trạng thái giữ cho đơn bán hoặc đơn thuê hay không
 */
const heldForOrder = (item) => item.status === 'reserved' && ORDER_HOLDS.includes(item.heldBy?.type);
const ORDER_HOLD_REASON = 'Món đang giữ cho đơn khách (bán / thuê); đổi món ở đơn trước rồi mới xử lý.';

// Lưu lại thông tin món lúc bắt đầu kiểm
export const snapshotOf = (item) => ({
  statusAtStart: item.status,
  locationAtStart: item.locationId?._id ?? item.locationId ?? null,
  storageAtStart: item.storageId?._id ?? item.storageId ?? null,
});

// Món đã thay đổi so với lúc bắt đầu thì trả về lý do
export const changedSinceStart = (detail, item, locationId) => {
  if (!detail.statusAtStart) {
    return 'Dòng không có ảnh chụp lúc bắt đầu kiểm (phiếu bắt đầu trước khi nâng cấp).';
  }
  const startLocation = detail.locationAtStart || locationId;
  const moved = !sameId(item.locationId, startLocation)
    || !sameId(item.storageId || null, detail.storageAtStart || null);
  if (item.status === detail.statusAtStart && !moved) return null;
  const now = moved ? `${statusText(item.status)}, đã đổi vị trí` : statusText(item.status);
  const before = statusText(detail.statusAtStart);
  return `Món đã thay đổi sau khi bắt đầu kiểm (lúc bắt đầu: ${before}, hiện tại: ${now}).`;
};

// Xử lý món có mặt
const planPresent = ({ result, item, from, target }) => {
  const moved = !sameId(target, from);
  const base = { fromStorageId: from, toStorageId: target, moved };
  if (result === 'needs_service') {
    if (heldForOrder(item)) return skip(ORDER_HOLD_REASON);
    if (item.status === 'available') {
      return {
        ...base,
        outcome: OUTCOMES.NEEDS_SERVICE,
        change: { status: 'unavailable', storageId: target },
      };
    }
    if (item.status === 'reserved') {
      return {
        ...base,
        outcome: OUTCOMES.NEEDS_SERVICE,
        releaseHold: true,
        change: { status: 'unavailable', storageId: target, warehouseHold: -1 },
      };
    }
    // Món đang chờ hoặc đang sửa thì kiểm kê không can thiệp
    return { ...base, outcome: OUTCOMES.NEEDS_SERVICE, change: moved ? { storageId: target } : null };
  }
  if (!moved) return { ...base, outcome: OUTCOMES.UNCHANGED, change: null };
  if (item.status === 'reserved') {
    return skip('Món đang được giữ cho phiếu kho hoặc đơn hàng nên không chuyển kệ được; xử lý phiếu / đơn đó trước.');
  }
  return { ...base, outcome: OUTCOMES.RELOCATED, change: { storageId: target } };
};

/**
 * Lập phương án xử lý ghi mất đối với món hàng không tìm thấy khi kiểm kê
 */
const planNotFound = (item, from) => {
  if (item.status === 'maintenance') {
    return skip('Món đang có phiếu giặt/sửa; hủy hoặc hoàn tất phiếu đó trước khi ghi mất.');
  }
  if (heldForOrder(item)) return skip(ORDER_HOLD_REASON);
  const base = { outcome: OUTCOMES.LOST, fromStorageId: from, toStorageId: null, moved: false, movement: -1 };
  if (item.status === 'reserved') {

    return { ...base, releaseHold: true, change: { status: 'lost', warehouseHold: -1 } };
  }
  return { ...base, change: { status: 'lost' } };
};

// Xử lý món lạ đã có mã trong hệ thống
const planExtraItem = ({ detail, item, locationId, target }) => {
  if (detail.countedResult === 'not_found') return skip('Món lạ không thể ghi "Không thấy".');
  if (item.status === 'lost') {
    const status = detail.countedResult === 'needs_service' ? 'unavailable' : 'available';
    return {
      outcome: OUTCOMES.FOUND, fromStorageId: null, toStorageId: target, moved: true, movement: 1,
      change: { status, locationId, storageId: target },
    };
  }
  if (!sameId(item.locationId, locationId) || !IN_STOCK_STATUSES.includes(item.status)) {
    return skip(
      `Mã ${item.itemCode || idOf(item._id)} đang ${statusText(item.status)} ở nơi khác; cần kiểm tra lại.`,
    );
  }
  return null;
};

// Tính cách xử lý cho một dòng, món mới chưa có mã thì item là null
export const planStocktakeLine = (detail, item, { locationId }) => {
  if (!detail.itemId) {
    const target = detail.foundStorageId || detail.storageId;
    if (!target) return skip('Món mới chưa chọn kệ.');
    const status = detail.countedResult === 'needs_service' ? 'unavailable' : 'available';
    return {
      outcome: OUTCOMES.CREATED,
      fromStorageId: null,
      toStorageId: target,
      moved: true,
      movement: 1,
      status,
    };
  }
  if (!item) return skip('Món không còn trong hệ thống.');
  const changed = changedSinceStart(detail, item, locationId);
  if (changed) return skip(changed);
  const from = item.storageId?._id ?? item.storageId ?? null;
  const target = detail.foundStorageId || (detail.isExtra ? detail.storageId : null) || from;
  if (detail.isExtra) {
    const extraPlan = planExtraItem({ detail, item, locationId, target });
    if (extraPlan) return extraPlan;
  }
  if (detail.countedResult === 'not_found') return planNotFound(item, from);
  if (!COUNT_RESULTS.includes(detail.countedResult)) return skip('Dòng chưa có kết quả kiểm.');
  return planPresent({ result: detail.countedResult, item, from, target });
};

// Số hàng thêm hoặc bớt ở từng kệ
export const capacityDeltasOf = (plans) => {
  const rows = [];
  for (const plan of plans) {
    if (plan.outcome === OUTCOMES.SKIPPED) continue;
    if (plan.outcome === OUTCOMES.LOST) rows.push({ storageId: plan.fromStorageId, quantity: -1 });
    else if (plan.outcome === OUTCOMES.CREATED
      || plan.outcome === OUTCOMES.FOUND) rows.push({ storageId: plan.toStorageId, quantity: 1 });
    else if (plan.moved) {
      rows.push({ storageId: plan.fromStorageId, quantity: -1 });
      rows.push({ storageId: plan.toStorageId, quantity: 1 });
    }
  }
  return rows;
};

/**
 * Cộng dồn biến động sức chứa của kệ lên toàn bộ các vị trí cha trong phân cấp
 */
const addToChain = (totals, storageById, storageId, quantity) => {
  let current = storageId ? storageById.get(idOf(storageId)) : null;
  const visited = new Set();
  while (current && !visited.has(idOf(current._id))) {
    const key = idOf(current._id);
    visited.add(key);
    totals.set(key, (totals.get(key) || 0) + quantity);
    current = current.parentStorageId ? storageById.get(idOf(current.parentStorageId)) : null;
  }
};

// Tìm kệ bị vượt sức chứa (tính cả cấp cha), chỉ xét nơi có thêm hàng
export const capacityViolations = (snapshot, deltas) => {
  const changeByStorage = new Map();
  for (const row of deltas) {
    if (row.storageId) addToChain(changeByStorage, snapshot.storageById, row.storageId, row.quantity);
  }
  const violations = [];
  for (const [storageId, change] of changeByStorage) {
    const storage = snapshot.storageById.get(storageId);
    if (change <= 0 || storage?.maxCapacity == null) continue;
    const projected = (snapshot.usedWithAncestors.get(storageId) || 0) + change;
    if (projected > storage.maxCapacity) {
      violations.push({ code: storage.code || storageId, projected, maxCapacity: storage.maxCapacity });
    }
  }
  return violations;
};

// Đếm kết quả kiểm kê để hiển thị
export const summarizeOutcomes = (details) => {
  const summary = { unchanged: 0, needsService: 0, lost: 0, found: 0, relocated: 0, skipped: 0 };
  for (const detail of details || []) {
    const outcome = detail.appliedOutcome;
    if (outcome === OUTCOMES.UNCHANGED) summary.unchanged += 1;
    else if (outcome === OUTCOMES.NEEDS_SERVICE) summary.needsService += 1;
    else if (outcome === OUTCOMES.LOST) summary.lost += 1;
    else if (outcome === OUTCOMES.FOUND || outcome === OUTCOMES.CREATED) summary.found += 1;
    else if (outcome === OUTCOMES.RELOCATED) summary.relocated += 1;
    else if (outcome === OUTCOMES.SKIPPED) summary.skipped += 1;
  }
  return summary;
};

// ----- Kiểm kê → phiếu điều chỉnh -----
// Duyệt kiểm kê KHÔNG đổi tồn: mỗi dòng lệch thành một dòng StockAdjustmentDetail; áp dụng phiếu điều
// chỉnh mới đổi món.

export const ADJUSTMENT_ACTIONS = Object.freeze(['lost', 'create', 'found', 'needs_service', 'relocate']);
const ACTION_BY_OUTCOME = Object.freeze({
  [OUTCOMES.LOST]: 'lost',
  [OUTCOMES.CREATED]: 'create',
  [OUTCOMES.FOUND]: 'found',
  [OUTCOMES.NEEDS_SERVICE]: 'needs_service',
  [OUTCOMES.RELOCATED]: 'relocate',
});
const ACTION_REASON = Object.freeze({
  lost: 'Kiểm kê không thấy món',
  create: 'Món lạ phát hiện khi kiểm kê',
  found: 'Tìm thấy món đang mất khi kiểm kê',
  needs_service: 'Món cần xử lý (giặt / sửa)',
  relocate: 'Món nằm sai kệ',
});
// Số trước, số thay đổi và số sau của dòng điều chỉnh
const QUANTITIES = Object.freeze({
  lost: [1, -1, 0],
  create: [0, 1, 1],
  found: [0, 1, 1],
  needs_service: [1, 0, 1],
  relocate: [1, 0, 1],
});

/**
 * Trả về ID dạng thô của bản ghi hoặc null nếu không có giá trị
 */
const nullableId = (value) => (value?._id ?? value) || null;

// Tạo dòng điều chỉnh, không có gì phải sửa thì trả null
// Lưu lại trạng thái lúc duyệt để lúc áp dụng biết món có bị đổi không
export const adjustmentLineFor = (detail, item, plan) => {
  const action = ACTION_BY_OUTCOME[plan.outcome];
  if (!action) return null;
  const [quantityBefore, quantityChange, quantityAfter] = QUANTITIES[action];
  const base = {
    stocktakeDetailId: detail._id, variantId: detail.variantId, action,
    quantityBefore, quantityChange, quantityAfter, reason: detail.note || ACTION_REASON[action],
  };
  if (action === 'create') {
    return {
      ...base, itemId: null, storageId: plan.toStorageId, toStorageId: plan.toStorageId,
      itemCode: detail.countedItemCode
        || null, serialNumber: detail.countedSerialNumber || null, itemStatus: plan.status || 'available',
      targetStatus: plan.status || 'available',
    };
  }
  if (!plan.change) return null;
  const from = nullableId(item.storageId);
  const target = {
    targetStatus: plan.change.status ?? item.status,
    targetLocationId: nullableId(plan.change.locationId) || nullableId(item.locationId),
    targetStorageId: plan.change.storageId !== undefined ? nullableId(plan.change.storageId) : from,
  };
  return {
    ...base, ...target,
    itemId: item._id, storageId: from, toStorageId: target.targetStorageId,
    itemCode: item.itemCode || null, serialNumber: item.serialNumber || null, itemStatus: target.targetStatus,
    expectedStatus: item.status, expectedLocationId: nullableId(item.locationId), expectedStorageId: from,
    warehouseHold: plan.change.warehouseHold || 0, releaseHold: Boolean(plan.releaseHold),
  };
};

// Dòng này sẽ làm gì với món, dữ liệu cũ thì đoán theo số thay đổi
export const actionOfLine = (line) => line.action || (Number(line.quantityChange) < 0 ? 'lost' : 'create');

// Số hàng thêm hoặc bớt ở từng kệ khi áp dụng điều chỉnh
export const adjustmentCapacityDeltas = (lines) => capacityDeltasOf((lines || []).map((line) => {
  const action = actionOfLine(line);
  const toStorageId = line.toStorageId ?? line.targetStorageId ?? line.storageId ?? null;
  const fromStorageId = line.expectedStorageId ?? line.storageId ?? null;
  if (action === 'lost') return { outcome: OUTCOMES.LOST, fromStorageId };
  if (action === 'create') return { outcome: OUTCOMES.CREATED, toStorageId };
  if (action === 'found') return { outcome: OUTCOMES.FOUND, toStorageId };
  return {
    outcome: OUTCOMES.RELOCATED,
    fromStorageId,
    toStorageId,
    moved: idOf(fromStorageId) !== idOf(toStorageId),
  };
}));
