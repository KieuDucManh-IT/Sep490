import mongoose from 'mongoose';

// Ai đang giữ món reserved: đơn bán, đơn thuê, phiếu chuyển kệ, phiếu điều chuyển, phiếu trả về kho
export const HELD_BY_TYPES = Object.freeze(['sale', 'rental', 'relocation', 'transfer', 'branch_return']);

// Trường con tên "type" nên đổi khóa khai báo kiểu sang $type cho khỏi lẫn
const heldBySchema = new mongoose.Schema({
  type: { $type: String, enum: HELD_BY_TYPES, required: true },
  id: { $type: mongoose.Schema.Types.ObjectId, required: true },
}, { _id: false, typeKey: '$type' });

// TASK-016: bỏ `condition` — trạng thái món là nguồn duy nhất cho biết món dùng được hay không.
// `lost` = đã xác định mất, không tính vào tồn (như `sold`, `disposed`).
const inventoryItemSchema = new mongoose.Schema({
  variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant', required: true, index: true },
  locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true, index: true },
  storageId: { type: mongoose.Schema.Types.ObjectId, ref: 'StorageLocation', default: null },
  inboundReceiptDetail: { type: mongoose.Schema.Types.ObjectId, ref: 'InboundReceiptDetail', default: null },
  itemCode: { type: String, required: true, unique: true, trim: true },
  serialNumber: { type: String, trim: true },
  status: { type: String, default: 'available', enum: ['available', 'reserved', 'renting', 'maintenance', 'unavailable', 'in_transit', 'disposed', 'sold', 'lost'] },
  // Món reserved đang giữ cho phiếu hay đơn nào; rời reserved thì bỏ trường này
  heldBy: { type: heldBySchema, default: null },
}, { timestamps: true });

inventoryItemSchema.index({ 'heldBy.type': 1, 'heldBy.id': 1 });

export const InventoryItem = mongoose.models.InventoryItem || mongoose.model('InventoryItem', inventoryItemSchema);
