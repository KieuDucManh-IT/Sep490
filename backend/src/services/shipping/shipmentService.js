import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { RentalOrderDetail } from '../../models/sale&rental/RentalOrderDetail.js';
import { RentalOrderItem } from '../../models/sale&rental/RentalOrderItem.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { SalesReturn } from '../../models/sale&rental/SalesReturn.js';
import { SalesReturnDetail } from '../../models/sale&rental/SalesReturnDetail.js';
import { RentalReturn } from '../../models/sale&rental/RentalReturn.js';
import * as ghnService from './ghnService.js';
import { mapGhnStatus, assertValidSimulatedTransition } from './ghnStatusMapper.js';
import { resolveGpsToGhn } from './storeGpsResolver.js';
import { syncSingleShipmentFromGHN } from './shipmentSyncService.js';
import { getWebhookSecret, getApiUrl, getToken } from './ghnConfig.js';
import { inTransaction } from '../walletService.js';
import { recordSalesDelivery, prepareSalesReturnRequest } from '../sale&rental/salesOrderService.js';
import { prepareRentalReturnRequest } from '../sale&rental/rentalReturnService.js';
import { withSalesShipmentCreation } from '../sale&rental/salesCancellationService.js';
import { assertSalesInventoryReady } from '../sale&rental/salesInventoryService.js';
import {
  validateShippingInput,
  calculateFeeSchema,
  createOutboundSchema,
  createReturnSchema,
} from '../../validations/shipping/shipmentValidation.js';
import {
  fail,
  normalizeAndValidateVnPhone,
  formatPartyInfo,
  fetchOrderAndValidateScope,
  resolveBranchShippingInfo,
  fetchOrderItemsForGHN,
  calculateCodAmount,
  saveShipmentRecord,
  activateRentalDeliveryIfEligible,
  stripInternalReasonTags,
  syncSalesOutboundShippedStatus,
  syncSalesReturnShipmentStatus,
  handleDeliveredOrderSync,
  updateOrderStatusOnCancelled,
  executeShipmentTransitionCas,
  resolveShipmentGhnShopId,
} from './shipmentHelpers.js';

export { resolveBranchShippingInfo };

// Tập khóa theo dõi các đơn đang xử lý tạo vận đơn in-flight nhằm chặn bấm đúp/gọi song song gây trùng vận đơn GHN
const inFlightOrderLocks = new Set();

/**
 * [UC-53] Khóa tuần tự theo lockKey cho thao tác tạo vận đơn đi/thu hồi trên cùng một đơn hàng.
 * Gọi từ: createOutboundShipment, createReturnShipment.
 * Bước tiếp theo: nếu lockKey đang tồn tại trả về HTTP 409; ngược lại thực thi fn() và luôn giải phóng lock trong finally.
 */
const withOrderLock = async (lockKey, fn) => {
  if (inFlightOrderLocks.has(lockKey)) {
    throw fail('Đang xử lý tạo vận đơn GHN cho đơn hàng này, vui lòng đợi.', 409);
  }
  inFlightOrderLocks.add(lockKey);
  try {
    return await fn();
  } finally {
    inFlightOrderLocks.delete(lockKey);
  }
};

/**
 * [UC-53] Gọi GHN API tạo đơn và tăng ghnCreateAttempts khi bị timeout để lần thử lại sinh clientOrderCode mới, tránh GHN chặn trùng mã.
 * Gọi từ: executeShipment (trong createOutboundShipment), executeReturnShipment.
 */
const createGhnOrderWithTimeoutTracking = async ({ OrderModel, orderId, payload }) => {
  try {
    return await ghnService.createGHNOrder(payload);
  } catch (ghnErr) {
    const isAmbiguousAttempt =
      ghnErr?.code === 'GHN_TIMEOUT' ||
      (ghnErr?.code === 'GHN_UPSTREAM_ERROR' && Number(ghnErr?.upstreamStatus || 0) >= 500) ||
      (ghnErr?.status == null && ghnErr?.statusCode == null);
    if (isAmbiguousAttempt && OrderModel && orderId) {
      await OrderModel.updateOne({ _id: orderId }, { $inc: { ghnCreateAttempts: 1 } }).catch(() => {});
    }
    throw ghnErr;
  }
};

/**
 * [UC-53] Hoàn tác hủy vận đơn vừa tạo trên GHN khi bước lưu DB hoặc cập nhật trạng thái đơn hàng sau đó gặp lỗi.
 * Bước tiếp theo: nếu GHN báo quá tải ("too many"/"processing") thì đợi 1.2s rồi thử hủy lại một lần nữa; nếu vẫn lỗi thì ghi log cảnh báo vận đơn mồ côi.
 */
const rollbackGhnOrder = async (orderCode, shopId) => {
  if (!orderCode) return true;
  try {
    await ghnService.cancelGHNOrder(orderCode, shopId);
    return true;
  } catch (cancelErr) {
    const msg = String(cancelErr?.message || '').toLowerCase();
    if (msg.includes('too many') || msg.includes('processing')) {
      await new Promise((r) => setTimeout(r, 1200));
      try {
        await ghnService.cancelGHNOrder(orderCode, shopId);
        return true;
      } catch (retryErr) {
        console.error(`[CRITICAL][ORPHAN_GHN_SHIPMENT] Không thể hủy vận đơn ${orderCode}:`, retryErr?.message || retryErr);
        return false;
      }
    }
    console.error(`[CRITICAL][ORPHAN_GHN_SHIPMENT] Không thể hủy vận đơn ${orderCode}:`, cancelErr?.message || cancelErr);
    return false;
  }
};

/**
 * [UC-53] Hoàn tác đồng bộ cả vận đơn trên GHN và bản ghi OrderShipment trong MongoDB khi cập nhật Order sau đó thất bại.
 * Bước tiếp theo: chỉ xóa OrderShipment sau khi GHN hủy thành công; nếu GHN hủy thất bại thì giữ bản ghi để đối soát và tăng ghnCreateAttempts.
 */
const rollbackSavedShipmentAndGhn = async ({ savedShipmentId, orderCode, shopId, OrderModel, orderId }) => {
  const ghnCanceled = await rollbackGhnOrder(orderCode, shopId);
  if (ghnCanceled) {
    await OrderShipment.deleteOne({ _id: savedShipmentId }).catch((delErr) => {
      console.error(`[GHN Rollback Error] Không thể xóa OrderShipment ${savedShipmentId}:`, delErr?.message || delErr);
    });
  } else if (OrderModel && orderId) {
    await OrderModel.updateOne({ _id: orderId }, { $inc: { ghnCreateAttempts: 1 } }).catch(() => {});
  }
};

/**
 * [UC-53] Kiểm tra điều kiện gán hiện vật kho của đơn thuê trước khi tạo vận đơn GHN chiều đi.
 * Chú ý: chỉ chặn khi đơn đã bắt đầu gán dở dang (0 < assignedCount < totalRequired); đơn chưa gán mã vạch (0/N) vẫn cho phép tạo vận đơn.
 */
const assertRentalItemsAssignedIfPresent = async (orderId) => {
  const rawQuery = RentalOrderDetail.find({ rentalOrderId: orderId });
  const details = typeof rawQuery?.lean === 'function'
    ? await rawQuery.lean()
    : typeof rawQuery?.populate === 'function'
      ? await rawQuery.populate({ path: 'variantId', select: '_id' }).lean()
      : [];
  if (!Array.isArray(details) || details.length === 0) return;

  const detailIds = details.map((d) => d._id).filter(Boolean);
  const totalRequired = details.reduce((sum, d) => sum + Math.max(1, Number(d.quantity) || 1), 0);
  const assignedCount = detailIds.length
    ? await RentalOrderItem.countDocuments({ rentalOrderDetailId: { $in: detailIds }, status: 'assigned' })
    : 0;
  // Chỉ chặn khi đơn đã bắt đầu gán dở dang; đơn thuê online chưa gán mã vạch (0/N) vẫn cho tạo vận đơn GHN trực tiếp.
  if (assignedCount > 0 && assignedCount < totalRequired) {
    throw fail(`Đơn thuê chưa gán đủ hiện vật kho (${assignedCount}/${totalRequired}) để tạo vận đơn GHN.`, 400);
  }
};

