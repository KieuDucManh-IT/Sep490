// Gom hàng cho đơn mua, đơn thuê online khi chi nhánh giao không đủ tồn
// Lúc đặt đơn: lập kế hoạch, giữ hàng ở từng nơi lấy và tạo phiếu chuyển tự duyệt về chi nhánh giao
// Nhận đủ mọi phiếu thì đơn về confirmed; thiếu thì quản lý chi nhánh giao chọn giao một phần hoặc hủy đơn
// File này chỉ dùng model và service kho cấp thấp, không import service đơn hàng hay điều chuyển
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { Shop } from '../../models/shop/Shop.js';
import { createNotification } from '../system/notificationService.js';
import { getAvailable, getBalances, sumAvailable } from './balanceQueryService.js';
import { buildConsolidationPlan } from './consolidationPlanRules.js';
import { adjustOrderReservation } from './itemStateService.js';
import { orderError, raiseRentalHold, releaseReserved } from './orderStockService.js';
import { checkRentalAvailability, checkSalesAvailability } from './productInventoryHelper.js';
import { RENTAL_TURNAROUND_DAYS } from './rentalScheduleRules.js';
import { makeCode } from './shared/codes.js';
import { heldForTransfersByVariant, releaseTransferHold } from './transferForwardService.js';

// Đơn thuê cần gom hàng thì ngày bắt đầu phải cách hôm nay ít nhất từng này ngày
export const CONSOLIDATION_RENTAL_LEAD_DAYS = 3;

