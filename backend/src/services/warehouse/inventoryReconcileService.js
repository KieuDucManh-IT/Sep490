// So tồn đang lưu với số món thực tế, dùng để dò và sửa khi bị lệch
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { StorageLocation } from '../../models/warehouse/location/StorageLocation.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { StockRelocation } from '../../models/warehouse/transfer/StockRelocation.js';
import { StockRelocationDetail } from '../../models/warehouse/transfer/StockRelocationDetail.js';
import { StockTransfer } from '../../models/warehouse/transfer/StockTransfer.js';
import { StockTransferDetail } from '../../models/warehouse/transfer/StockTransferDetail.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import {
  balanceKey,
  checkBalanceInvariant,
  computeExpectedBalances,
  diffBalances,
} from './itemBalanceRules.js';
import { RENTAL_TURNAROUND_DAYS, computeRentalHoldOnHand } from './rentalScheduleRules.js';

const BASE_FIELDS = ['quantityOnHand', 'quantityReserved', 'quantityUnavailable'];
// Người giữ mà mỗi món reserved cộng 1 vào quantityReserved (TASK-032)
// Đơn thuê vẫn giữ theo lịch như cũ: món đã gán không cộng thêm
const COUNTED_HOLDERS = ['sale', 'relocation', 'transfer', 'branch_return'];
// transfer là hàng chi nhánh giữ cho phiếu gom hàng của đơn, tính như đơn bán
const ORDER_RESERVATION_TYPES = ['sale', 'rental', 'transfer'];
/**
 * Chuyển đổi mảng chuỗi ID sang mảng đối tượng mongoose.Types.ObjectId
 */
const toObjectIds = (ids) => ids.map((id) => new mongoose.Types.ObjectId(String(id)));
/**
 * Gắn phiên transaction MongoDB vào truy vấn Mongoose nếu có session truyền vào
 */
const withSession = (query, session) => (session ? query.session(session) : query);

// Các cột số lượng cần so
export const balanceFieldsInUse = () => (InventoryBalance.schema.path('quantityRenting')
  ? [...BASE_FIELDS, 'quantityRenting']
  : BASE_FIELDS);

// Không truyền biến thể thì so hết
const variantIdsToReconcile = async ({ variantIds } = {}, session) => {
  const filter = {};
  if (variantIds?.length) filter._id = { $in: toObjectIds(variantIds) };
  return withSession(ProductVariant.find(filter).distinct('_id'), session);
};

// Tìm các món đang bị phiếu kho giữ: phiếu di chuyển kệ, phiếu trả đã duyệt, phiếu chuyển kho đang soạn
// Món giữ cho đơn khách thì không tính vì đã có InventoryReservation
export const warehouseHeldItemIds = async (session) => {
  const [relocationIds, returnIds, pickingIds] = await Promise.all([
    withSession(
      StockRelocation.find({ status: { $in: ['assigned', 'in_progress'] } }).distinct('_id'),
      session,
    ),
    withSession(
      StockTransfer.find({ direction: 'branch_to_central', status: 'approved' }).distinct('_id'),
      session,
    ),
    withSession(
      StockTransfer.find({ direction: { $ne: 'branch_to_central' }, status: 'preparing' }).distinct('_id'),
      session,
    ),
  ]);
  const [relocationLines, returnLines, pickingLines] = await Promise.all([
    relocationIds.length
      ? withSession(
        StockRelocationDetail.find({ relocationId: { $in: relocationIds } }).select('itemIds').lean(),
        session,
      )
      : [],
    returnIds.length
      ? withSession(
        StockTransferDetail.find({ transferId: { $in: returnIds } }).select('itemIds').lean(),
        session,
      )
      : [],
    pickingIds.length
      ? withSession(
        StockTransferDetail.find({ transferId: { $in: pickingIds } }).select('pickAllocations').lean(),
        session,
      )
      : [],
  ]);
  const picked = pickingLines.flatMap((line) => (line.pickAllocations || []).flatMap((row) => row.itemIds || []));
  return new Set([
    ...[...relocationLines, ...returnLines].flatMap((line) => (line.itemIds || []).map(String)),
    ...picked.map(String),
  ]);
};