/**
 * [UC-53] Chuẩn hóa và kiểm tra thông số kiện hàng (khối lượng/dài/rộng/cao) phải là số hữu hạn lớn hơn 0, áp dụng giá trị mặc định nếu bỏ trống.
 */
const parsePositiveMeasure = (val, defaultVal, label) => {
  const num = val === undefined || val === null || val === '' ? defaultVal : Number(val);
  if (!Number.isFinite(num) || num <= 0) {
    throw fail(`${label} phải lớn hơn 0.`, 400);
  }
  return num;
};

/**
 * [UC-53] Hoàn tác vận đơn GHN khi ghi DB thất bại; nếu GHN không hủy được thì tăng ghnCreateAttempts
 * để lần thử lại tạo clientOrderCode mới, đồng thời ánh xạ lỗi E11000 sang HTTP 409.
 */
const handleDbSaveErrorWithGhnRollback = async (dbErr, orderCode, shopId = undefined, { OrderModel, orderId } = {}) => {
  const ghnCanceled = await rollbackGhnOrder(orderCode, shopId);
  if (!ghnCanceled && OrderModel && orderId) {
    await OrderModel.updateOne({ _id: orderId }, { $inc: { ghnCreateAttempts: 1 } }).catch(() => {});
  }
  if (dbErr?.code === 11000) {
    throw fail('Đơn hàng đã có vận đơn đang xử lý hoặc trùng mã vận đơn, vui lòng tải lại.', 409);
  }
  throw dbErr;
};

/**
 * [UC-53] Lưu bản ghi OrderShipment vào MongoDB; tự động hoàn tác hủy đơn trên GHN nếu ghi DB lỗi để tránh tạo đơn mồ côi.
 * Nếu gặp lỗi trùng khóa unique E11000 thì trả về HTTP 409 yêu cầu người dùng tải lại.
 */
const saveShipmentOrRollbackGhn = async (recordParams, shopId = undefined, options = {}) => {
  try {
    return await saveShipmentRecord(recordParams);
  } catch (dbErr) {
    return handleDbSaveErrorWithGhnRollback(dbErr, recordParams?.ghnRes?.order_code, shopId, options);
  }
};

/**
 * [UC-53] Chuẩn hóa và phân giải địa giới hành chính 2 cấp (GHN v3) hoặc 3 cấp (GHN v2)
 * cho đầu nhận (outbound) hoặc đầu lấy hàng trả (return).
 */
const resolvePartyGhnAddress = async ({
  input = {},
  baseAddr = {},
  partyLabel = 'người nhận',
}) => {
  const baseProvinceId = baseAddr.provinceId;
  const baseWardCode = baseAddr.wardCode;
  const baseProvinceName = baseAddr.provinceName || baseAddr.city || baseAddr.province || '';
  const baseWardName = baseAddr.wardName || baseAddr.ward || '';
  const baseDistrictName = baseAddr.districtName || baseAddr.district || '';

  const effectiveProvinceId = input.provinceId || baseProvinceId;
  const provinceChanged = Boolean(
    input.provinceId && Number(input.provinceId) !== Number(baseProvinceId || 0)
  );
  const wardChanged = Boolean(
    provinceChanged || (input.wardCode && String(input.wardCode).trim() !== String(baseWardCode || '').trim())
  );
  const effectiveWardCode = input.wardCode || baseWardCode;
  let resolvedDistrictId = input.districtId || (provinceChanged ? undefined : baseAddr.districtId);
  let effectiveProvinceName = input.provinceName || (provinceChanged ? '' : baseProvinceName);
  let effectiveWardName = input.wardName || (wardChanged ? '' : baseWardName);
  let effectiveDistrictName = provinceChanged ? '' : baseDistrictName;

  const explicitLegacy =
    input.isNewAddress === false || (input.provinceId && Number(input.provinceId) < 1000000);
  if (input.isNewAddress === true && input.provinceId && Number(input.provinceId) < 1000000) {
    throw fail('Mã Tỉnh/Thành v2 không thể đi kèm địa chỉ mới 2 cấp GHN v3.', 400);
  }
  const useNewAddress = explicitLegacy
    ? false
    : Boolean(
        input.isNewAddress === true ||
        (!provinceChanged && !wardChanged && baseAddr.isNewAddress) ||
        Number(effectiveProvinceId) >= 1000000 ||
        (!resolvedDistrictId && effectiveProvinceName && effectiveWardName)
      );

  if (useNewAddress) {
    if (!effectiveProvinceName && Number(effectiveProvinceId) >= 1000000) {
      try {
        const provs = await ghnService.getNewProvinces();
        const pObj = provs.find((p) => Number(p._id) === Number(effectiveProvinceId));
        if (pObj) effectiveProvinceName = pObj.name;
      } catch {}
    }
    if ((!effectiveWardName || effectiveWardName === effectiveWardCode) && effectiveProvinceId && effectiveWardCode) {
      try {
        const wards = await ghnService.getNewWards(effectiveProvinceId);
        const wObj = wards.find((w) => String(w._id) === String(effectiveWardCode));
        if (wObj) effectiveWardName = wObj.name;
      } catch {}
    }
  } else if ((!resolvedDistrictId || !effectiveDistrictName) && (effectiveProvinceId || effectiveWardCode || effectiveWardName)) {
    const resolved = await resolveGpsToGhn(null, null, {
      provinceId: effectiveProvinceId,
      wardCode: effectiveWardCode,
      ward: effectiveWardName,
      city: effectiveProvinceName,
      address: input.address || baseAddr.address || baseAddr.street,
    });
    if (!resolvedDistrictId) resolvedDistrictId = resolved.districtId;
    if (!effectiveDistrictName && resolved.districtName) effectiveDistrictName = resolved.districtName;
  }

  const trimmedWardName = String(effectiveWardName || '').trim();
  const isNumericWardPlaceholder = Boolean(
    trimmedWardName &&
    effectiveWardCode &&
    trimmedWardName === String(effectiveWardCode).trim() &&
    /^\d+$/.test(trimmedWardName)
  );
  if (!useNewAddress && !resolvedDistrictId) {
    throw fail(`Vui lòng chọn Tỉnh/Thành và Quận/Huyện ${partyLabel}.`, 400);
  }
  if (useNewAddress && !effectiveProvinceName) {
    throw fail(`Vui lòng chọn Tỉnh/Thành phố ${partyLabel}.`, 400);
  }
  if (useNewAddress && (!trimmedWardName || isNumericWardPlaceholder)) {
    throw fail(`Vui lòng chọn Phường/Xã ${partyLabel} hợp lệ.`, 400);
  }
  if (!trimmedWardName && !effectiveWardCode) {
    throw fail(`Vui lòng chọn Phường/Xã ${partyLabel}.`, 400);
  }

  return {
    provinceId: effectiveProvinceId,
    wardCode: effectiveWardCode,
    districtId: useNewAddress ? undefined : resolvedDistrictId,
    provinceName: effectiveProvinceName,
    wardName: trimmedWardName,
    districtName: useNewAddress ? '' : effectiveDistrictName,
    useNewAddress,
  };
};

/**
 * [UC-53] Tính cước phí giao hàng ước tính theo vị trí Cửa hàng chi nhánh (hỗ trợ cả GHN v3 và v2).
 * Gọi từ: calculateFeeHandler (`POST /api/shipping/calculate-fee`).
 * Bước tiếp theo: kiểm tra input qua calculateFeeSchema -> lấy thông tin chi nhánh từ DB -> chuẩn hóa điểm đi/đến (v3 hoặc fallback resolveGpsToGhn) -> gọi ghnService.calculateShippingFee.
 */
