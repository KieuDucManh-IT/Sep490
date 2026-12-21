import mongoose from 'mongoose';

const inboundReceiptSchema = new mongoose.Schema({
  receiptCode: { type: String, required: true, unique: true, trim: true },
  locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null, /* Bắt buộc phải có nhà cung cấp khi loại phiếu nhập là nhập từ supplier */ required: function requiredSupplier() { return this.receiptType === 'supplier'; } },
  transferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', default: null },
  // Phiếu nhập cho phần thiếu của một yêu cầu bổ sung hàng
  forTransferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', default: null, index: true },
  receiptType: { type: String, required: true, enum: ['supplier', 'transfer', 'customer_return'] },
  status: { type: String, default: 'awaiting_receiving', enum: ['awaiting_receiving', 'received', 'approved', 'completed', 'rejected', 'cancelled'] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  assignedStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  receivedAt: { type: Date, default: null },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  putawayBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  putawayAt: { type: Date, default: null },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, trim: true, maxlength: 500, default: '' },
  note: { type: String, trim: true, default: '' },
  // Quản lý kho yêu cầu nhân viên kiểm nhận lại (received → awaiting_receiving). 'rejected' chỉ còn ở dữ liệu cũ.
  recountCount: { type: Number, min: 0, default: 0 },
  lastRecountAt: { type: Date, default: null },
  lastRecountBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  recountReason: { type: String, trim: true, maxlength: 500, default: '' },
}, { timestamps: true });

export const InboundReceipt = mongoose.models.InboundReceipt || mongoose.model('InboundReceipt', inboundReceiptSchema);
