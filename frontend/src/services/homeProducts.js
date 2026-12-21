import productService from './productService';

export const HOME_PRODUCTS_TTL_MS = 30_000;

/**
 * Tạo tài nguyên cache dữ liệu sản phẩm trang chủ có hỗ trợ dữ liệu cũ tạm thời và gộp request trùng
 */
export const createHomeProductsResource = ({
  load = () => productService.getProducts({ view: 'summary', limit: 10, sort: 'newest' }),
  now = Date.now,
} = {}) => {
  let cached = null;
  let expiresAt = 0;
  let pending = null;
  return {
    // Keep stale data briefly for navigation while a fresh request runs.
    peek: () => cached && now() < expiresAt + 60_000 ? cached : null,
    /**
     * Trả về dữ liệu sản phẩm trang chủ từ cache còn hạn hoặc tải mới từ máy chủ với TTL giới hạn
     */
    get() {
      if (cached && now() < expiresAt) return Promise.resolve(cached);
      if (pending) return pending;
      pending = Promise.resolve().then(load).then(response => {
        if (response?.success !== true || !Array.isArray(response.data)) throw new Error('Invalid product response');
        cached = response;
        // Do not stack a full client TTL on top of an almost-expired server cache.
        const serverExpiry = Number(response.cacheExpiresAt);
        expiresAt = Math.min(now() + HOME_PRODUCTS_TTL_MS, Number.isFinite(serverExpiry) ? serverExpiry : Infinity);
        return response;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
};

export const homeProductsResource = createHomeProductsResource();

/**
 * Chuyển đổi danh sách sản phẩm thô từ API thành dữ liệu thẻ hiển thị trên trang chủ
 */
export const toHomeProductCards = (products = []) => products.map(product => {
  const tag = String(product.tag || '').toLowerCase();
  const isRental = tag === 'rental' || tag === 'both' || (!tag && Number(product.rentalPricePerDay) > 0);
  const isSale = tag === 'sale' || tag === 'both' || (!tag && Number(product.salePrice) > 0);
  const both = isRental && isSale;
  return {
    id: String(product._id),
    title: product.name,
    type: both ? 'Thuê & Mua' : isRental ? 'Cho thuê' : 'Mua sản phẩm',
    typeBadge: both ? 'both' : isRental ? 'rental' : 'sale',
    isRental,
    isSale,
    price: isRental ? Number(product.rentalPricePerDay || 0) : Number(product.salePrice || 0),
    priceUnit: isRental ? '/ 1 ngày' : '',
    rating: typeof product.rating === 'number' ? product.rating.toFixed(1) : null,
    reviews: Number(product.reviewsCount || 0),
    image: product.image || '',
  };
});
