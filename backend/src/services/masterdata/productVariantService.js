import mongoose from 'mongoose';
import { Product } from '../../models/masterdata/Product.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InboundReceiptDetail } from '../../models/warehouse/inbound/InboundReceiptDetail.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { validateProductVariant } from '../../validations/masterdata/productVariantValidation.js';

import { appError as fail } from '../warehouse/shared/errors.js';
import { hasStockForVariants } from '../warehouse/shared/stockPresence.js';
import { buildVariantSku } from './skuRules.js';

/**
 * Tạo mã SKU duy nhất cho biến thể dựa trên mã sản phẩm và thuộc tính biến thể
 */
const buildSku = (product, variant, excludeId = null) => buildVariantSku(product.productCode, variant, excludeId);

/**
 * Kiểm tra sản phẩm cha hợp lệ, tồn tại và đang hoạt động trước khi thao tác với biến thể
 */
const validateProductOwnership = async (productId) => {
  if (!mongoose.isValidObjectId(productId)) throw fail('Sản phẩm không hợp lệ.');
  const product = await Product.findOne({ _id: productId, isDeleted: { $ne: true } }).select('productCode status').lean();
  if (!product || product.status !== 'active') throw fail('Sản phẩm không tồn tại hoặc đã ngừng hoạt động.');
  return product;
};

/**
 * Kiểm tra biến thể đã phát sinh tham chiếu trong tồn kho, phiếu nhập hoặc đơn hàng hay chưa
 */
const referenced = async (variantId) => Promise.all([
  InventoryItem.exists({ variantId }), InventoryBalance.exists({ variantId }),
  InboundReceiptDetail.exists({ variantId }),
  SalesOrderDetail.exists({ variantId }), RentalOrderDetail.exists({ variantId }),
]);

export const productVariantService = {
  /**
   * Lấy danh sách biến thể chưa bị xóa kèm thông tin cơ bản của sản phẩm cha
   */
  list: () => ProductVariant.find({ isDeleted: { $ne: true } }).populate('productId', 'productCode name status isDeleted').sort({ createdAt: -1 }),
  /**
   * Kiểm tra sản phẩm cha, xác thực dữ liệu, sinh mã SKU tự động và tạo mới biến thể
   */
  create: async (payload) => {
    const product = await validateProductOwnership(payload?.productId);
    const data = validateProductVariant({ ...payload, sku: 'pending' });
    data.sku = await buildSku(product, data);
    return ProductVariant.create(data);
  },
  /**
   * Cập nhật thông tin biến thể, chặn đổi sản phẩm cha nếu đã phát sinh giao dịch và tính lại SKU
   */
  update: async (id, payload) => {
    const variant = await ProductVariant.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!variant) return null;
    const productId = payload?.productId || variant.productId;
    if (String(productId) !== String(variant.productId) && (await referenced(variant._id)).some(Boolean)) {
      throw fail('Không thể chuyển biến thể sang sản phẩm khác vì đã phát sinh tồn kho hoặc lịch sử nhập hàng.');
    }
    const product = await validateProductOwnership(productId);
    const input = { ...payload, productId };
    delete input.sku;
    const data = validateProductVariant(input, variant.toObject());
    // Form biến thể không còn gửi `attributes` (TASK-014 A4): SKU tính trên dữ liệu đã gộp để giữ phần thuộc tính cũ.
    data.sku = await buildSku(product, { ...variant.toObject(), ...data }, variant._id);
    Object.assign(variant, data);
    return variant.save();
  },
  /**
   * Xóa mềm biến thể và chuyển sang trạng thái ngừng hoạt động khi không còn hàng tồn kho
   */
  remove: async (id) => {
    const variant = await ProductVariant.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!variant) return null;
    if (await hasStockForVariants([variant._id])) throw fail('Không thể xóa biến thể vì vẫn còn hàng tồn kho.');
    variant.isDeleted = true;
    variant.status = 'inactive';
    return variant.save();
  },
};
