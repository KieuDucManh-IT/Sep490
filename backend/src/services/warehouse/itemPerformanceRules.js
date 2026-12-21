// Hiệu quả từng món cho thuê (UC-58): các hàm thuần, không đụng DB
// Mọi khoảng thời gian tính bằng ngày (có phần lẻ) và cắt theo kỳ [from, to)

export const DAY_MS = 24 * 60 * 60 * 1000;

// Ngưỡng xếp loại, chưa cho sửa trên màn
export const MIN_OWNED_DAYS = 14;
export const LOW_UTILIZATION = 0.1;
export const HIGH_UTILIZATION = 0.4;
export const COST_REVENUE_RATIO = 0.5;
export const MAX_MAINTENANCE_COUNT = 3;

export const ITEM_LABELS = Object.freeze({
  insufficient_data: 'Chưa đủ dữ liệu',
  dispose_suggested: 'Gợi ý thanh lý',
  costly: 'Tốn chi phí',
  low_demand: 'Ít người thuê',
  efficient: 'Hiệu quả',
  normal: 'Bình thường',
});

// Trạng thái RentalOrderItem cho biết món đã thật sự giao khách
export const RENTED_ITEM_STATUSES = Object.freeze(['handed_over', 'returned', 'damaged', 'missing']);

/**
 * Chuyển đổi giá trị ngày giờ sang mốc thời gian mili-giây hoặc trả về null
 */
const time = (value) => (value == null ? null : new Date(value).getTime());
/**
 * Trích xuất chuỗi định danh từ đối tượng bản ghi hoặc giá trị ID đầu vào
 */
const idOf = (value) => String(value?._id ?? value ?? '');
/**
 * Kiểm tra mốc thời gian có nằm trong khoảng thời gian nửa mở của kỳ thống kê
 */
const inRange = (value, range) => {
  const at = time(value);
  return at != null && at >= range.from && at < range.to;
};
/**
 * Tính tỷ lệ giữa phần tử và tổng thể, trả về null nếu mẫu số bằng 0
 */
const ratio = (part, whole) => (whole > 0 ? part / whole : null);

// Số ngày của [start, end) nằm trong kỳ [from, to), không âm
export const clipDays = (start, end, from, to) => {
  const begin = Math.max(time(start), time(from));
  const finish = Math.min(time(end), time(to));
  return finish > begin ? (finish - begin) / DAY_MS : 0;
};

// Ghép mỗi lần giao món với lần trả của nó
// Không có phiếu trả thì lấy ngày trả của đơn, rồi hạn trả (đánh dấu ước tính); món còn ở khách thì tính tới now
export const buildRentalPeriods = (orderItems, returnDetails, now) => {
  // Phiếu trả sớm nhất của từng món trong từng dòng đơn
  const returnOf = new Map();
  for (const row of returnDetails) {
    const key = `${idOf(row.itemId)}:${idOf(row.rentalOrderDetailId)}`;
    const old = returnOf.get(key);
    if (!old || time(row.createdAt) < time(old.createdAt)) returnOf.set(key, row);
  }
  return orderItems
    .filter((row) => RENTED_ITEM_STATUSES.includes(row.status))
    .map((row) => {
      const detail = row.rentalOrderDetailId || {};
      const order = detail.rentalOrderId || {};
      const start = time(row.handedOverAt) ?? time(order.startDate);
      const returned = returnOf.get(`${idOf(row.itemId)}:${idOf(detail)}`);
      let end = time(returned?.createdAt);
      let estimated = !row.handedOverAt;
      if (end == null && row.status === 'handed_over') end = time(now);
      if (end == null) {
        end = time(order.actualReturnedAt) ?? time(order.dueDate) ?? time(now);
        estimated = true;
      }
      return {
        itemId: idOf(row.itemId),
        orderId: idOf(order),
        orderCode: order.orderCode || '',
        start,
        end: Math.max(start, end),
        fee: detail.quantity > 0 ? (detail.lineTotal || 0) / detail.quantity : 0,
        ongoing: row.status === 'handed_over',
        estimated,
        damageFee: returned?.damageFee || 0,
        inspectionResult: returned?.inspectionResult || null,
      };
    })
    .filter((period) => period.start != null);
};

