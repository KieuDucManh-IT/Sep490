import api from '../api';

const inventoryReportService = {
  /**
   * Lấy báo cáo tồn kho tổng hợp theo bộ lọc
   */
  get: async (filters = {}) => (await api.get('/warehouse/reports/inventory', { params: filters })).data,
  // TASK-016 C4: mặc định ẩn món sold / disposed / lost; `statuses` (vd 'sold') để xem riêng.
  getItemDetails: async ({ locationId, storageId, variantId, productId, itemLevel, availableOnly, statuses }) => (await api.get('/warehouse/reports/inventory/details', { params: { locationId, storageId: storageId || 'none', variantId, productId, itemLevel, availableOnly, statuses: statuses || undefined } })).data,
  /**
   * Lấy báo cáo tồn kho của chi nhánh theo mã chi nhánh
   */
  getBranchInventory: async ({ branchId } = {}) => (await api.get('/warehouse/reports/branch/inventory', { params: branchId ? { branchId } : {} })).data,
  /**
   * Lấy danh sách chi tiết từng món hàng tồn kho tại chi nhánh
   */
  getBranchItemDetails: async ({ branchId, storageId, variantId, productId, itemLevel, statuses }) => (await api.get('/warehouse/reports/branch/inventory/details', { params: { branchId, storageId: storageId || 'none', variantId, productId, itemLevel, statuses: statuses || undefined } })).data,
  /** Khả dụng tại chi nhánh của nhiều biến thể → Map<variantId, number> (một lần gọi). */
  getBranchAvailability: async ({ branchId, variantIds = [] } = {}) => {
    if (!variantIds.length) return new Map();
    const data = (await api.get('/warehouse/reports/branch/availability', {
      params: { ...(branchId ? { branchId } : {}), variantIds: variantIds.join(',') },
    })).data;
    return new Map(Object.entries(data?.availability || {}).map(([id, value]) => [id, Number(value) || 0]));
  },
};

export default inventoryReportService;