const ORDER_MODELS = { SalesOrder, RentalOrder };
const DONE_TRANSFER_STATUSES = ['shipped', 'completed'];
const idOf = (value) => String(value?._id ?? value ?? '');
const isWriteConflict = (error) => error?.code === 112 || error?.codeName === 'WriteConflict'
  || (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'));

// Ngày sớm nhất được bắt đầu thuê khi đơn cần gom hàng, dạng yyyy-mm-dd theo giờ máy chủ
export const earliestConsolidationStart = (now = new Date()) => {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + CONSOLIDATION_RENTAL_LEAD_DAYS);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// Kho tổng và các chi nhánh đang hoạt động, kèm tọa độ của chi nhánh để so khoảng cách
const loadActiveLocations = async (session) => {
  const rows = await InventoryLocation.find({ status: 'active', type: { $in: ['warehouse', 'store'] } })
    .populate('shopId', 'latitude longitude status isDeleted')
    .session(session)
    .lean();
  return rows
    .filter((row) => row.type === 'warehouse' || (row.shopId?.status === 'ACTIVE' && !row.shopId?.isDeleted))
    .map((row) => ({
      locationId: idOf(row._id),
      type: row.type,
      latitude: row.shopId?.latitude ?? null,
      longitude: row.shopId?.longitude ?? null,
    }));
};

// Khả dụng của chi nhánh giao, đơn thuê tính theo kỳ thuê như lúc đặt đơn thường
const deliveryAvailable = async ({ variantId, deliveryLocationId, startDate, dueDate }, session) => {
  const check = startDate && dueDate
    ? await checkRentalAvailability(variantId, deliveryLocationId, 1, startDate, dueDate, session)
    : await checkSalesAvailability(variantId, deliveryLocationId, 1, session);
  return Math.max(0, Number(check.availableQty) || 0);
};

// Khả dụng của kho tổng, đã trừ hàng đang giữ cho các phiếu chuyển tiếp
const centralAvailable = async (locationId, variantId, session) => {
  const available = await getAvailable({ locationId, variantId }, session);
  const held = await heldForTransfersByVariant({ locationId, variantIds: [variantId] }, session);
  return Math.max(0, available - (held.get(idOf(variantId)) || 0));
};

// Khả dụng của từng nơi cho các biến thể của đơn
// Chi nhánh lấy chỉ cho đi phần balance còn trống, phần này đã trừ lịch thuê sắp tới và hàng đang giữ
export const loadSystemStock = async ({
  variantIds,
  deliveryLocationId,
  startDate,
  dueDate,
}, session = null) => {
  const locations = await loadActiveLocations(session);
  const deliveryId = idOf(deliveryLocationId);
  if (!locations.some((place) => place.locationId === deliveryId)) {
    locations.push({ locationId: deliveryId, type: 'store', latitude: null, longitude: null });
  }
  const otherStores = locations.filter((place) => place.type === 'store' && place.locationId !== deliveryId);
  const balances = otherStores.length && variantIds.length
    ? await getBalances({ locationIds: otherStores.map((place) => place.locationId), variantIds }, session)
    : [];
  const stock = {};
  for (const variantId of variantIds.map(idOf)) {
    const row = {};
    row[deliveryId] = await deliveryAvailable({ variantId, deliveryLocationId, startDate, dueDate }, session);
    for (const place of locations.filter((item) => item.type === 'warehouse')) {
      row[place.locationId] = await centralAvailable(place.locationId, variantId, session);
    }
    for (const place of otherStores) {
      row[place.locationId] = sumAvailable(balances.filter((balance) =>
        idOf(balance.locationId) === place.locationId && idOf(balance.variantId) === variantId));
    }
    stock[variantId] = row;
  }
  return { stock, locations };
};

// Tồn của biến thể tại chi nhánh giao và trên toàn hệ thống, dùng cho trang chi tiết và xem trước
const summarizeStock = (stock, deliveryId) => Object.fromEntries(
  Object.entries(stock).map(([variantId, row]) => [
    variantId,
    {
      branchAvailable: row[deliveryId] || 0,
      systemAvailable: Object.values(row).reduce((total, value) => total + (Number(value) || 0), 0),
    },
  ]),
);

// Xem trước, chỉ đọc: có cần gom hàng không, đặt tối đa được bao nhiêu, ngày thuê sớm nhất
export const previewConsolidation = async ({ locationId, items = [], startDate = null, dueDate = null }) => {
  const lines = items.map((item) => ({
    variantId: idOf(item.variantId),
    quantity: Number(item.quantity) || 0,
  }));
  const variantIds = [...new Set(lines.map((line) => line.variantId))];
  const {
    stock,
    locations,
  } = await loadSystemStock({ variantIds, deliveryLocationId: locationId, startDate, dueDate });
  const plan = buildConsolidationPlan({ lines, deliveryLocationId: locationId, stock, locations });
  const summary = summarizeStock(stock, idOf(locationId));
  return {
    needsConsolidation: plan.needsConsolidation,
    lines: plan.lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      ...summary[line.variantId],
    })),
    shortage: plan.shortage,
    sourceCount: plan.transfers.length,
    earliestRentalStartDate: earliestConsolidationStart(),
  };
};