// Tính tồn đúng ra phải có dựa theo các món
export const computeExpectedIndividualBalances = async ({ variantIds, locationIds } = {}, session = null) => {
  const ids = await variantIdsToReconcile({ variantIds }, session);
  if (!ids.length) return { variantIds: [], expected: new Map(), orphanReservedItemIds: [] };
  const match = { variantId: { $in: ids } };
  if (locationIds?.length) match.locationId = { $in: toObjectIds(locationIds) };

  const statusCounts = (await withSession(InventoryItem.aggregate([
    { $match: match },
    {
      $group: {
        _id: {
          locationId: '$locationId',
          storageId: { $ifNull: ['$storageId', null] },
          variantId: '$variantId',
          status: '$status',
        },
        count: { $sum: 1 },
      },
    },
  ]), session)).map((row) => ({ ...row._id, count: row.count }));

  const heldIds = await warehouseHeldItemIds(session);
  const reservedItems = await withSession(
    InventoryItem.find({ ...match, status: 'reserved' }).select('_id locationId storageId variantId heldBy').lean(),
    session,
  );
  const heldMap = new Map();
  const notHeld = [];
  for (const item of reservedItems) {
    // Món có người giữ (heldBy) theo mô hình mới đều cộng 1, dữ liệu cũ thì dò theo phiếu kho
    if (!heldIds.has(String(item._id)) && !COUNTED_HOLDERS.includes(item.heldBy?.type)) {
      notHeld.push(item._id);
      continue;
    }
    const key = balanceKey(item);
    if (!heldMap.has(key)) {
      heldMap.set(key, {
        locationId: item.locationId,
        storageId: item.storageId ?? null,
        variantId: item.variantId,
        count: 0,
      });
    }
    heldMap.get(key).count += 1;
  }
  // Món đang giữ mà không thuộc phiếu hay đơn nào thì cần cảnh báo
  const assignedItemIds = notHeld.length
    ? await withSession(
      RentalOrderItem.find({ itemId: { $in: notHeld }, status: 'assigned' }).distinct('itemId'),
      session,
    )
    : [];
  const assignedToOrder = new Set(assignedItemIds.map(String));
  const saleLines = notHeld.length
    ? await withSession(SalesOrderDetail.find({ reservedItemIds: { $in: notHeld } })
      .select('salesOrderId reservedItemIds').lean(), session)
    : [];
  const activeSaleIds = saleLines.length
    ? await withSession(SalesOrder.find({
      _id: { $in: saleLines.map(line => line.salesOrderId) },
      orderStatus: { $in: ['draft', 'awaiting_stock', 'confirmed', 'processing', 'shipped'] },
    }).distinct('_id'), session)
    : [];
  const activeSales = new Set(activeSaleIds.map(String));
  for (const line of saleLines) {
    if (activeSales.has(String(line.salesOrderId))) {
      for (const id of line.reservedItemIds || []) assignedToOrder.add(String(id));
    }
  }
  const orphanReservedItemIds = notHeld.filter((id) => !assignedToOrder.has(String(id)));

  const storeIds = await withSession(
    InventoryLocation.find({
      type: 'store',
      ...(locationIds?.length ? { _id: { $in: toObjectIds(locationIds) } } : {}),
    })
      .distinct('_id'),
    session,
  );
  const activeReservations = storeIds.length ? await withSession(InventoryReservation.find({
    status: { $in: ['active', 'consumed'] },
    orderType: { $in: ORDER_RESERVATION_TYPES },
    variantId: { $in: ids },
    locationId: { $in: storeIds },
  }).lean(), session) : [];

  const consumedRentalOrderIds = [...new Set(
    activeReservations.filter((r) => r.orderType === 'rental' && r.status === 'consumed' && r.orderId)
      .map((r) => String(r.orderId)),
  )];
  const inFlightOrders = consumedRentalOrderIds.length
    ? await withSession(RentalOrder.find({
      _id: { $in: toObjectIds(consumedRentalOrderIds) },
      rentalStatus: { $in: ['renting', 'overdue', 'partially_returned'] },
    }).select('_id startDate dueDate').lean(), session)
    : [];
  const inFlightOrderMap = new Map(inFlightOrders.map((order) => [String(order._id), order]));

  const saleTotals = new Map();
  const rentalBookingsByPair = new Map();
  for (const r of activeReservations) {
    const key = `${r.locationId}|${r.variantId}`;
    if (['sale', 'transfer'].includes(r.orderType) && r.status === 'active') {
      saleTotals.set(key, (saleTotals.get(key) || 0) + Number(r.quantity || 0));
      continue;
    }
    if (r.orderType !== 'rental') continue;
    if (r.status === 'active') {
      if (!rentalBookingsByPair.has(key)) {
        rentalBookingsByPair.set(key, { locationId: r.locationId, variantId: r.variantId, bookings: [] });
      }
      rentalBookingsByPair.get(key).bookings.push({
        quantity: Number(r.quantity || 0),
        startDate: r.startDate,
        holdMode: r.holdMode,
        dueDate: r.dueDate,
        turnaroundDays: r.turnaroundDays,
        isInFlight: false,
      });
    } else if (r.status === 'consumed') {
      const ord = inFlightOrderMap.get(String(r.orderId));
      if (!ord) continue;
      if (!rentalBookingsByPair.has(key)) {
        rentalBookingsByPair.set(key, { locationId: r.locationId, variantId: r.variantId, bookings: [] });
      }
      rentalBookingsByPair.get(key).bookings.push({
        quantity: Number(r.quantity || 0),
        startDate: r.startDate || ord.startDate,
        holdMode: r.holdMode,
        dueDate: r.dueDate || ord.dueDate,
        turnaroundDays: r.turnaroundDays,
        isInFlight: true,
      });
    }
  }

  const baseExpected = computeExpectedBalances({
    statusCounts,
    heldCounts: [...heldMap.values()],
    orderReserved: [],
  });
  const orderReserved = [];
  for (const [key, qty] of saleTotals) {
    const [locationId, variantId] = key.split('|');
    orderReserved.push({ locationId, variantId, quantity: qty });
  }
  const now = new Date();
  for (const [key, entry] of rentalBookingsByPair) {
    const bKey = balanceKey({ locationId: entry.locationId, storageId: null, variantId: entry.variantId });
    const bal = baseExpected.get(bKey);
    const rentingCount = Number(bal?.quantityRenting || 0);
    const maxCap = Math.max(
      0,
      Number(bal?.quantityOnHand || 0)
        - Number(bal?.quantityUnavailable || 0)
        - Number(bal?.quantityReserved || 0)
        - (saleTotals.get(key) || 0),
    );
    const holdQty = computeRentalHoldOnHand({
      bookings: entry.bookings,
      rentingCount,
      maxOnHandAvailable: maxCap,
      turnaroundDays: RENTAL_TURNAROUND_DAYS,
      now,
    });
    if (holdQty > 0) {
      orderReserved.push({ locationId: entry.locationId, variantId: entry.variantId, quantity: holdQty });
    }
  }

  const expected = computeExpectedBalances({
    statusCounts,
    heldCounts: [...heldMap.values()],
    orderReserved,
  });
  return { variantIds: ids, expected, orphanReservedItemIds };
};

