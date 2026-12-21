// Sinh mã cho các loại phiếu kho
import mongoose from 'mongoose';

/**
 * Sinh mã phiếu tự động theo tiền tố, ngày hiện tại và chuỗi ngẫu nhiên từ ObjectId
 */
export const makeCode = (prefix) => {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const suffix = new mongoose.Types.ObjectId().toString().slice(-6).toUpperCase();
  return `${prefix}-${day}-${suffix}`;
};
