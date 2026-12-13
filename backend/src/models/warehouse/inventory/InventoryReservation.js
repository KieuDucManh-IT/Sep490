import mongoose from 'mongoose';

const inventoryReservationSchema = new mongoose.Schema({
  variantId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
  locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation', required: true },
  orderType: { type: String, required: true, enum: ['sale', 'rental', 'transfer'] },
  orderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  sourceTransferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', default: null },
  quantity: { type: Number, required: true, min: 1 },
  startDate: { type: Date, default: null },
  dueDate: { type: Date, default: null },
  turnaroundDays: { type: Number, default: 5, min: 0 },
  reservedAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, default: null },
  status: { type: String, default: 'active', enum: ['active', 'committed', 'consumed', 'released', 'expired'] },
  holdMode: { type: String, enum: ['schedule', 'physical'], default: 'schedule' },
}, { timestamps: true });

inventoryReservationSchema.index({ locationId: 1, variantId: 1, orderType: 1, status: 1, startDate: 1, dueDate: 1 });

export const InventoryReservation = mongoose.models.InventoryReservation || mongoose.model('InventoryReservation', inventoryReservationSchema);