/**
 * Bổ sung mã kho, mã kệ và mã SKU vào các dòng kết quả đối soát tồn
 */
const describeRows = async (rows, session) => {
  const locationIds = [...new Set(rows.map((row) => String(row.locationId)))];
  const storageIds = [...new Set(rows.map((row) => row.storageId && String(row.storageId)).filter(Boolean))];
  const variantIds = [...new Set(rows.map((row) => String(row.variantId)))];
  const [locations, storages, variants] = await Promise.all([
    locationIds.length
      ? withSession(InventoryLocation.find({ _id: { $in: locationIds } }).select('code').lean(), session)
      : [],
    storageIds.length
      ? withSession(StorageLocation.find({ _id: { $in: storageIds } }).select('code').lean(), session)
      : [],
    variantIds.length
      ? withSession(ProductVariant.find({ _id: { $in: variantIds } }).select('sku').lean(), session)
      : [],
  ]);
  /**
   * Tạo map ánh xạ từ ID sang trường mã tương ứng cho danh sách bản ghi
   */
  const codeOf = (list, field) => new Map(list.map((row) => [String(row._id), row[field]]));
  const locationCode = codeOf(locations, 'code');
  const storageCode = codeOf(storages, 'code');
  const sku = codeOf(variants, 'sku');
  return rows.map((row) => ({
    locationCode: locationCode.get(String(row.locationId)) || String(row.locationId),
    storageCode: row.storageId ? storageCode.get(String(row.storageId)) || String(row.storageId) : null,
    sku: sku.get(String(row.variantId)) || String(row.variantId),
    ...row,
  }));
};

