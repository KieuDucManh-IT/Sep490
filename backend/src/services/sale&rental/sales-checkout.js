import { createHash } from 'node:crypto';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { calculateDistanceKm } from '../shipping/storeGpsResolver.js';
import { orderError } from '../warehouse/orderStockService.js';
import { assessSaleStock } from './sale-stock.js';

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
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

/** Fingerprint only the validated customer snapshot, never the server's revised route.
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
export function salesRequestFingerprint(payload) {
  const { expectedTotalAmount, locationId, paymentMethod, shippingAddress, waitConsent, note } = payload;
  const address = Object.fromEntries(Object.keys(shippingAddress).sort().map(key => [key, shippingAddress[key]]));
  return createHash('sha256').update(JSON.stringify({ expectedTotalAmount, locationId, paymentMethod,
    waitConsent, items: normalizeSaleItems(payload.items), shippingAddress: address, note: note || '' })).digest('hex');
}

const sameArea = (a, b) => a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const sameCity = (store, address) => store.provinceId && address.provinceId
  ? store.provinceId === address.provinceId : sameArea(store.city, address.city);

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-009
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-010 */
export function chooseSaleBranch(stores, stock, items, address, locationId) {
  if (!stores.length) throw orderError(422, 'Không có chi nhánh đang hoạt động.', 'ERR_BRANCH_UNAVAILABLE');
  const needed = new Map();
  for (const item of items) needed.set(item.variantId, (needed.get(item.variantId) || 0) + item.quantity);
  const enough = stores.filter(store => [...needed].every(([variant, qty]) => (stock[variant]?.[store.locationId] || 0) >= qty));
  let candidates = enough.length ? enough : stores;
  const ranked = candidates.map(store => ({ store, km: calculateDistanceKm(address.latitude, address.longitude, store.latitude, store.longitude) }));
  if (ranked.every(row => Number.isFinite(row.km))) {
    const min = Math.min(...ranked.map(row => row.km));
    candidates = ranked.filter(row => row.km === min).map(row => row.store);
  } else {
    const city = candidates.filter(store => sameCity(store, address));
    const ward = city.filter(store => store.wardCode && address.wardCode
      ? store.wardCode === address.wardCode : sameArea(store.ward, address.ward));
    if (ward.length || city.length) candidates = ward.length ? ward : city;
  }
  const selected = candidates.find(store => store.locationId === locationId);
  if (candidates.length > 1 && !selected) {
    throw orderError(409, 'Vui lòng chọn chi nhánh tiếp nhận.', 'ERR_BRANCH_SELECTION_REQUIRED', {
      branches: candidates.map(({ locationId, name }) => ({ locationId, name })),
    });
  }
  return selected || candidates[0];
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-011
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-012 */
export async function resolveSaleCheckout(payload, session, { preview = false } = {}) {
  const { locationId, items, shippingAddress, waitConsent } = payload;
  const rows = await InventoryLocation.find({ type: 'store', status: 'active', isDeleted: { $ne: true } })
    .select('name shopId').populate('shopId', 'name status isDeleted managerId latitude longitude city ward provinceId wardCode')
    .session(session).lean();
  const stores = rows.filter(row => row.shopId?.status === 'ACTIVE' && !row.shopId.isDeleted)
    .map(row => ({ ...row.shopId, name: row.name, locationId: String(row._id) }));
  const original = stores.find(store => store.locationId === locationId);
  const initial = original || stores[0];
  if (!initial) throw orderError(422, 'Không có chi nhánh đang hoạt động.', 'ERR_BRANCH_UNAVAILABLE');
  const { stock, plan } = await assessSaleStock({ locationId: initial.locationId, items }, session);
  const branch = chooseSaleBranch(stores, stock, items, shippingAddress, locationId);
  const level = plan.shortage.length ? 'replenishment' : plan.lines.some(line =>
    (stock[line.variantId]?.[branch.locationId] || 0) < line.quantity) ? 'consolidation' : 'none';
  if (preview) return { locationId: branch.locationId, name: branch.name, waitLevel: level };
  const changed = branch.locationId !== locationId;
  const distance = store => calculateDistanceKm(shippingAddress.latitude, shippingAddress.longitude, store?.latitude, store?.longitude);
  const longerOrUnknown = changed && (!original || distance(original) == null || distance(branch) == null || distance(branch) > distance(original));
  if (longerOrUnknown || (level === 'replenishment' && waitConsent !== level) || (level === 'consolidation' && waitConsent === 'none')) {
    throw orderError(409, 'Vui lòng xác nhận lại chi nhánh và thời gian chờ trước khi đặt.',
      longerOrUnknown ? 'ERR_BRANCH_CHANGED' : 'ERR_NEEDS_CONSOLIDATION',
      { locationId: branch.locationId, name: branch.name, waitLevel: level });
  }
  return { branch, level };
}
