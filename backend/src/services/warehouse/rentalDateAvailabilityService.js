import mongoose from 'mongoose';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { getBalances } from './balanceQueryService.js';
import { getCustomerStock } from './customer-stock-query.js';
import {
  RENTAL_TURNAROUND_DAYS,
  computePeriodAvailability,
  computeRentalHoldOnHand,
} from './rentalScheduleRules.js';

/**
 * Trích xuất chuỗi định danh từ đối tượng bản ghi hoặc giá trị ID
 */
const idOf = (value) => String(value?._id || value || '');
/**
 * Tạo khóa ghép giữa mã biến thể và mã địa điểm kho để tra cứu lịch thuê
 */
const pairKey = (variantId, locationId) => `${idOf(variantId)}:${idOf(locationId)}`;
/**
 * Chuyển đổi giá trị đầu vào sang số không âm, mặc định là 0 nếu không hợp lệ
 */
const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

const IN_FLIGHT_STATUSES = ['renting', 'overdue', 'partially_returned'];

/**
 * Kiểm tra model Mongoose đã kết nối cơ sở dữ liệu hoặc có mock để thực hiện truy vấn
 */
const canQueryModel = (model) => Boolean(model?.db?.readyState === 1 || typeof model?.find?.mock !== 'undefined');

/**
 * Gắn phiên transaction vào câu truy vấn nếu truyền vào session hợp lệ
 */
const withOptionalSession = (query, session) => (query && session && typeof query.session === 'function' ? query.session(session) : query);

/**
 * Load active (`confirmed`) and in-flight (`renting` / `overdue` / `partially_returned`) rental bookings
 * grouped by `${variantId}:${locationId}`.
 */
