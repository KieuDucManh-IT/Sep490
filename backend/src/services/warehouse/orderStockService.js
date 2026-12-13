// Xử lý tồn kho cho đơn thuê và đơn bán ở chi nhánh
// Đặt đơn thì giữ chỗ trước, đến lúc giao mới gắn với món cụ thể
// File này chỉ đọc tồn, muốn thay đổi thì gọi itemStateService
import {
  InventoryBalance as InventoryBalanceModel,
} from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryItem as InventoryItemModel } from '../../models/warehouse/inventory/InventoryItem.js';
import {
  InventoryReservation as InventoryReservationModel,
} from '../../models/warehouse/inventory/InventoryReservation.js';
import { RentalOrder as RentalOrderModel } from '../../models/sale&rental/RentalOrder.js';
import { idOf } from './itemBalanceRules.js';
import {
  adjustOrderReservation as defaultAdjustOrderReservation, moveItems as defaultMoveItems,
} from './itemStateService.js';
import { availableOf, sumAvailable } from './balanceQueryService.js';
import {
  RENTAL_TURNAROUND_DAYS,
  computePeriodAvailability,
  computeRentalHoldOnHand,
} from './rentalScheduleRules.js';

// Lỗi dùng chung cho phần đơn hàng
export const orderError = (status, message, code = null, details = null) =>
  Object.assign(new Error(message), { name: 'ServiceError', status, statusCode: status, code, details });

// Lỗi từ phần kho chỉ có statusCode nên gán thêm status cho controller đơn hàng
export const withStatus = (err) => {
  if (err && err.statusCode && !err.status) err.status = err.statusCode;
  if (err && err.status && !err.statusCode) err.statusCode = err.status;
  return err;
};

const BALANCE_MISMATCH_MESSAGE = 'Tồn kho chi nhánh không khớp với đơn hàng (giữ chỗ hoặc tồn không đủ). '
  + 'Vui lòng báo quản lý kho đối soát tồn.';

const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

// Hàm thuần

// Số còn dùng được của một dòng tồn
export const availableOfBalance = availableOf;

// Số khách có thể đặt tại một chi nhánh
export const availableFromBalances = sumAvailable;

// Còn đủ để giữ thêm không
export const canReserve = (row, quantity) =>
  Boolean(row) && Number(quantity) > 0 && availableOfBalance(row) >= Number(quantity);

// Gộp các dòng cùng biến thể lại
export const aggregateLines = (lines = []) => {
  const map = new Map();
  for (const line of lines || []) {
    const key = idOf(line.variantId);
    const quantity = Number(line.quantity) || 0;
    if (!map.has(key)) map.set(key, { variantId: line.variantId, quantity: 0, sku: line.sku });
    map.get(key).quantity += quantity;
  }
  return [...map.values()].filter((line) => line.quantity > 0);
};

// Kết quả kiểm tra khi khách trả đồ
// Chi nhánh không giặt sửa nên đồ lỗi để unavailable, chờ chuyển về kho tổng
export const RETURN_INSPECTION_RESULTS = Object.freeze(['ok', 'needs_service', 'missing']);
// Mỗi kết quả thì món chuyển sang trạng thái gì
export const RETURN_TRANSITIONS = Object.freeze({
  ok: Object.freeze({ status: 'available' }),
  needs_service: Object.freeze({ status: 'unavailable' }),
  missing: Object.freeze({ status: 'lost' }),
});

// Lấy trạng thái mới của món theo kết quả kiểm tra
export const returnTransition = (inspectionResult) => {
  const transition = RETURN_TRANSITIONS[inspectionResult];
  if (!transition) throw orderError(400, `Kết quả kiểm khi trả không hợp lệ: ${inspectionResult}.`);
  return { ...transition };
};

