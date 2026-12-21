import { createHash } from 'node:crypto';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { calculateDistanceKm } from '../shipping/storeGpsResolver.js';
import { orderError } from '../warehouse/orderStockService.js';
import { assessSaleStock } from './sale-stock.js';
import { getCustomerStock } from '../warehouse/customer-stock-query.js';
import { getBalances, sumByVariantLocation } from '../warehouse/balanceQueryService.js';
import { loadCommittedRentalProtection, sellableQuantity } from './rental-commitment-protection.js';

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
/**
 * Gộp các dòng sản phẩm trùng biến thể và ghi chú rồi sắp xếp cố định danh sách hàng mua
 */
export function normalizeSaleItems(items) {
  const lines = new Map();
  for (const { variantId, quantity, note } of items) {
    const key = JSON.stringify([variantId, note || '']);
    if (!lines.has(key)) lines.set(key, { variantId, quantity: 0, note: note || '' });
    lines.get(key).quantity += quantity;
  }
  return [...lines.values()].sort((a, b) => a.variantId.localeCompare(b.variantId) ||
    (a.note < b.note ? -1 : a.note > b.note ? 1 : 0));
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
/**
 * Tạo mã băm SHA-256 chuẩn hóa từ nội dung đặt mua để kiểm tra trùng lặp yêu cầu
 */
export function salesRequestFingerprint(payload) {
  const { expectedTotalAmount, locationId, paymentMethod, shippingAddress, waitConsent, note } = payload;
  const address = Object.fromEntries(Object.keys(shippingAddress).sort().map(key => [key, shippingAddress[key]]));
  return createHash('sha256').update(JSON.stringify({ expectedTotalAmount, locationId, paymentMethod,
    waitConsent, items: normalizeSaleItems(payload.items), shippingAddress: address, note: note || '' })).digest('hex');
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-009 */
/**
 * Truy vấn danh sách cửa hàng và vị trí kho bán hàng đang hoạt động hợp lệ
 */
async function activeStores(locationId, session) {
  const rows = await InventoryLocation.find({ type: 'store', status: 'active', isDeleted: { $ne: true },
    ...(locationId && { _id: locationId }) })
    .select('name shopId').populate('shopId', 'name address status isDeleted managerId latitude longitude city ward provinceId wardCode')
    .session(session).lean();
  return rows.filter(row => row.shopId?.status === 'ACTIVE' && !row.shopId.isDeleted)
    .map(row => ({ ...row.shopId, name: row.name, locationId: String(row._id) }));
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-011 */
/**
 * Xác định mức độ chờ của đơn mua gồm có sẵn, cần gom hàng hoặc cần bổ sung tồn kho
 */
function waitLevel({ plan, stock }, locationId) {
  if (plan.shortage.length) return 'replenishment';
  return plan.lines.some(line => (stock[line.variantId]?.[locationId] || 0) < line.quantity) ? 'consolidation' : 'none';
}

/**
 * So sánh hai tên khu vực hành chính sau khi chuẩn hóa chữ thường và bỏ khoảng trắng thừa
 */
const sameArea = (a, b) => a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-010 */
/**
 * Xếp hạng mức độ gần khu vực giữa cửa hàng và địa chỉ nhận theo tỉnh thành và phường xã
 */
function areaRank(store, area) {
  const city = store.provinceId && area.provinceId ? store.provinceId === area.provinceId : sameArea(store.city, area.city);
  if (!city) return 2;
  const ward = store.wardCode && area.wardCode ? store.wardCode === area.wardCode : sameArea(store.ward, area.ward);
  return ward ? 0 : 1;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-009
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-010 */
/**
 * Sắp xếp danh sách chi nhánh theo tình trạng sẵn hàng, khoảng cách địa lý hoặc độ khớp khu vực
 */
export function rankSaleBranches(stores, levels, area = {}) {
  const levelMap = levels instanceof Map ? levels : new Map(stores.map(store => [store.locationId, waitLevel(levels, store.locationId)]));
  const rows = stores.map(store => ({
    locationId: store.locationId, name: store.name, address: store.address || '',
    waitLevel: levelMap.get(store.locationId),
    distanceKm: calculateDistanceKm(area.latitude, area.longitude, store.latitude, store.longitude),
    rank: areaRank(store, area),
  }));
  const useDistance = rows.every(row => Number.isFinite(row.distanceKm));
  return rows.sort((a, b) => Number(b.waitLevel === 'none') - Number(a.waitLevel === 'none')
    || (useDistance ? a.distanceKm - b.distanceKm : a.rank - b.rank)
    || a.name.localeCompare(b.name, 'vi')).map(({ rank, ...branch }) => branch);
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-009 */
/**
 * Lấy danh sách chi nhánh tiếp nhận đơn mua kèm mức độ chờ và thứ tự ưu tiên theo khu vực
 */
export async function listSaleBranches({ items, area }) {
  const stores = await activeStores(null, null);
  if (!stores.length) return { branches: [] };
  // Source stores use balances only. A destination may also use individual items if no balance exists.
  const locationIds = stores.map(store => store.locationId);
  const variantIds = [...new Set(items.map(item => item.variantId))];
  const [assessment, localRows, protection, anchorRows] = await Promise.all([
    assessSaleStock({ locationId: locationIds[0], items }),
    getCustomerStock({ locationIds, variantIds }),
    loadCommittedRentalProtection({ locationIds, variantIds }),
    getBalances({ locationIds: [locationIds[0]], variantIds }),
  ]);
  const local = sumByVariantLocation(localRows);
  const anchor = sumByVariantLocation(anchorRows);
  /**
   * Tính số lượng tồn kho khả dụng để bán sau khi trừ phần bảo vệ cho đơn thuê
   */
  const available = (rows, variantId, id) => sellableQuantity(
    rows[variantId]?.byLocation[id]?.available || 0, protection, variantId, id);
  const lines = assessment.plan.lines.map(({ variantId, quantity }) => {
    const sources = { ...assessment.stock[variantId], [locationIds[0]]: available(anchor, variantId, locationIds[0]) };
    const total = Object.values(sources).reduce((sum, value) => sum + value, 0);
    return { variantId, quantity, sources, total };
  });
  const levels = branchWaitLevels(locationIds, lines, (variantId, id) => available(local, variantId, id));
  return { branches: rankSaleBranches(stores, levels, area) };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-011 */
/**
 * Tính mức độ chờ giao hàng của từng chi nhánh dựa trên tồn kho tại chỗ và nguồn gom toàn hệ thống
 */
export function branchWaitLevels(locationIds, lines, localAvailable) {
  const levels = new Map();
  for (const id of locationIds) {
    let level = 'none';
    for (const { variantId, quantity, sources, total } of lines) {
      const here = localAvailable(variantId, id);
      if (here < quantity) level = 'consolidation';
      if (here + total - (sources[id] || 0) < quantity) { level = 'replenishment'; break; }
    }
    levels.set(id, level);
  }
  return levels;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-011
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-012 */
/**
 * Kiểm tra chi nhánh tiếp nhận, đánh giá tồn kho và xác nhận sự đồng ý chờ của khách khi đặt mua
 */
export async function resolveSaleCheckout(payload, session, { preview = false } = {}) {
  const { locationId, items, waitConsent } = payload;
  if (!locationId) throw orderError(400, 'Vui lòng chọn chi nhánh tiếp nhận.', 'ERR_BRANCH_SELECTION_REQUIRED');
  const [branch] = await activeStores(locationId, session);
  if (!branch) throw orderError(422, 'Chi nhánh không còn hoạt động. Vui lòng chọn lại.', 'ERR_BRANCH_UNAVAILABLE');
  const assessment = await assessSaleStock({ locationId, items }, session);
  const level = waitLevel(assessment, locationId);
  const result = { locationId, name: branch.name, waitLevel: level };
  if (preview) return result;
  if ((level === 'replenishment' && waitConsent !== level) || (level === 'consolidation' && waitConsent === 'none')) {
    throw orderError(409, 'Vui lòng xác nhận lại chi nhánh và thời gian chờ trước khi đặt.', 'ERR_NEEDS_CONSOLIDATION', result);
  }
  return { branch, level, assessment };
}
