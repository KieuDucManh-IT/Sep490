import mongoose from 'mongoose';
import { Product } from '../../models/masterdata/Product.js';
import { Category } from '../../models/masterdata/Category.js';
import { ProductImage } from '../../models/masterdata/ProductImages.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { validateProduct } from '../../validations/masterdata/productValidation.js';
import { enrichProductsWithInventory } from '../warehouse/productInventoryHelper.js';
import { normalizeColorKey } from './productImageHelper.js';
import { hasRequiredPrices } from './productPricing.js';
import { buildVariantSku } from './skuRules.js';
import { hasStockForVariants } from '../warehouse/shared/stockPresence.js';

/**
 * Tạo đối tượng lỗi chuẩn kèm mã trạng thái 400 cho thao tác dữ liệu và ảnh sản phẩm
 */
const imageError = (message) => Object.assign(new Error(message), { statusCode: 400 });
/**
 * Nạp thông tin danh mục sản phẩm và trả về dữ liệu thuần JavaScript từ truy vấn Mongoose
 */
const populateProduct = (query) => query.populate('categoryId').lean();
// Loại gắn cho sản phẩm phải còn và đang hoạt động
const assertActiveCategories = async (categoryIds) => {
  const ids = [...new Set((categoryIds || []).map(String))];
  if (ids.length && await Category.countDocuments({ _id: { $in: ids }, isDeleted: { $ne: true }, status: 'active' }) !== ids.length) {
    throw imageError('Một hoặc nhiều loại sản phẩm không tồn tại hoặc đã ngừng hoạt động.');
  }
};

/**
 * Kiểm tra tính hợp lệ, chuẩn hóa danh sách ảnh sản phẩm và đảm bảo mỗi nhóm chỉ có một ảnh chính
 */
