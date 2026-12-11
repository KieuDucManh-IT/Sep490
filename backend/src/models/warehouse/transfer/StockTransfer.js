import mongoose from 'mongoose';

const stockTransferSchema = new mongoose.Schema({
  transferCode: { type: String, required: true, unique: true, trim: true },
  direction: { type: String, default: 'central_to_branch', enum: ['central_to_branch', 'branch_to_central', 'branch_to_branch'], index: true },
  fromLocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  toLocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  assignedStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // Phiếu chuyển tiếp phần thiếu thì trỏ về yêu cầu gốc
  parentTransferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', default: null, index: true },
  // Phiếu gom hàng cho đơn của khách, tạo khi quản lý kho điều phối, chỉ hủy theo đơn
  sourceOrderType: { type: String, enum: ['SalesOrder', 'RentalOrder', null], default: null },
  sourceOrderId: { type: mongoose.Schema.Types.ObjectId, refPath: 'sourceOrderType', default: null, index: true },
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
  // Chi nhánh → kho tổng: requested → approved / rejected → shipped → receipt_submitted → receipt_approved → completed;
  //                       cancelled chỉ khi requested / approved.
  status: { type: String, default: 'requested', enum: ['requested', 'approved', 'rejected', 'preparing', 'shipped', 'receipt_submitted', 'receipt_approved', 'completed', 'cancelled'] },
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
