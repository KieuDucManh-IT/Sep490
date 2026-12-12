import mongoose from 'mongoose';

const stockTransferSchema = new mongoose.Schema({
  transferCode: { type: String, required: true, unique: true, trim: true },
  direction: { type: String, default: 'central_to_branch', enum: ['central_to_branch', 'branch_to_central', 'branch_to_branch'], index: true },
  fromLocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  toLocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  assignedStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // Phiếu con của yêu cầu bổ sung trỏ về yêu cầu gốc (phiếu cha)
  parentTransferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', default: null, index: true },
  // dispatch là phiếu con do quản lý kho điều phối, forward là phiếu chuyển tiếp hàng nhập NCC
  // Phiếu chuyển tiếp cũ có parentTransferId mà không có childKind thì coi là forward
  childKind: { type: String, enum: ['dispatch', 'forward', null], default: null },
  // Chỉ phiếu cha (yêu cầu bổ sung) dùng, cùng tên field với consolidation của đơn
  dispatch: {
    // null là phiếu không phải yêu cầu bổ sung hoặc yêu cầu cũ
    status: { type: String, enum: ['pending', 'dispatched', 'closed', null], default: null },
    // Lần điều phối gần nhất, fromLocationId null là nhập NCC
    plan: [{
      _id: false,
      variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' },
      fromLocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', default: null },
      sourceType: { type: String, enum: ['central', 'store', 'supplier'] },
      quantity: { type: Number, min: 0 },
    }],
    // Phần giao cho nhập NCC còn hiệu lực, cộng dồn qua các lần điều phối
    supplierPlanned: [{
      _id: false,
      variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' },
      quantity: { type: Number, min: 0 },
    }],
    // Phần đã bỏ: quản lý kho bấm "Bỏ phần thiếu" hoặc phiếu nhập bị hủy
    dropped: [{
      _id: false,
      variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant' },
      quantity: { type: Number, min: 0 },
      reason: { type: String, trim: true, maxlength: 500, default: '' },
      droppedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      droppedAt: { type: Date, default: null },
    }],
    redispatch: { type: Boolean, default: false },
    redispatchReason: { type: String, trim: true, maxlength: 500, default: '' },
    dispatchRequestedAt: { type: Date, default: null },
    dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    dispatchedAt: { type: Date, default: null },
  },
  // Phiếu gom hàng cho đơn của khách, tạo khi quản lý kho điều phối, chỉ hủy theo đơn
  sourceOrderType: { type: String, enum: ['SalesOrder', 'RentalOrder', null], default: null },
  sourceOrderId: { type: mongoose.Schema.Types.ObjectId, refPath: 'sourceOrderType', default: null, index: true },
  consolidationRequestId: { type: mongoose.Schema.Types.ObjectId, default: null },
  // Nơi lấy không đủ món tốt nên xuất ít hơn số cần
  shortShipReason: { type: String, trim: true, maxlength: 500, default: '' },
  // Chi nhánh lấy hàng xác nhận hoặc từ chối phiếu gom, lý do dùng chung cho mọi dòng bị giảm
  sourceDecidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  sourceDecidedAt: { type: Date, default: null },
  sourceDecisionReason: { type: String, trim: true, maxlength: 500, default: '' },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  shippedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // TASK-016 D: hai chiều cùng kết thúc ở `completed`; bỏ `received` / `partially_received` (dữ liệu cũ chuyển bằng script).
  // Kho tổng → chi nhánh: requested → approved / rejected → preparing → shipped → completed; cancelled trước khi xuất.
  // Yêu cầu bổ sung (phiếu cha): requested → dispatched → completed, hoặc rejected / cancelled.
  // Phiếu cha không soạn, xuất, nhận.
  // Chi nhánh → kho tổng: requested → approved / rejected → shipped → receipt_submitted → receipt_approved → completed;
  //                       cancelled chỉ khi requested / approved.
  status: {
    type: String,
    default: 'requested',
    enum: [
      'requested', 'dispatched', 'approved', 'rejected', 'preparing', 'shipped',
      'receipt_submitted', 'receipt_approved', 'completed', 'cancelled',
    ],
  },
  approvedAt: { type: Date, default: null },
  shippedAt: { type: Date, default: null },
  receivedAt: { type: Date, default: null },
  putawayBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  putawayAt: { type: Date, default: null },
  receiptApprovedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  receiptApprovedAt: { type: Date, default: null },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, trim: true, maxlength: 500, default: '' },
  note: { type: String, trim: true },
}, { timestamps: true });

export const StockTransfer = mongoose.models.StockTransfer || mongoose.model('StockTransfer', stockTransferSchema);