// Lập kế hoạch lúc đặt đơn, chạy trong transaction tạo đơn
// Trả phần lấy ở chi nhánh giao và kế hoạch gom; thiếu toàn hệ thống hoặc khách chưa đồng ý thì báo lỗi
export const planOrderStock = async ({
  locationId, lines, startDate = null, dueDate = null, acceptConsolidation = false,
}, session) => {
  const variantIds = [...new Set(lines.map((line) => idOf(line.variantId)))];
  const {
    stock,
    locations,
  } = await loadSystemStock({ variantIds, deliveryLocationId: locationId, startDate, dueDate }, session);
  const plan = buildConsolidationPlan({ lines, deliveryLocationId: locationId, stock, locations });
  const skuOf = new Map(lines.map((line) => [idOf(line.variantId), line.sku || idOf(line.variantId)]));
  if (plan.shortage.length) {
    const [first] = plan.shortage;
    throw orderError(
      409,
      `Sản phẩm ${skuOf.get(first.variantId)} chỉ còn tối đa ${first.maxQuantity} trên toàn hệ thống.`,
      'ERR_OUT_OF_STOCK',
      { shortage: plan.shortage },
    );
  }
  if (plan.needsConsolidation && startDate) {
    const earliest = earliestConsolidationStart();
    if (String(startDate).slice(0, 10) < earliest) {
      throw orderError(
        400,
        `Đơn cần gom hàng từ nơi khác nên ngày bắt đầu thuê sớm nhất là ${earliest}.`,
        'ERR_CONSOLIDATION_LEAD_TIME',
        { earliestRentalStartDate: earliest },
      );
    }
  }
  if (plan.needsConsolidation && !acceptConsolidation) {
    throw orderError(
      409,
      'Cần gom hàng từ nơi khác, đơn có thể giao muộn 1–2 ngày. Vui lòng xác nhận để tiếp tục đặt.',
      'ERR_NEEDS_CONSOLIDATION',
      { sourceCount: plan.transfers.length, lines: plan.lines },
    );
  }
  const deliveryId = idOf(locationId);
  const localLines = plan.lines
    .map((line) => ({
      variantId: line.variantId,
      sku: skuOf.get(line.variantId),
      quantity: line.sources.filter((source) => source.locationId === deliveryId)
        .reduce((total, source) => total + source.quantity, 0),
    }))
    .filter((line) => line.quantity > 0);
  return { plan, localLines, locations };
};