const isWriteConflict = (err) => err?.code === 112 || err?.codeName === 'WriteConflict'
  || (typeof err?.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError'));

// Service có model

// Truyền model vào để lúc test thay được bằng model giả
export const createOrderStockService = ({
  InventoryBalance,
  InventoryItem,
  InventoryReservation,
  RentalOrder = RentalOrderModel,
  moveItems,
  adjustOrderReservation,
} = {}) => {
  const requireSession = (session) => {
    if (!session) throw new Error('orderStockService phải chạy trong transaction: thiếu session.');
  };
  const withSession = (query, session) => (query && typeof query.session === 'function'
    ? query.session(session)
    : query);
  const lean = (query) => (query && typeof query.lean === 'function' ? query.lean() : query);
  const canQuery = (model) =>
    Boolean(model?.db?.readyState === 1 || typeof model?.find?.mock !== 'undefined');

  const loadVariantScheduleContext = async ({ locationId, variantId }, session) => {
    const balanceRows = canQuery(InventoryBalance)
      ? await lean(withSession(InventoryBalance.find({ locationId, variantId }), session))
      : [];
    const reservations = canQuery(InventoryReservation)
      ? await lean(withSession(InventoryReservation.find({
          locationId,
          variantId,
          status: { $in: ['active', 'consumed', 'committed'] },
        }), session))
      : [];

    const consumedOrderIds = [
      ...new Set(
        (reservations || [])
          .filter((r) => r.orderType === 'rental' && r.status === 'consumed' && r.orderId)
          .map((r) => idOf(r.orderId)),
      ),
    ];
    let inFlightOrders = new Map();
    if (consumedOrderIds.length && canQuery(RentalOrder)) {
      const q = withSession(RentalOrder.find({
        _id: { $in: consumedOrderIds },
        rentalStatus: { $in: ['renting', 'overdue', 'partially_returned'] },
      }), session);
      const orders = typeof q?.select === 'function'
        ? await lean(q.select('_id rentalStatus startDate dueDate'))
        : await lean(q);
      inFlightOrders = new Map((orders || []).map((o) => [idOf(o._id), o]));
    }

    let activeSaleQty = 0;
    const rentalBookings = [];
    for (const row of reservations || []) {
      // Hàng giữ cho phiếu gom hàng ở chi nhánh lấy tính như phần giữ của đơn bán
      if (['sale', 'transfer'].includes(row.orderType) && row.status === 'active') {
        activeSaleQty += num(row.quantity);
      } else if (row.orderType === 'rental') {
        if (row.status === 'active' || row.status === 'committed') {
          rentalBookings.push({
            status: row.status,
            holdMode: row.holdMode,
            _id: row._id,
            orderId: row.orderId,
            variantId: row.variantId,
            locationId: row.locationId,
            quantity: num(row.quantity),
            startDate: row.startDate,
            dueDate: row.dueDate,
            turnaroundDays: row.turnaroundDays,
            isInFlight: false,
          });
        } else if (row.status === 'consumed') {
          const ord = inFlightOrders.get(idOf(row.orderId));
          if (ord) {
            rentalBookings.push({
              holdMode: row.holdMode,
              _id: row._id,
              orderId: row.orderId,
              variantId: row.variantId,
              locationId: row.locationId,
              quantity: num(row.quantity),
              startDate: row.startDate || ord.startDate,
              dueDate: row.dueDate || ord.dueDate,
              turnaroundDays: row.turnaroundDays,
              isInFlight: true,
            });
          }
        }
      }
    }

    let onHand = 0;
    let unavailable = 0;
    let balanceReserved = 0;
    let renting = 0;
    for (const row of balanceRows || []) {
      onHand += num(row.quantityOnHand);
      unavailable += num(row.quantityUnavailable);
      balanceReserved += num(row.quantityReserved);
      renting += num(row.quantityRenting);
    }

    return {
      balanceRows: balanceRows || [],
      onHand,
      unavailable,
      balanceReserved,
      renting,
      activeSaleQty,
      rentalBookings,
    };
  };

  // Giữ chỗ cho đơn thuê theo ngày
  // Hai đơn không trùng ngày thì dùng chung được một món, có tính ngày nghỉ giữa hai lần thuê
  // Tăng scheduleVersion để hai người đặt cùng lúc phải chờ nhau
  const reserveRentalStock = async ({ locationId, startDate, dueDate, lines, turnaroundDays = RENTAL_TURNAROUND_DAYS }, session) => {
    requireSession(session);
    const now = new Date();
    const reserved = [];

    for (const line of aggregateLines(lines)) {
      let lockRow;
      try {
        lockRow = await InventoryBalance.findOneAndUpdate(
          { locationId, storageId: null, variantId: line.variantId },
          { $inc: { scheduleVersion: 1 } },
          { returnDocument: 'after', session },
        );
      } catch (err) {
        if (isWriteConflict(err)) {
          throw orderError(
            409,
            `Sản phẩm ${line.sku || line.variantId} vừa được khách khác đặt, vui lòng thử lại.`,
            'ERR_OUT_OF_STOCK',
            { variantId: idOf(line.variantId), requestedQuantity: line.quantity },
          );
        }
        throw err;
      }

      if (!lockRow) {
        const rows = await lean(
          withSession(InventoryBalance.find({ locationId, variantId: line.variantId }), session),
        );
        const availableQuantity = availableFromBalances(rows);
        throw orderError(
          409,
          `Sản phẩm ${line.sku || line.variantId} chỉ còn ${availableQuantity}.`,
          'ERR_OUT_OF_STOCK',
          { variantId: idOf(line.variantId), requestedQuantity: line.quantity, availableQuantity },
        );
      }

      // Trường hợp test không có InventoryReservation thì chỉ kiểm tra tồn
      if (!canQuery(InventoryReservation)) {
        const row = await adjustOrderReservation(
          { locationId, variantId: line.variantId, quantity: line.quantity },
          session,
        );
        if (!row) {
          const rows = await lean(
            withSession(InventoryBalance.find({ locationId, variantId: line.variantId }), session),
          );
          const availableQuantity = availableFromBalances(rows);
          throw orderError(
            409,
            `Sản phẩm ${line.sku || line.variantId} chỉ còn ${availableQuantity}.`,
            'ERR_OUT_OF_STOCK',
            { variantId: idOf(line.variantId), requestedQuantity: line.quantity, availableQuantity },
          );
        }
        reserved.push({ variantId: line.variantId, quantity: line.quantity });
        continue;
      }

      const ctx = await loadVariantScheduleContext({ locationId, variantId: line.variantId }, session);
      const effectiveRows = ctx.balanceRows.length ? ctx.balanceRows : [lockRow];
      const onHand = ctx.balanceRows.length ? ctx.onHand : num(lockRow.quantityOnHand);
      const unavailable = ctx.balanceRows.length ? ctx.unavailable : num(lockRow.quantityUnavailable);
      const balanceReserved = ctx.balanceRows.length ? ctx.balanceReserved : num(lockRow.quantityReserved);
      const renting = ctx.balanceRows.length ? ctx.renting : num(lockRow.quantityRenting);

      const oldRentalHold = computeRentalHoldOnHand({
        bookings: ctx.rentalBookings,
        rentingCount: renting,
        maxOnHandAvailable: Math.max(0, onHand - unavailable),
        turnaroundDays: RENTAL_TURNAROUND_DAYS,
        now,
      });
      const nonRentalReserved = Math.max(ctx.activeSaleQty, Math.max(0, balanceReserved - oldRentalHold));
      const pool = Math.max(0, onHand - unavailable - nonRentalReserved + renting);

      const availableQuantity = computePeriodAvailability({
        pool,
        bookings: turnaroundDays === 0 ? ctx.rentalBookings.map(booking => ({ ...booking, turnaroundDays: 0 })) : ctx.rentalBookings,
        startDate,
        dueDate,
        turnaroundDays,
        now,
      });

      if (availableQuantity < line.quantity) {
        throw orderError(
          409,
          `Sản phẩm ${line.sku
            || line.variantId} chỉ còn ${availableQuantity} khả dụng trong kỳ thuê đã chọn.`,
          'ERR_OUT_OF_STOCK',
          { variantId: idOf(line.variantId), requestedQuantity: line.quantity, availableQuantity },
        );
      }

      const nextBookings = [
        ...ctx.rentalBookings,
        {
          variantId: line.variantId,
          locationId,
          quantity: line.quantity,
          startDate,
          dueDate,
          turnaroundDays,
          isInFlight: false,
        },
      ];
      const maxHoldCap = Math.max(0, onHand - unavailable - nonRentalReserved);
      const newRentalHold = computeRentalHoldOnHand({
        bookings: nextBookings,
        rentingCount: renting,
        maxOnHandAvailable: maxHoldCap,
        turnaroundDays: RENTAL_TURNAROUND_DAYS,
        now,
      });
      const deltaHold = newRentalHold - oldRentalHold;

      if (deltaHold !== 0) {
        let updatedRow;
        try {
          updatedRow = await adjustOrderReservation(
            { locationId, variantId: line.variantId, quantity: deltaHold },
            session,
          );
        } catch (err) {
          if (isWriteConflict(err)) {
            throw orderError(
              409,
              `Sản phẩm ${line.sku || line.variantId} vừa được khách khác đặt, vui lòng thử lại.`,
              'ERR_OUT_OF_STOCK',
              { variantId: idOf(line.variantId), requestedQuantity: line.quantity },
            );
          }
          throw err;
        }
        if (!updatedRow) {
          throw orderError(
            409,
            `Sản phẩm ${line.sku || line.variantId} chỉ còn ${availableFromBalances(effectiveRows)}.`,
            'ERR_OUT_OF_STOCK',
            {
              variantId: idOf(line.variantId),
              requestedQuantity: line.quantity,
              availableQuantity: availableFromBalances(effectiveRows),
            },
          );
        }
      }

      reserved.push({ variantId: line.variantId, quantity: line.quantity });
    }
    return reserved;
  };

  // Giữ chỗ cho đơn, có ngày thuê thì tính theo lịch, không có thì giữ luôn
  const reserveStock = async ({ locationId, lines, startDate = null, dueDate = null, turnaroundDays = RENTAL_TURNAROUND_DAYS }, session) => {
    if (startDate && dueDate) {
      return reserveRentalStock({ locationId, startDate, dueDate, lines, turnaroundDays }, session);
    }
    requireSession(session);
    const reserved = [];
    for (const line of aggregateLines(lines)) {
      let row;
      try {
        row = await adjustOrderReservation(
          { locationId, variantId: line.variantId, quantity: line.quantity },
          session,
        );
      } catch (err) {
        if (isWriteConflict(err)) {
          throw orderError(
            409,
            `Sản phẩm ${line.sku || line.variantId} vừa được khách khác đặt, vui lòng thử lại.`,
            'ERR_OUT_OF_STOCK',
            { variantId: idOf(line.variantId), requestedQuantity: line.quantity },
          );
        }
        throw err;
      }
      if (!row) {
        const rows = await lean(
          withSession(InventoryBalance.find({ locationId, variantId: line.variantId }), session),
        );
        const availableQuantity = availableFromBalances(rows);
        throw orderError(
          409,
          `Sản phẩm ${line.sku || line.variantId} chỉ còn ${availableQuantity}.`,
          'ERR_OUT_OF_STOCK',
          { variantId: idOf(line.variantId), requestedQuantity: line.quantity, availableQuantity },
        );
      }
      reserved.push({ variantId: line.variantId, quantity: line.quantity });
    }
    return reserved;
  };

  // Đóng phần giữ chỗ của đơn và trả về số đã giữ
  // Chỗ này chưa trừ tồn, nơi gọi phải tự xử lý
  const closeReservations = async ({ orderId, orderType }, nextStatus, session) => {
    requireSession(session);
    const status = orderType === 'rental' && nextStatus === 'released'
      ? { $in: ['active', 'committed'] }
      : 'active';
    const filter = { orderId, status, ...(orderType ? { orderType } : {}) };
    const reservations = await lean(withSession(InventoryReservation.find(filter), session));
    const byVariant = new Map();
    const datedBookings = [];
    for (const row of reservations || []) {
      if (row.status === 'committed') continue;
      const key = idOf(row.variantId);
      byVariant.set(key, (byVariant.get(key) || 0) + num(row.quantity));
      if (row.startDate && row.dueDate) {
        datedBookings.push({
          holdMode: row.holdMode,
          variantId: row.variantId,
          locationId: row.locationId,
          quantity: num(row.quantity),
          startDate: row.startDate,
          dueDate: row.dueDate,
          turnaroundDays: row.turnaroundDays,
          isInFlight: false,
        });
      }
    }
    if (reservations?.length) {
      await InventoryReservation.updateMany(
        { _id: { $in: reservations.map((row) => row._id) }, status },
        { $set: { status: nextStatus } },
        { session },
      );
    }
    byVariant.datedBookings = datedBookings;
    return byVariant;
  };

  // Nhả hàng khi hủy đơn
  // Nếu còn đơn khác đang chờ thì chỉ nhả phần dư
  const releaseReserved = async ({ locationId, reservedByVariant }, session) => {
    requireSession(session);
    const datedBookings = Array.isArray(reservedByVariant?.datedBookings)
      ? reservedByVariant.datedBookings
      : [];
    if (!datedBookings.length) {
      for (const [variantId, quantity] of reservedByVariant || []) {
        if (quantity <= 0) continue;
        const row = await adjustOrderReservation({ locationId, variantId, quantity: -quantity }, session);
        if (!row) {
          throw orderError(
            409,
            BALANCE_MISMATCH_MESSAGE,
            'ERR_BALANCE_MISMATCH',
          );
        }
      }
      return;
    }

    const now = new Date();
    for (const [variantId, quantity] of reservedByVariant || []) {
      if (quantity <= 0) continue;
      const cancelledForVariant = datedBookings.filter((b) => idOf(b.variantId) === idOf(variantId));
      if (!cancelledForVariant.length || !canQuery(InventoryBalance)) {
        const row = await adjustOrderReservation({ locationId, variantId, quantity: -quantity }, session);
        if (!row) {
          throw orderError(
            409,
            BALANCE_MISMATCH_MESSAGE,
            'ERR_BALANCE_MISMATCH',
          );
        }
        continue;
      }

      const ctx = await loadVariantScheduleContext({ locationId, variantId }, session);
      const maxCap = Math.max(0, ctx.onHand - ctx.unavailable);
      const oldHold = computeRentalHoldOnHand({
        bookings: [...ctx.rentalBookings, ...cancelledForVariant],
        rentingCount: ctx.renting,
        maxOnHandAvailable: maxCap,
        turnaroundDays: RENTAL_TURNAROUND_DAYS,
        now,
      });
      const newHold = computeRentalHoldOnHand({
        bookings: ctx.rentalBookings,
        rentingCount: ctx.renting,
        maxOnHandAvailable: maxCap,
        turnaroundDays: RENTAL_TURNAROUND_DAYS,
        now,
      });
      const delta = newHold - oldHold;
      if (delta < 0) {
        const row = await adjustOrderReservation({ locationId, variantId, quantity: delta }, session);
        if (!row) {
          throw orderError(
            409,
            BALANCE_MISMATCH_MESSAGE,
            'ERR_BALANCE_MISMATCH',
          );
        }
      }
    }
  };

  // Sau khi khách trả đồ, nếu có đơn thuê sắp tới thì giữ lại để không bị bán mất
  const syncRentalHoldAfterReturn = async ({ orderId, locationId, variantIds = [] }, session) => {
    requireSession(session);
    if (orderId && canQuery(InventoryReservation)) {
      await InventoryReservation.updateMany(
        { orderId, orderType: 'rental', status: { $in: ['active', 'consumed'] } },
        { $set: { status: 'released' } },
        { session },
      );
    }
    await raiseRentalHold({ locationId, variantIds }, session);
  };

  // Tăng phần giữ trên balance cho đủ lịch thuê đang chờ, dùng khi lịch thuê vừa có thêm đơn
  const raiseRentalHold = async ({ locationId, variantIds = [] }, session) => {
    requireSession(session);
    if (!canQuery(InventoryReservation) || !canQuery(InventoryBalance)) return;
    const now = new Date();
    const uniqueVariants = [...new Set((variantIds || []).map(idOf).filter(Boolean))];
    for (const variantId of uniqueVariants) {
      const ctx = await loadVariantScheduleContext({ locationId, variantId }, session);
      const activeRentals = ctx.rentalBookings.filter((b) => !b.isInFlight);
      if (!activeRentals.length) continue;
      const storeRow = ctx.balanceRows.find((r) => r.storageId === null || r.storageId === undefined);
      if (!storeRow) continue;
      const maxCap = Math.max(0, ctx.onHand - ctx.unavailable - ctx.activeSaleQty);
      const neededRentalHold = computeRentalHoldOnHand({
        bookings: ctx.rentalBookings,
        rentingCount: ctx.renting,
        maxOnHandAvailable: maxCap,
        turnaroundDays: RENTAL_TURNAROUND_DAYS,
        now,
      });
      const expectedTotalReserved = ctx.activeSaleQty + neededRentalHold;
      const storeReserved = num(storeRow.quantityReserved);
      if (storeReserved < expectedTotalReserved) {
        const increase = Math.min(
          Math.max(0, num(storeRow.quantityOnHand) - num(storeRow.quantityUnavailable) - storeReserved),
          expectedTotalReserved - storeReserved,
        );
        if (increase > 0) {
          await adjustOrderReservation({ locationId, variantId, quantity: increase }, session);
        }
      }
    }
  };

  // Gán món cho đơn thuê
  const reserveItemsForOrder = (items, session) => moveItems(items, { status: 'reserved' }, session);

  // Bỏ gán món khi hủy đơn thuê
  const releaseItemsFromOrder = (items, session) =>
    moveItems((items || []).filter((item) => item.status === 'reserved'), { status: 'available' }, session);

  // Bàn giao đồ cho khách và nhả phần giữ chỗ của đơn
  // Hai việc phải làm cùng lúc, tách ra sẽ bị báo thiếu tồn
  const handoverItems = ({ locationId, items, reservedByVariant }, session) => {
    const adjustments = [...(reservedByVariant || new Map())]
      .filter(([, quantity]) => quantity > 0)
      .map(([variantId, quantity]) => ({
        locationId,
        storageId: null,
        variantId,
        quantityReserved: -quantity,
      }));
    return moveItems(items, { status: 'renting' }, session, { adjustments });
  };

  // Khách trả đồ, món chuyển trạng thái theo kết quả kiểm tra
  const returnItems = async (entries, session) => {
    const byId = new Map(
      (entries
        || []).map(({ item, inspectionResult }) => [idOf(item._id), returnTransition(inspectionResult)]),
    );
    for (const { item } of entries || []) {
      if (item.status !== 'renting') {
        throw orderError(
          409,
          `Món hàng ${item.itemCode
            || item._id} không ở trạng thái đang cho thuê (hiện tại: ${item.status}).`,
        );
      }
    }
    return moveItems((entries || []).map(({ item }) => item), (item) => byId.get(idOf(item._id)), session);
  };

  // Bán hàng, lấy món cũ nhất trước
  const sellItems = async ({ locationId, variantId, quantity, reservedQuantity = 0, sku }, session) => {
    requireSession(session);
    const query = InventoryItem.find({
      locationId, variantId, status: 'available',
    }).sort({ createdAt: 1, _id: 1 }).limit(quantity);
    const items = await withSession(query, session);
    if ((items || []).length < quantity) {
      throw orderError(
        409,
        `Sản phẩm ${sku
          || variantId} chỉ còn ${(items
            || []).length} món dùng được tại chi nhánh, không đủ ${quantity} để hoàn tất đơn.`,
        'ERR_OUT_OF_STOCK',
        { variantId: idOf(variantId), requestedQuantity: quantity, availableQuantity: (items || []).length },
      );
    }
    const adjustments = reservedQuantity > 0
      ? [{ locationId, storageId: null, variantId, quantityReserved: -reservedQuantity }]
      : [];
    return moveItems(items, { status: 'sold' }, session, { adjustments });
  };

  return {
    reserveStock, reserveRentalStock, closeReservations, releaseReserved, syncRentalHoldAfterReturn,
    raiseRentalHold,
    reserveItemsForOrder, releaseItemsFromOrder, handoverItems, returnItems, sellItems,
  };
};

const defaultService = createOrderStockService({
  InventoryBalance: InventoryBalanceModel,
  InventoryItem: InventoryItemModel,
  InventoryReservation: InventoryReservationModel,
  RentalOrder: RentalOrderModel,
  moveItems: defaultMoveItems,
  adjustOrderReservation: defaultAdjustOrderReservation,
});

// Các hàm dùng chung cho phần đơn hàng
export const {
  reserveStock,
  reserveRentalStock,
  closeReservations,
  releaseReserved,
  syncRentalHoldAfterReturn,
  raiseRentalHold,
  reserveItemsForOrder, releaseItemsFromOrder, handoverItems, returnItems, sellItems,
} = defaultService;