const normalizeImages =(images, productId) => {
  if (!Array.isArray(images)) throw imageError('Danh sách ảnh sản phẩm phải là một mảng.');
  const seenPrimary = new Set();
  return images.map((image, index) => {
    if (!image || typeof image !== 'object' || Array.isArray(image)) throw imageError(`Ảnh thứ ${index + 1} không hợp lệ.`);
    const imageUrl = typeof image.imageUrl === 'string' ? image.imageUrl.trim() : '';
    if (!imageUrl || imageUrl.length > 500 || !/^https?:\/\//i.test(imageUrl)) throw imageError(`Đường dẫn ảnh thứ ${index + 1} không hợp lệ.`);
    const imageType = String(image.imageType || 'GALLERY').trim().toUpperCase();
    if (!['MAIN', 'GALLERY', 'DETAIL'].includes(imageType)) throw imageError(`Loại ảnh thứ ${index + 1} không hợp lệ.`);
    // Payload cũ có thể còn variantId: bỏ qua (TASK-007), ảnh gắn theo màu.
    if (image.color != null && typeof image.color !== 'string') throw imageError(`Màu của ảnh thứ ${index + 1} không hợp lệ.`);
    const color = typeof image.color === 'string' && image.color.trim() ? image.color.trim() : null;
    if (color && color.length > 80) throw imageError(`Màu của ảnh thứ ${index + 1} quá dài.`);
    const displayOrder = image.displayOrder == null ? index : Number(image.displayOrder);
    if (!Number.isInteger(displayOrder) || displayOrder < 0) throw imageError(`Thứ tự ảnh thứ ${index + 1} phải là số nguyên không âm.`);
    const isPrimary = image.isPrimary === true;
    const primaryScope = color ? `color:${normalizeColorKey(color)}` : 'product';
    if (isPrimary && seenPrimary.has(primaryScope)) {
      throw imageError(color ? `Màu "${color}" chỉ được có một ảnh chính.` : 'Ảnh chung của sản phẩm chỉ được có một ảnh chính.');
    }
    if (isPrimary) seenPrimary.add(primaryScope);
    if (image._id && !mongoose.Types.ObjectId.isValid(image._id)) throw imageError(`Mã ảnh thứ ${index + 1} không hợp lệ.`);
    return {
      _id: image._id || undefined,
      productId,
      color,
      imageUrl,
      imageType,
      isPrimary,
      displayOrder,
      position: index + 1,
    };
  });
};

/**
 * Đối chiếu màu sắc biến thể hợp lệ, đồng bộ xóa ảnh cũ và cập nhật danh sách ảnh sản phẩm
 */
const saveImages = async (productId, inputImages) => {
  if (inputImages === undefined) return;
  const images = normalizeImages(inputImages, productId);
  const ids = images.filter((image) => image._id).map((image) => String(image._id));
  const ownedImages = ids.length ? await ProductImage.find({ productId, _id: { $in: ids } }).select('_id color').lean() : [];
  if (ownedImages.length !== new Set(ids).size) throw imageError('Có ảnh không thuộc sản phẩm này hoặc đã bị xóa.');
  const storedColorById = new Map(ownedImages.map((image) => [String(image._id), normalizeColorKey(image.color)]));
  if (images.some((image) => image.color)) {
    // Màu hợp lệ = màu của biến thể chưa xóa; lưu theo cách viết của biến thể đầu tiên có màu đó.
    const variants = await ProductVariant.find({ productId, isDeleted: { $ne: true } }).select('color').sort({ createdAt: 1, _id: 1 }).lean();
    const canonicalColor = new Map();
    for (const variant of variants) {
      const key = normalizeColorKey(variant.color);
      if (key && !canonicalColor.has(key)) canonicalColor.set(key, String(variant.color).trim());
    }
    for (const image of images) {
      if (!image.color) continue;
      const key = normalizeColorKey(image.color);
      if (canonicalColor.has(key)) { image.color = canonicalColor.get(key); continue; }
      // Ảnh cũ giữ nguyên màu đã lưu (màu không còn biến thể) vẫn được lưu lại, chỉ ẩn với khách.
      if (image._id && storedColorById.get(String(image._id)) === key) continue;
      throw imageError(`Màu của ảnh thứ ${image.position} không thuộc sản phẩm này.`);
    }
  }
  await ProductImage.deleteMany({ productId, _id: { $nin: ids } });
  // Clear primary flags first to maintain the one-primary-per-scope (product/color) rule.
  await ProductImage.updateMany({ productId }, { $set: { isPrimary: false } });
  for (const { position, ...image } of images) {
    if (image._id) {
      const existing = await ProductImage.findOne({ _id: image._id, productId });
      Object.assign(existing, image);
      await existing.save();
    } else {
      await ProductImage.create(image);
    }
  }
};

/**
 * Gắn danh sách ảnh từ bảng ProductImage hoặc chuyển đổi trường ảnh cũ vào đối tượng sản phẩm
 */
const withImages = async (product) => {
  if (!product) return product;
  let images = await ProductImage.find({ productId: product._id }).sort({ displayOrder: 1, createdAt: 1 }).lean();
  if (!images.length && Array.isArray(product.images)) {
    images = product.images.filter((image) => typeof image === 'string' && image.trim()).map((imageUrl, index) => ({
      imageUrl,
      imageType: index === 0 ? 'MAIN' : 'GALLERY',
      isPrimary: index === 0,
      displayOrder: index,
      color: null,
    }));
  }
  return { ...product, images };
};

// Đổi mã sản phẩm thì sinh lại SKU của các biến thể đang có
const regenerateVariantSkus = async (productId, productCode) => {
  const variants = await ProductVariant.find({ productId, isDeleted: { $ne: true } });
  for (const variant of variants) {
    variant.sku = await buildVariantSku(productCode, variant.toObject(), variant._id);
    await variant.save();
  }
};

export const productService = {
  /**
   * Lấy danh sách sản phẩm chưa xóa kèm ảnh, biến thể và thông tin tồn kho tổng hợp
   */
  list: async () => {
    const products = await populateProduct(Product.find({ isDeleted: { $ne: true } }).select('-productType').populate('shopId').sort({ createdAt: -1 }));
    const ids = products.map((product) => product._id);
    const images = await ProductImage.find({ productId: { $in: ids } }).sort({ displayOrder: 1 }).lean();
    const byProduct = new Map();
    for (const image of images) {
      const key = String(image.productId);
      byProduct.set(key, [...(byProduct.get(key) || []), image]);
    }
    const variants = await ProductVariant.find({ productId: { $in: ids }, isDeleted: { $ne: true } }).select('-variantName').sort({ createdAt: 1 }).lean();
    const variantsByProduct = new Map();
    for (const variant of variants) variantsByProduct.set(String(variant.productId), [...(variantsByProduct.get(String(variant.productId)) || []), variant]);
    const mapped = products.map((product) => {
      const images = byProduct.get(String(product._id));
      if (images?.length) return { ...product, images, variants: variantsByProduct.get(String(product._id)) || [] };
      const legacyImages = Array.isArray(product.images) ? product.images.filter((image) => typeof image === 'string' && image.trim()).map((imageUrl, index) => ({ imageUrl, imageType: index === 0 ? 'MAIN' : 'GALLERY', isPrimary: index === 0, displayOrder: index, color: null })) : [];
      return { ...product, images: legacyImages, variants: variantsByProduct.get(String(product._id)) || [] };
    });
    return enrichProductsWithInventory(mapped, variants);
  },
  /**
   * Xác thực dữ liệu, kiểm tra danh mục hoạt động, tạo sản phẩm mới và lưu ảnh kèm hoàn tác nếu lỗi
   */
  create: async (payload) => {
    // Biến thể quản lý riêng ở màn Biến thể, gửi kèm variants thì validate báo trường không hỗ trợ
    const { images, ...productPayload } = payload || {};
    const normalized = validateProduct(productPayload);
    await assertActiveCategories(normalized.categoryId);
    const product = await Product.create(normalized);
    try {
      // Sản phẩm mới chưa có biến thể nên ảnh lúc tạo chỉ là ảnh chung
      await saveImages(product._id, images || []);
    } catch (error) {
      await Promise.all([
        ProductImage.deleteMany({ productId: product._id }),
        Product.findByIdAndDelete(product._id),
      ]);
      throw error;
    }
    return withImages(await populateProduct(Product.findById(product._id)));
  },
  /**
   * Cập nhật thông tin sản phẩm, ảnh, ẩn sản phẩm nếu thiếu giá bắt buộc và sinh lại SKU khi đổi mã
   */
  update: async (id, payload) => {
    const product = await Product.findById(id);
    if (!product) return null;
    const { images, ...productPayload } = payload || {};
    const current = product.toObject();
    delete current.productType;
    const changes = validateProduct(productPayload, current);
    await assertActiveCategories(changes.categoryId || product.categoryId);
    Object.assign(product, changes);
    product.set('productType', undefined);
    // TASK-008: WM đổi tag của sản phẩm đã định giá mà giá không còn đủ → tạm ẩn với khách tới khi Owner bổ sung.
    // Không tự bật lại isSetPrice: chỉ Shop Owner mở bán qua API định giá.
    if (product.isSetPrice === true && !hasRequiredPrices(product)) product.isSetPrice = false;
    await product.save();
    await saveImages(product._id, images);
    if (current.productCode !== product.productCode) await regenerateVariantSkus(product._id, product.productCode);
    return withImages(await populateProduct(Product.findById(product._id)));
  },
  /**
   * Xóa mềm sản phẩm cùng biến thể và xóa ảnh liên kết sau khi kiểm tra không còn hàng tồn kho
   */
  remove: async (id) => {
    const variantIds = await ProductVariant.find({ productId: id, isDeleted: { $ne: true } }).distinct('_id');
    if (await hasStockForVariants(variantIds)) throw imageError('Không thể xóa sản phẩm vì vẫn còn hàng tồn kho.');
    const product = await Product.findOneAndUpdate({ _id: id, isDeleted: { $ne: true } }, { $set: { isDeleted: true, status: 'inactive' } }, { returnDocument: 'after' });
    if (product) await ProductImage.deleteMany({ productId: product._id });
    if (product) await ProductVariant.updateMany({ productId: product._id }, { $set: { status: 'inactive', isDeleted: true } });
    return product;
  },
};
