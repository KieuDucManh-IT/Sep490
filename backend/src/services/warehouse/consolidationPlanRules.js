// Lập kế hoạch gom hàng cho đơn đặt vượt tồn của chi nhánh giao, hàm thuần không đụng DB
// Mỗi biến thể lấy theo thứ tự: chi nhánh giao, kho tổng, chi nhánh khác đủ hàng gần nhất,
// không ai đủ thì lấy chi nhánh nhiều hàng nhất rồi xét lại cho phần còn thiếu
import { calculateDistanceKm } from '../shipping/storeGpsResolver.js';

/**
 * Trích xuất chuỗi ID từ đối tượng có trường _id hoặc giá trị ID trực tiếp
 */
const idOf = (value) => String(value?._id ?? value ?? '');

// Gộp các dòng cùng biến thể, bỏ dòng số lượng không dương
const mergeLines = (lines) => {
  const byVariant = new Map();
  for (const line of lines) {
    const quantity = Number(line.quantity) || 0;
    if (quantity <= 0) continue;
    const key = idOf(line.variantId);
    byVariant.set(key, (byVariant.get(key) || 0) + quantity);
  }
  return [...byVariant].map(([variantId, quantity]) => ({ variantId, quantity }));
};

// Khoảng cách từ chi nhánh giao tới một nơi, thiếu tọa độ thì coi là xa nhất
const distanceFrom = (delivery) => (location) => {
  const from = delivery || {};
  const km = calculateDistanceKm(from.latitude, from.longitude, location.latitude, location.longitude);
  return km == null ? Infinity : km;
};

// So hai nơi theo khoảng cách, bằng nhau thì ưu tiên nơi đã được chọn cho biến thể khác
const byDistance = (distanceOf, chosen) => (a, b) => distanceOf(a) - distanceOf(b)
  || Number(chosen.has(b.locationId)) - Number(chosen.has(a.locationId))
  || a.locationId.localeCompare(b.locationId);

// So hai nơi theo số hàng còn lại, bằng nhau thì ưu tiên nơi đã chọn rồi tới nơi gần hơn
const byStock = (left, distanceOf, chosen) => (a, b) => left(b) - left(a)
  || Number(chosen.has(b.locationId)) - Number(chosen.has(a.locationId))
  || distanceOf(a) - distanceOf(b)
  || a.locationId.localeCompare(b.locationId);

// Gom các nguồn ngoài chi nhánh giao thành phiếu chuyển, mỗi nơi lấy một phiếu
const groupTransfers = (planned, deliveryId) => {
  const byLocation = new Map();
  for (const line of planned) {
    for (const source of line.sources) {
      if (source.locationId === deliveryId) continue;
      if (!byLocation.has(source.locationId)) byLocation.set(source.locationId, []);
      byLocation.get(source.locationId).push({ variantId: line.variantId, quantity: source.quantity });
    }
  }
  return [...byLocation].map(([fromLocationId, items]) => ({ fromLocationId, items }));
};

// stock có dạng { [variantId]: { [locationId]: số khả dụng } }, đã trừ hàng đang giữ
// locations gồm { locationId, type: 'warehouse' | 'store', latitude, longitude }
export const buildConsolidationPlan = ({ lines = [], deliveryLocationId, stock = {}, locations = [] }) => {
  const deliveryId = idOf(deliveryLocationId);
  const places = locations.map((location) => ({ ...location, locationId: idOf(location.locationId) }));
  const delivery = places.find((place) => place.locationId === deliveryId);
  const central = places.filter((place) => place.type === 'warehouse');
  const stores = places.filter((place) => place.type === 'store' && place.locationId !== deliveryId);
  const distanceOf = distanceFrom(delivery);
  const chosen = new Set();
  const planned = [];
  const shortage = [];

  for (const { variantId, quantity } of mergeLines(lines)) {
    const available = { ...(stock[variantId] || {}) };
    /**
     * Lấy số lượng tồn khả dụng còn lại tại vị trí kho và chặn dưới bằng 0
     */
    const left = (place) => Math.max(0, Number(available[place.locationId]) || 0);
    const sources = [];
    let remaining = quantity;
    /**
     * Trích lấy hàng từ kho nguồn, cập nhật tồn còn lại và tập kho đã chọn
     */
    const take = (place, wanted) => {
      const amount = Math.min(wanted, left(place));
      if (amount <= 0) return;
      sources.push({ locationId: place.locationId, quantity: amount });
      available[place.locationId] = left(place) - amount;
      remaining -= amount;
      if (place.locationId !== deliveryId) chosen.add(place.locationId);
    };

    take({ locationId: deliveryId }, remaining);
    for (const place of central) take(place, remaining);
    while (remaining > 0) {
      const withStock = stores.filter((place) => left(place) > 0);
      if (!withStock.length) break;
      const enough = withStock.filter((place) => left(place) >= remaining);
      const pick = enough.length
        ? enough.sort(byDistance(distanceOf, chosen))[0]
        : withStock.sort(byStock(left, distanceOf, chosen))[0];
      take(pick, remaining);
    }

    planned.push({ variantId, quantity, sources });
    if (remaining > 0) shortage.push({ variantId, missing: remaining, maxQuantity: quantity - remaining });
  }

  const transfers = groupTransfers(planned, deliveryId);
  return { lines: planned, transfers, needsConsolidation: transfers.length > 0, shortage };
};
