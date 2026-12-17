import mongoose from 'mongoose';

const salesOrderDetailSchema = new mongoose.Schema({
  salesOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'SalesOrder', required: true, index: true },
  variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
  quantity: { type: Number, required: true, min: 1 },
  note: { type: String, trim: true, maxlength: 500 },
  unitPrice: { type: Number, required: true, min: 0 },
  discountAmount: { type: Number, min: 0, default: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
  // Hiện vật giữ cho đơn trước khi giao; itemIds bên dưới chỉ ghi khi đã bán.
  reservedItemIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem' }],
  // TASK-016 C: các món đã bán của dòng (ghi lúc hoàn tất đơn; đơn cũ điền bằng scripts/backfillSalesOrderItems.js).
  itemIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem' }],
  // Phần thiếu đã hoàn tiền khi giao một phần, không đổi quantity gốc
  quantityShortCancelled: { type: Number, min: 0, default: 0 },
}, { timestamps: true });

salesOrderDetailSchema.index({ itemIds: 1 });
salesOrderDetailSchema.index({ reservedItemIds: 1 });

export const SalesOrderDetail = mongoose.models.SalesOrderDetail || mongoose.model('SalesOrderDetail', salesOrderDetailSchema);