export const loadRentalBookingsByPair = async ({ locationIds = [], variantIds = [] } = {}, session = null) => {
  const byPair = new Map();
  const activeSaleByPair = new Map();
  if (!locationIds.length || !variantIds.length) return { byPair, activeSaleByPair };
  if (!canQueryModel(InventoryReservation)) return { byPair, activeSaleByPair };

  const locObjectIds = locationIds.map((id) => (mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : id));
  const varObjectIds = variantIds.map((id) => (mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : id));

  const resQuery = InventoryReservation.find({
    locationId: { $in: locObjectIds },
    variantId: { $in: varObjectIds },
    status: { $in: ['active', 'consumed', 'committed'] },
  });
  withOptionalSession(resQuery, session);
  const reservations = typeof resQuery.lean === 'function' ? await resQuery.lean() : await resQuery;

  const consumedOrderIds = [
    ...new Set(
      (reservations || [])
        .filter((r) => r.orderType === 'rental' && r.status === 'consumed' && r.orderId)
        .map((r) => idOf(r.orderId)),
    ),
  ];

  let inFlightOrderMap = new Map();
  if (consumedOrderIds.length && canQueryModel(RentalOrder)) {
    const orderQuery = RentalOrder.find({
      _id: { $in: consumedOrderIds.map((id) => (mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id)) },
      rentalStatus: { $in: IN_FLIGHT_STATUSES },
    });
    withOptionalSession(orderQuery, session);
    const orders = typeof orderQuery.select === 'function'
      ? await orderQuery.select('_id rentalStatus startDate dueDate').lean()
      : await (typeof orderQuery.lean === 'function' ? orderQuery.lean() : orderQuery);
    inFlightOrderMap = new Map((orders || []).map((o) => [idOf(o._id), o]));
  }

  for (const row of reservations || []) {
    const key = pairKey(row.variantId, row.locationId);
    if (['sale', 'transfer'].includes(row.orderType) && row.status === 'active') {
      activeSaleByPair.set(key, (activeSaleByPair.get(key) || 0) + num(row.quantity));
      continue;
    }
    if (row.orderType !== 'rental') continue;

    if (row.status === 'active' || row.status === 'committed') {
      if (!byPair.has(key)) byPair.set(key, []);
      byPair.get(key).push({
        status: row.status,
        holdMode: row.holdMode,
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
      const order = inFlightOrderMap.get(idOf(row.orderId));
      if (!order) continue;
      if (!byPair.has(key)) byPair.set(key, []);
      byPair.get(key).push({
        holdMode: row.holdMode,
        orderId: row.orderId,
        variantId: row.variantId,
        locationId: row.locationId,
        quantity: num(row.quantity),
        startDate: row.startDate || order.startDate,
        dueDate: row.dueDate || order.dueDate,
        turnaroundDays: row.turnaroundDays,
        isInFlight: true,
      });
    }
  }

  return { byPair, activeSaleByPair };
};

/**
 * Kiểm tra model giữ hàng tồn kho có sẵn sàng để truy vấn lịch thuê hay không
 */
export const canQueryRentalSchedule = () => canQueryModel(InventoryReservation);

/**
 * Load pool and booking schedule context once for `(locationIds, variantIds)` so callers
 * like `cartValidationService` or `shopBranchService` can evaluate multiple date windows with O(1) DB round-trips.
 */
export const loadDateAvailabilityContext = async (
  { locationIds = [], variantIds = [], turnaroundDays = RENTAL_TURNAROUND_DAYS, now = new Date() } = {},
  session = null,
) => {
  const poolByPair = new Map();
  const bookingsByPair = new Map();
  const displayByPair = new Map();
  if (!locationIds.length || !variantIds.length || !canQueryModel(InventoryReservation)) {
    return { poolByPair, bookingsByPair, displayByPair, ready: false };
  }

  const uniqueLocations = [...new Map(locationIds.map((v) => [idOf(v), v])).values()];
  const uniqueVariants = [...new Map(variantIds.map((v) => [idOf(v), v])).values()];
  const locKeys = new Set(uniqueLocations.map(idOf));
  const varKeys = new Set(uniqueVariants.map(idOf));

  const [balancesRaw, { byPair: dbBookingsByPair, activeSaleByPair }] = session
    ? [await getBalances({ locationIds: uniqueLocations, variantIds: uniqueVariants }, session),
      await loadRentalBookingsByPair({ locationIds: uniqueLocations, variantIds: uniqueVariants }, session)]
    : await Promise.all([
      getBalances({ locationIds: uniqueLocations, variantIds: uniqueVariants }),
      loadRentalBookingsByPair({ locationIds: uniqueLocations, variantIds: uniqueVariants }),
    ]);

  const balances = (balancesRaw || []).filter((r) => locKeys.has(idOf(r.locationId)) && varKeys.has(idOf(r.variantId)));
  const balanceAggByPair = new Map();
  for (const row of balances) {
    const key = pairKey(row.variantId, row.locationId);
    if (!balanceAggByPair.has(key)) {
      balanceAggByPair.set(key, { variantId: row.variantId, locationId: row.locationId, onHand: 0, reserved: 0, unavailable: 0, renting: 0 });
    }
    const acc = balanceAggByPair.get(key);
    acc.onHand += num(row.quantityOnHand);
    acc.reserved += num(row.quantityReserved);
    acc.unavailable += num(row.quantityUnavailable);
    acc.renting += num(row.quantityRenting);
  }

  const missingPairs = [];
  for (const variantId of uniqueVariants) {
    for (const locationId of uniqueLocations) {
      const key = pairKey(variantId, locationId);
      if (!balanceAggByPair.has(key)) missingPairs.push({ variantId, locationId });
    }
  }

  const fallbackPoolByPair = new Map();
  if (missingPairs.length && canQueryModel(InventoryItem)) {
    const objectPairs = missingPairs.map((row) => ({
      variantId: mongoose.Types.ObjectId.isValid(idOf(row.variantId)) ? new mongoose.Types.ObjectId(idOf(row.variantId)) : row.variantId,
      locationId: mongoose.Types.ObjectId.isValid(idOf(row.locationId)) ? new mongoose.Types.ObjectId(idOf(row.locationId)) : row.locationId,
    }));
    const aggQuery = InventoryItem.aggregate([
      {
        $match: {
          $or: objectPairs,
          status: { $in: ['available', 'renting'] },
          condition: { $nin: ['damaged', 'unrepairable', 'missing'] },
        },
      },
      { $group: { _id: { variantId: '$variantId', locationId: '$locationId' }, quantity: { $sum: 1 } } },
    ]);
    if (session && typeof aggQuery.session === 'function') aggQuery.session(session);
    const itemCounts = await aggQuery.exec();
    for (const row of itemCounts || []) {
      fallbackPoolByPair.set(pairKey(row._id.variantId, row._id.locationId), num(row.quantity));
    }
  }

  for (const variantId of uniqueVariants) {
    for (const locationId of uniqueLocations) {
      const key = pairKey(variantId, locationId);
      const dbBookings = dbBookingsByPair.get(key) || [];
      bookingsByPair.set(key, dbBookings);
      const saleQty = activeSaleByPair.get(key) || 0;
      const bal = balanceAggByPair.get(key);
      if (bal) {
        const currentRentalHold = computeRentalHoldOnHand({
          bookings: dbBookings,
          rentingCount: bal.renting,
          maxOnHandAvailable: Math.max(0, bal.onHand - bal.unavailable),
          turnaroundDays,
          now,
        });
        const nonRentalReserved = Math.max(saleQty, Math.max(0, bal.reserved - currentRentalHold));
        const pool = Math.max(0, bal.onHand - bal.unavailable - nonRentalReserved + bal.renting);
        poolByPair.set(key, pool);
        displayByPair.set(key, { variantId, locationId, onHand: bal.onHand, unavailable: bal.unavailable, renting: bal.renting });
      } else if (fallbackPoolByPair.has(key)) {
        const rawFallback = fallbackPoolByPair.get(key) || 0;
        const pool = Math.max(0, rawFallback - saleQty);
        poolByPair.set(key, pool);
        displayByPair.set(key, { variantId, locationId, onHand: rawFallback, unavailable: 0, renting: 0 });
      }
    }
  }

  return { poolByPair, bookingsByPair, displayByPair, ready: true };
};

/**
 * Compute date-aware rental availability rows in Balance-compatible shape for `(locationIds, variantIds)`
 * over `[startDate, dueDate]` (including the default 5-day turnaround buffer for new bookings).
 *
 * Returns `{ rows, poolByPair, bookingsByPair }`:
 * - `rows`: array of `{ variantId, locationId, quantityOnHand, quantityReserved, quantityUnavailable, quantityRenting, available }`
 *   so existing `sumAvailable(rows)` and `sumByVariantLocation(rows)` return exact date-aware availability!
 */
export const getRentalDateAvailability = async (
  {
    locationIds = [],
    variantIds = [],
    startDate = null,
    dueDate = null,
    extraBookingsByPair = new Map(),
    turnaroundDays = RENTAL_TURNAROUND_DAYS,
    now = new Date(),
  } = {},
  session = null,
) => {
  if (!locationIds.length || !variantIds.length) {
    return { rows: [], poolByPair: new Map(), bookingsByPair: new Map() };
  }

  // If no dates provided or schedule models cannot be queried (legacy snapshot tests), delegate to snapshot query.
  if (!startDate || !dueDate || !canQueryModel(InventoryReservation)) {
    const snapshotRows = await getCustomerStock({ locationIds, variantIds }, session);
    return { rows: snapshotRows, poolByPair: new Map(), bookingsByPair: new Map() };
  }

  const uniqueLocations = [...new Map(locationIds.map((v) => [idOf(v), v])).values()];
  const uniqueVariants = [...new Map(variantIds.map((v) => [idOf(v), v])).values()];
  const locKeys = new Set(uniqueLocations.map(idOf));
  const varKeys = new Set(uniqueVariants.map(idOf));

  const [balancesRaw, { byPair: dbBookingsByPair, activeSaleByPair }] = await Promise.all([
    getBalances({ locationIds: uniqueLocations, variantIds: uniqueVariants }, session),
    loadRentalBookingsByPair({ locationIds: uniqueLocations, variantIds: uniqueVariants }, session),
  ]);

  const balances = (balancesRaw || []).filter((r) => locKeys.has(idOf(r.locationId)) && varKeys.has(idOf(r.variantId)));
  const balanceAggByPair = new Map();
  for (const row of balances) {
    const key = pairKey(row.variantId, row.locationId);
    if (!balanceAggByPair.has(key)) {
      balanceAggByPair.set(key, {
        variantId: row.variantId,
        locationId: row.locationId,
        onHand: 0,
        reserved: 0,
        unavailable: 0,
        renting: 0,
      });
    }
    const acc = balanceAggByPair.get(key);
    acc.onHand += num(row.quantityOnHand);
    acc.reserved += num(row.quantityReserved);
    acc.unavailable += num(row.quantityUnavailable);
    acc.renting += num(row.quantityRenting);
  }

  // Fallback for pairs without any InventoryBalance document.
  const missingPairs = [];
  for (const variantId of uniqueVariants) {
    for (const locationId of uniqueLocations) {
      const key = pairKey(variantId, locationId);
      if (!balanceAggByPair.has(key)) missingPairs.push({ variantId, locationId });
    }
  }

  const fallbackPoolByPair = new Map();
  if (missingPairs.length && canQueryModel(InventoryItem)) {
    const objectPairs = missingPairs.map((row) => ({
      variantId: mongoose.Types.ObjectId.isValid(idOf(row.variantId)) ? new mongoose.Types.ObjectId(idOf(row.variantId)) : row.variantId,
      locationId: mongoose.Types.ObjectId.isValid(idOf(row.locationId)) ? new mongoose.Types.ObjectId(idOf(row.locationId)) : row.locationId,
    }));
    const aggQuery = InventoryItem.aggregate([
      {
        $match: {
          $or: objectPairs,
          status: { $in: ['available', 'renting'] },
          condition: { $nin: ['damaged', 'unrepairable', 'missing'] },
        },
      },
      { $group: { _id: { variantId: '$variantId', locationId: '$locationId' }, quantity: { $sum: 1 } } },
    ]);
    if (session && typeof aggQuery.session === 'function') aggQuery.session(session);
    const itemCounts = await aggQuery.exec();
    for (const row of itemCounts || []) {
      const key = pairKey(row._id.variantId, row._id.locationId);
      fallbackPoolByPair.set(key, num(row.quantity));
    }
  }

  const rows = [];
  const poolByPair = new Map();
  const mergedBookingsByPair = new Map();

  for (const variantId of uniqueVariants) {
    for (const locationId of uniqueLocations) {
      const key = pairKey(variantId, locationId);
      const dbBookings = dbBookingsByPair.get(key) || [];
      const extraBookings = extraBookingsByPair.get(key) || [];
      const allBookings = [...dbBookings, ...extraBookings];
      mergedBookingsByPair.set(key, allBookings);

      const saleQty = activeSaleByPair.get(key) || 0;
      const bal = balanceAggByPair.get(key);

      let pool = 0;
      let onHandDisplay = 0;
      let unavailableDisplay = 0;
      let rentingDisplay = 0;

      if (bal) {
        onHandDisplay = bal.onHand;
        unavailableDisplay = bal.unavailable;
        rentingDisplay = bal.renting;
        const currentRentalHold = computeRentalHoldOnHand({
          bookings: dbBookings,
          rentingCount: bal.renting,
          maxOnHandAvailable: Math.max(0, bal.onHand - bal.unavailable),
          turnaroundDays,
          now,
        });
        const nonRentalReserved = Math.max(saleQty, Math.max(0, bal.reserved - currentRentalHold));
        pool = Math.max(0, bal.onHand - bal.unavailable - nonRentalReserved + bal.renting);
      } else if (fallbackPoolByPair.has(key)) {
        const rawFallback = fallbackPoolByPair.get(key) || 0;
        onHandDisplay = rawFallback;
        pool = Math.max(0, rawFallback - saleQty);
      } else {
        continue;
      }

      poolByPair.set(key, pool);
      const available = computePeriodAvailability({
        pool,
        bookings: allBookings,
        startDate,
        dueDate,
        turnaroundDays,
        now,
      });
      // Map into Balance-compatible fields so availableOf(row) === available!
      const effectiveOnHand = Math.max(onHandDisplay, pool);
      const effectiveReserved = Math.max(0, effectiveOnHand - unavailableDisplay - available);
      rows.push({
        variantId,
        locationId,
        quantityOnHand: effectiveOnHand,
        quantityReserved: effectiveReserved,
        quantityUnavailable: unavailableDisplay,
        quantityRenting: rentingDisplay,
      });
    }
  }

  return { rows, poolByPair, bookingsByPair: mergedBookingsByPair };
};
