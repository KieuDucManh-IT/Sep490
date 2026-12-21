import mongoose from 'mongoose';
const evidenceVideoSchema = new mongoose.Schema({
  publicId: { type: String, required: true },
  format: { type: String, required: true },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  uploadedAt: { type: Date, default: Date.now },
}, { _id: false });

const salesOrderSchema = new mongoose.Schema({
  packingVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  receivingVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  returnVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  returnReceivedVideo: {
    type: evidenceVideoSchema,
    default: null,
    select: false,
  },
  returnStatus: {
    type: String,
    default: 'none',
    enum: ['none', 'requested', 'returning', 'received', 'completed'],
  },
  returnId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SalesReturn',
    default: null,
  },
  returnCompletedAt: { type: Date, default: null },
  refundedAmount: { type: Number, min: 0, default: 0 },
  returnFlowVersion: { type: Number, default: 0 },
  orderCode: { type: String, required: true, unique: true, trim: true },
  requestKey: { type: String, default: null, trim: true },
  requestFingerprint: { type: String, select: false },
  approvalDecision: { type: String, enum: ['pending', 'accepted', 'rejected'] },
  fulfillmentPhase: { type: String, enum: ['assessment_pending', 'awaiting_consolidation', 'ready_for_handover'] },
  // waitLevel là mức chờ được đánh giá khi đặt; waitConsent là mức khách đã đồng ý chờ.
  waitConsent: { type: String, enum: ['none', 'consolidation', 'replenishment'] },
  waitLevel: { type: String, enum: ['none', 'consolidation', 'replenishment'] },
  waitAcceptedAt: Date,
  waitConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  rejectedAt: { type: Date, default: null },
  rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
  availabilityFingerprint: { type: String, trim: true, default: null },
  approvalRemindedAt: { type: Date, default: null },
  approvalEscalatedAt: { type: Date, default: null },
  locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  orderStatus: { type: String, default: 'draft', enum: ['draft', 'requested', 'awaiting_stock', 'confirmed', 'processing', 'shipped', 'completed', 'cancelled'] },
  // Đơn phải gom hàng từ nơi khác về chi nhánh giao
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
      originalTotalAmount: { type: Number, min: 0, default: null },
      adjustedTotalAmount: { type: Number, min: 0, default: null },
      refundAmount: { type: Number, min: 0, default: 0 },
      refundedAmount: { type: Number, min: 0, default: 0 },
    },
    shortageResolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    shortageResolvedAt: { type: Date, default: null },
    // Quản lý kho điều phối nơi lấy hàng, null là đơn cũ tạo phiếu ngay
    dispatchStatus: { type: String, enum: ['pending', 'confirmed', 'no_source', null], default: null },
    // Lượng từng biến thể cần gom ngoài chi nhánh giao, tính khi duyệt đối với đơn trực tuyến.
    needed: { type: [{ _id: false, variantId: mongoose.Schema.Types.ObjectId, quantity: Number }], default: [] },
    // Kế hoạch nguồn hàng không thay thế bản ghi giữ hàng thực tế tại chi nhánh giao.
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
  },
  paymentStatus: { type: String, default: 'unpaid', enum: ['unpaid', 'partial', 'paid', 'refunded', 'partially_refunded'] },
  paymentMethod: { type: String, default: 'cod', enum: ['wallet', 'cod'] },
  subtotal: { type: Number, min: 0, required: true, default: 0 },
  discountAmount: { type: Number, min: 0, default: 0 },
  shippingFee: { type: Number, min: 0, default: 0 },
  totalAmount: { type: Number, min: 0, required: true, default: 0 },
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
  paidAmount: { type: Number, default: 0 },
  paymentRefId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction', default: null },
  confirmedAt: { type: Date, default: null },
  shippedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, trim: true, default: null },
  ghnCreateAttempts: { type: Number, default: 0, min: 0 },
  outboundCreationPending: { type: Boolean, default: false },
  outboundCreationPendingAt: { type: Date, default: null },
  inventorySelectionVersion: { type: Number, default: 0 },
  note: { type: String, trim: true },
}, { timestamps: true });

salesOrderSchema.index(
  { customerId: 1, requestKey: 1 },
  { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } },
);

export const SalesOrder = mongoose.models.SalesOrder || mongoose.model('SalesOrder', salesOrderSchema);
