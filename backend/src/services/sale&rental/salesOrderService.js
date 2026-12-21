import { assertPreparationReady, readCoverage, refreshOrderReadiness, readyPhase } from './order-readiness.js';
import { recordDecisionView } from './decision-context.js';
import { orderInbound } from '../warehouse/rental-deadline-stock.js';
import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { normalizeSaleItems, salesRequestFingerprint, resolveSaleCheckout, listSaleBranches } from './sales-checkout.js';

import {
  resolveProductPricing,
  isActiveProduct,
  isActiveVariant,
} from '../masterdata/productPricing.js';

import { refreshOutOfStockStatus } from '../warehouse/productStockStatusService.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { assessSaleStock, reserveProtectedSaleStock, saleAssessmentFingerprint, saleDecisionSnapshot } from './sale-stock.js';

import {
  canCancelSalesOrder,
  cancelSalesOrder as cancelCustomerSalesOrder,
  cancelSalesOrderByManager,
  cancelSalesOrderAfterApproval,
} from './salesCancellationService.js';

import { SalesOrderDetail } from '../../models/sale&rental/SalesOrderDetail.js';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';

import {
  normalizeHistoryPagination,
  selectCustomerHistoryPage,
} from '../order/customerOrderHistoryService.js';

import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { InventoryReservation } from '../../models/warehouse/inventory/InventoryReservation.js';
import { StockMovement } from '../../models/warehouse/inventory/StockMovement.js';
import { Wallet } from '../../models/finance/Wallet.js';
import { WalletTransaction } from '../../models/finance/WalletTransaction.js';

import {
  MONEY_SELECT,
  readBalances,
  changeFunds,
  inTransaction,
} from '../walletService.js';

import {
  cancelOrderConsolidation,
  holdConsolidationSources, planRows,
  notifyDispatchPending,
} from '../warehouse/orderConsolidationService.js';

import {
  orderError,
  withStatus,
  aggregateLines,
} from '../warehouse/orderStockService.js';

import {
  createSalesOrderSchema, legacySalesOrderSchema, salesRequestKeySchema, salePreviewSchema, saleBranchesSchema,
  updateSalesOrderStatusSchema,
} from '../../validations/sale&rental/salesOrderValidation.js';

import {
  resolvePrimaryShipment,
  mapSalesReturnItems,
} from '../order/orderMonitoringService.js';

import cloudinary from '../../config/cloudinary.js';
import { encryptValue } from '../../utils/walletSecurity.js';
import { SalesReturn } from '../../models/sale&rental/SalesReturn.js';
import { SalesReturnDetail } from '../../models/sale&rental/SalesReturnDetail.js';
import { InventoryItem } from '../../models/warehouse/inventory/InventoryItem.js';
import { moveItems } from '../warehouse/itemStateService.js';
import { fetchOrderAndValidateScope, isSimulatorEnabled } from '../shipping/shipmentHelpers.js';
import { createNotification, notifyRoles, saveTransactionalNotifications, emitCommittedNotifications } from '../system/notificationService.js';
import { InventoryLocation } from '../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../models/shop/Shop.js';
import User from '../../models/system/User.js';
import {
  assertSalesInventoryManager,
  assertSalesInventoryReady,
  assignSalesItems,
  commitSalesStock,
  isSalesBranchManager,
  selectSalesInventory,
} from './salesInventoryService.js';

/**
 * Mở transaction kiểm tra quyền truy cập và gán danh sách hiện vật cho đơn mua
 */
export async function linkSalesInventory(user, id, assignments) {
  return inTransaction(async session => {
    const { order } = await accessSalesReturnOrder(user, id, true, session);
    return selectSalesInventory(user, order, assignments, session);
  });
}

/**
 * Gửi thông báo đơn mua mới tới khách hàng và quản lý chi nhánh phụ trách đơn
 */
async function notifyNewSalesOrder(order, customerId) {
  try {
    const [location, customer] = await Promise.all([
      InventoryLocation.findById(order.locationId)
        .select('managerId shopId name code')
        .lean()
        .catch(() => null),

      User.findById(customerId)
        .select('FullName Email phone')
        .lean()
        .catch(() => null),
    ]);

    let shop = null;

    if (location?.shopId) {
      shop = await Shop.findById(location.shopId)
        .select('managerId ownerId name')
        .lean()
        .catch(() => null);
    } else if (order.locationId) {
      shop = await Shop.findById(order.locationId)
        .select('managerId ownerId name')
        .lean()
        .catch(() => null);
    }

    const branchName =
      shop?.name || location?.name || 'Chi nhánh';

    const customerName =
      customer?.FullName || customer?.Email || 'Khách hàng';

    createNotification({
      userId: customerId,
      type: 'order_created',
      title: 'Đặt mua hàng thành công',
      message:
        `Đơn mua hàng #${order.orderCode} đã được khởi tạo thành công ` +
        `tại ${branchName}. VESTORA sẽ sớm chuẩn bị và giao hàng cho bạn!`,
      link: '/rental-orders?tab=sale',
      referenceType: 'SalesOrder',
      referenceId: order._id,
      metadata: {
        orderCode: order.orderCode,
      },
    }).catch(err =>
      console.error(
        '[Notification] Lỗi gửi thông báo cho khách hàng:',
        err.message
      )
    );

    const branchManagerId =
      shop?.managerId || location?.managerId;

    if (branchManagerId) {
      createNotification({
        userId: branchManagerId,
        type: 'order_created',
        title: 'Đơn mua hàng mới từ khách hàng',
        message:
          `Khách hàng ${customerName} vừa đặt đơn mua ` +
          `#${order.orderCode} tại ${branchName}. ` +
          'Vui lòng kiểm tra và chuẩn bị sản phẩm!',
        link: '/branch/sale-orders',
        referenceType: 'SalesOrder',
        referenceId: order._id,
        metadata: {
          orderCode: order.orderCode,
          locationId: order.locationId,
        },
      }).catch(err =>
        console.error(
          '[Notification] Lỗi gửi thông báo cho Branch Manager:',
          err.message
        )
      );
    } else {
      notifyRoles(['branch_manager'], {
        type: 'order_created',
        title: 'Đơn mua hàng mới từ khách hàng',
        message:
          `Khách hàng ${customerName} vừa đặt đơn mua ` +
          `#${order.orderCode} tại ${branchName}. ` +
          'Vui lòng kiểm tra và chuẩn bị sản phẩm!',
        link: '/branch/sale-orders',
        referenceType: 'SalesOrder',
        referenceId: order._id,
        metadata: {
          orderCode: order.orderCode,
          locationId: order.locationId,
        },
      }).catch(err =>
        console.error(
          '[Notification] Lỗi gửi thông báo cho Branch Managers:',
          err.message
        )
      );
    }

    if (
      shop?.ownerId &&
      String(shop.ownerId) !== String(branchManagerId)
    ) {
      createNotification({
        userId: shop.ownerId,
        type: 'order_created',
        title: 'Đơn mua hàng mới tại hệ thống',
        message:
          `Khách hàng ${customerName} vừa đặt đơn mua ` +
          `#${order.orderCode} tại ${branchName}.`,
        link: '/owner/sale-orders',
        referenceType: 'SalesOrder',
        referenceId: order._id,
        metadata: {
          orderCode: order.orderCode,
          locationId: order.locationId,
        },
      }).catch(err =>
        console.error(
          '[Notification] Lỗi gửi thông báo cho Shop Owner:',
          err.message
        )
      );
    } else if (!shop?.ownerId) {
      notifyRoles(['shopOwner', 'owner'], {
        type: 'order_created',
        title: 'Đơn mua hàng mới tại hệ thống',
        message:
          `Khách hàng ${customerName} vừa đặt đơn mua ` +
          `#${order.orderCode} tại ${branchName}.`,
        link: '/owner/sale-orders',
        referenceType: 'SalesOrder',
        referenceId: order._id,
        metadata: {
          orderCode: order.orderCode,
          locationId: order.locationId,
        },
      }).catch(err =>
        console.error(
          '[Notification] Lỗi gửi thông báo cho Shop Owner:',
          err.message
        )
      );
    }
  } catch (err) {
    console.error(
      '[Notification] Lỗi xử lý thông báo đơn mua mới:',
      err.message
    );
  }
}

/**
 * Thông báo khi trạng thái đơn mua thay đổi.
 */
async function notifySalesOrderStatusChanged(
  order,
  newStatus,
  note = ''
) {
  try {
    if (!order) return;

    const [location, customer] = await Promise.all([
      InventoryLocation.findById(order.locationId)
        .select('managerId shopId name code')
        .lean()
        .catch(() => null),

      User.findById(order.customerId)
        .select('FullName Email phone')
        .lean()
        .catch(() => null),
    ]);

    let shop = null;

    if (location?.shopId) {
      shop = await Shop.findById(location.shopId)
        .select('managerId ownerId name')
        .lean()
        .catch(() => null);
    } else if (order.locationId) {
      shop = await Shop.findById(order.locationId)
        .select('managerId ownerId name')
        .lean()
        .catch(() => null);
    }

    const branchName =
      shop?.name || location?.name || 'Chi nhánh';

    const customerName =
      customer?.FullName || customer?.Email || 'Khách hàng';

    let custTitle = '';
    let custMessage = '';
    let mgrTitle = '';
    let mgrMessage = '';

    if (newStatus === 'shipped') {
      custTitle = 'Đơn mua hàng đang được vận chuyển';

      custMessage =
        `Đơn mua hàng #${order.orderCode} của bạn đang trên đường ` +
        'vận chuyển. Vui lòng chú ý điện thoại khi shipper liên hệ!';

      mgrTitle =
        `Đơn mua #${order.orderCode} đang được vận chuyển`;

      mgrMessage =
        `Đơn mua #${order.orderCode} của khách ${customerName} ` +
        `tại ${branchName} đã được chuyển sang trạng thái đang giao hàng.`;
    } else if (newStatus === 'completed') {
      custTitle = 'Đơn mua hàng đã hoàn tất';

      custMessage =
        `Đơn mua hàng #${order.orderCode} đã được giao thành công. ` +
        'Cảm ơn bạn đã mua sắm tại VESTORA!';

      mgrTitle = `Đơn mua #${order.orderCode} đã hoàn tất`;

      mgrMessage =
        `Đơn mua #${order.orderCode} của khách ${customerName} ` +
        `tại ${branchName} đã giao thành công và hoàn tất đơn hàng.`;
    } else if (newStatus === 'cancelled') {
      custTitle =
        `Đơn mua hàng #${order.orderCode} đã bị hủy`;

      custMessage =
        `Đơn mua hàng #${order.orderCode} đã bị hủy.` +
        (note ? ` Lý do: ${note}.` : '') +
        (
          order.paymentMethod === 'wallet'
            ? ' Tiền hoàn đã được chuyển về ví của bạn.'
            : ''
        );

      mgrTitle = `Đơn mua #${order.orderCode} đã bị hủy`;

      mgrMessage =
        `Đơn mua #${order.orderCode} của khách ${customerName} ` +
        `tại ${branchName} đã bị hủy.` +
        (note ? ` Lý do: ${note}.` : '');
    }

    if (custTitle && custMessage && order.customerId) {
      createNotification({
        userId: order.customerId,
        type: 'order_status',
        title: custTitle,
        message: custMessage,
        link: '/rental-orders?tab=sale',
        referenceType: 'SalesOrder',
        referenceId: order._id,
        metadata: {
          orderCode: order.orderCode,
          orderStatus: newStatus,
        },
      }).catch(err =>
        console.error(
          '[Notification] Lỗi gửi thông báo đổi trạng thái đơn mua cho khách:',
          err.message
        )
      );
    }

    const branchManagerId =
      shop?.managerId || location?.managerId;

    if (mgrTitle && mgrMessage) {
      if (branchManagerId) {
        createNotification({
          userId: branchManagerId,
          type: 'order_status',
          title: mgrTitle,
          message: mgrMessage,
          link: '/branch/sale-orders',
          referenceType: 'SalesOrder',
          referenceId: order._id,
          metadata: {
            orderCode: order.orderCode,
            orderStatus: newStatus,
            locationId: order.locationId,
          },
        }).catch(err =>
          console.error(
            '[Notification] Lỗi gửi thông báo đổi trạng thái đơn mua cho Branch Manager:',
            err.message
          )
        );
      } else {
        notifyRoles(['branch_manager'], {
          type: 'order_status',
          title: mgrTitle,
          message: mgrMessage,
          link: '/branch/sale-orders',
          referenceType: 'SalesOrder',
          referenceId: order._id,
          metadata: {
            orderCode: order.orderCode,
            orderStatus: newStatus,
            locationId: order.locationId,
          },
        }).catch(err =>
          console.error(
            '[Notification] Lỗi gửi thông báo đổi trạng thái đơn mua cho Branch Managers:',
            err.message
          )
        );
      }

      if (
        shop?.ownerId &&
        String(shop.ownerId) !== String(branchManagerId)
      ) {
        createNotification({
          userId: shop.ownerId,
          type: 'order_status',
          title: mgrTitle,
          message: mgrMessage,
          link: '/owner/sale-orders',
          referenceType: 'SalesOrder',
          referenceId: order._id,
          metadata: {
            orderCode: order.orderCode,
            orderStatus: newStatus,
            locationId: order.locationId,
          },
        }).catch(err =>
          console.error(
            '[Notification] Lỗi gửi thông báo đổi trạng thái đơn mua cho Shop Owner:',
            err.message
          )
        );
      } else if (!shop?.ownerId) {
        notifyRoles(['shopOwner', 'owner'], {
          type: 'order_status',
          title: mgrTitle,
          message: mgrMessage,
          link: '/owner/sale-orders',
          referenceType: 'SalesOrder',
          referenceId: order._id,
          metadata: {
            orderCode: order.orderCode,
            orderStatus: newStatus,
            locationId: order.locationId,
          },
        }).catch(err =>
          console.error(
            '[Notification] Lỗi gửi thông báo đổi trạng thái đơn mua cho Shop Owner:',
            err.message
          )
        );
      }
    }
  } catch (err) {
    console.error(
      '[Notification] Lỗi xử lý thông báo trạng thái đơn mua:',
      err.message
    );
  }
}

