import mongoose from 'mongoose';

const rentalOrderDetailSchema = new mongoose.Schema({
  rentalOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'RentalOrder', required: true, index: true },
  variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
  quantity: { type: Number, required: true, min: 1 },
  unitRentalFee: { type: Number, required: true, min: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
  compensationValuePerUnit: {
    type: Number,
    default: null,
    min: 0,
    /**
     * Kiểm tra giá trị bồi thường mỗi đơn vị phải rỗng hoặc là số nguyên an toàn
     */
    validate: value =>
      value == null || Number.isSafeInteger(value),
  },
  depositPerUnit: { type: Number, min: 0, default: 0 },
  startDate: { type: Date },
  dueDate: { type: Date },
  note: { type: String, trim: true },
  // Phần thiếu đã hoàn tiền khi giao một phần, không đổi quantity gốc
  quantityShortCancelled: { type: Number, min: 0, default: 0 },
}, { timestamps: true });

export const RentalOrderDetail = mongoose.models.RentalOrderDetail || mongoose.model('RentalOrderDetail', rentalOrderDetailSchema);
