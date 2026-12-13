import api from '../api';

/** Màn tồn kho: lịch sử một mã hàng, sức chứa kho tổng và hiệu quả từng món cho thuê. Chỉ đọc. */
const inventoryInsightService = {
  /** tab: 'movements' | 'maintenance' → { item, entries, total, page, limit, earliestAt?, incomplete? } */
  getItemHistory: async (itemId, { tab = 'movements', page = 1, limit = 10 } = {}) => (
    await api.get(`/warehouse/items/${itemId}/history`, { params: { tab, page, limit } })
  ).data,
  /** → { summary: { locationId, code, name, used }, tree: [{ code, used, maxCapacity, percent, tone, children }] } */
  getCapacity: async () => (await api.get('/warehouse/capacity')).data,
  /** Tab lịch sử thuê (chỉ quản lý kho): from, to (YYYY-MM-DD, bỏ trống là cả đời món), page, limit
   *  → { item, range, metrics, label, rentals: { entries, total, page, limit }, hasEstimatedDates } */
  getItemPerformanceDetail: async (itemId, params) => (
    await api.get(`/warehouse/insights/item-performance/${itemId}`, { params })
  ).data,
};

export default inventoryInsightService;
