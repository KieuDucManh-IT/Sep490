import mongoose from 'mongoose';
const evidenceVideoSchema = new mongoose.Schema(
  {
    publicId: { type: String, required: true },
    format: { type: String, required: true },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const rentalOrderSchema = new mongoose.Schema({
  orderCode: { type: String, required: true, unique: true, trim: true },
  locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  rentalStatus: { type: String, default: 'draft', enum: ['draft', 'awaiting_stock', 'confirmed', 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue'] },
  // Đơn phải gom hàng từ nơi khác về chi nhánh giao
  consolidation: {
    required: { type: Boolean, default: false },
    shortage: { type: Boolean, default: false },
    shortageResolvedAt: { type: Date, default: null },
    shortageResolution: { type: String, enum: ['partial', 'cancel', null], default: null },
  },
  paymentStatus: { type: String, default: 'unpaid', enum: ['unpaid', 'partial', 'paid', 'refunded', 'partially_refunded'] },
  startDate: { type: Date, required: true },
  dueDate: { type: Date, required: true },
  actualDeliveryDate: { type: Date, default: null },
  actualPickupDate: { type: Date, default: null },
  actualReturnedAt: { type: Date, default: null },
  rentalFee: { type: Number, min: 0, required: true, default: 0 },
  depositAmount: { type: Number, min: 0, required: true, default: 0 },
  depositStatus: { type: String, default: 'pending', enum: ['pending', 'held', 'partially_refunded', 'refunded', 'forfeited', 'partially_deducted'] },
  refundedDepositAmount: { type: Number, min: 0, default: 0 },
  deductedDepositAmount: { type: Number, min: 0, default: 0 },
  deliveryMethod: { type: String, enum: ['delivery', 'pickup', 'carrier'], default: 'delivery' },
  shippingAddress: {
    receiverName: { type: String, trim: true },
    phone: { type: String, trim: true },
    street: { type: String, trim: true },
    ward: { type: String, trim: true },
    district: { type: String, trim: true },
    city: { type: String, trim: true },
    provinceId: { type: Number, default: null },
    districtId: { type: Number, default: null },
    wardCode: { type: String, trim: true, default: null },
    isNewAddress: { type: Boolean, default: false },
  },
  paymentMethod: { type: String, default: 'wallet' },
  paidAmount: { type: Number, default: 0 },
  note: { type: String, trim: true },
  cancelReason: { type: String, trim: true, default: null },
  cancelledAt: { type: Date, default: null },
  ghnCreateAttempts: { type: Number, default: 0, min: 0 },
  packingVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  returnVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  receivingVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },

  returnReceivedVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },

  depositHoldTransactionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WalletTransaction',
    default: null,
  },
  returnFlowVersion: {
    type: Number,
    default: 0,
  },
}, { timestamps: true });

export const RentalOrder = mongoose.models.RentalOrder || mongoose.model('RentalOrder', rentalOrderSchema);
