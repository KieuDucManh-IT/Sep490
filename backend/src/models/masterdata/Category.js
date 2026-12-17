import mongoose from 'mongoose';

const categorySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, trim: true },
  status: { type: String, default: 'active', enum: ['active', 'inactive'] },
  isDeleted: { type: Boolean, default: false, index: true },
}, { timestamps: true });

export const Category = mongoose.models.Category || mongoose.model('Category', categorySchema);