export const calculateOrderShippingFee = async (user, params = {}) => {
  const validParams = validateShippingInput(calculateFeeSchema, params);
  const {
    orderType,
    orderId,
    toAddress,
    fromDistrictId: rawFromDistrictId,
    toProvinceId,
    toDistrictId,
    toWardCode,
    toProvinceName,
    toWardName,
    isNewToAddress,
    weight,
    length,
    width,
    height,
  } = validParams;

  const normalizedWeight = parsePositiveMeasure(weight, 500, 'Khối lượng kiện hàng (gram)');
  const normalizedLength = parsePositiveMeasure(length, 30, 'Chiều dài kiện hàng (cm)');
  const normalizedWidth = parsePositiveMeasure(width, 20, 'Chiều rộng kiện hàng (cm)');
  const normalizedHeight = parsePositiveMeasure(height, 10, 'Chiều cao kiện hàng (cm)');

  let order = null;
  let branchInfo = null;
  let insuranceValue = 0;

  if (orderId && orderType) {
    order = await fetchOrderAndValidateScope(user, orderType, orderId);
    branchInfo = await resolveBranchShippingInfo(order);
    insuranceValue = orderType === 'sale'
      ? Number(order.totalAmount || 0)
      : Number(order.rentalFee || 0) + Number(order.depositAmount || 0);
  } else {
    try {
      branchInfo = await resolveBranchShippingInfo(null);
    } catch {}
  }

  let fromDistrictId = rawFromDistrictId ? Number(rawFromDistrictId) : branchInfo?.districtId;
  let fromWardCode = rawFromDistrictId && branchInfo?.isNewAddress ? '' : branchInfo?.wardCode;
  const branchShopId = branchInfo?.ghnShopId;
  const trimmedFromWardCode = String(fromWardCode || '').trim();
  const isFromV3 = Boolean(
    !rawFromDistrictId &&
    branchInfo &&
    (branchInfo.isNewAddress || Number(branchInfo.provinceId) >= 1000000) &&
    /^\d+$/.test(trimmedFromWardCode) &&
    Number(trimmedFromWardCode) > 0 &&
    String(branchInfo.address || '').trim()
  );

  // Fallback chi nhánh chính nếu chưa xác định được từ DB (chỉ áp dụng khi không dùng GHN v3)
  if (!isFromV3 && !fromDistrictId) {
    fromDistrictId = 1808; // Thạch Thất, Hà Nội (Kho chính / Showroom)
    fromWardCode = '1B1921';
  }

  const shipAddr = order?.shippingAddress || {};
  const trimmedToWardCode = String(toWardCode || '').trim();
  const explicitLegacyTo = isNewToAddress === false || (Number(toProvinceId) > 0 && Number(toProvinceId) < 1000000);
  if (isNewToAddress === true && Number(toProvinceId) > 0 && Number(toProvinceId) < 1000000) {
    throw fail('Mã Tỉnh/Thành v2 không thể đi kèm địa chỉ mới 2 cấp GHN v3.', 400);
  }
  const isV3 = explicitLegacyTo ? false : Boolean(isNewToAddress || Number(toProvinceId) >= 1000000);
  const useNewToFee = Boolean(isV3 && /^\d+$/.test(trimmedToWardCode) && Number(trimmedToWardCode) > 0);

  let resolvedToDistrictId = toDistrictId ? Number(toDistrictId) : undefined;
  let effToProvinceName = toProvinceName || shipAddr.city || shipAddr.province || '';
  let effToWardName = toWardName || shipAddr.ward || shipAddr.wardName || '';

  if (useNewToFee) {
    if (!effToProvinceName && Number(toProvinceId) >= 1000000) {
      try {
        const provs = await ghnService.getNewProvinces();
        const foundProv = Array.isArray(provs) && provs.find((p) => Number(p._id) === Number(toProvinceId));
        if (foundProv?.name) effToProvinceName = foundProv.name;
      } catch {}
    }
    if (!effToWardName && toProvinceId) {
      try {
        const wards = await ghnService.getNewWards(toProvinceId);
        const foundWard = Array.isArray(wards) && wards.find((w) => String(w._id) === trimmedToWardCode);
        if (foundWard?.name) effToWardName = foundWard.name;
      } catch {}
    }
  } else if (!resolvedToDistrictId && (toProvinceId || toWardCode || toProvinceName || toWardName)) {
    const resolved = await resolveGpsToGhn(null, null, {
      provinceId: toProvinceId,
      wardCode: toWardCode,
      city: toProvinceName,
      ward: toWardName,
    });
    resolvedToDistrictId = resolved.districtId;
  }

  if (!useNewToFee && !resolvedToDistrictId) {
    throw fail('Vui lòng chọn Tỉnh/Thành và Phường/Xã giao hàng để tính cước phí.', 400);
  }

  const baseToAddress = String(toAddress || shipAddr.street || '').trim();
  const toAddressV2 = useNewToFee
    ? ghnService.appendNewAddressSuffix(
        baseToAddress || effToWardName || effToProvinceName,
        effToWardName,
        effToProvinceName
      )
    : '';
  const fromAddressV2 = isFromV3
    ? ghnService.appendNewAddressSuffix(branchInfo.address, branchInfo.wardName, branchInfo.provinceName)
    : '';

  const feeToWardCode = useNewToFee || isV3 ? '' : String(toWardCode || '');

  return ghnService.calculateShippingFee({
    shopId: branchShopId,
    ...(isFromV3
      ? {
          isNewFromAddress: true,
          fromWardIdV2: Number(trimmedFromWardCode),
          fromAddressV2,
        }
      : {
          fromDistrictId,
          fromWardCode,
        }),
    ...(useNewToFee
      ? {
          isNewToAddress: true,
          toWardIdV2: Number(trimmedToWardCode),
          toAddressV2,
        }
      : {
          toDistrictId: Number(resolvedToDistrictId),
          toWardCode: feeToWardCode,
        }),
    weight: normalizedWeight,
    length: normalizedLength,
    width: normalizedWidth,
    height: normalizedHeight,
    insuranceValue,
  });
};

/**
 * [UC-53] Tạo vận đơn xuất hàng chiều đi (Outbound: Cửa hàng -> Khách hàng) qua GHN (hỗ trợ cả GHN v3 và v2).
 * Gọi từ: createOutboundHandler (`POST /api/shipping/create-outbound`).
 * Bước tiếp theo: khóa đơn theo orderId -> kiểm tra điều kiện giao/nhận showroom & trạng thái đơn -> chuẩn hóa người gửi/nhận -> gọi GHN tạo đơn & lưu OrderShipment (hoàn tác nếu lỗi DB) -> cập nhật shippingAddress/orderStatus về đơn hàng.
 */
