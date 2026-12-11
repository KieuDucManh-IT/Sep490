// Giữ và nhả hàng của phiếu chuyển kho ở nơi xuất (kho tổng hoặc chi nhánh lấy)
// Lúc duyệt giữ theo số: InventoryReservation { orderType: 'transfer', orderId: id phiếu }
// Lúc soạn giữ từng món: món chuyển sang reserved, phần giữ theo số giảm đúng số món để không giữ hai lần
// Phần giữ theo số đã chuyển sang giữ món được đánh dấu consumed, soạn lại thì mở lại
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { adjustOrderReservation, moveItems } from './itemStateService.js';
import { appError } from './shared/errors.js';

const ACTIVE_HOLD = { orderType: 'transfer', status: 'active' };
const PICKED_HOLD = { orderType: 'transfer', status: 'consumed' };

// Phiếu lấy từ chi nhánh thì phần giữ theo số còn nằm trong quantityReserved của chi nhánh
const fromStore = (transfer) => transfer.direction === 'branch_to_branch';

// Cộng / trừ quantityReserved của chi nhánh lấy theo phần giữ theo số
const adjustStoreHold = async (transfer, variantId, quantity, session) => {
  if (!fromStore(transfer) || !quantity) return;
  const row = await adjustOrderReservation({ locationId: transfer.fromLocationId, variantId, quantity }, session);
  if (!row) throw appError('Số giữ hàng ở chi nhánh không khớp, vui lòng báo quản lý kho.', 409);
};

// Id các món đã soạn của phiếu
export const pickedItemIds = (details) => details
  .flatMap((detail) => (detail.pickAllocations || []).flatMap((allocation) => allocation.itemIds || []));

// Chuyển phần giữ theo số sang giữ món khi soạn: trừ tối đa quantity của một mẫu
// Phần trừ được tách thành dòng consumed để soạn lại thì mở lại đúng số đó
const takeHold = async ({ transfer, variantId, quantity }, session) => {
  const holds = await InventoryReservation.find({ ...ACTIVE_HOLD, orderId: transfer._id, variantId })
    .sort({ reservedAt: 1, _id: 1 })
    .session(session);
  let left = quantity;
  for (const hold of holds) {
    if (left <= 0) break;
    const used = Math.min(left, hold.quantity);
    if (used === hold.quantity) {
      hold.status = 'consumed';
    } else {
      hold.quantity -= used;
      const { _id, createdAt, updatedAt, __v, ...rest } = hold.toObject();
      await InventoryReservation.create([{ ...rest, quantity: used, status: 'consumed' }], { session });
    }
    await hold.save({ session });
    left -= used;
  }
  await adjustStoreHold(transfer, variantId, -(quantity - left), session);
};

// Soạn lại: món đã soạn trước đó về available và phần giữ theo số đã chuyển sang món được mở lại
export const undoPick = async (transfer, details, session) => {
  const items = await InventoryItem.find({
    _id: { $in: pickedItemIds(details) },
    locationId: transfer.fromLocationId,
    status: 'reserved',
  }).session(session);
  if (items.length) await moveItems(items, { status: 'available', warehouseHold: -1 }, session);
  const picked = await InventoryReservation.find({ ...PICKED_HOLD, orderId: transfer._id }).session(session);
  for (const hold of picked) {
    hold.status = 'active';
    await hold.save({ session });
    await adjustStoreHold(transfer, hold.variantId, hold.quantity, session);
  }
};

// Giữ các món vừa soạn của một dòng: trừ phần giữ theo số rồi chuyển món sang reserved
export const holdPickedItems = async ({ transfer, detail }, session) => {
  const itemIds = pickedItemIds([detail]);
  if (!itemIds.length) return;
  await takeHold({ transfer, variantId: detail.variantId, quantity: itemIds.length }, session);
  const items = await InventoryItem.find({
    _id: { $in: itemIds },
    locationId: transfer.fromLocationId,
    status: 'available',
  }).session(session);
  if (items.length !== itemIds.length) throw appError('Một số món hàng đã thay đổi vị trí hoặc trạng thái.', 409);
  await moveItems(items, { status: 'reserved', warehouseHold: 1 }, session);
};

// Đóng phần giữ theo số còn lại của phiếu: xuất kho thì consumed, hủy thì released
export const closeRemainingHold = async (transfer, status, session) => {
  const holds = await InventoryReservation.find({ ...ACTIVE_HOLD, orderId: transfer._id }).session(session);
  for (const hold of holds) {
    hold.status = status;
    await hold.save({ session });
    await adjustStoreHold(transfer, hold.variantId, -hold.quantity, session);
  }
};

// Hủy phiếu chưa xuất: món đã soạn về available, phần giữ theo số (kể cả phần đã chuyển sang món) nhả hết
export const releaseAllHolds = async (transfer, details, session) => {
  await undoPick(transfer, details, session);
  await closeRemainingHold(transfer, 'released', session);
};
