import { Product } from '../../models/masterdata/Product.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { ProductImage } from '../../models/masterdata/ProductImages.js';
import { enrichProductsWithInventory, loadCustomerInventoryLocations } from '../warehouse/productInventoryHelper.js';
import { groupImagesByProduct, visibleImageRecords, pickRepresentativeImage } from './productImageHelper.js';

const CARD_FIELDS = '_id name productCode sku tag brand condition sizes rentalPricePerDay rentalPricePer3Days salePrice image images rating reviewsCount restockRequestedAt isOutOfStock';
/**
 * Truy vấn danh sách ảnh sản phẩm theo tập ID sản phẩm phục vụ hiển thị danh mục
 */
const readImages = (ids) => ids.length ? ProductImage.find({ productId: { $in: ids } })
  .select('productId color imageUrl isPrimary displayOrder createdAt').lean() : Promise.resolve([]);

/** Compact catalog cards; calendar/location eligibility must be evaluated before slicing a page. */
export const loadCatalogProducts = async ({ query, sort, page, limit, startDate, dueDate, locationId, type }) => {
  const hasDates = Boolean(startDate && dueDate);
  const deferPaging = true;
  const skip = (page - 1) * limit;
  const find = Product.find(query).select(CARD_FIELDS).sort(sort);
  if (!deferPaging) find.skip(skip).limit(limit);
  const [products, count, stores] = await Promise.all([
    find.lean(),
    deferPaging ? null : Product.countDocuments(query),
    loadCustomerInventoryLocations(),
  ]);
  const ids = products.map(product => product._id);
  const [variants, initialImages] = await Promise.all([
    ids.length ? ProductVariant.find({ productId: { $in: ids }, status: { $nin: ['inactive', 'INACTIVE'] }, isDeleted: { $ne: true } })
      .select('_id productId size color').lean() : [],
    deferPaging ? [] : readImages(ids),
  ]);
  const enriched = await enrichProductsWithInventory(products, variants, { startDate, dueDate, stores, compact: false });
  const visible = enriched.filter(product => {
    if (product.isOutOfStock === true) return false;
    if (locationId) return (product.branches || []).some(branch => String(branch.locationId) === locationId && branch.quantityAvailable > 0);
    if (hasDates) return product.quantityAvailable > 0;
    const rentable = type !== 'sale' && String(product.tag).toLowerCase() !== 'sale' && product.rentalPoolQuantity > 0;
    return product.quantityAvailable > 0 || rentable;
  });
  const pageProducts = deferPaging ? visible.slice(skip, skip + limit) : visible;
  // Date searches may inspect many candidates; fetch images only for the final visible page.
  const images = deferPaging ? await readImages(pageProducts.map(product => product._id)) : initialImages;
  const imagesByProduct = groupImagesByProduct(images);
  const variantsByProduct = new Map();
  for (const variant of variants) {
    const key = String(variant.productId);
    if (!variantsByProduct.has(key)) variantsByProduct.set(key, []);
    variantsByProduct.get(key).push(variant);
  }
  const data = pageProducts.map(product => {
    const productVariants = variantsByProduct.get(String(product._id)) || [];
    const isSaleProduct = String(product.tag || '').toLowerCase() === 'sale';
    const allowRentingPool = !hasDates && type !== 'sale' && !isSaleProduct;
    const inStockVariants = productVariants.filter(v => {
      const entry = product.variantAvailability?.[String(v._id)];
      if (!entry) return false;
      if (locationId) {
        const cell = entry.byLocation?.[locationId];
        return Boolean(cell && (cell.available > 0 || (allowRentingPool && cell.renting > 0)));
      }
      if (entry.total > 0) return true;
      if (allowRentingPool) {
        return Object.values(entry.byLocation || {}).some(cell => (cell.renting || 0) > 0);
      }
      return false;
    });
    const visibleVariants = inStockVariants.length ? inStockVariants : productVariants;
    const records = visibleImageRecords(imagesByProduct.get(String(product._id)) || [], visibleVariants.map(v => v.color).filter(Boolean));
    const branch = locationId ? product.branches.find(row => String(row.locationId) === locationId) : null;
    return {
      _id: product._id, productCode: product.productCode, sku: product.sku,
      name: product.name, tag: product.tag, brand: product.brand, condition: product.condition,
      sizes: [...new Set(inStockVariants.map(v => v.size).filter(Boolean))],
      rentalPricePerDay: product.rentalPricePerDay || 0,
      rentalPricePer3Days: product.rentalPricePer3Days || (product.rentalPricePerDay || 0) * 3,
      salePrice: product.salePrice || 0,
      image: pickRepresentativeImage(records)?.imageUrl || product.images?.find(Boolean) || product.image || '',
      rating: typeof product.rating === 'number' ? product.rating : null,
      reviewsCount: product.reviewsCount || 0,
      quantityAvailable: branch ? branch.quantityAvailable : product.quantityAvailable,
      inStock: product.inStock,
      rentalPoolQuantity: product.rentalPoolQuantity,
      restockRequestedAt: product.restockRequestedAt,
      branchName: branch ? branch.name : product.branchName,
      branchAddress: branch ? branch.address : product.branchAddress,
    };
  });
  const total = deferPaging ? visible.length : count;
  return { success: true, view: 'catalog', data, pagination: { total, page, totalPages: Math.ceil(total / limit) || 1, limit } };
};
