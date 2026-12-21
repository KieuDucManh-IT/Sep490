// Lịch sử thuê và hiệu quả cho thuê của một mã hàng (UC-58), chỉ đọc
// Là tab thứ 3 trong ngăn chi tiết mã hàng; có số tiền nên chỉ quản lý kho xem
import mongoose from 'mongoose';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { StockMovement } from '../../models/warehouse/inventory/StockMovement.js';
import { InboundReceiptDetail } from '../../models/warehouse/inbound/InboundReceiptDetail.js';
import { ItemMaintenanceRecord } from '../../models/maintenance/ItemMaintenanceRecord.js';
import '../../models/masterdata/Product.js';
import '../../models/masterdata/ProductVariant.js';
import '../../models/sale&rental/RentalOrder.js';
import '../../models/sale&rental/RentalOrderDetail.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';
import { RentalReturnDetail } from '../../models/sale&rental/RentalReturnDetail.js';
import { appError } from './shared/errors.js';
import { isWarehouseManagerOrAdmin } from './shared/roles.js';
import { parsePaging } from './shared/pagination.js';
import {
  RENTED_ITEM_STATUSES, buildRentalPeriods, classifyItem, clipDays, computeItemMetrics,
} from './itemPerformanceRules.js';
import { validateRentalPeriod } from '../../validations/warehouse/itemPerformanceValidation.js';

const RENTAL_TAGS = ['rental', 'both'];
const ENDED_STATUSES = ['sold', 'disposed', 'lost'];
// Movement đánh dấu món hết đời: thanh lý, bán, điều chỉnh giảm (mất)
const ENDING_MOVEMENTS = ['disposal', 'sale', 'adjustment'];
const PAGE_LIMIT = 10;

/**
 * Chuyển đổi giá trị thời gian sang mili-giây để phục vụ tính toán hiệu suất thuê
 */
const time = (value) => (value == null ? null : new Date(value).getTime());
/**
 * Làm tròn số thực theo số chữ số thập phân chỉ định, giữ nguyên giá trị null
 */
const round = (value, digits) => (value == null ? null : Number(value.toFixed(digits)));

// Chỉ quản lý kho và admin xem được vì có số tiền
const assertManager = (user) => {
  if (!isWarehouseManagerOrAdmin(user)) {
    throw appError('Chỉ quản lý kho mới xem được lịch sử thuê của mã hàng.', 403);
  }
};

// Làm tròn để trả về: ngày 2 số lẻ, tỷ lệ 4 số lẻ, tiền làm tròn đồng
const presentMetrics = (metrics) => ({
  rentalCount: metrics.rentalCount,
  rentalDays: round(metrics.rentalDays, 2),
  ownedDays: round(metrics.ownedDays, 2),
  utilization: round(metrics.utilization, 4),
  downtimeDays: round(metrics.downtimeDays, 2),
  downtimeRate: round(metrics.downtimeRate, 4),
  idleDays: round(metrics.idleDays, 2),
  revenue: Math.round(metrics.revenue),
  damageFees: Math.round(metrics.damageFees),
  maintenanceCost: Math.round(metrics.maintenanceCost),
  maintenanceCount: metrics.maintenanceCount,
  netContribution: Math.round(metrics.netContribution),
  revenuePerRentalDay: metrics.revenuePerRentalDay == null ? null : Math.round(metrics.revenuePerRentalDay),
  unitCost: metrics.unitCost,
  lifetimeRoi: round(metrics.lifetimeRoi, 4),
});

// Số liệu của món không cho thuê: toàn 0, tỷ lệ để trống
const EMPTY_METRICS = {
  rentalCount: 0, rentalDays: 0, ownedDays: 0, utilization: null, downtimeDays: 0, downtimeRate: null, idleDays: 0,
  revenue: 0, damageFees: 0, maintenanceCost: 0, maintenanceCount: 0, netContribution: 0, revenuePerRentalDay: null,
  unitCost: null, lifetimeRoi: null,
};

