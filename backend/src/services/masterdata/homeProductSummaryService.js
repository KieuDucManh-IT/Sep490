import { performance } from 'node:perf_hooks';
import { Product } from '../../models/masterdata/Product.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { ProductImage } from '../../models/masterdata/ProductImages.js';
import { customerVisibleProductFilter } from './productPricing.js';
import { visibleImageRecords, pickRepresentativeImage } from './productImageHelper.js';
import { enrichProductsWithInventory, loadCustomerInventoryLocations } from '../warehouse/productInventoryHelper.js';

export const HOME_SUMMARY_TTL_MS = 30_000;
const PRODUCT_FIELDS = '_id name productCode tag rentalPricePerDay rentalPricePer3Days salePrice image images rating reviewsCount restockRequestedAt';

/**
 * Kiểm tra và trích xuất tham số giới hạn số lượng hợp lệ từ 1 đến 10 cho API tóm tắt trang chủ
 */
export const parseHomeSummaryLimit = (query = {}) => {
  const supported = new Set(['view', 'limit', 'sort', 'page']);
  if (Object.keys(query).some(key => !supported.has(key)) ||
      (query.sort !== undefined && query.sort !== 'newest') ||
      (query.page !== undefined && String(query.page) !== '1') ||
      (query.limit !== undefined && (typeof query.limit !== 'string' || !/^\d+$/.test(query.limit)))) {
    throw Object.assign(new Error('Summary chỉ hỗ trợ newest, page=1 và limit từ 1 đến 10.'), { status: 400 });
  }
  const limit = Number(query.limit ?? 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw Object.assign(new Error('Summary limit phải từ 1 đến 10.'), { status: 400 });
  }
  return limit;
};

/** @ears .sdd/reviews/home-products-performance.md
 * Public card projection only; rental pool semantics remain identical to the full inventory query.
 */
export const loadHomeProductSummary = async (limit) => {
  const started = performance.now();
  const products = await Product.find(customerVisibleProductFilter())
    .select(PRODUCT_FIELDS).sort({ createdAt: -1, _id: 1 }).lean();
  const productMs = performance.now() - started;
  if (!products.length) return { data: [], timings: { products: productMs, related: 0, inventory: 0 } };

  const relatedStarted = performance.now();
  const productIds = products.map(product => product._id);
  const [images, variants, stores] = await Promise.all([
    ProductImage.find({ productId: { $in: productIds } })
      .select('productId color imageUrl isPrimary displayOrder createdAt').lean(),
    ProductVariant.find({ productId: { $in: productIds }, status: { $nin: ['inactive', 'INACTIVE'] }, isDeleted: { $ne: true } })
      .select('_id productId color').lean(),
    loadCustomerInventoryLocations(),
  ]);
  const relatedMs = performance.now() - relatedStarted;
  const inventoryStarted = performance.now();
  const enriched = await enrichProductsWithInventory(products, variants, { stores, summary: true });
  const inventoryMs = performance.now() - inventoryStarted;
  const imagesByProduct = new Map();
  const colorsByProduct = new Map();
  for (const image of images) {
    const key = String(image.productId);
    if (!imagesByProduct.has(key)) imagesByProduct.set(key, []);
    imagesByProduct.get(key).push(image);
  }
  for (const variant of variants) {
    const key = String(variant.productId);
    if (!colorsByProduct.has(key)) colorsByProduct.set(key, []);
    if (variant.color) colorsByProduct.get(key).push(variant.color);
  }
  const data = enriched.filter(product => product.inStock).slice(0, limit).map(product => {
    const key = String(product._id);
    const records = visibleImageRecords(imagesByProduct.get(key) || [], colorsByProduct.get(key) || []);
    const image = pickRepresentativeImage(records)?.imageUrl || product.images?.find(Boolean) || product.image || '';
    return {
      _id: product._id,
      name: product.name,
      tag: product.tag,
      rentalPricePerDay: product.rentalPricePerDay || 0,
      rentalPricePer3Days: product.rentalPricePer3Days || (product.rentalPricePerDay || 0) * 3,
      salePrice: product.salePrice || 0,
      image,
      rating: typeof product.rating === 'number' ? product.rating : null,
      reviewsCount: product.reviewsCount || 0,
      quantityAvailable: product.quantityAvailable,
      inStock: product.inStock,
      // No date/size was chosen: rental capacity is not a promise for a particular rental period.
      availability: product.quantityAvailable > 0 ? 'available_now' : product.inStock ? 'check_dates' : 'unavailable',
    };
  });
  return { data, timings: { products: productMs, related: relatedMs, inventory: inventoryMs } };
};

/** At most ten keys (validated limits), with one in-flight load per key. Failed loads are never cached. */
export const createHomeSummaryCache = ({ load = loadHomeProductSummary, now = Date.now, ttlMs = HOME_SUMMARY_TTL_MS } = {}) => {
  const entries = new Map();
  const pending = new Map();
  return {
    /**
     * Lấy dữ liệu tóm tắt sản phẩm trang chủ từ cache theo limit hoặc gộp truy vấn đang thực thi
     */
    async get(limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error('Invalid summary limit');
      const cached = entries.get(limit);
      if (cached && cached.expiresAt > now()) return { payload: cached.payload, cache: 'HIT', timings: {} };
      if (pending.has(limit)) return { ...await pending.get(limit), cache: 'COALESCED' };
      const task = Promise.resolve().then(async () => {
        const { data, timings } = await load(limit);
        const expiresAt = now() + ttlMs;
        const payload = { success: true, data, view: 'summary', limit, cacheExpiresAt: expiresAt };
        entries.set(limit, { payload, expiresAt });
        return { payload, cache: 'MISS', timings };
      });
      pending.set(limit, task);
      try { return await task; } finally { pending.delete(limit); }
    },
  };
};

export const homeSummaryCache = createHomeSummaryCache();