export const createOutboundShipment = async (user, payload = {}) => {
  const validPayload = validateShippingInput(createOutboundSchema, payload);
  const {
    orderType,
    orderId,
    toName,
    toPhone,
    toAddress,
    toProvinceId,
    toDistrictId,
    toWardCode,
    toProvinceName,
    toWardName,
    isNewToAddress,
    weight = 500,
    length = 30,
    width = 20,
    height = 10,
    note = 'Cho khách xem hàng không cho thử đồ',
    customCodAmount,
  } = validPayload;

  return withOrderLock(`outbound:${orderType}:${String(orderId)}`, async () => {
    const order = await fetchOrderAndValidateScope(user, orderType, orderId);

    const isPickup =
      order.deliveryMethod === 'pickup' ||
      order.shippingAddress?.deliveryMethod === 'pickup' ||
      Boolean(order.note && order.note.includes('Nhận tại Showroom'));
    if (isPickup) {
      throw fail('Đơn hàng đăng ký nhận tại showroom (pickup), không thể tạo vận đơn giao hàng qua GHN.', 400);
    }

    // Kiểm tra trạng thái đơn hợp lệ bên trong lock
    if (orderType === 'rental') {
      if (order.rentalStatus !== 'confirmed') {
        throw fail(`Không thể tạo vận đơn giao cho đơn thuê đang ở trạng thái "${order.rentalStatus}".`, 400);
      }
      await assertRentalItemsAssignedIfPresent(order._id);
    } else if (['cancelled', 'shipped', 'completed'].includes(order.orderStatus)) {
      throw fail(`Không thể tạo vận đơn giao cho đơn bán đang ở trạng thái "${order.orderStatus}".`, 400);
    }

    if (orderType === 'sale') {
      await assertSalesInventoryReady(order);
      if (!await SalesOrder.exists({ _id: order._id, 'packingVideo.publicId': { $type: 'string' } })) {
        throw fail('Tải video đóng hàng ở mục 5 trước khi tạo vận đơn.', 422);
      }
    }

    // Kiểm tra vận đơn GHN thật đang active (bao gồm cả delivered, loại bỏ các mã tạm SHP-/TRK-)
    const activeShipment = await OrderShipment.findOne({
      orderType,
      orderId: order._id,
      shipmentType: 'outbound',
      shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
      trackingCode: { $exists: true, $ne: '', $not: /^(SHP|TRK)-/ },
    }).lean();

    if (activeShipment) {
      throw fail(`Đơn hàng đã có vận đơn đang xử lý (Mã vận đơn GHN: ${activeShipment.trackingCode}).`, 400);
    }

    // Chuẩn hóa người gửi (Cửa hàng sở hữu đơn) & người nhận (Khách hàng)
    const storeSender = await resolveBranchShippingInfo(order);
    const senderInfo = formatPartyInfo(storeSender);

    const customer = order.customerId || {};
    const customerInfo = Array.isArray(customer.Information) ? customer.Information[0] : (customer.Information || {});
    const shipAddr = order.shippingAddress || {};
    const partyLoc = await resolvePartyGhnAddress({
      input: {
        provinceId: toProvinceId,
        districtId: toDistrictId,
        wardCode: toWardCode,
        provinceName: toProvinceName,
        wardName: toWardName,
        isNewAddress: isNewToAddress,
        address: toAddress,
      },
      baseAddr: shipAddr,
      partyLabel: 'người nhận',
    });
    const effectiveProvinceId = partyLoc.provinceId;
    const effectiveWardCode = partyLoc.wardCode;
    const resolvedDistrictId = partyLoc.districtId;
    const effectiveProvinceName = partyLoc.provinceName;
    const effectiveWardName = partyLoc.wardName;
    const effectiveDistrictName = partyLoc.districtName;
    const useNewToAddress = partyLoc.useNewAddress;

    const receiverInfo = formatPartyInfo({
      name: toName || shipAddr.receiverName || shipAddr.toName || customer.FullName || 'Khách Hàng',
      phone: toPhone || shipAddr.phone || shipAddr.toPhone || customerInfo?.Phone || customer.phone || '',
      address: toAddress || shipAddr.street || customerInfo?.AddressDetail || customerInfo?.Address || customer.address || '',
      provinceId: effectiveProvinceId,
      districtId: useNewToAddress ? undefined : resolvedDistrictId,
      wardCode: effectiveWardCode,
      provinceName: effectiveProvinceName,
      districtName: useNewToAddress ? '' : (effectiveDistrictName || shipAddr.district || ''),
      wardName: effectiveWardName,
      isNewAddress: useNewToAddress,
    });

    receiverInfo.phone = normalizeAndValidateVnPhone(receiverInfo.phone);
    if (!receiverInfo.address) throw fail('Địa chỉ giao hàng không được để trống.', 400);

    const normalizedWeight = parsePositiveMeasure(weight, 500, 'Khối lượng kiện hàng (gram)');
    const normalizedLength = parsePositiveMeasure(length, 30, 'Chiều dài kiện hàng (cm)');
    const normalizedWidth = parsePositiveMeasure(width, 20, 'Chiều rộng kiện hàng (cm)');
    const normalizedHeight = parsePositiveMeasure(height, 10, 'Chiều cao kiện hàng (cm)');

    const calculatedCod = calculateCodAmount(order, orderType, customCodAmount);
    const ghnItems = await fetchOrderItemsForGHN(orderType, order._id);
    const insuranceValue = orderType === 'sale'
      ? Number(order.totalAmount || 0)
      : Number(order.rentalFee || 0) + Number(order.depositAmount || 0);

    const OrderModel = orderType === 'rental' ? RentalOrder : SalesOrder;

    // Đếm số lần tạo vận đơn của đơn hàng này để sinh clientOrderCode duy nhất, tránh GHN khóa mã trùng khi retry/timeout
    const previousShipmentsCount = await OrderShipment.countDocuments({
      orderType,
      orderId: order._id,
      shipmentType: 'outbound',
    });
    const attemptOffset = Math.max(previousShipmentsCount, Number(order.ghnCreateAttempts || 0));
    const clientOrderCode = attemptOffset > 0
      ? `${order.orderCode}-R${attemptOffset}`
      : order.orderCode;

    const executeShipment = async (markProviderAccepted = () => {}) => {
      // Gọi GHN API tạo đơn (nếu GHN timeout -> tăng ghnCreateAttempts để lần retry đổi mã không bị GHN chặn trùng)
      const ghnRes = await createGhnOrderWithTimeoutTracking({
        OrderModel,
        orderId: order._id,
        payload: {
          shopId: storeSender.ghnShopId,
          fromName: senderInfo.name,
          fromPhone: senderInfo.phone,
          fromAddress: senderInfo.address,
          fromDistrictId: storeSender.isNewAddress ? undefined : storeSender.districtId,
          fromWardCode: storeSender.wardCode,
          fromProvinceName: storeSender.provinceName || senderInfo.provinceName,
          fromWardName: storeSender.wardName || senderInfo.wardName,
          isNewFromAddress: Boolean(storeSender.isNewAddress),
          toName: receiverInfo.name,
          toPhone: receiverInfo.phone,
          toAddress: receiverInfo.address,
          toWardCode: receiverInfo.wardCode || toWardCode,
          toDistrictId: useNewToAddress ? undefined : (resolvedDistrictId ? Number(resolvedDistrictId) : undefined),
          toProvinceName: receiverInfo.provinceName,
          toWardName: receiverInfo.wardName,
          isNewToAddress: receiverInfo.isNewAddress,
          codAmount: calculatedCod,
          insuranceValue,
          weight: normalizedWeight,
          length: normalizedLength,
          width: normalizedWidth,
          height: normalizedHeight,
          note,
          items: ghnItems,
          clientOrderCode,
        },
      });

      markProviderAccepted();
      // Lưu vận đơn (nếu dính E11000 hoặc lỗi DB -> rollback hủy đơn GHN)
      const savedShipment = await saveShipmentOrRollbackGhn({
        user,
        order,
        orderType,
        shipmentType: 'outbound',
        ghnRes,
        senderInfo,
        receiverInfo,
        codAmount: calculatedCod,
        weight: normalizedWeight,
        length: normalizedLength,
        width: normalizedWidth,
        height: normalizedHeight,
        note,
        items: ghnItems,
        initialDescription: 'Đơn hàng đã được tạo thành công, đang chờ bàn giao cho bưu tá vận chuyển',
      }, storeSender.ghnShopId, { OrderModel, orderId: order._id });

      // Lưu ngược thông tin & mã hành chính vào đơn hàng (sạch v2 nếu chuyển sang v3)
      const updateFields = {
        'shippingAddress.receiverName': receiverInfo.name,
        'shippingAddress.phone': receiverInfo.phone,
        'shippingAddress.street': receiverInfo.address,
        'shippingAddress.city': effectiveProvinceName || shipAddr.city || '',
        'shippingAddress.ward': effectiveWardName || shipAddr.ward || '',
        'shippingAddress.isNewAddress': useNewToAddress,
      };
      const numericProvId = Number(effectiveProvinceId ?? receiverInfo.provinceId);
      if (Number.isInteger(numericProvId) && numericProvId > 0) {
        updateFields['shippingAddress.provinceId'] = numericProvId;
      }
      const cleanWardCode = String(effectiveWardCode || receiverInfo.wardCode || '').trim();
      if (cleanWardCode && cleanWardCode !== 'undefined') {
        updateFields['shippingAddress.wardCode'] = cleanWardCode;
      }
      if (useNewToAddress) {
        updateFields['shippingAddress.districtId'] = null;
        updateFields['shippingAddress.district'] = '';
      } else {
        updateFields['shippingAddress.districtId'] = resolvedDistrictId ? Number(resolvedDistrictId) : null;
        updateFields['shippingAddress.district'] = effectiveDistrictName || shipAddr.district || '';
      }

      if (orderType === 'sale' && ['draft', 'confirmed'].includes(order.orderStatus)) {
        updateFields.orderStatus = 'processing';
      }

      const statusFilter = orderType === 'rental'
        ? { rentalStatus: 'confirmed' }
        : { orderStatus: { $in: ['draft', 'confirmed', 'processing'] } };

      let orderUpdateRes;
      try {
        orderUpdateRes = await OrderModel.updateOne(
          { _id: order._id, ...statusFilter },
          { $set: updateFields }
        );
      } catch (updateErr) {
        await rollbackSavedShipmentAndGhn({
          savedShipmentId: savedShipment._id,
          orderCode: ghnRes?.order_code,
          shopId: storeSender.ghnShopId,
          OrderModel,
          orderId: order._id,
        });
        throw updateErr;
      }

      // Nếu đơn hàng vừa chuyển trạng thái không hợp lệ (VD: cancelled) trong lúc gọi GHN -> hoàn tác xóa vận đơn & hủy trên GHN
      if (orderUpdateRes && orderUpdateRes.matchedCount === 0) {
        await rollbackSavedShipmentAndGhn({
          savedShipmentId: savedShipment._id,
          orderCode: ghnRes?.order_code,
          shopId: storeSender.ghnShopId,
          OrderModel,
          orderId: order._id,
        });
        throw fail('Đơn hàng đã chuyển trạng thái không thể tạo vận đơn GHN.', 409);
      }

      return savedShipment;
    };
    if (orderType === 'sale') {
      // Validate local configuration before taking a claim that survives uncertain provider failures.
      getApiUrl();
      getToken();
    }
    return orderType === 'sale'
      ? withSalesShipmentCreation(order._id, executeShipment, () => assertSalesInventoryReady(order))
      : executeShipment();
  });
};

