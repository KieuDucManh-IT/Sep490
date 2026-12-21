import { Category } from '../../models/masterdata/Category.js';
import { Product } from '../../models/masterdata/Product.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { customerVisibleProductFilter } from './productPricing.js';

/**
 * Tổng hợp số lượng sản phẩm hiển thị với khách theo từng danh mục, kích cỡ, màu sắc và tình trạng
 */
export const loadCatalogMetadata = async () => {
  const [categories, products, variants] = await Promise.all([
    Category.find({ status: { $nin: ['inactive', 'INACTIVE'] }, isDeleted: { $ne: true } }).select('_id name').lean(),
    Product.find(customerVisibleProductFilter())
      .select('_id categoryId category sizes colors condition').populate('categoryId', 'name')
      .lean(),
    ProductVariant.find({ status: { $nin: ['inactive', 'INACTIVE'] }, isDeleted: { $ne: true } }).select('productId size color').lean(),
  ]);
  // Chỉ đếm biến thể của sản phẩm khách nhìn thấy (TASK-008).
  const visibleProductIds = new Set(products.map((p) => String(p._id)));
  const visibleVariants = variants.filter((v) => visibleProductIds.has(String(v.productId)));

  const categoryCounts = {};
  categories.forEach((cat) => {
    if (cat?.name) {
      categoryCounts[cat.name] = 0;
    }
  });

  const sizeCounts = {};
  const colorCounts = {};
  const conditionCounts = {};

  products.forEach((p) => {
    // Đếm theo danh mục
    const populatedCategories = Array.isArray(p.categoryId) ? p.categoryId : p.categoryId ? [p.categoryId] : [];
    if (populatedCategories.length) {
      populatedCategories.forEach((category) => {
        if (category?.name) categoryCounts[category.name] = (categoryCounts[category.name] || 0) + 1;
      });
    } else if (p.category && Array.isArray(p.category)) {
      p.category.forEach((c) => {
        if (c) categoryCounts[c] = (categoryCounts[c] || 0) + 1;
      });
    }

    // Đếm theo kích cỡ
    if (Array.isArray(p.sizes)) {
      p.sizes.forEach((s) => {
        if (s) {
          const sz = String(s).toUpperCase();
          sizeCounts[sz] = (sizeCounts[sz] || 0) + 1;
        }
      });
    }

    // Đếm theo màu sắc
    if (Array.isArray(p.colors)) {
      p.colors.forEach((c) => {
        if (c) {
          colorCounts[c] = (colorCounts[c] || 0) + 1;
        }
      });
    }

    // Đếm theo tình trạng
    if (p.condition) {
      conditionCounts[p.condition] = (conditionCounts[p.condition] || 0) + 1;
    }
  });

  // Bổ sung kích cỡ và màu sắc từ bảng ProductVariant
  visibleVariants.forEach((v) => {
    if (v.size) {
      const sz = String(v.size).toUpperCase();
      sizeCounts[sz] = (sizeCounts[sz] || 0) + 1;
    }
    if (v.color) {
      colorCounts[v.color] = (colorCounts[v.color] || 0) + 1;
    }
  });

  return {
    success: true,
    data: {
      categories: categories.map((c) => ({
        _id: c._id,
        name: c.name,
        count: categoryCounts[c.name] || 0,
      })),
      categoryCounts,
      sizeCounts,
      colorCounts,
      conditionCounts,
      totalProducts: products.length,
    },
  };
};

/** One public metadata key, with in-flight coalescing and no cached failures. */
export const createCatalogMetadataCache = ({ load = loadCatalogMetadata, now = Date.now, ttlMs = 60_000 } = {}) => {
  let cached = null;
  let pending = null;
  return {
    /**
     * Lấy metadata danh mục từ bộ nhớ đệm 60 giây hoặc gộp các yêu cầu tải song song đang chờ
     */
    get() {
      if (cached && cached.cacheExpiresAt > now()) return Promise.resolve(cached);
      if (pending) return pending;
      pending = Promise.resolve().then(load).then(payload => {
        cached = { ...payload, cacheExpiresAt: now() + ttlMs };
        return cached;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
};
export const catalogMetadataCache = createCatalogMetadataCache();