// Lần giao, lần trả, phiếu giặt / sửa, ngày hết đời và giá vốn của món
const loadItemFacts = async (item) => {
  const ended = ENDED_STATUSES.includes(item.status);
  const [orderItems, returnDetails, maintenance, ending, receiptDetail] = await Promise.all([
    RentalOrderItem.find({ itemId: item._id, status: { $in: RENTED_ITEM_STATUSES } })
      .select('itemId status handedOverAt rentalOrderDetailId')
      .populate({
        path: 'rentalOrderDetailId',
        select: 'lineTotal quantity rentalOrderId',
        populate: { path: 'rentalOrderId', select: 'orderCode startDate dueDate actualReturnedAt' },
      })
      .lean(),
    RentalReturnDetail.find({ itemId: item._id })
      .select('itemId rentalOrderDetailId damageFee inspectionResult createdAt')
      .lean(),
    ItemMaintenanceRecord.find({ itemId: item._id, status: { $ne: 'cancelled' } })
      .select('status cost createdAt completedAt')
      .lean(),
    ended
      ? StockMovement.findOne({
        itemId: item._id, movementType: { $in: ENDING_MOVEMENTS }, quantityChange: { $lt: 0 },
      }).sort({ createdAt: -1 }).select('createdAt').lean()
      : null,
    item.inboundReceiptDetail
      ? InboundReceiptDetail.findById(item.inboundReceiptDetail).select('unitCost').lean()
      : null,
  ]);
  return {
    orderItems,
    returnDetails,
    maintenance,
    endedAt: ended ? ending?.createdAt || item.updatedAt : null,
    unitCost: receiptDetail?.unitCost ?? null,
  };
};

// Một dòng của bảng lần thuê
const rentalEntry = (period, range) => ({
  orderId: period.orderId,
  orderCode: period.orderCode,
  handedOverAt: new Date(period.start),
  returnedAt: period.ongoing ? null : new Date(period.end),
  returnEstimated: period.estimated,
  fee: Math.round(period.fee),
  damageFee: period.damageFee,
  inspectionResult: period.inspectionResult,
  inRange: period.start >= range.from && period.start < range.to,
});

// Tab lịch sử thuê: số tổng trong kỳ và bảng các lần thuê (mới nhất trước, phân trang)
// Không gửi from / to thì kỳ là cả đời món: từ ngày món về kho tới hôm nay hoặc ngày món hết đời
export const getItemPerformanceDetail = async (itemId, query = {}, user = null, now = new Date()) => {
  assertManager(user);
  if (!mongoose.isValidObjectId(itemId)) throw appError('Mã hàng không hợp lệ.');
  const chosen = validateRentalPeriod(query);
  const paging = parsePaging({ page: query.page, limit: query.limit ?? PAGE_LIMIT });
  const item = await InventoryItem.findById(itemId)
    .select('_id itemCode status variantId inboundReceiptDetail createdAt updatedAt')
    .populate({ path: 'variantId', select: 'productId', populate: { path: 'productId', select: 'tag' } })
    .lean();
  if (!item) throw appError('Không tìm thấy mã hàng.', 404);
  const isRental = RENTAL_TAGS.includes(item.variantId?.productId?.tag);
  const facts = isRental ? await loadItemFacts(item) : null;
  const lifeEnd = time(facts?.endedAt) ?? now.getTime();
  const range = chosen
    ? { ...chosen, now: now.getTime() }
    : { from: time(item.createdAt), to: lifeEnd, now: now.getTime() };
  const result = {
    item: { _id: String(item._id), itemCode: item.itemCode, isRental },
    range: { from: new Date(range.from), to: new Date(Math.min(range.to, range.now)), isLifetime: !chosen },
    metrics: EMPTY_METRICS,
    label: null,
    rentals: { entries: [], total: 0, page: paging.page, limit: paging.limit },
    hasEstimatedDates: false,
  };
  if (!isRental) return result;
  const periods = buildRentalPeriods(facts.orderItems, facts.returnDetails, now);
  const metrics = computeItemMetrics({
    item: { createdAt: item.createdAt, endedAt: facts.endedAt, unitCost: facts.unitCost },
    periods,
    returnDetails: facts.returnDetails,
    maintenance: facts.maintenance,
  }, range);
  // Bảng chỉ gồm các lần thuê có ngày nằm trong kỳ hoặc bắt đầu trong kỳ
  const shown = periods
    .filter((row) => clipDays(row.start, row.end, range.from, range.to) > 0
      || (row.start >= range.from && row.start < range.to))
    .sort((a, b) => b.start - a.start);
  return {
    ...result,
    metrics: presentMetrics(metrics),
    label: classifyItem(metrics),
    rentals: {
      entries: shown.slice(paging.skip, paging.skip + paging.limit).map((row) => rentalEntry(row, range)),
      total: shown.length,
      page: paging.page,
      limit: paging.limit,
    },
    hasEstimatedDates: shown.some((row) => row.estimated),
  };
};