/**
 * [UC-53] Tạo vận đơn thu hồi hàng trả về cửa hàng (Return: Khách hàng -> Cửa hàng) cho Đơn thuê và Đơn mua (hỗ trợ GHN v3 và v2).
 * Gọi từ: createReturnHandler (`POST /api/shipping/create-return`).
 * Bước tiếp theo: khóa tuần tự theo `return:<orderType>:<orderId>` qua withOrderLock rồi gọi executeReturnShipment.
 */
export const createReturnShipment = async (user, payload = {}) => {
  const validPayload = validateShippingInput(createReturnSchema, payload);
  const { orderId, orderType = 'rental' } = validPayload;
  return withOrderLock(`return:${orderType}:${String(orderId || '')}`, () =>
    executeReturnShipment(user, validPayload)
  );
};

/**
 * [UC-53] Luồng thực thi tạo vận đơn thu hồi qua GHN: kiểm tra trạng thái đơn/vận đơn đang chạy -> chuẩn bị dữ liệu trả (sale/rental) -> suy luận địa chỉ lấy hàng v3/v2 -> đảo chiều gửi (Khách)/nhận (Cửa hàng) -> tạo đơn GHN (phí chiều thu hồi shop chịu `paymentTypeId: 2`) -> lưu DB hoặc hoàn tác GHN nếu lỗi.
 */