// Số liệu của một món trong kỳ, cùng ROI cả đời món
// range = { from, to, now } (ms); item = { createdAt, endedAt, unitCost }
export const computeItemMetrics = ({ item, periods, returnDetails, maintenance }, range) => {
  const to = Math.min(range.to, range.now);
  const period = { from: range.from, to };
  const lifeEnd = time(item.endedAt) ?? range.now;
  const ownedDays = clipDays(item.createdAt, lifeEnd, range.from, to);
  const usable = maintenance.filter((row) => row.status !== 'cancelled');
  const started = periods.filter((row) => inRange(row.start, period));
  const rentalDays = periods.reduce((sum, row) => sum + clipDays(row.start, row.end, range.from, to), 0);
  const damageFee = returnDetails.filter((row) => inRange(row.createdAt, period))
    .reduce((sum, row) => sum + (row.damageFee || 0), 0);
  const revenue = started.reduce((sum, row) => sum + row.fee, 0) + damageFee;
  const finished = usable.filter((row) => row.status === 'completed');
  const maintenanceCost = finished.filter((row) => inRange(row.completedAt, period))
    .reduce((sum, row) => sum + (row.cost || 0), 0);
  const downtimeDays = usable.reduce(
    (sum, row) => sum + clipDays(row.createdAt, row.completedAt ?? range.now, range.from, to), 0);
  // Cả đời món: không cắt theo kỳ
  const lifetimeRevenue = periods.reduce((sum, row) => sum + row.fee, 0)
    + returnDetails.reduce((sum, row) => sum + (row.damageFee || 0), 0);
  const lifetimeCost = finished.reduce((sum, row) => sum + (row.cost || 0), 0);
  const unitCost = item.unitCost > 0 ? item.unitCost : null;
  return {
    ownedDays,
    rentalCount: started.length,
    rentalDays,
    revenue,
    damageFees: damageFee,
    maintenanceCount: usable.filter((row) => inRange(row.createdAt, period)).length,
    maintenanceCost,
    downtimeDays,
    idleDays: Math.max(0, ownedDays - rentalDays - downtimeDays),
    utilization: ratio(rentalDays, ownedDays),
    downtimeRate: ratio(downtimeDays, ownedDays),
    netContribution: revenue - maintenanceCost,
    revenuePerRentalDay: ratio(revenue, rentalDays),
    unitCost,
    lifetimeNet: lifetimeRevenue - lifetimeCost,
    lifetimeRoi: unitCost ? (lifetimeRevenue - lifetimeCost) / unitCost : null,
    estimated: periods.some((row) => row.estimated && clipDays(row.start, row.end, range.from, to) > 0),
  };
};

// Tốn chi phí: chi phí từ một nửa doanh thu trở lên, hoặc giặt / sửa nhiều lần
const isCostly = (metrics) => (metrics.maintenanceCost > 0
  && metrics.maintenanceCost >= COST_REVENUE_RATIO * metrics.revenue)
  || metrics.maintenanceCount >= MAX_MAINTENANCE_COUNT;

// Xếp loại theo thứ tự, gặp nhãn đầu tiên thì dừng
export const classifyItem = (metrics) => {
  if (metrics.ownedDays < MIN_OWNED_DAYS) return 'insufficient_data';
  const costly = isCostly(metrics);
  if (costly && metrics.netContribution <= 0) return 'dispose_suggested';
  if (costly) return 'costly';
  const utilization = metrics.utilization ?? 0;
  if (utilization < LOW_UTILIZATION) return 'low_demand';
  if (utilization >= HIGH_UTILIZATION && metrics.netContribution > 0) return 'efficient';
  return 'normal';
};
