import mongoose from 'mongoose';
import { resolveOwnerReportScope } from './owner-report-scope-query.js';
import { validateOwnerPerformanceQuery } from '../../validations/shop/owner-performance-validation.js';
import { resolveOwnerReportTimeWindow, buildOwnerReportBuckets } from './owner-report-time-window.js';
import { presentOwnerPerformanceReport, createReportMetric, calculatePercentChange } from './owner-report-presenter.js';
import { queryOwnerOrders } from './owner-report-order-query.js';
import { queryOwnerFinance } from './owner-report-finance-query.js';
import { queryOwnerInventory } from './owner-report-inventory-query.js';
import { queryOwnerProducts } from './owner-report-product-query.js';
import { queryOwnerOperations } from './owner-report-operations-query.js';
import { queryOwnerCustomers } from './owner-report-customer-query.js';
/**
 * Tạo đối tượng lỗi kèm mã trạng thái HTTP và mã lỗi nghiệp vụ cho báo cáo chủ shop
 */
const error = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
/**
 * Tạo lỗi hệ thống HTTP 500 khi nguồn dữ liệu báo cáo chủ shop không khả dụng
 */
const sourceError = () => error(500, 'ERR_OWNER_REPORT_SOURCE', 'Không thể tải báo cáo chủ shop.');
/**
 * Xác thực giá trị là đối tượng hợp lệ và ném lỗi nguồn báo cáo nếu sai kiểu
 */
const object = (value) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw sourceError(); return value; };
/**
 * Xác thực giá trị là mảng hợp lệ và ném lỗi nguồn báo cáo nếu sai kiểu
 */
const array = (value) => { if (!Array.isArray(value)) throw sourceError(); return value; };
const QUERIES = { orders: queryOwnerOrders, finance: queryOwnerFinance, inventory: queryOwnerInventory, products: queryOwnerProducts, operations: queryOwnerOperations, customers: queryOwnerCustomers };
const SAFE_ERRORS = {
  ERR_UNAUTHENTICATED: [401, 'Bạn cần đăng nhập để xem báo cáo.'],
  ERR_OWNER_REPORT_FORBIDDEN: [403, 'Bạn không có quyền xem báo cáo chủ shop.'],
  ERR_OWNER_REPORT_QUERY: [400, 'Bộ lọc báo cáo không hợp lệ.'],
  ERR_OWNER_REPORT_TIME: [500, 'Không thể xác minh thời điểm báo cáo.'],
};

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-002 */
/**
 * Kiểm tra xác thực đăng nhập và quyền chủ shop trước khi truy xuất báo cáo hiệu suất
 */