const executeReturnShipment = async (user, payload = {}) => {
  const {
    orderId,
    orderType = 'rental',
    reason = '',
    items: requestedItems,
    fromAddress,
    fromPhone,
    fromName,
    fromProvinceId,
    fromDistrictId,
    fromWardCode,
    fromProvinceName,
    fromWardName,
    isNewFromAddress,
    weight,
    length,
    width,
    height,
    note,
  } = payload;

  const isSale = orderType === 'sale';
  const effectiveNote = note || (isSale
    ? 'Thu hồi sản phẩm mua hoàn trả về shop'
    : 'Lấy lại trang phục cho thuê hoàn trả về shop');

  const order = await fetchOrderAndValidateScope(user, orderType, orderId);

  if (!isSale) {
    if (!['renting', 'partially_returned', 'overdue'].includes(order.rentalStatus)) {
      throw fail(`Không thể tạo đơn thu hồi đồ cho đơn thuê ở trạng thái "${order.rentalStatus}".`, 400);
    }
    if (order.rentalStatus === 'returned') {
      throw fail('Đơn thuê đã hoàn tất trả đồ, không thể tạo thêm yêu cầu thu hồi.', 400);
    }
  }

  // Tự động kế thừa thông số kiện hàng từ outbound shipment nếu không truyền (truyền sort qua options để tương thích mock .lean())
  const outboundShipment = await OrderShipment.findOne(
    {
      orderType,
      orderId: order._id,
      shipmentType: 'outbound',
    },
    null,
    { sort: { createdAt: -1 } }
  ).lean();

  let salePrep = null;
  let rentalPrep = null;
  if (isSale) {
    salePrep = await prepareSalesReturnRequest(order, {
      reason,
      requestedItems,
      outboundShipment,
    });
  } else if (
    mongoose.connection.readyState === 1 ||
    (Array.isArray(requestedItems) && requestedItems.length > 0)
  ) {
    rentalPrep = await prepareRentalReturnRequest(order, { requestedItems });
  }

  const effectiveWeight = parsePositiveMeasure(weight ?? outboundShipment?.weight, 500, 'Khối lượng kiện hàng (gram)');
  const effectiveLength = parsePositiveMeasure(length ?? outboundShipment?.length, 20, 'Chiều dài kiện hàng (cm)');
  const effectiveWidth = parsePositiveMeasure(width ?? outboundShipment?.width, 20, 'Chiều rộng kiện hàng (cm)');
  const effectiveHeight = parsePositiveMeasure(height ?? outboundShipment?.height, 10, 'Chiều cao kiện hàng (cm)');

  // Kiểm tra đơn thu hồi đang active hoặc chờ nghiệm thu KCS (vận đơn delivered chưa có RentalReturn completed)
  const activeReturnShipment = await OrderShipment.findOne(
    {
      orderType,
      orderId: order._id,
      shipmentType: 'return',
      shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
    },
    null,
    { sort: { createdAt: -1 } }
  ).lean();

  if (activeReturnShipment) {
    if (activeReturnShipment.shipmentStatus === 'delivered') {
      const settledRentalBatch = !isSale
        ? await RentalReturn.exists({
          rentalOrderId: order._id,
          shipmentId: activeReturnShipment._id,
          returnStatus: 'completed',
        })
        : false;
      if (!settledRentalBatch) {
        throw fail(`Hàng đã được giao về cửa hàng (Mã vận đơn GHN: ${activeReturnShipment.trackingCode || 'LY...'}), vui lòng tiến hành nghiệm thu để hoàn tất đợt trả này.`, 400);
      }
    } else {
      throw fail(`Đơn hàng đã có yêu cầu thu hồi đang xử lý (Mã vận đơn GHN: ${activeReturnShipment.trackingCode || 'Chờ bưu tá'}).`, 400);
    }
  }

  // Ưu tiên thông tin người nhận thực tế trên vận đơn chiều đi (khi đảo chiều lấy hàng), sau đó mới fallback địa chỉ đơn hàng
  const outboundReceiver = outboundShipment?.receiverInfo || {};
  const shipAddr = order.shippingAddress || {};
  const customer = order.customerId || {};
  const customerInfo = Array.isArray(customer.Information) ? customer.Information[0] : (customer.Information || {});
  const basePickup = {
    name: outboundReceiver.name || shipAddr.receiverName || shipAddr.toName || customer.FullName || 'Khách Hàng',
    phone: outboundReceiver.phone || shipAddr.phone || shipAddr.toPhone || customerInfo?.Phone || customer.phone || '',
    address: outboundReceiver.address || shipAddr.street || customerInfo?.AddressDetail || customerInfo?.Address || customer.address || '',
    provinceId: outboundReceiver.provinceId || shipAddr.provinceId,
    districtId: outboundReceiver.districtId || shipAddr.districtId,
    wardCode: outboundReceiver.wardCode || shipAddr.wardCode,
    provinceName: outboundReceiver.provinceName || shipAddr.city || shipAddr.province || '',
    districtName: outboundReceiver.districtName || shipAddr.district || '',
    wardName: outboundReceiver.wardName || shipAddr.ward || shipAddr.wardName || '',
    isNewAddress: outboundReceiver.provinceId != null ? outboundReceiver.isNewAddress : shipAddr.isNewAddress,
  };

  const pickupLoc = await resolvePartyGhnAddress({
    input: {
      provinceId: fromProvinceId,
      districtId: fromDistrictId,
      wardCode: fromWardCode,
      provinceName: fromProvinceName,
      wardName: fromWardName,
      isNewAddress: isNewFromAddress,
      address: fromAddress,
    },
    baseAddr: basePickup,
    partyLabel: 'lấy hàng trả',
  });
  const effectiveFromProvinceId = pickupLoc.provinceId;
  const effectiveFromWardCode = pickupLoc.wardCode;
  const resolvedDistrictId = pickupLoc.districtId;
  const effectiveFromProvinceName = pickupLoc.provinceName;
  const effectiveFromWardName = pickupLoc.wardName;
  const effectiveFromDistrictName = pickupLoc.districtName;
  const useNewFromAddress = pickupLoc.useNewAddress;

  // Đảo chiều: Người gửi là Khách, Người nhận là Cửa hàng
  const senderInfo = formatPartyInfo({
    name: fromName || basePickup.name,
    phone: fromPhone || basePickup.phone,
    address: fromAddress || basePickup.address,
    provinceId: effectiveFromProvinceId,
    districtId: useNewFromAddress ? undefined : resolvedDistrictId,
    wardCode: effectiveFromWardCode,
    provinceName: effectiveFromProvinceName,
    districtName: useNewFromAddress ? '' : effectiveFromDistrictName,
    wardName: effectiveFromWardName,
    isNewAddress: useNewFromAddress,
  });

  senderInfo.phone = normalizeAndValidateVnPhone(senderInfo.phone, 'người trả hàng');
  if (!senderInfo.address) throw fail('Địa chỉ lấy hàng trả không được để trống.', 400);

  const storeReceiver = await resolveBranchShippingInfo(order);
  const receiverInfo = formatPartyInfo(storeReceiver);

  const previousReturnCount = await OrderShipment.countDocuments({
    orderId: order._id,
    orderType,
    shipmentType: 'return',
  });
  const returnAttemptOffset = Math.max(previousReturnCount, Number(order.ghnCreateAttempts || 0));
  const clientOrderCode = returnAttemptOffset > 0
    ? `RET-${order.orderCode}-R${returnAttemptOffset}`
    : `RET-${order.orderCode}`;

  // Khóa lạc quan (optimistic lock) theo returnFlowVersion cho đơn thuê để chặn 2 request tạo đơn thu hồi chạy song song sau khi vượt qua check ban đầu
  if (!isSale && RentalOrder.db?.readyState === 1) {
    const versionFilter = order.returnFlowVersion == null
      ? { $or: [{ returnFlowVersion: 0 }, { returnFlowVersion: null }, { returnFlowVersion: { $exists: false } }] }
      : { returnFlowVersion: order.returnFlowVersion };
    const claimedRental = await RentalOrder.updateOne(
      { _id: order._id, ...versionFilter },
      { $inc: { returnFlowVersion: 1 } }
    );
    if (claimedRental.matchedCount !== 1) {
      throw fail('Đơn thuê vừa có yêu cầu thu hồi khác đang xử lý, vui lòng tải lại.', 409);
    }
  }

  const ReturnOrderModel = isSale ? SalesOrder : RentalOrder;
  const ghnRes = await createGhnOrderWithTimeoutTracking({
    OrderModel: ReturnOrderModel,
    orderId: order._id,
    payload: {
      shopId: storeReceiver.ghnShopId,
      paymentTypeId: 2, // Chiều thu hồi: Shop / Branch Manager (Người nhận) chịu cước và thanh toán cho shipper
      fromName: senderInfo.name,
      fromPhone: senderInfo.phone,
      fromAddress: senderInfo.address,
      fromDistrictId: useNewFromAddress ? undefined : (resolvedDistrictId ? Number(resolvedDistrictId) : undefined),
      fromWardCode: senderInfo.wardCode || effectiveFromWardCode,
      fromProvinceName: senderInfo.provinceName,
      fromWardName: senderInfo.wardName,
      isNewFromAddress: senderInfo.isNewAddress,
      toName: receiverInfo.name,
      toPhone: receiverInfo.phone,
      toAddress: receiverInfo.address,
      toWardCode: storeReceiver.wardCode,
      toDistrictId: storeReceiver.isNewAddress ? undefined : storeReceiver.districtId,
      toProvinceName: storeReceiver.provinceName || receiverInfo.provinceName,
      toWardName: storeReceiver.wardName || receiverInfo.wardName,
      isNewToAddress: Boolean(storeReceiver.isNewAddress),
      returnPhone: storeReceiver.phone || receiverInfo.phone,
      returnAddress: storeReceiver.isNewAddress ? undefined : (storeReceiver.address || receiverInfo.address),
      returnDistrictId: storeReceiver.isNewAddress ? undefined : storeReceiver.districtId,
      returnWardCode: storeReceiver.isNewAddress ? undefined : storeReceiver.wardCode,
      codAmount: 0,
      weight: effectiveWeight,
      length: effectiveLength,
      width: effectiveWidth,
      height: effectiveHeight,
      items: isSale ? salePrep.ghnItems : (rentalPrep?.ghnItems || []),
      note: isSale
        ? `[HÀNG MUA HOÀN TRẢ VỀ CỬA HÀNG] ${effectiveNote}`
        : `[ĐỒ THUÊ HOÀN TRẢ VỀ CỬA HÀNG] ${effectiveNote}`,
      clientOrderCode,
    },
  });

  const initialDescription = isSale
    ? 'Đã tạo yêu cầu trả hàng mua qua GHN, đang chờ bưu tá đến lấy hàng'
    : 'Đã tạo yêu cầu thu hồi trang phục, đang chờ bưu tá đến lấy đồ từ khách hàng';

  const closeFailedReturnShipments = async (session = null) => {
    if (OrderShipment.db?.readyState !== 1) return;
    await OrderShipment.updateMany(
      {
        orderId: order._id,
        orderType,
        shipmentType: 'return',
        shipmentStatus: 'failed',
      },
      {
        $set: {
          shipmentStatus: 'cancelled',
          cancellationReason: 'Đã tạo vận đơn thu hồi mới thay thế',
        },
        $push: {
          statusHistory: {
            status: 'cancelled',
            description: 'Đã đóng vận đơn thất bại cũ để tạo vận đơn thu hồi mới',
            timestamp: new Date(),
          },
        },
      },
      session ? { session } : {}
    );
  };

  if (!isSale) {
    const savedRentalReturn = await saveShipmentOrRollbackGhn({
      user,
      order,
      orderType: 'rental',
      shipmentType: 'return',
      ghnRes,
      senderInfo,
      receiverInfo,
      codAmount: 0,
      weight: effectiveWeight,
      length: effectiveLength,
      width: effectiveWidth,
      height: effectiveHeight,
      note: effectiveNote,
      items: rentalPrep?.snapshotItems || [],
      initialDescription,
    }, storeReceiver.ghnShopId, { OrderModel: RentalOrder, orderId: order._id });
    await closeFailedReturnShipments().catch(() => {});
    return savedRentalReturn;
  }

  // Với đơn mua (sale): mở MongoDB transaction tạo phiếu SalesReturn + SalesReturnDetail, khóa trạng thái SalesOrder.returnStatus từ 'none' -> 'requested' và lưu OrderShipment
  try {
    return await inTransaction(async (session) => {
      const freshOrder = await SalesOrder.findById(order._id)
        .select('returnStatus returnFlowVersion')
        .session(session);
      if (!freshOrder) {
        throw fail('Không tìm thấy đơn mua.', 404);
      }

      const isRetryingFailedReturn = ['requested', 'returning'].includes(freshOrder.returnStatus);
      if (freshOrder.returnStatus !== 'none') {
        const hasActiveReturn = await OrderShipment.exists({
          orderId: order._id,
          orderType: 'sale',
          shipmentType: 'return',
          shipmentStatus: { $in: ['preparing', 'shipped', 'delivered'] },
        }).session(session);
        const hasFailedReturn = await OrderShipment.exists({
          orderId: order._id,
          orderType: 'sale',
          shipmentType: 'return',
          shipmentStatus: 'failed',
        }).session(session);
        if (!isRetryingFailedReturn || hasActiveReturn || !hasFailedReturn) {
          throw fail('Đơn mua vừa được tạo yêu cầu trả hàng trước đó, vui lòng tải lại.', 409);
        }
        // Đóng phiếu trả & vận đơn thất bại cũ trước khi phát hành vận đơn thu hồi mới.
        await SalesReturn.updateMany(
          { salesOrderId: order._id, returnStatus: 'requested' },
          { $set: { returnStatus: 'cancelled' } },
          { session }
        );
        await closeFailedReturnShipments(session);
      }

      const locId = order.locationId?._id || order.locationId;
      const [receipt] = await SalesReturn.create([{
        returnCode: `RET-SO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        salesOrderId: order._id,
        locationId: locId,
        createdBy: user._id,
        returnReason: salePrep.reason,
        returnStatus: 'requested',
        refundAmount: salePrep.expectedRefundAmount,
      }], { session });

      await SalesReturnDetail.insertMany(
        salePrep.selectedLines.map((line) => ({
          salesReturnId: receipt._id,
          salesOrderDetailId: line.salesOrderDetailId,
          quantityReturned: line.quantityReturned,
          itemIds: line.itemIds,
          unitRefundAmount: line.unitRefundAmount,
        })),
        { session }
      );

      const claimedFilter = {
        _id: order._id,
        returnStatus: freshOrder.returnStatus,
        ...(freshOrder.returnFlowVersion == null
          ? { $or: [{ returnFlowVersion: 0 }, { returnFlowVersion: null }, { returnFlowVersion: { $exists: false } }] }
          : { returnFlowVersion: freshOrder.returnFlowVersion }),
      };
      const claimedOrder = await SalesOrder.updateOne(
        claimedFilter,
        {
          $set: { returnId: receipt._id, returnStatus: 'requested' },
          $inc: { returnFlowVersion: 1 },
        },
        { session }
      );
      if (claimedOrder.matchedCount !== 1) {
        throw fail('Đơn mua vừa được tạo yêu cầu trả hàng trước đó, vui lòng tải lại.', 409);
      }

      return await saveShipmentRecord({
        user,
        order,
        orderType: 'sale',
        shipmentType: 'return',
        ghnRes,
        senderInfo,
        receiverInfo,
        codAmount: 0,
        weight: effectiveWeight,
        length: effectiveLength,
        width: effectiveWidth,
        height: effectiveHeight,
        note: effectiveNote,
        items: salePrep.selectedLines.map((line) => ({
          name: line.ghnItem.name,
          sku: line.ghnItem.sku,
          size: line.detail?.variantId?.size || '',
          color: line.detail?.variantId?.color || '',
          quantity: line.quantityReturned,
          price: line.unitRefundAmount,
          salesOrderDetailId: line.salesOrderDetailId,
        })),
        initialDescription,
        session,
      });
    });
  } catch (dbErr) {
    // Hoàn tác hủy vận đơn trên GHN nếu lưu SalesReturn/OrderShipment vào DB thất bại để tránh tạo đơn mồ côi
    return handleDbSaveErrorWithGhnRollback(dbErr, ghnRes?.order_code, storeReceiver.ghnShopId, {
      OrderModel: SalesOrder,
      orderId: order._id,
    });
  }
};

/**
 * [UC-53] Hủy vận đơn đang ở trạng thái chuẩn bị lấy hàng (`preparing`) trên cổng GHN và cập nhật DB.
 * Gọi từ: cancelShipmentHandler (`PUT /api/shipping/:id/cancel`).
 * Bước tiếp theo: xác thực quyền chi nhánh -> chặn vận đơn mô phỏng hoặc khác `preparing` -> gọi ghnService.cancelGHNOrder (bỏ qua nếu GHN đã hủy/không tồn tại) -> lưu trạng thái `cancelled` và đồng bộ `syncSalesReturnShipmentStatus` nếu là đơn hoàn hàng mua.
 */
export const cancelShipment = async (user, shipmentId, reason = '') => {
  if (!mongoose.isValidObjectId(shipmentId)) {
    throw fail('Mã vận đơn không hợp lệ.', 400);
  }
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (cleanReason.length < 3 || cleanReason.length > 500) {
    throw fail('Lý do hủy vận đơn phải từ 3 đến 500 ký tự.', 400);
  }

  const shipment = await OrderShipment.findById(shipmentId);
  if (!shipment) {
    throw fail('Không tìm thấy bản ghi vận đơn.', 404);
  }

  // Kiểm tra quyền theo chi nhánh thông qua đơn hàng
  let branchShopId;
  if (shipment.orderType && shipment.orderId) {
    const scopedOrder = await fetchOrderAndValidateScope(user, shipment.orderType, shipment.orderId);
    branchShopId = scopedOrder?.locationId?.shopId?.ghnShopId
      || scopedOrder?.locationId?.ghnShopId
      || (await resolveBranchShippingInfo(scopedOrder).catch(() => null))?.ghnShopId;
  }

  if (shipment.isSimulated) {
    throw fail('Không thể hủy vận đơn mô phỏng qua cổng GHN.', 409);
  }

  if (shipment.shipmentStatus !== 'preparing') {
    throw fail(`Không thể hủy vận đơn đang ở trạng thái "${shipment.shipmentStatus}". Chỉ có thể hủy khi đơn đang chuẩn bị lấy hàng.`, 400);
  }

  if (shipment.trackingCode) {
    try {
      await ghnService.cancelGHNOrder(shipment.trackingCode, branchShopId);
    } catch (ghnErr) {
      const errMsg = String(ghnErr?.message || '');
      const isNotFoundOrCancelled = errMsg.includes('không tồn tại') || errMsg.includes('tenant_order_detail') || errMsg.includes('cancel');
      if (!isNotFoundOrCancelled) {
        throw ghnErr;
      }
    }
  }

  const cancelReason = cleanReason;
  const cancelEntry = {
    status: 'cancelled',
    ghnStatus: 'cancel',
    description: `Đã hủy vận đơn: ${cleanReason}`,
    timestamp: new Date(),
  };

  const { updated, conflicted } = await executeShipmentTransitionCas({
    shipment,
    previousStatus: 'preparing',
    nextStatus: 'cancelled',
    setFields: {
      shipmentStatus: 'cancelled',
      cancellationReason: cancelReason,
    },
    historyEntry: cancelEntry,
  });

  if (conflicted || !updated) {
    throw fail('Vận đơn vừa thay đổi trạng thái bởi thao tác khác, không thể hủy.', 409);
  }

  // Đồng bộ hủy vận đơn thu hồi (return) sang đơn bán hàng; vận đơn outbound giữ nguyên trạng thái đơn hàng.
  if (updated.shipmentType === 'return' && updated.orderType === 'sale') {
    await syncSalesReturnShipmentStatus(updated, 'cancelled');
  }

  return updated;
};

/**
 * [UC-53] Lấy danh sách toàn bộ vận đơn (outbound & return) theo Order ID và tự động đồng bộ trạng thái mới nhất từ GHN cho các vận đơn đang xử lý/đang giao (`preparing`, `shipped`).
 * Gọi từ: getShipmentsByOrderHandler (`GET /api/shipping/order/:orderType/:orderId`).
 * Bước tiếp theo: kiểm tra quyền truy cập đơn hàng -> truy vấn OrderShipment sắp xếp mới nhất -> gọi song song `syncSingleShipmentFromGHN` (thuộc UC-72) -> trả về danh sách vận đơn.
 */
export const getShipmentsByOrderId = async (user, orderType, orderId) => {
  await fetchOrderAndValidateScope(user, orderType, orderId);

  const shipments = await OrderShipment.find({ orderType, orderId })
    .sort({ createdAt: -1 })
    .populate({ path: 'createdBy', select: 'FullName Email' });

  // Tự động đồng bộ các đơn đang trong hành trình trực tiếp từ GHN
  const syncTargets = shipments.filter(
    (s) => s.trackingCode && ['preparing', 'shipped'].includes(s.shipmentStatus)
  );
  if (syncTargets.length > 0) {
    const synced = await Promise.all(
      syncTargets.map((s) => syncSingleShipmentFromGHN(s).catch(() => null))
    );
    synced.forEach((updated) => {
      if (!updated?._id) return;
      const idx = shipments.findIndex((s) => String(s._id) === String(updated._id));
      if (idx === -1) return;
      const prevCreator = shipments[idx]?.createdBy;
      const plainUpdated = updated.toObject ? updated.toObject() : updated;
      shipments[idx] = prevCreator?.FullName && !plainUpdated.createdBy?.FullName
        ? { ...plainUpdated, createdBy: prevCreator }
        : plainUpdated;
    });
  }

  return shipments.map((s) => (s.toObject ? s.toObject() : s));
};

// ============================================================================
// 3. XỬ LÝ ĐỒNG BỘ TRẠNG THÁI & WEBHOOK (WEBHOOK & EVENT SYNCHRONIZATION)
// ============================================================================

/**
 * Đồng bộ trạng thái vận đơn hoàn trả đơn mua sang SalesOrder & SalesReturn.
 * Export để `shipperService.updateManualShipmentStatus` tái sử dụng không bị lặp code.
 */
export { syncSalesReturnShipmentStatus, updateOrderStatusOnCancelled };

/**
 * Tự động cập nhật trạng thái đơn thuê / đơn bán khi bưu tá giao hàng thành công.
 * Export để cả webhook GHN lẫn `shipperService` dùng chung một nguồn sự thật.
 */
export const updateOrderStatusOnDelivered = async (shipment, actionTime) =>
  handleDeliveredOrderSync(shipment, actionTime, recordSalesDelivery);

/**
 * 6. Xử lý tín hiệu Webhook từ GHN
 */
export const processGHNWebhook = async (payload = {}, secretKey = '', options = {}) => {
  const isSimulated = Boolean(options.skipVerifyBack || payload.isSimulated);

  const expectedSecret = getWebhookSecret();
  if (!isSimulated && expectedSecret && secretKey !== expectedSecret) {
    return {
      success: false,
      message: 'Xác thực Webhook thất bại: Secret Key không hợp lệ hoặc bị thiếu',
    };
  }

  const { order_code, status, time, reason, fee, evidenceImage, failReason } = payload;

  if (!order_code) {
    return { success: false, message: 'Thiếu mã order_code trong payload' };
  }

  const shipment = await OrderShipment.findOne({ trackingCode: order_code });
  if (!shipment) {
    return { success: false, message: 'Không tìm thấy vận đơn để cập nhật' };
  }

  if (shipment.isSimulated) {
    throw fail(
      'Vận đơn mô phỏng trả hàng phải được cập nhật trong cửa sổ trả hàng.',
      409
    );
  }

  const mapped = mapGhnStatus(status, shipment.shipmentType);

  if (
    isSimulated &&
    shipment.orderType === 'sale' &&
    shipment.shipmentType === 'outbound' &&
    ['shipped', 'delivered'].includes(mapped.internalStatus) &&
    !await SalesOrder.exists({
      _id: shipment.orderId,
      'packingVideo.publicId': { $type: 'string' },
    })
  ) {
    throw fail(
      'Chi nhánh phải tải video đóng hàng ở mục 5 trước khi giao hàng.',
      422
    );
  }

  const actionTime = time ? new Date(time) : new Date();

  // 1. Rollback Guard & Terminal Guard
  const STATUS_RANK = { preparing: 1, shipped: 2, failed: 2, delivered: 3, cancelled: 3 };
  const TERMINAL_STATUSES = new Set(['delivered', 'cancelled']);

  const currentRank = STATUS_RANK[shipment.shipmentStatus] ?? 0;
  const incomingRank = STATUS_RANK[mapped.internalStatus] ?? 0;

  if (isSimulated) {
    assertValidSimulatedTransition(shipment.shipmentStatus, mapped.internalStatus);
  } else {
    if (TERMINAL_STATUSES.has(shipment.shipmentStatus)) {
      return {
        success: true,
        message: `Bỏ qua webhook: đơn đã ở trạng thái cuối [${shipment.shipmentStatus}]`,
      };
    }

    if (incomingRank < currentRank) {
      return {
        success: true,
        message: `Bỏ qua webhook: trạng thái hiện tại [${shipment.shipmentStatus}] cao hơn trạng thái mới [${mapped.internalStatus}]`,
      };
    }
  }

  // 2. State Machine Rule: Không cho phép chuyển từ 'preparing' thẳng lên 'delivered'
  // mà không qua xác minh ngược trực tiếp với GHN API (bỏ qua nếu là sự kiện mô phỏng)
  if (!isSimulated && shipment.shipmentStatus === 'preparing' && mapped.internalStatus === 'delivered') {
    try {
      const verifyShopId = payload.shop_id || payload.shopId || (await resolveShipmentGhnShopId(shipment));
      const ghnDetail = await ghnService.getGHNOrderDetail(order_code, verifyShopId);
      if (!ghnDetail || !['delivered'].includes(ghnDetail.status)) {
        return {
          success: false,
          message: 'Từ chối cập nhật: Trạng thái trên GHN API không xác nhận đơn đã delivered',
        };
      }
    } catch {
      return {
        success: false,
        message: 'Từ chối cập nhật: Không thể xác minh trạng thái đơn với GHN API',
      };
    }
  }

  // Idempotency: tránh ghi nhận trùng cùng trạng thái trong 2 phút (chỉ áp dụng Webhook thực tế)
  const isDuplicate =
    !isSimulated &&
    shipment.statusHistory.some(
      (entry) =>
        entry.ghnStatus === status &&
        Math.abs(new Date(entry.timestamp).getTime() - actionTime.getTime()) < 120000
    );

  if (isDuplicate) {
    return { success: true, message: 'Sự kiện trùng lặp đã được ghi nhận trước đó' };
  }

  const previousStatus = shipment.shipmentStatus;
  const setFields = {
    shipmentStatus: mapped.internalStatus,
    lastSyncedAt: new Date(),
  };
  if (fee && typeof fee.total === 'number') {
    setFields.shippingFee = fee.total;
  }
  if (mapped.internalStatus === 'shipped' && !shipment.shippedAt) {
    setFields.shippedAt = actionTime;
  }
  if (mapped.internalStatus === 'delivered') {
    if (!shipment.deliveredAt) setFields.deliveredAt = actionTime;
    if (evidenceImage) setFields.deliveryProofImage = evidenceImage;
  }
  if (mapped.internalStatus === 'failed' && (failReason || reason)) {
    setFields.failureReason = failReason || reason;
  }
  if (mapped.internalStatus === 'cancelled' && reason) {
    setFields.cancellationReason = reason;
  }

  const displayReason = stripInternalReasonTags(failReason || reason || '');

  let finalDescription = mapped.description;
  if (mapped.internalStatus === 'failed' && displayReason) {
    finalDescription = `${shipment.shipmentType === 'return' ? 'Thu hồi thất bại' : 'Giao hàng thất bại'}: ${displayReason}`;
  } else if (displayReason && !displayReason.includes(mapped.description)) {
    finalDescription = `${mapped.description} (${displayReason})`;
  }

  const historyEntry = {
    status: mapped.internalStatus,
    ghnStatus: status,
    description: finalDescription,
    timestamp: actionTime,
    evidenceImage: evidenceImage || null,
    failReason: failReason || (mapped.internalStatus === 'failed' ? displayReason || null : null),
  };

  // Chốt CAS trạng thái vận đơn trước khi đồng bộ sang đơn hàng; hoàn tác bù trừ nếu đồng bộ giao hàng thất bại.
  const { updated: updatedShipment, conflicted } = await executeShipmentTransitionCas({
    shipment,
    previousStatus,
    nextStatus: mapped.internalStatus,
    setFields,
    historyEntry,
    actionTime,
    onDelivered: updateOrderStatusOnDelivered,
  });

  if (conflicted || !updatedShipment) {
    if (isSimulated) {
      throw fail('Trạng thái vận đơn vừa thay đổi bởi thao tác khác, vui lòng tải lại trang.', 409);
    }
    return {
      success: true,
      message: 'Bỏ qua webhook: trạng thái vận đơn vừa thay đổi bởi luồng khác',
    };
  }

  // Kích hoạt cập nhật trạng thái đơn hàng theo bước vận đơn
  if (mapped.internalStatus === 'shipped') {
    await syncSalesOutboundShippedStatus(updatedShipment, actionTime);
    await syncSalesReturnShipmentStatus(updatedShipment, 'shipped');
  } else if (mapped.internalStatus === 'cancelled') {
    await updateOrderStatusOnCancelled(updatedShipment, actionTime);
  }

  return { success: true, message: 'Webhook đã được xử lý thành công', shipment: updatedShipment };
};

// Nghiệp vụ riêng cho Shipper (listShipperShipments, updateManualShipmentStatus) đã tách sang `services/shipper/shipperService.js`.
