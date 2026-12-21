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
  rentalStatus: { type: String, default: 'draft', enum: ['draft', 'requested', 'awaiting_stock', 'confirmed', 'renting', 'partially_returned', 'returned', 'cancelled', 'overdue'] },
  // Quyết định duyệt và khả năng chuẩn bị hàng tách biệt: đơn đã duyệt vẫn có thể đang chờ gom.
  approvalDecision: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
  fulfillmentPhase: { type: String, enum: ['assessment_pending', 'awaiting_consolidation', 'ready_for_handover'], default: 'assessment_pending' },
  requestKey: { type: String, default: null },
  requestFingerprint: { type: String, default: null },
  requestConfirmation: {
    paymentConfirmed: { type: Boolean },
    deliveryRiskAccepted: { type: Boolean },
    confirmedAt: { type: Date },
  },
  fulfillment: {
    // Với đơn khóa theo hạn, deferred là cam kết theo lịch; locked là đã chuyển đủ sang giữ thực tế.
    lockPhase: { type: String, enum: ['deferred', 'locked'] },
    lockDeadline: Date,
    autoLockShortfall: Boolean,
    autoLockNotifiedAt: Date,
    // Mỗi đợt gom có mã riêng và lưu lượng thiếu lúc gửi, không ghi đè đợt trước khi cần gom tiếp.
    consolidationRequests: { type: [{
      requestKey: { type: String, required: true },
      requestStatus: { type: String, enum: ['requested', 'dispatched', 'cancelled'], required: true },
      requestedAt: Date, createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      shortageSnapshot: [{ _id: false, variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' }, quantity: Number }],
      dispatchedAt: Date, dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      transferIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer' }],
    }], default: undefined },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: Date,
    priorityReason: { type: String, enum: ['vip', 'high_value', 'owner_commitment', 'other'] },
    priorityNote: { type: String, maxlength: 500 },
    skippedOrderIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'RentalOrder' }],
    riskAcceptedAt: Date,
    dependencies: [{ _id: false, orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'RentalOrder' },
      variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' }, quantity: Number, startDate: Date, dueDate: Date }],
    requestStatus: { type: String, enum: ['requested', 'dispatched', 'cancelled'] },
    requestedAt: Date,
    dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    dispatchedAt: Date,
    sources: [{ _id: false, locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation' },
      variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' }, quantity: Number }],
    remindedAt: Date,
    escalatedAt: Date,
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancellationSource: { type: String, enum: ['manager', 'sla'] },
    availabilityFingerprint: String,
    lastAvailabilityCheck: String,
    lastAlertKey: String,
  },
  consolidation: {
    required: { type: Boolean, default: false },
    shortage: { type: Boolean, default: false },
    shortageResolution: { type: String, enum: ['partial', 'cancel', null], default: null },
    shortageCustomerConsent: {
      confirmed: { type: Boolean, default: false },
      confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      confirmedAt: { type: Date, default: null },
      note: { type: String, trim: true, maxlength: 500, default: null },
      agreedQuantities: [{ _id: false, variantId: mongoose.Schema.Types.ObjectId, originalQuantity: { type: Number, min: 0 }, quantity: { type: Number, min: 0 } }],
    },
    shortageResolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    shortageResolvedAt: { type: Date, default: null },
    // Quản lý kho điều phối nơi lấy hàng, null là đơn cũ tạo phiếu ngay
    dispatchStatus: { type: String, enum: ['pending', 'confirmed', 'no_source', null], default: null },
    // Số mỗi mẫu phải lấy từ nơi khác, tính lúc đặt đơn
    needed: { type: [{ _id: false, variantId: mongoose.Schema.Types.ObjectId, quantity: Number }], default: [] },
    // Gợi ý nơi lấy đang giữ hàng, sau khi xác nhận là số quản lý kho đã chọn
    plan: {
      type: [{
        _id: false,
        variantId: mongoose.Schema.Types.ObjectId,
        // null khi dòng là phần nhập NCC (sourceType supplier)
        fromLocationId: { type: mongoose.Schema.Types.ObjectId, default: null },
        // Dữ liệu cũ không có sourceType coi là location
        sourceType: { type: String, enum: ['location', 'supplier'], default: 'location' },
        quantity: Number,
      }],
      default: [],
    },
    // Phần quản lý kho báo không còn nguồn
    unsourced: { type: [{ _id: false, variantId: mongoose.Schema.Types.ObjectId, quantity: Number }], default: [] },
    dispatchRequestedAt: { type: Date, default: null },
    dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    dispatchedAt: { type: Date, default: null },
    // Đơn quay lại chờ điều phối vì chi nhánh lấy từ chối hoặc giảm số
    redispatch: { type: Boolean, default: false },
    // Các phiếu gây thiếu trong lần điều phối lại đang chờ của đơn.
    redispatchTransferIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer' }], default: undefined },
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

rentalOrderSchema.index(
  { customerId: 1, requestKey: 1 },
  { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } }
);
rentalOrderSchema.index({ customerId: 1, rentalStatus: 1, createdAt: -1 });
rentalOrderSchema.index({ rentalStatus: 1, locationId: 1, createdAt: 1, _id: 1 });

export const RentalOrder = mongoose.models.RentalOrder || mongoose.model('RentalOrder', rentalOrderSchema);