// Giữ hàng ở chi nhánh lấy bằng cách tăng quantityReserved, hết hàng hoặc bị khách khác giành thì báo 409
const holdAtStore = async ({ locationId, variantId, quantity }, session) => {
  let row = null;
  try {
    row = await adjustOrderReservation({ locationId, variantId, quantity }, session);
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  if (!row) {
    throw orderError(
      409,
      'Hàng ở chi nhánh khác vừa được khách khác đặt, vui lòng thử lại.',
      'ERR_OUT_OF_STOCK',
    );
  }
};

// Tạo phiếu chuyển tự duyệt cho từng nơi lấy và giữ hàng ở nơi đó, chạy chung transaction với đơn
export const holdConsolidationSources = async ({ plan, locations, order, orderType, session, preheldOrderId = null, approvedBy = null }) => {
  const typeOf = new Map(locations.map((place) => [place.locationId, place.type]));
  const created = [];
  const now = new Date();
  for (const group of plan.transfers) {
    const fromStore = typeOf.get(group.fromLocationId) === 'store';
    for (const item of group.items) {
      if (preheldOrderId) {
        const hold = await InventoryReservation.findOne({ orderId: preheldOrderId, orderType: 'transfer',
          locationId: group.fromLocationId, variantId: item.variantId, status: 'active', quantity: item.quantity }).session(session);
        if (!hold) throw orderError(409, 'Phần hàng giữ cho yêu cầu gom không còn khớp.', 'ERR_CONSOLIDATION_HOLD');
        continue;
      }
      if (!fromStore) await InventoryBalance.updateMany({ locationId: group.fromLocationId, variantId: item.variantId },
        { $inc: { scheduleVersion: 1 } }, { session });
      if (fromStore) {
        await holdAtStore(
          { locationId: group.fromLocationId, variantId: item.variantId, quantity: item.quantity },
          session,
        );
      } else if (await centralAvailable(group.fromLocationId, item.variantId, session) < item.quantity) {
        throw orderError(
          409,
          'Hàng ở kho tổng vừa được dùng cho yêu cầu khác, vui lòng thử lại.',
          'ERR_OUT_OF_STOCK',
        );
      }
    }
    const [transfer] = await StockTransfer.create([{
      transferCode: makeCode('DC'),
      direction: fromStore ? 'branch_to_branch' : 'central_to_branch',
      fromLocationId: group.fromLocationId,
      toLocationId: order.locationId,
      createdBy: approvedBy || order.customerId,
      approvedBy,
      approvedAt: now,
      status: 'approved',
      sourceOrderType: orderType,
      sourceOrderId: order._id,
      note: `Gom hàng cho đơn ${order.orderCode}.`,
    }], { session });
    await StockTransferDetail.insertMany(group.items.map((item) => ({
      transferId: transfer._id,
      variantId: item.variantId,
      quantityRequested: item.quantity,
      quantityApproved: item.quantity,
    })), { session });
    if (preheldOrderId) {
      await InventoryReservation.updateMany({ orderId: preheldOrderId, orderType: 'transfer', status: 'active',
        locationId: group.fromLocationId, variantId: { $in: group.items.map(item => item.variantId) } },
      { $set: { orderId: transfer._id } }, { session });
    } else await InventoryReservation.insertMany(group.items.map((item) => ({
      variantId: item.variantId,
      locationId: group.fromLocationId,
      orderType: 'transfer',
      orderId: transfer._id,
      quantity: item.quantity,
      reservedAt: now,
    })), { session });
    created.push(transfer);
  }
  return created;
};

// Nhả phần quantityReserved đã tăng ở chi nhánh lấy, dùng khi phiếu gom xuất kho hoặc bị hủy
export const releaseSourceStoreHold = async (transfer, details, session) => {
  if (!transfer.sourceOrderId || transfer.direction !== 'branch_to_branch') return;
  for (const detail of details) {
    const quantity = detail.quantityApproved || 0;
    if (quantity > 0) {
      await adjustOrderReservation({
        locationId: transfer.fromLocationId, variantId: detail.variantId, quantity: -quantity,
      }, session);
    }
  }
};

// Hủy các phiếu gom của đơn và nhả hàng đã giữ, đã có phiếu xuất kho thì không cho hủy
export const cancelOrderConsolidation = async (order, session) => {
  if (order.fulfillment?.requestStatus === 'requested' ||
      (!order.fulfillment?.requestStatus && order.fulfillment?.approvedAt && order.fulfillment?.sources?.length)) {
    const held = await InventoryReservation.find({ orderId: order._id, orderType: 'transfer', status: 'active' }).session(session);
    const locations = await InventoryLocation.find({ _id: { $in: held.map(row => row.locationId) } }).session(session).lean();
    for (const row of held) {
      if (locations.some(location => idOf(location) === idOf(row.locationId) && location.type === 'store')) {
        await adjustOrderReservation({ locationId: row.locationId, variantId: row.variantId, quantity: -row.quantity }, session);
      }
    }
    await InventoryReservation.updateMany({ orderId: order._id, orderType: 'transfer', status: 'active' },
      { $set: { status: 'released' } }, { session });
    order.fulfillment.requestStatus = 'cancelled';
  }
  const transfers = await StockTransfer.find({ sourceOrderId: order._id }).session(session);
  if (transfers.some((transfer) => DONE_TRANSFER_STATUSES.includes(transfer.status))) {
    throw orderError(
      409,
      'Đơn đã có phiếu gom hàng xuất kho nên không thể hủy. Vui lòng liên hệ cửa hàng.',
      'ERR_CONSOLIDATION_SHIPPED',
    );
  }
  for (const transfer of transfers.filter((row) => row.status !== 'cancelled')) {
    const details = await StockTransferDetail.find({ transferId: transfer._id }).session(session);
    await releaseSourceStoreHold(transfer, details, session);
    await releaseTransferHold(transfer._id, 'released', session);
    transfer.status = 'cancelled';
    transfer.cancelledAt = new Date();
    transfer.cancelReason = `Hủy theo đơn ${order.orderCode}`;
    await transfer.save({ session });
  }
};

// Giữ hàng của đơn ở chi nhánh giao cho số món đạt vừa nhận qua phiếu gom
const holdArrivedStock = async ({ order, orderType, detail, quantity, sourceTransferId }, session) => {
  const rental = orderType === 'RentalOrder';
  await InventoryReservation.create([{
    variantId: detail.variantId,
    locationId: order.locationId,
    orderType: rental ? 'rental' : 'sale',
    orderId: order._id,
    sourceTransferId,
    quantity,
    startDate: rental ? order.startDate : null,
    dueDate: rental ? order.dueDate : null,
    turnaroundDays: rental ? (order.fulfillment?.approvedAt ? 0 : RENTAL_TURNAROUND_DAYS) : undefined,
    reservedAt: new Date(),
  }], { session });
  if (rental) {
    await raiseRentalHold({ locationId: order.locationId, variantIds: [detail.variantId] }, session);
    return;
  }
  const row = await adjustOrderReservation(
    { locationId: order.locationId, variantId: detail.variantId, quantity },
    session,
  );
  if (!row) {
    throw orderError(409, 'Tồn chi nhánh giao không khớp với hàng vừa nhận, vui lòng báo quản lý kho.');
  }
};

// Rebuild this receipt's rental hold in the same transaction as receipt amendments.
export const releaseArrivedRentalHold = async (transfer, session) => {
  if (transfer.sourceOrderType !== 'RentalOrder') return;
  const held = await InventoryReservation.find({ orderId: transfer.sourceOrderId, sourceTransferId: transfer._id,
    orderType: 'rental', status: 'active' }).session(session).lean();
  if (!held.length) return;
  const quantities = new Map();
  for (const row of held) quantities.set(idOf(row.variantId), (quantities.get(idOf(row.variantId)) || 0) + row.quantity);
  quantities.datedBookings = held;
  await InventoryReservation.updateMany({ _id: { $in: held.map(row => row._id) } }, { $set: { status: 'released' } }, { session });
  await releaseReserved({ locationId: transfer.toLocationId, reservedByVariant: quantities }, session);
};

// Gọi khi chi nhánh nhận một phần hoặc chốt phiếu: giữ số đã nhận và chỉ xác nhận đơn khi tất cả phiếu hoàn tất.
// Trả về thông tin để gửi thông báo sau khi transaction xong
export const onOrderTransferCompleted = async ({ transfer, details, session }) => {
  const Model = ORDER_MODELS[transfer.sourceOrderType];
  if (!Model) return null;
  const order = await Model.findById(transfer.sourceOrderId).session(session);
  const statusField = transfer.sourceOrderType === 'RentalOrder' ? 'rentalStatus' : 'orderStatus';
  if (!order || order[statusField] !== 'awaiting_stock') return null;
  for (const detail of details) {
    const good = Math.max(0, (detail.quantityReceived || 0) - (detail.quantityDamaged || 0));
    const held = await InventoryReservation.find({ orderId: order._id, sourceTransferId: transfer._id,
      variantId: detail.variantId, status: 'active' }).session(session).lean();
    const additional = good - held.reduce((sum, row) => sum + row.quantity, 0);
    if (additional > 0) {
      await holdArrivedStock({ order, orderType: transfer.sourceOrderType, detail, quantity: additional, sourceTransferId: transfer._id }, session);
    }
  }
  const transfers = await StockTransfer.find({ sourceOrderId: order._id, status: { $ne: 'cancelled' } })
    .session(session)
    .lean();
  if (transfers.some((row) => row.status !== 'completed')) return { order, outcome: 'waiting' };
  const allDetails = await StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .session(session)
    .lean();
  const short = allDetails.some((row) =>
    (row.quantityReceived || 0) - (row.quantityDamaged || 0) < (row.quantityApproved || 0));
  if (short) {
    order.consolidation.shortage = true;
  } else {
    order[statusField] = 'confirmed';
    if (transfer.sourceOrderType === 'SalesOrder') order.confirmedAt = new Date();
  }
  await order.save({ session });
  return { order, outcome: short ? 'shortage' : 'ready' };
};

// Quản lý chi nhánh của một kho cửa hàng
const branchManagerOf = async (locationId) => {
  const location = await InventoryLocation.findById(locationId).select('shopId').lean();
  const shop = location?.shopId ? await Shop.findById(location.shopId).select('managerId').lean() : null;
  return shop?.managerId || null;
};

// Gửi thông báo, lỗi chỉ ghi log
const notify = async (payload) => {
  if (!payload.userId) return;
  try {
    await createNotification({ type: 'system', ...payload });
  } catch (error) {
    console.error('[orderConsolidation] Lỗi gửi thông báo:', error.message);
  }
};

// Báo quản lý chi nhánh lấy có phiếu cần soạn và chi nhánh giao có hàng sắp về, gọi sau khi đặt đơn xong
export const notifyConsolidationCreated = async (order, transfers) => {
  for (const transfer of transfers) {
    if (transfer.direction === 'branch_to_branch') {
      await notify({
        userId: await branchManagerOf(transfer.fromLocationId),
        title: 'Có phiếu gom hàng cần soạn',
        message: `Phiếu ${transfer.transferCode} lấy hàng cho đơn ${order.orderCode}, `
          + 'vui lòng soạn và xuất hàng.',
        link: '/branch/stock-requests',
        referenceType: 'StockTransfer',
        referenceId: transfer._id,
      });
    }
  }
  await notify({
    userId: await branchManagerOf(order.locationId),
    title: 'Đơn đang gom hàng',
    message: `Đơn ${order.orderCode} cần gom hàng từ ${transfers.length} nơi khác, hàng đang về chi nhánh.`,
    link: '/branch/stock-requests',
    referenceType: transfers.length ? 'StockTransfer' : '',
    referenceId: transfers[0]?._id || null,
  });
};

// Báo khách đơn đã gom đủ, hoặc báo chi nhánh giao đơn đang thiếu hàng, gọi sau khi chốt nhận phiếu
export const notifyConsolidationProgress = async (result) => {
  if (!result || result.outcome === 'waiting') return;
  const { order, outcome } = result;
  if (outcome === 'ready') {
    await notify({
      userId: order.customerId,
      title: 'Đơn đã gom đủ hàng',
      message: `Đơn ${order.orderCode} đã đủ hàng và đang được chuẩn bị giao.`,
      referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
      referenceId: order._id,
    });
    return;
  }
  await notify({
    userId: await branchManagerOf(order.locationId),
    title: 'Đơn gom hàng bị thiếu',
    message: `Đơn ${order.orderCode} không gom đủ hàng. Hãy chọn giao phần đang có hoặc hủy đơn.`,
    referenceType: order.rentalStatus ? 'RentalOrder' : 'SalesOrder',
    referenceId: order._id,
  });
};

// Các phiếu gom của một đơn, để màn chi tiết đơn hiện nơi lấy và trạng thái
export const findOrderTransfers = (orderId) => StockTransfer.find({ sourceOrderId: orderId })
  .select('transferCode status direction fromLocationId toLocationId shortShipReason')
  .populate('fromLocationId', 'code name type')
  .sort({ createdAt: 1 })
  .lean();

// Số món đạt còn thiếu theo từng biến thể, tính trên mọi phiếu gom đã chốt nhận
export const shortageOfOrder = async (orderId, session) => {
  const transfers = await StockTransfer.find({ sourceOrderId: orderId, status: { $ne: 'cancelled' } })
    .select('_id status')
    .session(session)
    .lean();
  const details = await StockTransferDetail.find({ transferId: { $in: transfers.map((row) => row._id) } })
    .session(session)
    .lean();
  const short = new Map();
  for (const detail of details) {
    const missing = (detail.quantityApproved || 0)
      - Math.max(0, (detail.quantityReceived || 0) - (detail.quantityDamaged || 0));
    if (missing > 0) short.set(idOf(detail.variantId), (short.get(idOf(detail.variantId)) || 0) + missing);
  }
  return { transfers, short };
};