/**
 * Hủy đơn mua, cập nhật lại cờ sản phẩm và gửi thông báo thay đổi trạng thái đơn
 */
export async function cancelSalesOrder(input) {
  const result = await cancelCustomerSalesOrder(input);
  await refreshSalesProductFlags(result.order._id);

  void notifySalesOrderStatusChanged(
    result.order,
    'cancelled',
    result.order.cancelReason
  );

  return result;
}

export class ServiceError extends Error {
  /**
   * Khởi tạo đối tượng lỗi nghiệp vụ ServiceError kèm mã trạng thái HTTP, mã lỗi và chi tiết
   */
  constructor(status, message, code = null, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.name = 'ServiceError';
  }
}

/**
 * Sinh mã đơn mua hàng duy nhất theo định dạng ngày hiện tại và hậu tố hex ngẫu nhiên
 */
export const generateSalesOrderCode = () => {
  const dateStr = new Date()
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');

  const randomSuffix = crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase();

  return `SO-${dateStr}-${randomSuffix}`;
};

/**
 * Sinh mã giao dịch ví duy nhất theo tiền tố, dấu thời gian base36 và chuỗi hex ngẫu nhiên
 */
export const generateWalletTxCode = (prefix = 'PAY-SO') => {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();

  return `${prefix}-${ts}-${rand}`;
};

/**
 * Tính giá bán từ dữ liệu phía server.
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-016
 */
export const calculateSalesOrderPrice = async (items, session = null) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ServiceError(
      400,
      'Danh sách sản phẩm mua không được để trống'
    );
  }

  const variantIds = items.map(item => item.variantId);

  const query = ProductVariant.find({ _id: { $in: variantIds }, isDeleted: { $ne: true } });
  if (session) query.session(session);
  const variants = await query.populate('productId').lean();

  const variantMap = new Map(
    variants.map(variant => [String(variant._id), variant])
  );

  let subtotal = 0;
  const itemsDetail = [];

  for (const item of items) {
    const variant = variantMap.get(String(item.variantId));

    if (!variant) {
      throw new ServiceError(
        404,
        `Không tìm thấy biến thể sản phẩm: ${item.variantId}`
      );
    }

    if (!isActiveVariant(variant)) {
      throw new ServiceError(
        422,
        `Biến thể sản phẩm [${variant.sku || variant._id}] hiện đang tạm ngưng`,
        'ERR_ITEM_INACTIVE'
      );
    }

    const product = variant.productId || {};

    if (!isActiveProduct(variant.productId)) {
      throw new ServiceError(
        422,
        `Sản phẩm [${product.name || variant.sku}] đã ngừng kinh doanh`,
        'ERR_ITEM_INACTIVE'
      );
    }

    if (product.isSetPrice !== true) {
      throw new ServiceError(
        422,
        `Sản phẩm [${product.name || variant.sku}] chưa được mở bán`,
        'ERR_ITEM_NOT_PRICED'
      );
    }

    if (!['sale', 'both'].includes(String(product.tag).toLowerCase())) {
      throw new ServiceError(
        400,
        `Sản phẩm [${product.name || variant.sku}] chỉ dành cho thuê, không thể mua`,
        'ERR_ITEM_TYPE_MISMATCH'
      );
    }

    const unitPrice =
      resolveProductPricing(product, variant).salePrice;

    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      throw new ServiceError(
        400,
        `Sản phẩm [${product.name || variant.sku}] chưa được thiết lập giá bán hợp lệ`,
        'ERR_INVALID_PRICE'
      );
    }

    const qty = Math.max(1, Number(item.quantity) || 1);
    const lineTotal = unitPrice * qty;

    if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(subtotal + lineTotal)) {
      throw new ServiceError(400, 'Tổng tiền mua không hợp lệ.', 'ERR_INVALID_PRICE');
    }
    subtotal += lineTotal;

    itemsDetail.push({
      variantId: variant._id,
      sku: variant.sku,
      productName: product.name || '',
      size: variant.size || '',
      color: variant.color || '',
      quantity: qty,
      unitPrice,
      discountAmount: 0,
      lineTotal,
      note: item.note || '',
    });
  }

  const discountAmount = 0;
  const shippingFee = 0;
  const totalAmount = Math.max(
    0,
    subtotal - discountAmount + shippingFee
  );

  return {
    itemsDetail,
    subtotal,
    discountAmount,
    shippingFee,
    totalAmount,
  };
};

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
/**
 * Đọc đơn mua đã tạo theo mã yêu cầu và kiểm tra tính nhất quán dấu vân tay dữ liệu
 */
