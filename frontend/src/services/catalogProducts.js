import productService from './productService';

// Include every parameter, including dates, sort and page. Only key order is normalized.
export const catalogQueryKey = (params = {}) => JSON.stringify(Object.keys(params).sort()
  .filter(key => params[key] !== undefined && params[key] !== null && params[key] !== '')
  .map(key => [key, String(params[key])]));

/**
 * Tạo bộ quản lý cache LRU và gộp yêu cầu trùng cho dữ liệu danh mục sản phẩm theo TTL
 */
export const createCatalogResource = ({ load, ttlMs = 30_000, maxEntries = 30, now = Date.now, valid = response => Array.isArray(response?.data) } = {}) => {
  const entries = new Map();
  const pending = new Map();
  /**
   * Kiểm tra và trả về dữ liệu cache còn hạn cho truy vấn danh mục đồng thời cập nhật thứ tự LRU
   */
  const peek = (params = {}) => {
    const key = catalogQueryKey(params);
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now()) { entries.delete(key); return null; }
    entries.delete(key);
    entries.set(key, entry);
    return entry.value;
  };
  return {
    peek,
    /**
     * Lấy dữ liệu danh mục từ cache, gộp request đang chạy hoặc gọi API tải mới và lưu cache theo TTL
     */
    get(params = {}) {
      const key = catalogQueryKey(params);
      const cached = peek(params);
      if (cached) return Promise.resolve(cached);
      if (pending.has(key)) return pending.get(key);
      const task = Promise.resolve().then(() => load(params)).then(response => {
        if (response?.success !== true || !valid(response)) throw new Error('Không thể tải dữ liệu danh mục.');
        const serverExpiry = Number(response.cacheExpiresAt);
        const expiresAt = Math.min(now() + ttlMs, Number.isFinite(serverExpiry) ? serverExpiry : Infinity);
        entries.set(key, { value: response, expiresAt });
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        return response;
      }).finally(() => { pending.delete(key); });
      pending.set(key, task);
      return task;
    },
  };
};

export const catalogProductsResource = createCatalogResource({
  /**
   * Gọi API lấy danh sách sản phẩm ở chế độ hiển thị danh mục theo tham số truy vấn
   */
  load: params => productService.getProducts({ ...params, view: 'catalog' }),
});
export const catalogMetadataResource = createCatalogResource({
  /**
   * Gọi API lấy siêu dữ liệu bộ lọc danh mục sản phẩm
   */
  load: () => productService.getFilterMeta(), ttlMs: 60_000, maxEntries: 1,
  /**
   * Xác nhận phản hồi siêu dữ liệu bộ lọc danh mục có chứa mảng danh mục hợp lệ
   */
  valid: response => Array.isArray(response?.data?.categories),
});