function requireOwner(user) {
  if (!mongoose.isObjectIdOrHexString(user?._id)) throw error(401, 'ERR_UNAUTHENTICATED', 'Bạn cần đăng nhập để xem báo cáo.');
  const role = String(user?.Role || user?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
  if (!['shopowner', 'owner'].includes(role)) throw error(403, 'ERR_OWNER_REPORT_FORBIDDEN', 'Bạn không có quyền xem báo cáo chủ shop.');
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-010 */
/**
 * Gộp các chỉ số đơn hàng, tài chính và khách hàng cùng trạng thái khả dụng cho một kỳ báo cáo
 */
function period(order, finance, customer) {
  const metrics = { ...object(order?.metrics), ...object(finance?.metrics), ...(customer ? object(customer.metrics) : {}) };
  for (const key of ['orderValue', 'orders', 'successfulCollections', 'completedRefundOutflows']) object(metrics[key]);
  const metricAvailability = { ...object(order.metricAvailability), ...object(finance.metricAvailability) };
  if (customer) metricAvailability.customers = { availability: object(metrics.customers).availability, reasonCode: metrics.customers.reasonCode };
  return { metrics, metricAvailability };
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-010 */
/**
 * Tính phần trăm tăng trưởng và cờ mốc so sánh giữa kỳ hiện tại và kỳ đối chiếu
 */
function growth(current, comparison) {
  const fields = { orderValue: ['rental', 'sales', 'total'], orders: ['rental', 'sales', 'total'], successfulCollections: ['rental', 'sales', 'total'], completedRefundOutflows: ['total'], customers: ['unique', 'new', 'returning'] };
  const changePercent = {}, hasGrowthBaseline = {};
  for (const [key, children] of Object.entries(fields)) for (const child of children) {
    const path = `${key}.${child}`;
    /**
     * Chuẩn hóa một chỉ số cùng trạng thái khả dụng từ dữ liệu kỳ báo cáo để tính tăng trưởng
     */
    const metric = (box) => createReportMetric(box.metrics[key]?.[child], { availability: box.metricAvailability[path]?.availability || box.metricAvailability[key]?.availability || box.metrics[key]?.availability || 'AVAILABLE' });
    const result = calculatePercentChange(metric(current), metric(comparison));
    changePercent[path] = result.changePercent; hasGrowthBaseline[path] = result.hasGrowthBaseline;
    if (child === 'total' || (key === 'customers' && child === 'unique')) { changePercent[key] = result.changePercent; hasGrowthBaseline[key] = result.hasGrowthBaseline; }
  }
  return { changePercent, hasGrowthBaseline };
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-011 */
/**
 * Gắn số liệu ảnh chụp tiền cọc đang giữ và trạng thái khả dụng vào dữ liệu kỳ hiện tại
 */
function snapshot(current, deposit) {
  object(deposit);
  const metric = createReportMetric(deposit.value, { availability: deposit.availability, reasonCode: deposit.reasonCode });
  current.metrics.heldDepositsSnapshot = metric.value;
  current.metricAvailability.heldDepositsSnapshot = { availability: metric.availability, ...(metric.reasonCode ? { reasonCode: metric.reasonCode } : {}) };
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-010 */
/**
 * Tổng hợp số liệu kỳ hiện tại, kỳ đối chiếu, tỷ lệ tăng trưởng và trạng thái khả dụng
 */
function comparisons(current, comparison) {
  return { metrics: current.metrics, comparisonMetrics: comparison.metrics, ...growth(current, comparison),
    metricAvailability: { ...current.metricAvailability, ...Object.fromEntries(Object.entries(comparison.metricAvailability).map(([key, value]) => [`comparisonMetrics.${key}`, value])) } };
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-012 */
/**
 * Tổng hợp chỉ số hiệu suất, tiền cọc và tăng trưởng theo từng chi nhánh trong phạm vi báo cáo
 */
function branches(sources, scope) {
  const orders = new Map(array(sources.orders.branches).map((row) => [row.shopId, row]));
  const finance = new Map(array(sources.finance.branches).map((row) => [row.shopId, row]));
  return scope.shops.map((shop) => {
    const order = orders.get(shop.shopId), money = finance.get(shop.shopId);
    const current = period(order?.current, money?.current), comparison = period(order?.comparison, money?.comparison);
    snapshot(current, money.heldDepositsSnapshot);
    return { ...shop, ...comparisons(current, comparison) };
  });
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-006 */
/**
 * Khớp và gộp chuỗi thời gian đơn hàng với tài chính theo từng mốc thời gian của bộ lọc
 */
function series(sources, window) {
  const buckets = buildOwnerReportBuckets(window);
  const maps = ['orders', 'finance'].map((source) => {
    const points = array(sources[source].series), mapped = new Map(points.map((point) => [point.startAt, point]));
    if (points.length !== buckets.length || mapped.size !== points.length) throw sourceError();
    return mapped;
  });
  return buckets.map((bucket) => {
    const [order, money] = maps.map((map) => map.get(bucket.startAt));
    if (!order || !money || order.endAtExclusive !== bucket.endAtExclusive || money.endAtExclusive !== bucket.endAtExclusive) throw sourceError();
    return { ...bucket, orderValue: object(order.orderValue), orders: object(order.orders), successfulCollections: object(money.successfulCollections),
      completedRefundOutflows: object(money.completedRefundOutflows), metricAvailability: { ...object(order.metricAvailability), ...object(money.metricAvailability) } };
  });
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-017 */
/**
 * Lắp ráp toàn bộ cấu trúc báo cáo hiệu suất chủ shop từ kết quả truy vấn các nguồn
 */
function assemble(sources, context) {
  const current = period(sources.orders.current, sources.finance.current, sources.customers.current);
  const comparison = period(sources.orders.comparison, sources.finance.comparison, sources.customers.comparison);
  snapshot(current, sources.finance.heldDepositsSnapshot);
  const report = comparisons(current, comparison);
  return { ...report, orderStatusBreakdown: object(sources.orders.current.orderStatusBreakdown),
    branches: branches(sources, context.scope), series: series(sources, context.window),
    storeInventoryByBranch: array(sources.inventory.storeInventoryByBranch), centralWarehouseInventory: object(sources.inventory.centralWarehouseInventory),
    topRentalProducts: array(sources.products.topRentalProducts), topSalesProducts: array(sources.products.topSalesProducts), slowMovingProducts: array(sources.products.slowMovingProducts),
    operationsByBranch: array(sources.operations.operationsByBranch),
    metricAvailability: { ...report.metricAvailability, ...object(sources.products.metricAvailability) } };
}

/** @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-003 */
/**
 * Thực thi song song các truy vấn nguồn báo cáo và kiểm tra kết quả trả về dạng đối tượng
 */
async function readSources(context, queries) {
  const inventory = Promise.resolve(queries.inventory(context));
  const products = inventory.then((value) => queries.products({ ...context, inventory: value }));
  const names = ['orders', 'finance', 'inventory', 'operations', 'customers', 'products'];
  const values = await Promise.all([queries.orders(context), queries.finance(context), inventory, queries.operations(context), queries.customers(context), products]);
  return Object.fromEntries(names.map((name, index) => [name, object(values[index])]));
}

/**
 * Dependencies are server-internal; transport supplies only trusted user/query.
 * @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-001
 * @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-002
 * @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-006
 * @ears .sdd/features/shop-owner-analytics/SPEC.md#REQ-SOA-017
 */
export async function getOwnerPerformanceReport({ user, query = {} } = {}, { resolveScope = resolveOwnerReportScope, scopeDependencies, clock = () => new Date(), queries = {} } = {}) {
  try {
    requireOwner(user);
    const filters = validateOwnerPerformanceQuery(query), now = clock();
    const window = Object.freeze(resolveOwnerReportTimeWindow(filters, now));
    const scope = await resolveScope({ user }, scopeDependencies), context = Object.freeze({ scope, window });
    if (!array(scope.shops).length) return presentOwnerPerformanceReport({}, context);
    const sources = await readSources(context, { ...QUERIES, ...queries });
    return presentOwnerPerformanceReport(assemble(sources, context), context);
  } catch (failure) {
    const known = SAFE_ERRORS[failure?.code];
    if (known) throw error(known[0], failure.code, known[1]);
    throw sourceError();
  }
}