// So tồn lưu với tồn tính lại, có fix thì sửa luôn
// Mặc định chỉ đọc chứ không sửa
export const reconcileIndividualBalances = async ({ fix = false, variantIds, locationIds } = {}) => {
  /**
   * Tính tồn kỳ vọng, đối chiếu chênh lệch với tồn lưu và sửa dữ liệu nếu chọn fix
   */
  const run = async (session) => {
    const fields = balanceFieldsInUse();
    const {
      variantIds: ids,
      expected,
      orphanReservedItemIds,
    } = await computeExpectedIndividualBalances({ variantIds, locationIds }, session);
    if (!ids.length) {
      return {
        mismatches: [],
        fixed: false,
        upserted: 0,
        deleted: 0,
        invariantViolations: [],
        orphanReservedItemIds: [],
      };
    }
    const balanceFilter = { variantId: { $in: ids } };
    if (locationIds?.length) balanceFilter.locationId = { $in: toObjectIds(locationIds) };
    const actualRows = await withSession(InventoryBalance.find(balanceFilter).lean(), session);
    const { mismatches, upserts, deletes } = diffBalances(expected, actualRows, fields);
    const invariantViolations = [...expected.values()]
      .map((row) => ({ ...row, problem: checkBalanceInvariant(row) }))
      .filter((row) => row.problem);

    let upserted = 0;
    let deleted = 0;
    if (fix && (upserts.length || deletes.length)) {
      const actualByKey = new Map(actualRows.map((row) => [balanceKey(row), row]));
      const ops = [
        ...upserts.map((row) => ({ updateOne: {
          filter: { locationId: row.locationId, storageId: row.storageId ?? null, variantId: row.variantId },
          update: { $set: row.set },
          upsert: true,
        } })),
        ...deletes.map((key) => ({ deleteOne: { filter: { _id: actualByKey.get(key)._id } } })),
      ];
      // Ghi đủ các cột vì bulkWrite không tự thêm giá trị mặc định
      await InventoryBalance.bulkWrite(ops, { ordered: true, ...(session ? { session } : {}) });
      upserted = upserts.length;
      deleted = deletes.length;
    }
    return {
      mismatches: await describeRows(mismatches, session),
      fixed: Boolean(fix),
      upserted,
      deleted,
      invariantViolations: await describeRows(invariantViolations, session),
      orphanReservedItemIds: orphanReservedItemIds.map(String),
    };
  };

  if (!fix) return run(null);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => { result = await run(session); });
  } finally { await session.endSession(); }
  return result;
};
