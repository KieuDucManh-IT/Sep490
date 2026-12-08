// Ghi lịch sử nhập xuất kho, không thay đổi tồn
import { StockMovement } from '../../models/warehouse/inventory/StockMovement.js';

// Ghi một dòng lịch sử
export const recordStockMovement = async (movement, session) => {
  if (session) return (await StockMovement.create([movement], { session }))[0];
  return StockMovement.create(movement);
};