async function readSaleAttempt(customerId, requestKey, fingerprint, session = null) {
  const order = await SalesOrder.findOne({ customerId, requestKey })
    .select('+requestFingerprint').session(session).lean();
  if (!order) return null;
  if (fingerprint && order.requestFingerprint !== fingerprint) {
    throw new ServiceError(409, 'Mã yêu cầu đã dùng cho nội dung khác.', 'ERR_IDEMPOTENCY_CONFLICT');
  }
  delete order.requestFingerprint;
  const items = await SalesOrderDetail.find({ salesOrderId: order._id }).session(session).lean();
  return { order, items, replayed: true };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020 */
/**
 * Tra cứu lại thông tin đơn mua và chi tiết sản phẩm theo mã yêu cầu idempotency của khách hàng
 */
export async function getSalesOrderByRequestKey({ customerId, requestKey }) {
  const key = salesRequestKeySchema.safeParse(requestKey);
  if (!customerId || !key.success) throw new ServiceError(400, 'Mã yêu cầu không hợp lệ.', 'ERR_VALIDATION_FAILED');
  const found = await readSaleAttempt(customerId, key.data);
  if (!found) throw new ServiceError(404, 'Không tìm thấy đơn mua.', 'ORDER_NOT_FOUND');
  return { ...found.order, items: found.items };
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-001 */
/**
 * Kiểm tra điều kiện ví và trừ tiền thanh toán đơn mua trong transaction
 */
async function debitSale(customerId, orderId, amount, session, deps) {
  const wallet = await Wallet.findOne({ userId: customerId }).select(MONEY_SELECT + ' +passwordHash').session(session);
  if (!wallet?.passwordHash || wallet.status !== 'active') {
    throw new ServiceError(409, 'Vui lòng thiết lập hoặc mở khóa ví.', 'ERR_WALLET_UNAVAILABLE');
  }
  if (readBalances(wallet).availableBalance < amount) {
    throw new ServiceError(409, 'Số dư ví không đủ để thanh toán đơn mua.', 'ERR_INSUFFICIENT_WALLET_BALANCE');
  }
  const [tx] = await WalletTransaction.create([{
    walletId: wallet._id, userId: customerId, code: generateWalletTxCode('PAY-SO'),
    transactionType: 'payment', direction: 'debit', amount, currency: 'VND', status: 'success',
    referenceType: 'SalesOrder', referenceId: orderId, businessKey: 'sales-payment:' + orderId, completedAt: new Date(),
  }], { session });
  await (deps.changeFunds || changeFunds)(wallet, tx, -amount, 0, 'sales_order_payment', session);
  await tx.save({ session });
  return tx._id;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-001
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-021 */
/**
 * Tạo bản ghi đơn mua, chi tiết sản phẩm và thực hiện thanh toán ví nếu được chọn
 */
async function writeSale(input, payload, pricing, fields, session) {
  const { customerId, deps = {} } = input;
  const { paymentMethod, shippingAddress, note } = payload;
  const orderId = new mongoose.Types.ObjectId();
  const paid = paymentMethod === 'wallet';
  const paymentRefId = paid ? await debitSale(customerId, orderId, pricing.totalAmount, session, deps) : null;
  const [order] = await SalesOrder.create([{
    _id: orderId, orderCode: generateSalesOrderCode(), customerId, createdBy: input.createdBy || customerId,
    paymentMethod, paymentRefId, paymentStatus: paid ? 'paid' : 'unpaid', paidAmount: paid ? pricing.totalAmount : 0,
    subtotal: pricing.subtotal, discountAmount: pricing.discountAmount, shippingFee: pricing.shippingFee,
    totalAmount: pricing.totalAmount, shippingAddress, note, ...fields,
  }], { session });
  const items = await SalesOrderDetail.insertMany(pricing.itemsDetail.map(line => ({
    salesOrderId: orderId, variantId: line.variantId, quantity: line.quantity, unitPrice: line.unitPrice,
    discountAmount: line.discountAmount, lineTotal: line.lineTotal, note: line.note,
  })), { session });
  return { order, items };
}

/**
 * Kiểm tra dữ liệu đầu vào đơn mua bằng schema Zod và ném lỗi 400 nếu không hợp lệ
 */
function validateSaleInput(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw new ServiceError(400, result.error.issues.map(issue => issue.message).join('; '), 'ERR_VALIDATION_FAILED');
  return result.data;
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-009 */
/**
 * Xác thực danh sách sản phẩm mua và trả về danh sách chi nhánh tiếp nhận phù hợp
 */
export async function getSaleCheckoutBranches(input) {
  const payload = validateSaleInput(saleBranchesSchema, input);
  await calculateSalesOrderPrice(payload.items);
  return listSaleBranches(payload);
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-011 */
/**
 * Kiểm tra biến động giá và xem trước mức độ chờ xử lý tại chi nhánh khi đặt mua
 */
export async function previewSaleCheckout(input) {
  const payload = validateSaleInput(salePreviewSchema, input);
  const price = await calculateSalesOrderPrice(payload.items);
  if (price.totalAmount !== payload.expectedTotalAmount) throw new ServiceError(409, 'Giá đã thay đổi. Vui lòng xác nhận lại.', 'ERR_PRICE_CHANGED');
  return resolveSaleCheckout(payload, null, { preview: true });
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-001
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-020
 * @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-021 */
/**
 * Tạo yêu cầu đặt mua hàng an toàn theo mã idempotency, kiểm tra giá, tồn kho và phát thông báo
 */
export async function createSalesOrder(input) {
  const { customerId } = input;
  if (!customerId) throw new ServiceError(401, 'Bạn cần đăng nhập để đặt mua.');
  const payload = validateSaleInput(createSalesOrderSchema, input);
  const { requestKey, expectedTotalAmount, waitConsent } = payload;
  const fingerprint = salesRequestFingerprint(payload);
  /**
   * Đọc lại kết quả đặt mua theo khóa yêu cầu và dấu vân tay trong phiên giao dịch
   */
  const read = session => readSaleAttempt(customerId, requestKey, fingerprint, session);
  /**
   * Thực thi quy trình kiểm tra trùng, tính giá, ghi đơn mua chờ duyệt và lưu thông báo trong transaction
   */
  const submit = async session => {
    const existing = await read(session);
    if (existing) return existing;
    const pricing = await calculateSalesOrderPrice(normalizeSaleItems(payload.items), session);
    if (pricing.totalAmount !== expectedTotalAmount) {
      throw new ServiceError(409, 'Giá đã thay đổi. Vui lòng xác nhận lại tổng tiền.', 'ERR_PRICE_CHANGED');
    }
    const { branch, level, assessment: saleAssessment } = await resolveSaleCheckout(payload, session);
    const availabilityFingerprint = saleAssessmentFingerprint({ locationId: branch.locationId, plan: saleAssessment.plan, stock: saleAssessment.stock });
    const { order, items } = await writeSale({ customerId, deps: input.deps }, payload, pricing, {
      requestKey, requestFingerprint: fingerprint, locationId: branch.locationId,
      availabilityFingerprint, orderStatus: 'requested', approvalDecision: 'pending', fulfillmentPhase: 'assessment_pending',
      confirmedAt: null, waitConsent, waitLevel: level, waitAcceptedAt: waitConsent === 'none' ? null : new Date(),
      consolidation: { required: level !== 'none', shortage: level === 'replenishment' },
    }, session);
    const notices = [{ userId: customerId, title: 'Đã tiếp nhận đơn mua',
      message: 'Đơn ' + order.orderCode + ' đang chờ cửa hàng xác nhận, chưa giữ hàng.', link: '/rental-orders?tab=sale' }];
    if (branch.managerId) notices.push({ userId: branch.managerId, title: 'Đơn mua mới chờ duyệt',
      message: 'Vui lòng kiểm tra đơn ' + order.orderCode + ' tại ' + branch.name + '.', link: '/branch/sale-orders' });
    const notifications = await saveTransactionalNotifications(notices.map(n => ({ ...n,
      type: 'order_created', referenceType: 'SalesOrder', referenceId: order._id })), session);
    const dto = order.toObject();
    delete dto.requestFingerprint;
    return { order: dto, items, replayed: false, notifications };
  };
  let result;
  try {
    result = await inTransaction(submit);
  } catch (error) {
    const pattern = error.keyPattern || error.errorResponse?.keyPattern;
    const duplicate = error.code === 11000 && (pattern ? pattern.customerId === 1 && pattern.requestKey === 1
      : String(error.message).includes('customerId_1_requestKey_1'));
    const unknown = error.hasErrorLabel?.('UnknownTransactionCommitResult');
    if (!duplicate && !unknown && !error.status) throw error;
    const winner = await read(null);
    if (winner) return winner;
    if (unknown || duplicate) throw new ServiceError(503, 'Chưa xác định kết quả. Tra lại cùng mã yêu cầu.', 'ERR_REQUEST_RETRY');
    throw error;
  }
  if (result.notifications) emitCommittedNotifications(result.notifications);
  return { order: result.order, items: result.items, replayed: result.replayed };
}

// Existing staff/POS checkout is not a customer approval request.
/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-008 */
/**
 * Tạo đơn mua theo luồng cũ, kiểm tra giá, giữ tồn kho và kích hoạt gom hàng nếu thiếu tại chỗ
 */
export async function createLegacySalesOrder(input) {
  const payload = validateSaleInput(legacySalesOrderSchema, input);
  const { locationId, items } = payload;
  const pricing = await calculateSalesOrderPrice(items, input.session);
  if (input.expectedTotalAmount !== undefined && pricing.totalAmount !== input.expectedTotalAmount) {
    throw new ServiceError(409, 'Giá đã thay đổi. Vui lòng kiểm tra lại.', 'ERR_PRICE_CHANGED');
  }
  /**
   * Đánh giá tồn kho, giữ hàng tại chi nhánh, ghi đơn mua và tạo phiếu gom hàng trong transaction
   */
  const write = async session => {
    const { plan, localLines, locations, protectedQuantityByVariant } = await assessSaleStock(payload, session);
    if (plan.shortage.length) throw orderError(409, 'Không đủ hàng khả dụng.', 'ERR_OUT_OF_STOCK', { shortage: plan.shortage });
    if (plan.needsConsolidation && !input.acceptConsolidation) throw orderError(409, 'Vui lòng xác nhận chờ gom hàng.', 'ERR_NEEDS_CONSOLIDATION');
    if (localLines.length) await reserveProtectedSaleStock({ locationId, lines: localLines, protectedQuantityByVariant }, session);
    const result = await writeSale(input, payload, pricing, { locationId,
      orderStatus: plan.needsConsolidation ? 'awaiting_stock' : 'confirmed', confirmedAt: plan.needsConsolidation ? null : new Date(),
      consolidation: { required: plan.needsConsolidation } }, session);
    if (localLines.length) {
      await InventoryReservation.insertMany(localLines.map(line => ({ ...line, locationId,
        orderType: 'sale', orderId: result.order._id, reservedAt: new Date(), status: 'active' })), { session });
      const localByVariant = new Map(aggregateLines(localLines).map(line => [String(line.variantId), line.quantity]));
      await assignSalesItems(result.order, localByVariant, session);
    }
    if (plan.needsConsolidation) await holdConsolidationSources({ plan, locations, order: result.order, orderType: 'SalesOrder', session });
    return result;
  };
  const result = input.session ? await write(input.session) : await inTransaction(write);
  if (!input.session) await notifyLegacySaleCreated(result.order, input.customerId);
  return result;
}

/**
 * Gửi thông báo đơn mua mới và cảnh báo điều phối gom hàng khi đơn cần chuyển kho
 */
export async function notifyLegacySaleCreated(order, customerId) {
  await notifyNewSalesOrder(order, customerId);
  if (order.consolidation?.required) await notifyDispatchPending(order);
}

/**
 * Lấy danh sách đơn mua phân trang của khách hàng kèm chi tiết sản phẩm, vận đơn và hàng trả
 */
export const getMySalesOrders = async ({
  customerId,
  page = 1,
  limit = 20,
  orderStatus,
  historyStatus,
}) => {
  const query = { customerId };

  if (orderStatus && orderStatus !== 'ALL') {
    query.orderStatus = orderStatus;
  }

  const {
    page: pageNum,
    limit: limitNum,
  } = normalizeHistoryPagination(page, limit);

  const history = historyStatus !== undefined
    ? await selectCustomerHistoryPage({
        Model: SalesOrder,
        filter: query,
        type: 'sale',
        historyStatus,
        page: pageNum,
        limit: limitNum,
      })
    : null;

  const pageFilter = history
    ? {
        ...query,
        _id: { $in: history.ids },
      }
    : query;

  const skip = history ? 0 : (pageNum - 1) * limitNum;

  const [orders, total] = await Promise.all([
    SalesOrder.find(pageFilter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate({
        path: 'locationId',
        select: 'name address city phone shopId',
        populate: {
          path: 'shopId',
          select: 'name address phone latitude longitude',
        },
      })
      .lean(),

    history
      ? history.total
      : SalesOrder.countDocuments(query),
  ]);

  const orderIds = orders.map(order => order._id);
  const returnIds = orders
    .map(order => order.returnId)
    .filter(Boolean);

  const [details, shipments, returnDetails] = await Promise.all([
    orderIds.length
      ? SalesOrderDetail.find({
          salesOrderId: { $in: orderIds },
        })
          .populate({
            path: 'variantId',
            select: 'sku size color productId attributes',
            populate: {
              path: 'productId',
              select:
                'name productCode images thumbnail thumbnailImage brand',
            },
          })
          .lean()
      : [],

    orderIds.length
      ? OrderShipment.find({
          orderId: { $in: orderIds },
          orderType: 'sale',
        })
          .sort({ createdAt: -1 })
          .lean()
      : [],

    returnIds.length
      ? SalesReturnDetail.find({
          salesReturnId: { $in: returnIds },
        }).lean()
      : [],
  ]);

  const detailsByOrder = new Map();

  for (const detail of details) {
    const orderId = String(detail.salesOrderId);

    if (!detailsByOrder.has(orderId)) {
      detailsByOrder.set(orderId, []);
    }

    detailsByOrder.get(orderId).push(detail);
  }

  const returnDetailsByReturn = new Map();

  for (const detail of returnDetails) {
    const returnId = String(detail.salesReturnId);

    if (!returnDetailsByReturn.has(returnId)) {
      returnDetailsByReturn.set(returnId, []);
    }

    returnDetailsByReturn.get(returnId).push(detail);
  }

  const shipmentsByOrder = new Map();

  for (const shipment of shipments) {
    const orderId = String(shipment.orderId);

    if (!shipmentsByOrder.has(orderId)) {
      shipmentsByOrder.set(orderId, []);
    }

    shipmentsByOrder.get(orderId).push(shipment);
  }

  const enrichedOrders = orders.map(order => {
    const orderItemsList =
      detailsByOrder.get(String(order._id)) || [];

    const orderReturnDetails = order.returnId
      ? returnDetailsByReturn.get(String(order.returnId)) || []
      : [];

    const returnItems = mapSalesReturnItems(
      orderReturnDetails,
      orderItemsList
    );

    const orderShipments = (
      shipmentsByOrder.get(String(order._id)) || []
    ).map(shipment => {
      if (
        shipment.shipmentType === 'return' &&
        (
          !Array.isArray(shipment.items) ||
          !shipment.items.length
        ) &&
        returnItems.length
      ) {
        return {
          ...shipment,
          items: returnItems,
        };
      }

      return shipment;
    });

    return {
      ...order,
      items: orderItemsList,

      ...(history
        ? {
            customerStatus:
              history.statuses.get(String(order._id)),
          }
        : {}),

      returnItems,
      shipments: orderShipments,
      canCancel: canCancelSalesOrder(order, orderShipments),
      shipment: resolvePrimaryShipment(orderShipments),
    };
  });

  return {
    orders: enrichedOrders,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  };
};

/**
 * Lấy chi tiết đơn mua theo mã đơn sau khi kiểm tra quyền chủ sở hữu hoặc nhân sự quản lý
 */
export const getSalesOrderById = async (
  orderId,
  currentUser
) => {
  const order = await SalesOrder.findById(orderId)
    .populate('locationId', 'name address city shopId')
    .populate('customerId', 'name email phone avatar')
    .lean();

  if (!order) {
    throw new ServiceError(
      404,
      'Không tìm thấy đơn mua hàng'
    );
  }


  const isOwner =
    String(order.customerId?._id || order.customerId) ===
    String(currentUser?._id);

  const isPrivileged =
    currentUser &&
    ['admin', 'manager', 'staff'].includes(currentUser.role);

  if (!isOwner && !isPrivileged) {
    throw new ServiceError(
      403,
      'Bạn không có quyền xem thông tin đơn hàng này'
    );
  }

  const [items, shipments] = await Promise.all([
    SalesOrderDetail.find({
      salesOrderId: order._id,
    })
      .populate({
        path: 'variantId',
        select: 'sku size color productId attributes',
        populate: {
          path: 'productId',
          select:
            'name productCode images thumbnail thumbnailImage brand',
        },
      })
      .lean(),

    OrderShipment.find({
      orderId: order._id,
      orderType: 'sale',
    })
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  return {
    ...order,
    items,
    shipments,
    canCancel: canCancelSalesOrder(order, shipments),
    shipment: resolvePrimaryShipment(shipments),
  };
};

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-024 */
/**
 * Tổng hợp đánh giá khả năng đáp ứng tồn kho, ngữ cảnh quyết định và lịch sử xem cho quản lý chi nhánh
 */
export async function getSalesFulfillment(orderId, user) {
  if (!user?._id || !isSalesBranchManager(user)) throw new ServiceError(403, 'Chỉ quản lý chi nhánh được xem đánh giá đơn mua.', 'ERR_FORBIDDEN');
  const order = await SalesOrder.findById(orderId).lean();
  if (!order) throw new ServiceError(404, 'Không tìm thấy đơn mua.', 'ORDER_NOT_FOUND');
  const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').lean();
  if (String(location?.shopId?.managerId) !== String(user._id)) throw new ServiceError(403, 'Bạn không có quyền xử lý đơn mua của chi nhánh này.', 'ERR_FORBIDDEN');
  const items = await SalesOrderDetail.find({ salesOrderId: order._id }).select('variantId quantity').lean();
  const assessment = await assessSaleStock({ locationId: order.locationId, items }, null);
  const accepted = order.approvalDecision === 'accepted';
  const coverage = accepted ? await readCoverage(order) : null;
  const approver = order.approvedBy ? await User.findById(order.approvedBy).select('FullName -_id').lean() : null;
  const inbound = accepted ? (await orderInbound(order, null, 'SalesOrder')).byVariant : new Map();
  const lines = assessment.plan.lines.map(({ variantId, quantity }) => {
    const held = coverage?.lines.find(line => line.variantId === String(variantId));
    const row = assessment.stock[variantId] || {};
    const branchAvailable = row[String(order.locationId)] || 0;
    const systemAvailable = Object.values(row).reduce((sum, value) => sum + value, 0);
    const heldAtBranch = held?.heldAtBranch || 0;
    const outstandingInbound = inbound.get(String(variantId)) || 0;
    const branchMissing = held?.branchMissing ?? Math.max(0, quantity - branchAvailable);
    return { variantId: String(variantId), quantity, branchAvailable, systemAvailable, heldAtBranch, outstandingInbound,
      branchMissing, collectQuantity: Math.max(0, branchMissing - outstandingInbound),
      missing: Math.max(0, quantity - systemAvailable - heldAtBranch - outstandingInbound) };
  });
  const { context: decisionContext, fingerprint: assessmentFingerprint } = await saleDecisionSnapshot(order, assessment, null, lines);
  const decisionHistory = await recordDecisionView({ order, user, assessmentFingerprint, context: decisionContext }).catch(error => {
    console.warn('[SalesFulfillment] Không ghi được lịch sử xem:', error.message);
    return null;
  });
  const canManagerCancel = accepted && canCancelSalesOrder(order) && !await OrderShipment.exists({
    orderId: order._id, orderType: 'sale', shipmentType: 'outbound',
  });
  return { canManagerCancel, orderId: order._id, orderCode: order.orderCode, orderStatus: order.orderStatus, waitConsent: order.waitConsent,
    approvalDecision: order.approvalDecision, fulfillmentPhase: order.fulfillmentPhase,
    assessmentFingerprint, assessment: { lines, branchEnough: lines.every(line => !line.branchMissing),
      systemEnough: lines.every(line => !line.missing), needsConsolidation: lines.some(line => line.collectQuantity > 0),
      shortage: lines.filter(line => line.missing > 0).map(({ variantId, missing }) => ({ variantId, missing })) },
    approvedByName: approver?.FullName || null,
    decisionContext, decisionHistory,
    decision: { approvedBy: order.approvedBy, approvedAt: order.approvedAt,
      rejectedBy: order.rejectedBy, rejectedAt: order.rejectedAt, rejectionReason: order.rejectionReason } };
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-039 */
/**
 * Kiểm tra quyền và lý do rồi hủy đơn mua đã duyệt thay cho quản lý chi nhánh
 */
export async function cancelApprovedSalesOrder(orderId, { user, reason } = {}) {
  if (!user?._id || !isSalesBranchManager(user)) throw new ServiceError(403, 'Chỉ quản lý chi nhánh được hủy đơn mua đã duyệt.', 'ERR_FORBIDDEN');
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw new ServiceError(422, 'Cần lý do hủy đơn mua.', 'ERR_CANCEL_REASON');
  return cancelSalesOrderAfterApproval({ orderId, user, cancelReason: reason.trim() });
}

/** @ears docs/rental-fulfillment/requirements.md#REQ-RF-039 */
/**
 * Kiểm tra quyền, lý do và dấu vân tay tồn kho rồi từ chối đơn mua đang chờ duyệt
 */
export async function rejectSalesOrder(orderId, { user, reason, assessmentFingerprint } = {}) {
  if (!user?._id || !isSalesBranchManager(user)) throw new ServiceError(403, 'Chỉ quản lý chi nhánh được từ chối đơn mua.', 'ERR_FORBIDDEN');
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw new ServiceError(422, 'Cần lý do từ chối đơn mua.', 'ERR_REJECT_REASON');
  return cancelSalesOrderByManager({ orderId, user, cancelReason: reason.trim(), assessmentFingerprint });
}

/** @ears .sdd/features/sales-orders/SPEC.md#REQ-SO-013 */
/**
 * Duyệt đơn mua trong transaction, đối chiếu dấu vân tay tồn kho, giữ hàng tại chỗ và tạo yêu cầu gom
 */
export async function approveSalesOrder(orderId, { assessmentFingerprint, user, customerConsent = false } = {}) {
  if (!user?._id || !isSalesBranchManager(user)) throw new ServiceError(403, 'Chỉ quản lý chi nhánh được duyệt đơn mua.', 'ERR_FORBIDDEN');
  return inTransaction(async session => {
    const order = await SalesOrder.findById(orderId).session(session);
    if (!order) throw new ServiceError(404, 'Không tìm thấy đơn mua.', 'ORDER_NOT_FOUND');
    const location = await InventoryLocation.findById(order.locationId).populate('shopId', 'managerId').session(session).lean();
    if (String(location?.shopId?.managerId) !== String(user._id)) throw new ServiceError(403, 'Bạn không có quyền xử lý đơn mua của chi nhánh này.', 'ERR_FORBIDDEN');
    if (order.approvalDecision === 'accepted') {
      if (String(order.approvedBy) === String(user._id) && assessmentFingerprint === order.availabilityFingerprint &&
          Boolean(order.waitConfirmedBy) === (customerConsent === true) && !order.cancelledAt) return order;
      throw new ServiceError(409, 'Đơn mua đã được xử lý. Vui lòng tải lại.', 'ERR_REQUEST_STATE');
    }
    if (order.approvalDecision !== 'pending' || order.orderStatus !== 'requested') throw new ServiceError(409, 'Đơn mua không còn chờ duyệt.', 'ERR_REQUEST_STATE');
    const details = await SalesOrderDetail.find({ salesOrderId: order._id }).select('variantId quantity').session(session).lean();
    const assessment = await assessSaleStock({ locationId: order.locationId, items: details }, session);
    const { fingerprint: currentFingerprint } = await saleDecisionSnapshot(order, assessment, session);
    if (assessmentFingerprint !== currentFingerprint) throw new ServiceError(409, 'Khả năng đáp ứng đã thay đổi. Vui lòng tải lại.', 'ERR_ASSESSMENT_STALE');
    if (assessment.plan.shortage.length && order.waitConsent !== 'replenishment' && customerConsent !== true) throw new ServiceError(409, 'Cần khách đồng ý chờ bổ sung trước khi duyệt.', 'ERR_CUSTOMER_CONSENT_REQUIRED');
    if (assessment.localLines.length) {
      await reserveProtectedSaleStock({ locationId: order.locationId, lines: assessment.localLines, protectedQuantityByVariant: assessment.protectedQuantityByVariant }, session);
      await InventoryReservation.insertMany(assessment.localLines.map(line => ({
        ...line, locationId: order.locationId, orderType: 'sale', orderId: order._id, status: 'active', reservedAt: new Date(),
      })), { session });
    }
    const now = new Date();
    if (customerConsent && !assessment.plan.shortage.length) throw new ServiceError(409, 'Không có thiếu hàng để ghi nhận đồng ý bổ sung.', 'ERR_CUSTOMER_CONSENT_INVALID');
    order.approvalDecision = 'accepted';
    if (customerConsent === true && order.waitConsent !== 'replenishment') {
      order.waitConsent = 'replenishment';
      order.waitAcceptedAt = now;
      order.waitConfirmedBy = user._id;
    }
    order.approvedBy = user._id;
    order.approvedAt = now;
    order.availabilityFingerprint = currentFingerprint;
    order.orderStatus = 'awaiting_stock';
    order.consolidation.shortage = false;
    if (!await refreshOrderReadiness(order, session, now)) {
      const local = new Map(assessment.localLines.map(line => [String(line.variantId), line.quantity]));
      order.consolidation.needed = assessment.plan.lines.map(({ variantId, quantity }) => ({
        variantId, quantity: quantity - (local.get(String(variantId)) || 0),
      })).filter(line => line.quantity > 0);
      order.consolidation.dispatchStatus = 'pending';
      order.consolidation.plan = planRows(assessment.plan);
      order.consolidation.dispatchRequestedAt = now;
    }
    await order.save({ session });
    return order;
  });
}

/**
 * Lấy danh sách đơn mua của chi nhánh có lọc trạng thái, thanh toán, tìm kiếm và phân trang
 */
export const getBranchSalesOrders = async ({
  locationId,
  page = 1,
  limit = 50,
  orderStatus,
  paymentStatus,
  paymentMethod,
  search,
}) => {
  const query = {};

  if (locationId && locationId !== 'all') {
    query.locationId = locationId;
  }

  if (orderStatus && orderStatus !== 'ALL') {
    query.orderStatus = orderStatus;
  }

  if (paymentStatus && paymentStatus !== 'ALL') {
    query.paymentStatus = paymentStatus;
  }

  if (paymentMethod && paymentMethod !== 'ALL') {
    query.paymentMethod = paymentMethod;
  }

  if (search) {
    query.$or = [
      {
        orderCode: {
          $regex: search,
          $options: 'i',
        },
      },
      {
        'shippingAddress.receiverName': {
          $regex: search,
          $options: 'i',
        },
      },
      {
        'shippingAddress.phone': {
          $regex: search,
          $options: 'i',
        },
      },
    ];
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(
    1,
    Math.min(100, Number(limit) || 50)
  );

  const skip = (pageNum - 1) * limitNum;

  const [orders, total] = await Promise.all([
    SalesOrder.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate('customerId', 'name email phone avatar')
      .populate('locationId', 'name address city')
      .lean(),

    SalesOrder.countDocuments(query),
  ]);

  const orderIds = orders.map(order => order._id);

  const [details, shipments] = await Promise.all([
    orderIds.length
      ? SalesOrderDetail.find({
          salesOrderId: { $in: orderIds },
        })
          .populate({
            path: 'variantId',
            select: 'sku size color productId',
            populate: {
              path: 'productId',
              select: 'name productCode',
            },
          })
          .lean()
      : [],

    orderIds.length
      ? OrderShipment.find({
          orderId: { $in: orderIds },
          orderType: 'sale',
        })
          .sort({ createdAt: -1 })
          .lean()
      : [],
  ]);

  const detailsByOrder = new Map();

  for (const detail of details) {
    const orderId = String(detail.salesOrderId);

    if (!detailsByOrder.has(orderId)) {
      detailsByOrder.set(orderId, []);
    }

    detailsByOrder.get(orderId).push(detail);
  }

  const shipmentsByOrder = new Map();

  for (const shipment of shipments) {
    const orderId = String(shipment.orderId);

    if (!shipmentsByOrder.has(orderId)) {
      shipmentsByOrder.set(orderId, []);
    }

    shipmentsByOrder.get(orderId).push(shipment);
  }

  const enrichedOrders = orders.map(order => {
    const orderShipments =
      shipmentsByOrder.get(String(order._id)) || [];

    return {
      ...order,
      items: detailsByOrder.get(String(order._id)) || [],
      shipments: orderShipments,
      shipment: resolvePrimaryShipment(orderShipments),
    };
  });

  return {
    orders: enrichedOrders,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum),
  };
};

/**
 * Cập nhật trạng thái đơn mua thủ công.
 */
export const updateSalesOrderStatus = async ({
  orderId,
  orderStatus,
  user,
  note = '',
}) => {
  if (orderStatus === 'cancelled') {
    throw new ServiceError(
      403,
      'Chỉ khách hàng sở hữu đơn được hủy qua chức năng hủy đơn mua.',
      'FORBIDDEN'
    );
  }

  const validationResult =
    updateSalesOrderStatusSchema.safeParse({
      salesOrderId: String(orderId),
      orderStatus,
      note,
    });

  if (!validationResult.success) {
    const errorMsg = validationResult.error.issues
      .map(issue => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');

    throw new ServiceError(
      400,
      `Dữ liệu cập nhật không hợp lệ: ${errorMsg}`
    );
  }

  const order = await SalesOrder.findById(orderId)
    .select('+packingVideo');

  if (!order) {
    throw new ServiceError(
      404,
      'Không tìm thấy đơn mua hàng'
    );
  }

  await assertSalesInventoryManager(user, order);
  if (order.orderStatus === 'requested' || (order.approvalDecision === 'pending' && order.orderStatus !== 'cancelled')) {
    throw new ServiceError(409, 'Đơn đang chờ quản lý chi nhánh duyệt.', 'ERR_APPROVAL_PENDING');
  }
  if (order.orderStatus === 'completed' && orderStatus === 'completed') return order;
  if (order.orderStatus === 'cancelled' || order.orderStatus === 'completed') {
    throw new ServiceError(422, `Không thể thay đổi trạng thái đơn hàng đã ${order.orderStatus}`);
  }
  if (order.approvalDecision !== 'accepted' && ['confirmed', 'processing'].includes(orderStatus)) {
    throw new ServiceError(409, 'Đơn chưa được quản lý chi nhánh duyệt.', 'ERR_APPROVAL_REQUIRED');
  }

  if (
    ['shipped', 'completed'].includes(orderStatus) &&
    !order.packingVideo
  ) {
    throw new ServiceError(
      422,
      'Chi nhánh phải tải video đóng hàng ở mục 5 trước khi giao hàng.'
    );
  }

  if (
    order.orderStatus === 'cancelled' ||
    order.orderStatus === 'completed'
  ) {
    throw new ServiceError(
      422,
      `Không thể thay đổi trạng thái đơn hàng đã ${order.orderStatus}`
    );
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const activeOutboundShipment = await OrderShipment.exists({
      orderId: order._id,
      orderType: 'sale',
      shipmentType: 'outbound',
      shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
    }).session(session);

    if (activeOutboundShipment) {
      throw new ServiceError(
        409,
        'Đơn mua đang có vận đơn GHN xử lý hoặc đã giao; không thể cập nhật trạng thái thủ công.'
      );
    }

    if (['confirmed', 'processing'].includes(orderStatus)) {
      await assertPreparationReady(await SalesOrder.findById(order._id).session(session), session);
    }
    const claimed = await SalesOrder.updateOne(
      {
        _id: order._id,
        orderStatus: order.orderStatus,
        outboundCreationPending: { $ne: true },
      },
      {
        $set: { orderStatus },
      },
      { session }
    );

    if (claimed.matchedCount !== 1) {
      throw new ServiceError(
        409,
        'Đơn mua vừa được cập nhật bởi người khác, vui lòng tải lại.'
      );
    }

    const updateFields = { orderStatus };


    if (orderStatus === 'shipped') {
      await assertSalesInventoryReady(order, session);
    }

    if (note) {
      updateFields.note = order.note
        ? `${order.note} | ${note}`
        : note;
    }

    if (orderStatus === 'shipped') {
      updateFields.shippedAt = new Date();
    } else if (orderStatus === 'completed') {
      updateFields.completedAt = new Date();

      if (order.paymentMethod === 'cod') {
        updateFields.paymentStatus = 'paid';
        updateFields.paidAmount = order.totalAmount;
      }

      await commitSalesStock(
        order,
        user._id,
        session
      );
    }

    const updatedOrder = await SalesOrder.findByIdAndUpdate(
      order._id,
      { $set: updateFields },
      { returnDocument: 'after', session }
    );

    await session.commitTransaction();

    notifySalesOrderStatusChanged(
      updatedOrder,
      orderStatus,
      note
    );

    if (orderStatus === 'completed') {
      await refreshSalesProductFlags(order._id);
    }

    return updatedOrder;
  } catch (error) {
    await session.abortTransaction();
    throw withStatus(error);
  } finally {
    session.endSession();
  }
};

export const SALES_EVIDENCE_FIELDS = Object.freeze({
  packing: 'packingVideo',
  receiving: 'receivingVideo',
  return: 'returnVideo',
  'return-received': 'returnReceivedVideo',
});

/**
 * Kiểm tra cấu hình hệ thống có đang bật luồng mô phỏng trả hàng mua hay không
 */
export const salesReturnSimulatorEnabled = () => isSimulatorEnabled();

/**
 * Chuẩn hóa chuỗi vai trò người dùng về dạng chữ thường viết liền để kiểm tra quyền đơn bán
 */
const normalizeSaleRole = user =>
  String(user?.Role || user?.role || '')
    .toLowerCase()
    .replace(/[\s_-]/g, '')
    .replace('brandmanager', 'branchmanager');

export { isSalesBranchManager };

/**
 * Kiểm tra người dùng có thuộc nhóm quản lý hoặc chủ shop được thao tác đơn bán
 */
const salesManager = user =>
  ['owner', 'shopowner', 'branchmanager'].includes(
    normalizeSaleRole(user)
  );

/**
 * Kiểm tra đơn mua đã hoàn tất, đã thanh toán và chưa hoàn tất trả hàng hay chưa
 */
export const saleReturnable = order =>
  order.orderStatus === 'completed' &&
  order.paymentStatus === 'paid' &&
  order.returnStatus !== 'completed';

/**
 * Tính mốc giao hàng, hạn cuối 24 giờ và trạng thái còn trong thời hạn trả đơn mua
 */
export const getSalesReturnWindow = (
  order,
  outboundShipment = null
) => {
  const deliveredAt =
    outboundShipment?.deliveredAt ||
    order?.completedAt ||
    null;

  if (!deliveredAt) {
    return {
      deliveredAt: null,
      deadlineAt: null,
      within24h: false,
    };
  }

  const deadlineAt = new Date(
    new Date(deliveredAt).getTime() +
    24 * 60 * 60 * 1000
  );

  return {
    deliveredAt: new Date(deliveredAt),
    deadlineAt,
    within24h: Date.now() <= deadlineAt.getTime(),
  };
};

/**
 * Chuẩn bị danh sách hàng khách yêu cầu trả.
 */
export async function prepareSalesReturnRequest(
  order,
  {
    reason = '',
    requestedItems = null,
    outboundShipment = null,
  } = {}
) {
  if (
    typeof reason !== 'string' ||
    reason.length > 1000
  ) {
    throw new ServiceError(
      400,
      'Lý do trả hàng tối đa 1.000 ký tự.'
    );
  }

  if (!saleReturnable(order)) {
    throw new ServiceError(
      409,
      'Chỉ hỗ trợ trả đơn mua đã giao thành công và đã thanh toán đủ.'
    );
  }

  const { within24h } = getSalesReturnWindow(
    order,
    outboundShipment
  );

  if (!within24h) {
    throw new ServiceError(
      400,
      'Đã quá thời hạn 24 giờ kể từ lúc nhận hàng thành công, không thể tạo yêu cầu trả hàng.'
    );
  }

  const anotherReturn = await SalesReturn.exists({
    salesOrderId: order._id,
    returnStatus: {
      $nin: ['rejected', 'cancelled'],
    },
  });

  if (anotherReturn) {
    // Cho phép tạo lại vận đơn thu hồi mới nếu lần trước chỉ bị `failed` và không còn vận đơn nào đang hoạt động.
    const [hasActiveReturn, hasFailedReturn] = await Promise.all([
      OrderShipment.exists({
        orderId: order._id,
        orderType: 'sale',
        shipmentType: 'return',
        shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
      }),
      OrderShipment.exists({
        orderId: order._id,
        orderType: 'sale',
        shipmentType: 'return',
        shipmentStatus: 'failed',
      }),
    ]);
    if (hasActiveReturn || !hasFailedReturn) {
      throw new ServiceError(409, 'Đơn mua đã có yêu cầu trả hàng đang xử lý.');
    }
  }

  const details = await SalesOrderDetail.find({
    salesOrderId: order._id,
  })
    .populate({
      path: 'variantId',
      select: 'variantName sku size color productId',
      populate: {
        path: 'productId',
        select: 'name productCode',
      },
    })
    .lean();

  if (!details.length) {
    throw new ServiceError(
      409,
      'Đơn mua chưa có chi tiết sản phẩm.'
    );
  }

  const detailMap = new Map(
    details.map(detail => [String(detail._id), detail])
  );

  const rawSelection =
    Array.isArray(requestedItems) && requestedItems.length > 0
      ? requestedItems
      : details.map(detail => ({
          salesOrderDetailId: String(detail._id),
          quantityReturned: detail.quantity,
        }));

  const mergedQtyByDetail = new Map();

  for (const row of rawSelection) {
    const detailId = String(
      row?.salesOrderDetailId || row?.detailId || ''
    ).trim();

    const detail = detailMap.get(detailId);

    if (!detail) {
      throw new ServiceError(
        400,
        'Sản phẩm chọn trả không thuộc đơn mua này.'
      );
    }

    const qty = Number(
      row?.quantityReturned ?? row?.quantity
    );

    if (!Number.isSafeInteger(qty) || qty < 1) {
      throw new ServiceError(
        400,
        'Số lượng hoàn trả phải là số nguyên dương.'
      );
    }

    const nextQty =
      (mergedQtyByDetail.get(detailId) || 0) + qty;

    if (nextQty > detail.quantity) {
      throw new ServiceError(
        400,
        'Số lượng hoàn trả vượt quá số lượng đã mua.'
      );
    }

    mergedQtyByDetail.set(detailId, nextQty);
  }

  if (!mergedQtyByDetail.size) {
    throw new ServiceError(
      400,
      'Vui lòng chọn ít nhất 1 sản phẩm để hoàn trả.'
    );
  }

  const isFullReturn = details.every(
    detail =>
      mergedQtyByDetail.get(String(detail._id)) ===
      detail.quantity
  );

  const allItemIds = details.flatMap(
    detail => detail.itemIds || []
  );

  const soldItems = allItemIds.length
    ? await InventoryItem.find({
        _id: { $in: allItemIds },
        status: 'sold',
      })
        .select('_id')
        .lean()
    : [];

  const soldItemSet = new Set(
    soldItems.map(item => String(item._id))
  );

  const netMerchandise =
    Math.max(
      0,
      Number(order.subtotal || 0) -
      Number(order.discountAmount || 0)
    ) ||
    Math.max(
      0,
      Number(order.totalAmount || 0) -
      Number(order.shippingFee || 0)
    );

  const rawSubtotal = details.reduce(
    (sum, detail) => sum + Number(detail.lineTotal || 0),
    0
  );

  const maxPaid = Number(
    order.paidAmount || order.totalAmount || 0
  );

  const selectedLines = [];
  let partialRefundSum = 0;

  for (const [detailId, qty] of mergedQtyByDetail.entries()) {
    const detail = detailMap.get(detailId);
    const detailItemIds = detail.itemIds || [];

    const availableSoldIds = detailItemIds.filter(
      itemId => soldItemSet.has(String(itemId))
    );

    if (
      detailItemIds.length > 0 &&
      availableSoldIds.length < qty
    ) {
      throw new ServiceError(
        409,
        'Một số hiện vật trong dòng đơn không còn ở trạng thái đã bán.'
      );
    }

    const chosenItemIds = availableSoldIds.slice(0, qty);

    const lineProportion = rawSubtotal > 0
      ? Number(detail.lineTotal || 0) / rawSubtotal
      : 0;

    const allocatedLineNet = Math.round(
      netMerchandise *
      lineProportion *
      (qty / detail.quantity)
    );

    const unitRefundAmount = qty > 0
      ? Math.round(allocatedLineNet / qty)
      : 0;

    partialRefundSum += allocatedLineNet;

    selectedLines.push({
      detail,
      salesOrderDetailId: detail._id,
      quantityReturned: qty,
      itemIds: chosenItemIds,
      unitRefundAmount,

      ghnItem: {
        name:
          detail.variantId?.variantName ||
          detail.variantId?.productId?.name ||
          'Sản phẩm Vestora',

        sku:
          detail.variantId?.sku ||
          detail.variantId?.productId?.productCode ||
          'SKU-VESTORA',

        quantity: qty,
        price: unitRefundAmount,
      },
    });
  }

  const expectedRefundAmount = isFullReturn
    ? Number(order.totalAmount || 0)
    : Math.min(
        maxPaid,
        Math.max(0, partialRefundSum)
      );

  return {
    reason:
      reason.trim() ||
      'Khách hàng yêu cầu trả hàng qua GHN.',

    isFullReturn,
    expectedRefundAmount,
    selectedLines,
    ghnItems: selectedLines.map(line => line.ghnItem),
  };
}

/**
 * Tải bản ghi đơn mua kèm các trường video bằng chứng và xác thực quyền truy cập của người dùng
 */
export async function accessSalesReturnOrder(
  user,
  id,
  staffOnly = false,
  session = null
) {
  if (!mongoose.isValidObjectId(id)) {
    throw new ServiceError(
      400,
      'Mã đơn mua không hợp lệ.'
    );
  }

  const order = await SalesOrder.findById(id)
    .select(
      '+packingVideo +receivingVideo +returnVideo +returnReceivedVideo'
    )
    .session(session);

  if (!order) {
    throw new ServiceError(
      404,
      'Không tìm thấy đơn mua.'
    );
  }

  const manager = salesManager(user);

  if (manager) {
    try {
      await fetchOrderAndValidateScope(
        user,
        'sale',
        id
      );
    } catch (error) {
      throw withStatus(error);
    }
  } else if (
    staffOnly ||
    String(order.customerId) !== String(user?._id)
  ) {
    throw new ServiceError(
      403,
      'Bạn không có quyền thao tác đơn mua này.'
    );
  }

  return {
    order,
    manager,
  };
}

/**
 * Xác định quyền tải lên từng loại video bằng chứng đóng gói, nhận hàng và trả hàng cho đơn mua
 */
async function salesEvidencePermissions(
  order,
  user,
  manager,
  shipment
) {
  const owner =
    String(order.customerId?._id || order.customerId) ===
    String(user._id);

  const outboundStarted = await OrderShipment.exists({
    orderType: 'sale',
    orderId: order._id,
    shipmentType: 'outbound',
    shipmentStatus: {
      $in: ['shipped', 'delivered'],
    },
  });

  return {
    packing:
      manager && order.approvalDecision === 'accepted' && order.fulfillmentPhase === readyPhase &&
      ['draft', 'confirmed', 'processing'].includes(
        order.orderStatus
      ) &&
      !outboundStarted && (await readCoverage(order)).ready,

    receiving:
      owner &&
      order.orderStatus === 'completed' &&
      order.returnStatus !== 'completed',

    return:
      owner &&
      saleReturnable(order) &&
      (
        !shipment ||
        ['preparing', 'cancelled', 'failed'].includes(
          shipment.shipmentStatus
        )
      ),

    'return-received':
      manager &&
      saleReturnable(order) &&
      shipment?.shipmentStatus === 'delivered',
  };
}

/**
 * Tạo URL tải xuống có chữ ký thời hạn 15 phút từ Cloudinary cho video bằng chứng đơn mua
 */
function signedSalesEvidence(video) {
  if (!video) return null;

  const expiresAt =
    Math.floor(Date.now() / 1000) + 900;

  return {
    uploadedAt: video.uploadedAt,
    expiresAt: expiresAt * 1000,

    url: cloudinary.utils.private_download_url(
      video.publicId,
      video.format,
      {
        resource_type: 'video',
        type: 'authenticated',
        attachment: false,
        expires_at: expiresAt,
      }
    ),
  };
}

/**
 * Trích xuất chuỗi định danh từ giá trị ObjectId hoặc đối tượng đã populate
 */
const saleId = value =>
  String(value?._id || value || '');

/**
 * Kiểm tra giá trị tiền tệ phải là số nguyên an toàn không âm
 */
const saleMoney = value =>
  Number.isSafeInteger(value) && value >= 0;

/**
 * Phân bổ tiền nguyên VND, bảo đảm tổng bằng total.
 */
function allocateSaleMoney(total, weights) {
  if (
    !saleMoney(total) ||
    !weights.length ||
    weights.some(value => !saleMoney(value))
  ) {
    throw new ServiceError(
      409,
      'Dữ liệu phân bổ tiền hàng không hợp lệ.'
    );
  }

  const sum = weights.reduce(
    (result, value) => result + BigInt(value),
    0n
  );

  if (!sum) {
    if (total) {
      throw new ServiceError(
        409,
        'Không xác định được giá trị tiền hàng.'
      );
    }

    return weights.map(() => 0);
  }

  const rows = weights.map((weight, index) => {
    const value = BigInt(total) * BigInt(weight);

    return {
      index,
      amount: Number(value / sum),
      remainder: value % sum,
    };
  });

  const remaining =
    total -
    rows.reduce((result, row) => result + row.amount, 0);

  const ranked = [...rows].sort((a, b) =>
    a.remainder === b.remainder
      ? a.index - b.index
      : a.remainder > b.remainder
        ? -1
        : 1
  );

  for (let index = 0; index < remaining; index++) {
    ranked[index].amount++;
  }

  return rows.map(row => row.amount);
}

/**
 * Tạo các dòng nghiệm thu theo phiếu trả.
 */
function salesInspectionPlan(
  order,
  details,
  returnDetails
) {
  const total = order.totalAmount;
  const shipping = order.shippingFee || 0;

  if (
    !saleMoney(total) ||
    !saleMoney(shipping) ||
    shipping > total ||
    !details.length
  ) {
    throw new ServiceError(
      409,
      'Tiền hàng/phí giao hàng của đơn không hợp lệ.'
    );
  }

  const ordered = [...details].sort((a, b) =>
    saleId(a).localeCompare(saleId(b))
  );

  const lineMoney = allocateSaleMoney(
    total - shipping,
    ordered.map(detail => detail.lineTotal)
  );

  const byDetail = new Map();
  const allIds = new Set();

  ordered.forEach((detail, index) => {
    const ids = (detail.itemIds || [])
      .map(saleId)
      .sort();

    if (
      !Number.isSafeInteger(detail.quantity) ||
      detail.quantity < 1 ||
      ids.length !== detail.quantity ||
      ids.some(
        id =>
          !/^[a-f\d]{24}$/i.test(id) ||
          allIds.has(id)
      ) ||
      new Set(ids).size !== ids.length
    ) {
      throw new ServiceError(
        409,
        'Đơn chưa có đủ mã hiện vật đã bán hoặc mã bị trùng; cần đối soát xuất kho.'
      );
    }

    ids.forEach(id => allIds.add(id));

    const amounts = allocateSaleMoney(
      lineMoney[index],
      ids.map(() => 1)
    );

    byDetail.set(saleId(detail), {
      detail,

      candidates: ids.map((itemId, itemIndex) => ({
        itemId,
        baseAmount: amounts[itemIndex],
      })),
    });
  });

  if (!returnDetails.length) {
    throw new ServiceError(
      409,
      'Phiếu trả chưa có danh sách món cần nghiệm thu.'
    );
  }

  const seen = new Set();

  const lines = returnDetails.map(returnDetail => {
    const detailId = saleId(
      returnDetail.salesOrderDetailId
    );

    const source = byDetail.get(detailId);
    const quantity = returnDetail.quantityReturned;

    if (
      !source ||
      seen.has(detailId) ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > source.detail.quantity
    ) {
      throw new ServiceError(
        409,
        'Số lượng/dòng trả hàng không khớp đơn mua.'
      );
    }

    seen.add(detailId);

    return {
      detailId,
      quantity,
      candidates: source.candidates,
    };
  });

  const fullReturn = ordered.every(detail =>
    lines.some(
      line =>
        line.detailId === saleId(detail) &&
        line.quantity === detail.quantity
    )
  );

  return {
    lines,
    shippingRefundAmount:
      fullReturn ? shipping : 0,
  };
}

/**
 * Tính khấu trừ theo từng hiện vật.
 */
function saleDamageFee(row, baseAmount) {
  if (
    !['ok', 'needs_service'].includes(
      row.inspectionResult
    )
  ) {
    throw new ServiceError(
      400,
      'Chọn tình trạng cho từng hiện vật.'
    );
  }

  if (row.inspectionResult === 'ok') {
    return 0;
  }

  const raw = String(row.damageValue ?? '').trim();
  const value = Number(raw);

  if (
    !['string', 'number'].includes(
      typeof row.damageValue
    ) ||
    !/^\d+(\.\d{1,2})?$/.test(raw) ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new ServiceError(
      400,
      'Mức bồi thường không hợp lệ.'
    );
  }

  if (row.damageMode === 'percentage') {
    if (value > 100) {
      throw new ServiceError(
        400,
        'Phần trăm phải từ 0 đến 100.'
      );
    }

    return Number(
      (
        BigInt(baseAmount) *
        BigInt(Math.round(value * 100)) +
        5000n
      ) / 10000n
    );
  }

  if (
    row.damageMode !== 'fixed' ||
    !Number.isSafeInteger(value) ||
    value > baseAmount
  ) {
    throw new ServiceError(
      400,
      `Bồi thường bằng tiền phải từ 0 đến ${baseAmount}đ.`
    );
  }

  return value;
}

/**
 * Đối chiếu từng hiện vật trả hàng mua khi nghiệm thu, kiểm tra giá gốc và tính phí hư hỏng
 */
function assessSalesInspection(plan, input) {
  const count = plan.lines.reduce(
    (sum, line) => sum + line.quantity,
    0
  );

  if (
    !Array.isArray(input) ||
    input.length !== count
  ) {
    throw new ServiceError(
      400,
      'Cần nghiệm thu đúng và đủ số món trong phiếu trả.'
    );
  }

  const seen = new Set();

  const entries = input.map(row => {
    const line = plan.lines.find(
      entry => entry.detailId === row?.detailId
    );

    const item = line?.candidates.find(
      entry => entry.itemId === row?.itemId
    );

    if (!item || seen.has(item.itemId)) {
      throw new ServiceError(
        400,
        'Mã hiện vật sai dòng đơn hoặc bị chọn trùng.'
      );
    }

    seen.add(item.itemId);

    if (row.expectedBaseValue !== item.baseAmount) {
      throw new ServiceError(
        409,
        'Tiền hàng đã thay đổi; tải lại trước khi xác nhận.'
      );
    }

    if (
      row.note != null &&
      (
        typeof row.note !== 'string' ||
        row.note.length > 500
      )
    ) {
      throw new ServiceError(
        400,
        'Ghi chú mỗi món tối đa 500 ký tự.'
      );
    }

    const damageFee = saleDamageFee(
      row,
      item.baseAmount
    );

    return {
      detailId: line.detailId,
      itemId: item.itemId,
      result: row.inspectionResult,
      baseAmount: item.baseAmount,

      damageMode:
        row.inspectionResult === 'ok'
          ? 'fixed'
          : row.damageMode,

      damageValue:
        row.inspectionResult === 'ok'
          ? 0
          : Number(row.damageValue),

      damageFee,
      refundAmount: item.baseAmount - damageFee,
      note: row.note?.trim() || '',
    };
  });

  for (const line of plan.lines) {
    const actualCount = entries.filter(
      entry => entry.detailId === line.detailId
    ).length;

    if (actualCount !== line.quantity) {
      throw new ServiceError(
        400,
        'Số món nghiệm thu không đúng từng dòng trả.'
      );
    }
  }

  const damageFee = entries.reduce(
    (sum, entry) => sum + entry.damageFee,
    0
  );

  const grossRefundAmount = entries.reduce(
    (sum, entry) => sum + entry.baseAmount,
    plan.shippingRefundAmount
  );

  return {
    entries,
    damageFee,
    grossRefundAmount,
    refundAmount: grossRefundAmount - damageFee,
  };
}

/**
 * Dữ liệu màn hình trả hàng mua.
 */
export async function getSalesReturnFlow(user, id) {
  const {
    order,
    manager,
  } = await accessSalesReturnOrder(user, id);

  await order.populate([
    {
      path: 'customerId',
      select: 'FullName Information',
    },
    {
      path: 'locationId',
      populate: {
        path: 'shopId',
      },
    },
  ]);

  const details = await SalesOrderDetail.find({
    salesOrderId: id,
  })
    .populate({
      path: 'variantId',
      select: 'sku size color productId',
      populate: {
        path: 'productId',
        select: 'name images image',
      },
    })
    .lean();

  const [
    shipment,
    outboundShipment,
    returnDetails,
  ] = await Promise.all([
    OrderShipment.findOne({
      orderId: id,
      orderType: 'sale',
      shipmentType: 'return',
    })
      .sort({ createdAt: -1 })
      .lean(),

    OrderShipment.findOne({
      orderId: id,
      orderType: 'sale',
      shipmentType: 'outbound',
    })
      .sort({ createdAt: -1 })
      .lean(),

    order.returnId
      ? SalesReturnDetail.find({
          salesReturnId: order.returnId,
        }).lean()
      : Promise.resolve([]),
  ]);

  const detailById = new Map(
    details.map(detail => [
      String(detail._id),
      detail,
    ])
  );

  const flowItems = returnDetails.length
    ? returnDetails
        .map(returnDetail => {
          const detail = detailById.get(
            String(returnDetail.salesOrderDetailId)
          );

          return detail
            ? {
                ...detail,
                quantity:
                  returnDetail.quantityReturned || 1,
              }
            : null;
        })
        .filter(Boolean)
    : details;

  const inventory = await InventoryItem.find({
    _id: {
      $in: details.flatMap(
        detail => [...(detail.itemIds || []), ...(detail.reservedItemIds || [])]
      ),
    },
  })
    .select('_id itemCode status variantId locationId')
    .lean();

  const inventoryById = new Map(
    inventory.map(item => [saleId(item), item])
  );

  let salesInspection = null;
  let inspectionError = '';

  if (
    order.returnId &&
    order.returnStatus !== 'completed'
  ) {
    try {
      const plan = salesInspectionPlan(
        order,
        details,
        returnDetails
      );

      salesInspection = {
        ...plan,

        lines: plan.lines.map(line => {
          const detail = detailById.get(
            line.detailId
          );

          return {
            ...line,

            name:
              detail.variantId?.productId?.name ||
              'Trang phục',

            candidates: line.candidates.flatMap(
              candidate => {
                const item = inventoryById.get(
                  candidate.itemId
                );

                if (
                  !item ||
                  item.status !== 'sold' ||
                  saleId(item.locationId) !==
                    saleId(order.locationId) ||
                  saleId(item.variantId) !==
                    saleId(detail.variantId)
                ) {
                  return [];
                }

                return [
                  {
                    ...candidate,
                    itemCode:
                      item.itemCode ||
                      candidate.itemId,
                  },
                ];
              }
            ),
          };
        }),
      };
    } catch (error) {
      if (error.status !== 409) {
        throw error;
      }

      inspectionError = error.message;
    }
  }

  const settlementReceipt = order.returnId
    ? await SalesReturn.findById(order.returnId)
        .select(
          'returnStatus grossRefundAmount damageFee refundAmount shippingRefundAmount'
        )
        .lean()
    : null;

  const salesSettlement =
    settlementReceipt?.returnStatus === 'completed'
      ? {
          ...settlementReceipt,

          items: returnDetails.flatMap(detail =>
            (detail.inspectionResults || []).map(
              row => ({
                ...row,

                itemCode:
                  inventoryById.get(
                    saleId(row.itemId)
                  )?.itemCode ||
                  saleId(row.itemId),
              })
            )
          ),
        }
      : null;

  const {
    deadlineAt,
    within24h,
  } = getSalesReturnWindow(
    order,
    outboundShipment
  );

  const isBM = isSalesBranchManager(user);
  const canSelectInventory = isBM && order.approvalDecision === 'accepted' && order.fulfillmentPhase === readyPhase &&
    ['draft', 'confirmed', 'processing'].includes(order.orderStatus) &&
    !order.outboundCreationPending &&
    !['preparing', 'shipped', 'delivered'].includes(outboundShipment?.shipmentStatus) && (await readCoverage(order)).ready;

  const availableByVariant = new Map();
  if (canSelectInventory && order.locationId) {
    const variantIds = [
      ...new Set(details.map(detail => saleId(detail.variantId)).filter(Boolean)),
    ];
    if (variantIds.length) {
      const availableItems = await InventoryItem.find({
        locationId: saleId(order.locationId),
        variantId: { $in: variantIds },
        storageId: null,
        status: 'available',
      })
        .sort({ createdAt: 1 })
        .select('_id itemCode variantId')
        .lean();

      for (const item of availableItems) {
        const key = saleId(item.variantId);
        if (!availableByVariant.has(key)) availableByVariant.set(key, []);
        availableByVariant.get(key).push({
          itemId: item._id,
          itemCode: item.itemCode,
        });
      }
    }
  }

  let inventoryReady = false;
  let inventoryError = '';
  if (['draft', 'confirmed', 'processing', 'shipped'].includes(order.orderStatus)) {
    try {
      await assertSalesInventoryReady(order);
      inventoryReady = true;
    } catch (error) {
      if (error.status !== 409) throw error;
      inventoryError = error.message;
    }
  }

  const shop =
    order.locationId?.shopId ||
    order.locationId ||
    {};

  return {
    orderCode: order.orderCode,
    orderStatus: order.orderStatus,
    inventoryReady,
    inventoryError,
    canSelectInventory,
    physicalDetails: details.map(detail => ({
      detailId: detail._id,
      sku: detail.variantId?.sku || '',
      name: detail.variantId?.productId?.name || 'Trang phục',
      quantity: detail.quantity,
      availableItems: availableByVariant.get(saleId(detail.variantId)) || [],
    })),
    physicalItems: details.flatMap(detail =>
      (detail.itemIds?.length ? detail.itemIds : detail.reservedItemIds || []).map(id => ({
        detailId: detail._id,
        itemId: id,
        itemCode: inventoryById.get(saleId(id))?.itemCode || saleId(id),
        status: detail.itemIds?.length ? 'sold' : 'reserved',
      }))
    ),
    returnStatus: order.returnStatus,
    createdAt: order.createdAt,

    completedAt:
      order.completedAt ||
      outboundShipment?.deliveredAt ||
      null,

    withinReturnWindow: within24h,
    returnDeadlineAt: deadlineAt,

    subtotal: order.subtotal,
    discountAmount: order.discountAmount || 0,
    shippingFee: order.shippingFee || 0,
    totalAmount: order.totalAmount,

    customer: {
      name:
        order.shippingAddress?.receiverName ||
        order.customerId?.FullName ||
        '',

      phone:
        order.shippingAddress?.phone || '',

      address: [
        order.shippingAddress?.street,
        order.shippingAddress?.ward,
        order.shippingAddress?.city,
      ]
        .filter(Boolean)
        .join(', '),
    },

    shop: {
      name: shop.name || '',
      phone: shop.phone || '',
      address: shop.address || '',
    },

    items: flowItems.map(detail => ({
      id: detail._id,
      detailId: detail._id,

      name:
        detail.variantId?.productId?.name ||
        'Trang phục',

      sku: detail.variantId?.sku || '',
      size: detail.variantId?.size || '',
      color: detail.variantId?.color || '',

      quantity: detail.quantity,
      lineTotal: detail.lineTotal,

      image:
        detail.variantId?.productId?.images?.[0] ||
        detail.variantId?.productId?.image ||
        '',
    })),

    ...Object.fromEntries(
      Object.values(SALES_EVIDENCE_FIELDS).map(
        field => [
          field,
          signedSalesEvidence(order[field]),
        ]
      )
    ),

    videoPermissions: await salesEvidencePermissions(
      order,
      user,
      manager,
      shipment
    ),

    shipment,
    salesInspection,
    inspectionError,
    salesSettlement,

    canManage: isBM,
    simulatorEnabled: false,
    // [Đồng phụ trách - Trả hàng GHN] Chỉ cho phép tạo vận đơn trả hàng GHN khi đủ điều kiện, trong hạn 24h sau giao và chưa có vận đơn trả đang chạy
    canRequest:
      saleReturnable(order) &&
      within24h &&
      (
        !shipment ||
        ['cancelled', 'failed'].includes(
          shipment.shipmentStatus
        )
      ),

    requestBlockedReason:
      order.orderStatus !== 'completed'
        ? 'Chỉ tạo yêu cầu trả hàng sau khi khách đã nhận hàng.'
        : order.paymentStatus !== 'paid' &&
            order.returnStatus !== 'completed'
          ? 'Đơn chưa được xác nhận thanh toán đủ; cần đối soát trước khi trả và hoàn tiền.'
          : !within24h && order.returnStatus === 'none'
            ? 'Đã quá thời hạn 24 giờ kể từ lúc nhận hàng thành công.'
            : '',

    completed:
      order.returnStatus === 'completed',

    refundedAmount:
      order.returnStatus === 'completed'
        ? order.refundedAmount
        : null,
  };
}

/**
 * Kiểm tra quyền tải video bằng chứng theo loại video và bảo đảm chưa ghi đè video đã lưu
 */
export async function checkSalesEvidenceAccess(
  user,
  id,
  kind
) {
  if (!Object.hasOwn(SALES_EVIDENCE_FIELDS, kind)) {
    throw new ServiceError(
      400,
      'Loại video không hợp lệ.'
    );
  }

  const {
    order,
    manager,
  } = await accessSalesReturnOrder(user, id);

  const shipment = await OrderShipment.findOne({
    orderId: id,
    orderType: 'sale',
    shipmentType: 'return',
  })
    .sort({ createdAt: -1 })
    .lean();

  const permissions = await salesEvidencePermissions(
    order,
    user,
    manager,
    shipment
  );

  if (!permissions[kind]) {
    throw new ServiceError(
      403,
      'Bạn không thể tải loại video này ở trạng thái hiện tại của đơn.'
    );
  }

  const field = SALES_EVIDENCE_FIELDS[kind];

  if (order[field]) {
    throw new ServiceError(
      409,
      'Video đã được lưu, không ghi đè bằng chứng.'
    );
  }

  return field;
}

/**
 * Tạo yêu cầu trả hàng mô phỏng.
 * Áp dụng thời hạn 24 giờ và tạo chi tiết phiếu trả.
 */
export async function requestSalesReturn(
  user,
  id,
  reason = ''
) {
  if (!salesReturnSimulatorEnabled()) {
    throw new ServiceError(
      403,
      'Luồng trả hàng mô phỏng chưa được bật.'
    );
  }

  if (typeof reason !== 'string' || reason.length > 1000) {
    throw new ServiceError(400, 'Lý do trả hàng tối đa 1.000 ký tự.');
  }

  const { order: initialOrder } = await accessSalesReturnOrder(user, id);

  if (!saleReturnable(initialOrder)) {
    throw new ServiceError(409, 'Chỉ trả đơn đã giao và đã thanh toán đủ.');
  }

  // Dùng cùng hạn 24 giờ như getSalesReturnWindow / prepareSalesReturnRequest để tránh lệch chính sách.
  const outboundShipment = await OrderShipment.findOne({
    orderId: id,
    orderType: 'sale',
    shipmentType: 'outbound',
  })
    .sort({ createdAt: -1 })
    .lean();
  const { within24h, deadlineAt } = getSalesReturnWindow(initialOrder, outboundShipment);

  if (!within24h) {
    throw new ServiceError(
      400,
      deadlineAt
        ? `Yêu cầu bị từ chối: Đơn hàng đã quá thời hạn đổi/trả 24 giờ (hạn chót: ${deadlineAt.toLocaleString('vi-VN')}).`
        : 'Không xác định được thời gian nhận hàng để đối chiếu thời hạn đổi/trả 24 giờ.'
    );
  }

  return inTransaction(async session => {
    const { order } = await accessSalesReturnOrder(
      user,
      id,
      false,
      session
    );

    if (!saleReturnable(order)) {
      throw new ServiceError(
        409,
        'Chỉ trả đơn đã giao và đã thanh toán đủ.'
      );
    }

    await SalesOrder.updateOne(
      { _id: id },
      {
        $inc: {
          returnFlowVersion: 1,
        },
      },
      { session }
    );

    const existing = await OrderShipment.findOne({
      orderId: id,
      orderType: 'sale',
      shipmentType: 'return',
      shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
    }).session(session);

    if (existing && order.returnId) {
      return existing;
    }

    const failedReturnShipment = await OrderShipment.exists({
      orderId: id,
      orderType: 'sale',
      shipmentType: 'return',
      shipmentStatus: 'failed',
    }).session(session);

    const anotherReturn = await SalesReturn.exists({
      salesOrderId: id,
      returnStatus: {
        $nin: ['rejected', 'cancelled'],
      },
    }).session(session);

    if (existing || (anotherReturn && !failedReturnShipment)) {
      throw new ServiceError(
        409,
        'Đơn đã có yêu cầu trả hàng khác; cần đối soát trước.'
      );
    }

    if (failedReturnShipment) {
      await SalesReturn.updateMany(
        { salesOrderId: id, returnStatus: 'requested' },
        { $set: { returnStatus: 'cancelled' } },
        { session }
      );
      await OrderShipment.updateMany(
        { orderId: id, orderType: 'sale', shipmentType: 'return', shipmentStatus: 'failed' },
        {
          $set: {
            shipmentStatus: 'cancelled',
            cancellationReason: 'Đã hủy để tạo yêu cầu trả hàng mới',
          },
          $push: {
            statusHistory: {
              status: 'cancelled',
              description: 'Đã đóng vận đơn thất bại cũ để tạo yêu cầu mới',
              timestamp: new Date(),
            },
          },
        },
        { session }
      );
    }

    const details = await SalesOrderDetail.find({
      salesOrderId: id,
    }).session(session);

    if (!details.length) {
      throw new ServiceError(
        409,
        'Đơn chưa có chi tiết sản phẩm.'
      );
    }

    const plan = salesInspectionPlan(
      order,
      details,
      details.map(detail => ({
        salesOrderDetailId: detail._id,
        quantityReturned: detail.quantity,
      }))
    );

    await order.populate({
      path: 'locationId',
      populate: {
        path: 'shopId',
      },
    });

    const shop =
      order.locationId?.shopId ||
      order.locationId ||
      {};

    const address = order.shippingAddress || {};

    if (
      !address.phone ||
      !address.street ||
      !shop.phone ||
      !shop.address
    ) {
      throw new ServiceError(
        422,
        'Thiếu địa chỉ hoặc số điện thoại người trả/chi nhánh.'
      );
    }

    const [receipt] = await SalesReturn.create(
      [
        {
          returnCode:
            'RET-SO-' + crypto.randomUUID(),
          salesOrderId: id,
          locationId: order.locationId._id,
          createdBy: user._id,
          returnReason:
            reason.trim() ||
            'Khách hàng yêu cầu trả toàn bộ đơn mua.',
          returnStatus: 'requested',
        },
      ],
      { session }
    );

    await SalesReturnDetail.insertMany(
      plan.lines.map(line => ({
        salesReturnId: receipt._id,
        salesOrderDetailId: line.detailId,
        quantityReturned: line.quantity,
        itemIds: line.candidates.map(
          item => item.itemId
        ),
        unitRefundAmount:
          line.candidates.reduce(
            (sum, item) => sum + item.baseAmount,
            0
          ) / line.quantity,
        note: 'Chờ nghiệm thu từng hiện vật.',
      })),
      { session }
    );

    const [shipment] = await OrderShipment.create(
      [
        {
          orderId: id,
          orderCode: order.orderCode,
          orderType: 'sale',
          shipmentType: 'return',
          isSimulated: true,
          trackingCode:
            'SIM-SRET-' + crypto.randomUUID(),
          carrierName: 'Vận chuyển nội bộ',
          shipmentStatus: 'preparing',
          codAmount: 0,
          fromLocationId: order.locationId._id,
          createdBy: user._id,
          senderInfo: {
            name: address.receiverName,
            phone: address.phone,
            address: [
              address.street,
              address.ward,
              address.city,
            ]
              .filter(Boolean)
              .join(', '),
          },
          receiverInfo: {
            name: shop.name,
            phone: shop.phone,
            address: shop.address,
          },
          statusHistory: [
            {
              status: 'preparing',
              description: 'Đã tạo đơn trả hàng mua, chờ bưu tá lấy hàng',
            },
          ],
        },
      ],
      { session }
    );

    await SalesOrder.updateOne(
      { _id: id },
      {
        $set: {
          returnId: receipt._id,
          returnStatus: 'requested',
        },
      },
      { session }
    );

    return shipment;
  });
}

// `advanceSalesReturn` dành riêng cho role `shipper` đã tách sang `services/shipper/shipperService.js`.
export async function validateSalesRefundPayment(
  order,
  wallet,
  session,
  refundAmount = null
) {
  const paidTotal = order.totalAmount;

  const amount = refundAmount != null
    ? Number(refundAmount)
    : paidTotal;

  if (
    !order.customerId ||
    !Number.isSafeInteger(paidTotal) ||
    paidTotal <= 0 ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    amount > paidTotal ||
    order.paymentStatus !== 'paid' ||
    (
      order.paidAmount != null &&
      order.paidAmount !== 0 &&
      order.paidAmount !== paidTotal
    )
  ) {
    throw new ServiceError(
      409,
      'Số tiền hoàn hoặc trạng thái thanh toán không khớp đơn mua.'
    );
  }

  if (order.paymentMethod === 'wallet') {
    const query = order.paymentRefId
      ? {
          _id: order.paymentRefId,
        }
      : {
          referenceType: 'SalesOrder',
          referenceId: order._id,
          transactionType: 'payment',
          status: 'success',
        };

    const tx = await WalletTransaction.findOne(
      query
    ).session(session);

    if (
      !wallet ||
      !tx ||
      String(tx.userId) !== String(order.customerId) ||
      String(tx.walletId) !== String(wallet._id) ||
      tx.amount !== paidTotal ||
      tx.referenceType !== 'SalesOrder' ||
      (
        tx.referenceId &&
        String(tx.referenceId) !== String(order._id)
      ) ||
      tx.status !== 'success' ||
      tx.direction !== 'debit' ||
      tx.transactionType !== 'payment'
    ) {
      throw new ServiceError(
        409,
        'Không đối soát được giao dịch thanh toán gốc của đơn mua.'
      );
    }
  } else if (order.paymentMethod !== 'cod') {
    throw new ServiceError(
      409,
      'Phương thức thanh toán cần được đối soát trước khi hoàn.'
    );
  }

  const previousRefund = await WalletTransaction.exists({
    referenceType: 'SalesOrder',
    referenceId: order._id,
    transactionType: 'refund',
    status: 'success',
  }).session(session);

  if (previousRefund) {
    throw new ServiceError(
      409,
      'Đơn đã có giao dịch hoàn tiền; cần đối soát trước.'
    );
  }

  return amount;
}

/**
 * Nhập lại đúng các hiện vật đã được nghiệm thu.
 */
export async function restoreSalesReturnStock(
  order,
  details,
  receiptId,
  user,
  session,
  returnLines = null
) {
  const hasPartialLines =
    Array.isArray(returnLines) &&
    returnLines.length > 0;

  if (
    !hasPartialLines ||
    returnLines.some(
      line =>
        !Array.isArray(line.itemIds) ||
        line.itemIds.length !== line.quantityReturned ||
        !Array.isArray(line.inspectionResults) ||
        line.inspectionResults.length !==
          line.quantityReturned
    )
  ) {
    throw new ServiceError(
      409,
      'Thiếu mã hiện vật hoặc kết quả nghiệm thu từng món.'
    );
  }

  const detailById = new Map(
    details.map(detail => [
      String(detail._id),
      detail,
    ])
  );

  const targetLines = hasPartialLines
    ? returnLines.map(returnLine => {
        const detail = detailById.get(
          String(returnLine.salesOrderDetailId)
        );

        return {
          variantId: detail?.variantId,
          quantity: returnLine.quantityReturned,
          itemIds: returnLine.itemIds || [],
        };
      })
    : details.map(detail => ({
        variantId: detail.variantId,
        quantity: detail.quantity,
        itemIds: detail.itemIds || [],
      }));

  const lines = aggregateLines(targetLines);

  if (
    !lines.length ||
    targetLines.some(
      detail =>
        !detail.variantId ||
        !Number.isSafeInteger(detail.quantity) ||
        detail.quantity <= 0
    )
  ) {
    throw new ServiceError(
      409,
      'Chi tiết sản phẩm trả không hợp lệ.'
    );
  }

  const reservations = await InventoryReservation.find({
    orderId: order._id,
    orderType: 'sale',
  }).session(session);

  const movements = await StockMovement.find({
    referenceType: 'sales_order',
    referenceId: order._id,
    movementType: 'sale',
  }).session(session);

  const expected = new Map(
    lines.map(line => [
      String(line.variantId),
      line.quantity,
    ])
  );

  /**
   * So sánh số lượng tổng hợp theo từng biến thể của danh sách bản ghi với kỳ vọng đơn trả
   */
  const matches = records => {
    const actual = new Map(
      aggregateLines(records).map(line => [
        String(line.variantId),
        line.quantity,
      ])
    );

    return (
      actual.size === expected.size &&
      [...expected].every(
        ([variantId, quantity]) =>
          actual.get(variantId) === quantity
      )
    );
  };

  if (!movements.length) {
    throw new ServiceError(
      409,
      'Đơn chưa có lịch sử xuất kho bán hàng; cần đối soát trước khi hoàn tiền.'
    );
  }

  if (
    reservations.some(
      reservation => reservation.status === 'active'
    ) ||
    movements.some(
      movement =>
        String(movement.locationId) !==
          String(order.locationId) ||
        !Number.isSafeInteger(movement.quantityChange) ||
        movement.quantityChange >= 0
    )
  ) {
    throw new ServiceError(
      409,
      'Xuất kho của đơn không khớp chi nhánh hoặc số lượng.'
    );
  }

  let targetMovements = [];

  if (hasPartialLines) {
    const usedMovementIds = new Set();

    for (const target of targetLines) {
      const lineItemIds = (target.itemIds || []).map(
        String
      );

      if (lineItemIds.length > 0) {
        const matchedById = movements.filter(
          movement =>
            movement.itemId &&
            lineItemIds.includes(
              String(movement.itemId)
            ) &&
            String(movement.variantId) ===
              String(target.variantId) &&
            !usedMovementIds.has(
              String(movement._id)
            )
        );

        if (matchedById.length !== target.quantity) {
          throw new ServiceError(
            409,
            'Hiện vật trả không khớp dữ liệu xuất kho của đơn mua.'
          );
        }

        matchedById.forEach(movement => {
          usedMovementIds.add(
            String(movement._id)
          );

          targetMovements.push(movement);
        });
      } else {
        let remaining = target.quantity;

        for (const movement of movements) {
          if (
            usedMovementIds.has(
              String(movement._id)
            )
          ) {
            continue;
          }

          if (
            String(movement.variantId) ===
              String(target.variantId) &&
            -movement.quantityChange === 1 &&
            remaining > 0
          ) {
            usedMovementIds.add(
              String(movement._id)
            );

            targetMovements.push(movement);
            remaining -= 1;
          }
        }

        if (remaining > 0) {
          throw new ServiceError(
            409,
            'Xuất kho của đơn không khớp số lượng trả.'
          );
        }
      }
    }
  } else {
    if (
      !matches(
        movements.map(movement => ({
          variantId: movement.variantId,
          quantity: -movement.quantityChange,
        }))
      )
    ) {
      throw new ServiceError(
        409,
        'Xuất kho của đơn không khớp số lượng trả.'
      );
    }

    targetMovements = movements;
  }

  const itemMovements = targetMovements.filter(
    movement => movement.itemId
  );

  if (
    itemMovements.length !== targetMovements.length ||
    itemMovements.some(
      movement => movement.quantityChange !== -1
    ) ||
    new Set(
      itemMovements.map(movement =>
        String(movement.itemId)
      )
    ).size !== itemMovements.length
  ) {
    throw new ServiceError(
      409,
      'Dữ liệu hiện vật xuất kho cần được đối soát.'
    );
  }

  if (itemMovements.length) {
    const items = await InventoryItem.find({
      _id: {
        $in: itemMovements.map(
          movement => movement.itemId
        ),
      },
    }).session(session);

    const invalidItems = items.some(item => {
      const movement = itemMovements.find(
        row =>
          String(row.itemId) === String(item._id)
      );

      return (
        item.status !== 'sold' ||
        String(item.variantId) !==
          String(movement.variantId) ||
        String(item.locationId) !==
          String(order.locationId)
      );
    });

    if (
      items.length !== itemMovements.length ||
      invalidItems
    ) {
      throw new ServiceError(
        409,
        'Hiện vật đã thay đổi hoặc không thuộc đơn mua này.'
      );
    }

    const inspectionById = new Map(
      returnLines.flatMap(line =>
        line.inspectionResults.map(row => [
          String(row.itemId),
          row.result,
        ])
      )
    );

    await moveItems(
      items,
      item => {
        const result = inspectionById.get(
          String(item._id)
        );

        if (
          !['ok', 'needs_service'].includes(result)
        ) {
          throw new ServiceError(
            409,
            'Thiếu kết quả kiểm định của hiện vật trả.'
          );
        }

        return {
          status:
            result === 'ok'
              ? 'available'
              : 'unavailable',

          locationId: order.locationId,
          storageId: null,
        };
      },
      session
    );
  }

  await StockMovement.insertMany(
    targetMovements.map(movement => ({
      variantId: movement.variantId,
      itemId: movement.itemId || null,
      locationId: order.locationId,
      storageId: null,

      movementType: 'sales_return',
      quantityChange: -movement.quantityChange,

      referenceType: 'sales_return',
      referenceId: receiptId,
      createdBy: user._id,
    })),
    { session }
  );
}

/**
 * Nghiệm thu và hoàn tiền đơn mua.
 */
export async function completeSalesReturn(
  user,
  id,
  options = {}
) {
  if (!isSalesBranchManager(user)) {
    throw new ServiceError(
      403,
      'Chỉ quản lý chi nhánh được nghiệm thu.'
    );
  }

  if (options.confirmed !== true) {
    throw new ServiceError(
      400,
      'Cần xác nhận kết quả nghiệm thu.'
    );
  }

  const result = await inTransaction(
    async session => {
      const { order } = await accessSalesReturnOrder(
        user,
        id,
        true,
        session
      );

      const businessKey = 'sales-return:' + id;

      const receipt = await SalesReturn.findOne({
        _id: order.returnId,
        salesOrderId: order._id,
      }).session(session);

      if (order.returnStatus === 'completed') {
        const tx = await WalletTransaction.findOne({
          businessKey,
          status: 'success',
        }).session(session);

        const amount = order.refundedAmount;

        const expectedStatus =
          amount === order.totalAmount
            ? 'refunded'
            : amount > 0
              ? 'partially_refunded'
              : 'paid';

        if (
          !receipt ||
          receipt.returnStatus !== 'completed' ||
          receipt.refundAmount !== amount ||
          order.paymentStatus !== expectedStatus ||
          !saleMoney(amount) ||
          (
            amount > 0 &&
            (
              !tx ||
              tx.amount !== amount ||
              tx.direction !== 'credit' ||
              tx.transactionType !== 'refund' ||
              saleId(tx.userId) !==
                saleId(order.customerId)
            )
          ) ||
          (amount === 0 && tx)
        ) {
          throw new ServiceError(
            409,
            'Kết quả hoàn tiền cần được đối soát.'
          );
        }

        return {
          refundedAmount: amount,
          damageFee: receipt.damageFee || 0,
          alreadyCompleted: true,
        };
      }

      if (
        !saleReturnable(order) ||
        order.returnStatus !== 'received' ||
        receipt?.returnStatus !== 'requested'
      ) {
        throw new ServiceError(
          409,
          'Đơn chưa sẵn sàng nghiệm thu.'
        );
      }

      if (!order.returnReceivedVideo) {
        throw new ServiceError(
          422,
          'Cần video shop nhận hàng trả.'
        );
      }

      const shipment = await OrderShipment.findOne({
        orderId: id,
        orderType: 'sale',
        shipmentType: 'return',
      })
        .sort({ createdAt: -1 })
        .session(session);

      if (
        !shipment ||
        saleId(shipment) !== options.shipmentId ||
        shipment.shipmentStatus !== 'delivered'
      ) {
        throw new ServiceError(
          409,
          'Vận đơn trả không khớp hoặc hàng chưa về shop.'
        );
      }

      const another = await SalesReturn.exists({
        salesOrderId: id,
        _id: {
          $ne: receipt._id,
        },
        returnStatus: {
          $nin: ['rejected', 'cancelled'],
        },
      }).session(session);

      if (another) {
        throw new ServiceError(
          409,
          'Đơn có phiếu trả khác; cần đối soát trước.'
        );
      }

      const details = await SalesOrderDetail.find({
        salesOrderId: id,
      }).session(session);

      const returnDetails = await SalesReturnDetail.find({
        salesReturnId: receipt._id,
      }).session(session);

      const plan = salesInspectionPlan(
        order,
        details,
        returnDetails
      );

      const assessment = assessSalesInspection(
        plan,
        options.inspections
      );

      const {
        entries,
        damageFee,
        grossRefundAmount,
        refundAmount: amount,
      } = assessment;

      let wallet = await Wallet.findOne({
        userId: order.customerId,
      })
        .select(
          '+balanceEncrypted +lockedBalanceEncrypted'
        )
        .session(session);

      await validateSalesRefundPayment(
        order,
        wallet,
        session,
        amount
      );

      const now = new Date();

      const claimed = await SalesOrder.updateOne(
        {
          _id: id,
          returnId: receipt._id,
          orderStatus: 'completed',
          paymentStatus: 'paid',
          returnStatus: 'received',
        },
        {
          $set: {
            returnStatus: 'completed',
            refundedAmount: amount,
            returnCompletedAt: now,

            paymentStatus:
              amount === order.totalAmount
                ? 'refunded'
                : amount > 0
                  ? 'partially_refunded'
                  : 'paid',
          },

          $inc: {
            returnFlowVersion: 1,
          },
        },
        { session }
      );

      if (claimed.matchedCount !== 1) {
        throw new ServiceError(
          409,
          'Đơn vừa thay đổi; tải lại để kiểm tra.'
        );
      }

      const stockLines = returnDetails.map(
        returnDetail => {
          const rows = entries.filter(
            entry =>
              entry.detailId ===
              saleId(returnDetail.salesOrderDetailId)
          );

          return {
            salesOrderDetailId:
              returnDetail.salesOrderDetailId,

            quantityReturned: rows.length,

            itemIds: rows.map(
              entry => entry.itemId
            ),

            inspectionResults: rows.map(
              ({ detailId, ...row }) => row
            ),
          };
        }
      );

      await restoreSalesReturnStock(
        order,
        details,
        receipt._id,
        user,
        session,
        stockLines
      );

      for (
        let index = 0;
        index < returnDetails.length;
        index++
      ) {
        const line = stockLines[index];

        const lineRefund = line.inspectionResults.reduce(
          (sum, row) => sum + row.refundAmount,
          0
        );

        await SalesReturnDetail.updateOne(
          {
            _id: returnDetails[index]._id,
          },
          {
            $set: {
              itemIds: line.itemIds,
              inspectionResults: line.inspectionResults,

              unitRefundAmount:
                lineRefund / line.quantityReturned,
            },
          },
          {
            session,
            runValidators: true,
          }
        );
      }

      const receiptClaim = await SalesReturn.updateOne(
        {
          _id: receipt._id,
          returnStatus: 'requested',
        },
        {
          $set: {
            returnStatus: 'completed',
            approvedBy: user._id,
            approvedAt: now,

            grossRefundAmount,
            damageFee,
            refundAmount: amount,

            shippingRefundAmount:
              plan.shippingRefundAmount,
          },
        },
        {
          session,
          runValidators: true,
        }
      );

      if (receiptClaim.matchedCount !== 1) {
        throw new ServiceError(
          409,
          'Phiếu trả vừa thay đổi.'
        );
      }

      // Hoàn 0đ chỉ lưu biên bản, không tạo giao dịch ví 0đ.
      if (amount > 0) {
        if (!wallet) {
          const walletId =
            new mongoose.Types.ObjectId();

          [wallet] = await Wallet.create(
            [
              {
                _id: walletId,
                userId: order.customerId,

                balanceEncrypted: encryptValue(
                  0,
                  walletId + ':balance'
                ),

                lockedBalanceEncrypted: encryptValue(
                  0,
                  walletId + ':locked'
                ),
              },
            ],
            { session }
          );
        }

        const [tx] = await WalletTransaction.create(
          [
            {
              walletId: wallet._id,
              userId: order.customerId,
              businessKey,

              code:
                generateWalletTxCode('REF-SO'),

              transactionType: 'refund',
              direction: 'credit',
              amount,
              status: 'success',

              referenceType: 'SalesOrder',
              referenceId: order._id,
              completedAt: now,
            },
          ],
          { session }
        );

        await changeFunds(
          wallet,
          tx,
          amount,
          0,
          'sales_return_refund',
          session
        );

        await tx.save({ session });
      }

      return {
        refundedAmount: amount,
        damageFee,
        grossRefundAmount,
        alreadyCompleted: false,
      };
    }
  );

  await refreshSalesProductFlags(id);

  return result;
}

/**
 * Cập nhật cờ hết hàng sau khi transaction đã commit.
 */
async function refreshSalesProductFlags(orderId) {
  try {
    const rows = await SalesOrderDetail.find({
      salesOrderId: orderId,
    })
      .populate('variantId', 'productId')
      .lean();

    const productIds = [
      ...new Set(
        rows
          .map(detail =>
            saleId(detail.variantId?.productId)
          )
          .filter(Boolean)
      ),
    ];

    if (productIds.length) {
      await refreshOutOfStockStatus(productIds);
    }
  } catch (error) {
    console.error(
      'Không cập nhật được cờ tồn sản phẩm:',
      error.message
    );
  }
}

/**
 * GHN xác nhận giao đơn mua thành công.
 * Cập nhật trạng thái và xuất kho trong cùng transaction.
 */
export async function recordSalesDelivery(
  shipment,
  actionTime
) {
  if (
    shipment.orderType !== 'sale' ||
    shipment.shipmentType !== 'outbound'
  ) {
    return;
  }

  await inTransaction(async session => {
    const order = await SalesOrder.findById(
      shipment.orderId
    ).session(session);

    if (
      !order ||
      ['cancelled', 'completed'].includes(
        order.orderStatus
      ) ||
      order.returnStatus === 'completed'
    ) {
      return;
    }

    const updates = {
      orderStatus: 'completed',
      completedAt:
        order.completedAt || actionTime,
    };

    const cod = Number(shipment.codAmount);

    if (
      order.paymentMethod === 'cod' &&
      ['unpaid', 'partial'].includes(
        order.paymentStatus
      ) &&
      Number.isSafeInteger(cod) &&
      cod > 0 &&
      (order.paidAmount || 0) + cod ===
        order.totalAmount
    ) {
      updates.paymentStatus = 'paid';
      updates.paidAmount = order.totalAmount;
    }

    const claimed = await SalesOrder.updateOne(
      {
        _id: order._id,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
        returnStatus: {
          $ne: 'completed',
        },
      },
      {
        $set: updates,
      },
      { session }
    );

    if (claimed.matchedCount !== 1) {
      throw new ServiceError(
        409,
        'Đơn vừa thay đổi; thử đồng bộ lại.'
      );
    }

    await commitSalesStock(
      order,
      shipment.createdBy || order.createdBy,
      session
    );
  });

  await refreshSalesProductFlags(
    shipment.orderId
  );
}
