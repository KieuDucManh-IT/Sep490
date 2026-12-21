import { decisionSnapshot } from './decision-context.js';
import { createHash } from 'node:crypto';
import { InventoryBalance } from '../../models/warehouse/inventory/InventoryBalance.js';
import { loadSystemStock, earliestConsolidationStart } from '../warehouse/orderConsolidationService.js';
import { buildConsolidationPlan } from '../warehouse/consolidationPlanRules.js';
import { orderError } from '../warehouse/orderStockService.js';
import { loadCommittedRentalProtection } from './rental-commitment-protection.js';

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Đánh giá tồn kho toàn hệ thống, lập phương án gom hàng và xác định lượng hàng bảo vệ cho đơn thuê
 */
export async function assessSaleStock({ locationId, items }, session = null) {
  const variantIds = [...new Set(items.map(item => String(item.variantId)))];
  const { stock, locations } = await loadSystemStock({ variantIds, deliveryLocationId: locationId, protectSaleSources: true }, session);
  const protection = await loadCommittedRentalProtection({
    locationIds: [locationId], variantIds,
  }, session);
  const plan = buildConsolidationPlan({ lines: items, deliveryLocationId: locationId, stock, locations });
  const localLines = plan.lines.map(({ variantId, quantity }) => ({
    variantId, quantity: Math.min(quantity, stock[variantId][String(locationId)] || 0),
  })).filter(line => line.quantity > 0);
  const protectedQuantityByVariant = new Map(items.map(item => [
    String(item.variantId), protection.get(`${String(item.variantId)}:${String(locationId)}`) || 0,
  ]));
  return { plan, stock, locations, localLines, protectedQuantityByVariant };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-022 */
/**
 * Tạo ảnh chụp ngữ cảnh tồn kho và mã băm đánh giá phục vụ quyết định duyệt đơn mua
 */
export function saleDecisionSnapshot(order, assessment, session = null, displayLines = null) {
  const { plan, stock, locations, protectedQuantityByVariant } = assessment;
  const lines = displayLines || plan.lines.map(({ variantId, quantity }) => {
    const branchAvailable = stock[variantId][String(order.locationId)] || 0;
    const systemAvailable = Object.values(stock[variantId]).reduce((sum, n) => sum + n, 0);
    return { variantId, quantity, branchAvailable, systemAvailable,
      branchMissing: Math.max(0, quantity - branchAvailable), missing: Math.max(0, quantity - systemAvailable) };
  });
  const decisionLines = lines.map(line => ({
    ...line,
    protectedRental: protectedQuantityByVariant.get(String(line.variantId)) || 0,
    sources: locations.map(({ locationId, type }) => ({ locationId, type,
      quantity: stock[line.variantId]?.[String(locationId)] || 0 })),
  }));
  return decisionSnapshot(order, { lines: decisionLines }, saleAssessmentFingerprint({ locationId: order.locationId, plan, stock }), session);
}

/** Fingerprint of the stock data shown for a decision, independent of the server-revised route.
 * @ears docs/rental-fulfillment/requirements.md#REQ-RF-039 */
export function saleAssessmentFingerprint({ locationId, plan, stock }) {
  const lines = [...plan.lines].map(({ variantId, quantity }) => {
    const row = stock[String(variantId)] || {};
    const branch = Number(row[String(locationId)] || 0);
    const system = Object.values(row).reduce((sum, value) => sum + (Number(value) || 0), 0);
    return [String(variantId), quantity, branch, system, Math.max(0, quantity - branch), Math.max(0, quantity - system)];
  }).sort((a, b) => a[0].localeCompare(b[0]));
  return createHash('sha256').update(JSON.stringify({ locationId: String(locationId), lines,
    shortage: (plan.shortage || []).map(({ variantId, missing }) => [String(variantId), missing]).sort() })).digest('hex');
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Giữ chỗ tồn kho cho đơn mua có kiểm tra bảo vệ lượng hàng đã cam kết cho đơn thuê
 */
export async function reserveProtectedSaleStock({ locationId, lines, protectedQuantityByVariant }, session) {
  for (const line of lines) {
    const protectedQuantity = protectedQuantityByVariant.get(String(line.variantId)) || 0;
    const row = await InventoryBalance.findOneAndUpdate({
      locationId,
      storageId: null,
      variantId: line.variantId,
      $expr: {
        $gte: [
          { $subtract: [
            { $ifNull: ['$quantityOnHand', 0] },
            { $add: [{ $ifNull: ['$quantityReserved', 0] }, { $ifNull: ['$quantityUnavailable', 0] }] },
          ] },
          line.quantity + protectedQuantity,
        ],
      },
    }, { $inc: { quantityReserved: line.quantity } }, { returnDocument: 'after', session });
    if (!row) throw orderError(409, `Sản phẩm ${line.variantId} vừa thay đổi hoặc đang được bảo vệ cho đơn thuê.`, 'ERR_OUT_OF_STOCK');
  }
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Xem trước khả năng đáp ứng tồn kho, nhu cầu gom hàng và ngày bắt đầu gom sớm nhất cho đơn mua
 */
export async function previewSaleStock(input) {
  const { stock, plan } = await assessSaleStock(input);
  return {
    needsConsolidation: plan.needsConsolidation,
    lines: plan.lines.map(({ variantId, quantity }) => ({
      variantId, quantity, branchAvailable: stock[variantId][String(input.locationId)] || 0,
      systemAvailable: Object.values(stock[variantId]).reduce((sum, value) => sum + value, 0),
    })),
    shortage: plan.shortage,
    sourceCount: plan.transfers.length,
    earliestRentalStartDate: earliestConsolidationStart(),
  };
}
