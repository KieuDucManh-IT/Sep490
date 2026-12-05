import { OrderShipment } from '../../models/sale&rental/OrderShipment.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import * as ghnService from './ghnService.js';
import { mapGhnStatus } from './ghnStatusMapper.js';
import { recordSalesDelivery } from '../sale&rental/salesOrderService.js';
import {
  syncSalesOutboundShippedStatus,
  syncSalesReturnShipmentStatus,
  handleDeliveredOrderSync,
  updateOrderStatusOnCancelled,
  executeShipmentTransitionCas,
  resolveShipmentGhnShopId,
} from './shipmentHelpers.js';

const delay = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Đồng bộ một vận đơn trực tiếp từ GHN vào MongoDB.
 * @param {string|Object} trackingCodeOrShipment
 * @param {boolean} force
 */
export const syncSingleShipmentFromGHN = async (
  trackingCodeOrShipment,
  force = false
) => {
  try {
    let shipment = null;

    if (typeof trackingCodeOrShipment === 'string') {
      const code = trackingCodeOrShipment.trim();

      shipment = await OrderShipment.findOne({
        $or: [
          { trackingCode: code },
          { orderCode: code },
        ],
      }).sort({ createdAt: -1 });
    } else if (
      trackingCodeOrShipment &&
      trackingCodeOrShipment._id
    ) {
      shipment = await OrderShipment.findById(
        trackingCodeOrShipment._id
      );
    }

    if (!shipment || !shipment.trackingCode) {
      return shipment;
    }

    if (shipment.isSimulated) {
      return shipment;
    }

    // Tránh gửi request liên tục nếu vừa đồng bộ trong 3 giây.
    if (
      !force &&
      shipment.lastSyncedAt &&
      Date.now() -
        new Date(shipment.lastSyncedAt).getTime() <
        3000
    ) {
      return shipment;
    }

    // Không gọi GHN đối với mã nội bộ hoặc mã thử nghiệm.
    if (
      shipment.trackingCode.startsWith('TRK-') ||
      shipment.trackingCode.startsWith('SHP-')
    ) {
      await OrderShipment.updateOne(
        { _id: shipment._id },
        {
          $set: {
            shipmentStatus: 'cancelled',
            lastSyncedAt: new Date(),
          },
          $push: {
            statusHistory: {
              status: 'cancelled',
              description: 'Vận đơn nội bộ/thử nghiệm đã hủy',
              timestamp: new Date(),
            },
          },
        }
      );

      shipment.shipmentStatus = 'cancelled';
      shipment.lastSyncedAt = new Date();

      return shipment;
    }

    const branchShopId = await resolveShipmentGhnShopId(shipment);
    let ghnData;

    try {
      ghnData = await ghnService.getGHNOrderDetail(
        shipment.trackingCode,
        branchShopId
      );
    } catch (apiErr) {
      const lowerMsg = String(apiErr?.message || '').toLowerCase();
      const missingShopContext = !branchShopId && Boolean(shipment.fromShopId || shipment.fromLocationId);

      const isNotFound =
        lowerMsg.includes('không tồn tại') ||
        lowerMsg.includes('không tìm thấy') ||
        (!missingShopContext && lowerMsg.includes('tenant_order_detail')) ||
        lowerMsg.includes('order not found');

      if (isNotFound) {
        const now = new Date();
        const notFoundRes = await OrderShipment.updateOne(
          { _id: shipment._id, shipmentStatus: shipment.shipmentStatus },
          {
            $set: {
              shipmentStatus: 'cancelled',
              cancelledAt: shipment.cancelledAt || now,
              lastSyncedAt: now,
            },
            $push: {
              statusHistory: {
                status: 'cancelled',
                description:
                  'Đơn hàng không tồn tại trên hệ thống GHN',
                timestamp: now,
              },
            },
          }
        );

        if ((notFoundRes?.matchedCount ?? 1) === 1) {
          shipment.shipmentStatus = 'cancelled';
          shipment.cancelledAt = shipment.cancelledAt || now;
          shipment.lastSyncedAt = now;
          await updateOrderStatusOnCancelled(shipment);
        }

        return shipment;
      }

      // Lỗi tạm thời: cập nhật thời điểm đồng bộ để tránh gọi dồn.
      await OrderShipment.updateOne(
        { _id: shipment._id },
        {
          $set: {
            lastSyncedAt: new Date(),
          },
        }
      );

      return shipment;
    }

    if (!ghnData || !ghnData.status) {
      await OrderShipment.updateOne(
        { _id: shipment._id },
        {
          $set: {
            lastSyncedAt: new Date(),
          },
        }
      );

      return shipment;
    }

    const mapped = mapGhnStatus(ghnData.status, shipment.shipmentType);
    let hasChanged = false;

    // Không để dữ liệu GHN kéo lùi trạng thái đang có trong DB.
    const STATUS_RANK = {
      preparing: 1,
      shipped: 2,
      failed: 2,
      delivered: 3,
      cancelled: 3,
    };

    const currentRank =
      STATUS_RANK[shipment.shipmentStatus] ?? 0;

    const incomingRank =
      STATUS_RANK[mapped.internalStatus] ?? 0;

    if (incomingRank < currentRank) {
      await OrderShipment.updateOne(
        { _id: shipment._id },
        {
          $set: {
            lastSyncedAt: new Date(),
          },
        }
      );

      return shipment;
    }

    // Nếu vừa có cập nhật trong 10 phút và GHN không có
    // trạng thái cao hơn thì không ghi đè bằng polling.
    const recentHistory =
      shipment.statusHistory?.[
        shipment.statusHistory.length - 1
      ];

    if (
      recentHistory &&
      incomingRank <= currentRank &&
      Date.now() -
        new Date(recentHistory.timestamp || 0).getTime() <
        600000
    ) {
      await OrderShipment.updateOne(
        { _id: shipment._id },
        {
          $set: {
            lastSyncedAt: new Date(),
          },
        }
      );

      return shipment;
    }

    const previousStatus = shipment.shipmentStatus;
    const statusChanged = mapped.internalStatus !== previousStatus;
    const now = new Date();
    const actionTime = statusChanged ? now : null;
    const setFields = {
      lastSyncedAt: now,
    };

    if (statusChanged) {
      hasChanged = true;
      setFields.shipmentStatus = mapped.internalStatus;
      if (mapped.internalStatus === 'delivered') {
        setFields.deliveredAt = shipment.deliveredAt || actionTime;
      } else if (mapped.internalStatus === 'shipped') {
        if (!shipment.shippedAt) {
          setFields.shippedAt = actionTime;
        }
      } else if (mapped.internalStatus === 'cancelled') {
        setFields.cancelledAt = shipment.cancelledAt || actionTime;
      }
    }

    if (ghnData.total_fee && typeof ghnData.total_fee === 'number') {
      setFields.shippingFee = ghnData.total_fee;
    }

    if (ghnData.leadtime) {
      const expDate = new Date(ghnData.leadtime * 1000);
      if (!isNaN(expDate.getTime())) {
        setFields.expectedDeliveryTime = expDate;
      }
    }

    // Ghi lịch sử nếu trạng thái mới chưa được lưu gần nhất.
    const lastHistory =
      shipment.statusHistory && shipment.statusHistory.length > 0
        ? shipment.statusHistory[shipment.statusHistory.length - 1]
        : null;

    const historyEntry =
      !lastHistory ||
      lastHistory.status !== mapped.internalStatus ||
      lastHistory.ghnStatus !== ghnData.status
        ? {
            status: mapped.internalStatus,
            ghnStatus: ghnData.status,
            description: mapped.description,
            timestamp: now,
          }
        : null;

    if (historyEntry) {
      hasChanged = true;
    }

    if (!statusChanged) {
      Object.assign(shipment, setFields);
      if (historyEntry && Array.isArray(shipment.statusHistory)) {
        shipment.statusHistory.push(historyEntry);
      }
      try {
        await shipment.save();
      } catch {
        const fallbackUpdate = { $set: setFields };
        if (historyEntry) {
          fallbackUpdate.$push = { statusHistory: historyEntry };
        }
        await OrderShipment.updateOne({ _id: shipment._id }, fallbackUpdate).catch(() => {});
      }
      return shipment;
    }

    const { updated: updatedShipment, conflicted } = await executeShipmentTransitionCas({
      shipment,
      previousStatus,
      nextStatus: mapped.internalStatus,
      setFields,
      historyEntry,
      actionTime,
      onDelivered: (target, at) => handleDeliveredOrderSync(target, at, recordSalesDelivery),
    });

    if (conflicted || !updatedShipment) {
      return null;
    }

    if (mapped.internalStatus === 'shipped') {
      await syncSalesOutboundShippedStatus(updatedShipment, actionTime);
      await syncSalesReturnShipmentStatus(updatedShipment, 'shipped');
    } else if (mapped.internalStatus === 'cancelled') {
      await updateOrderStatusOnCancelled(updatedShipment);
    }

    return updatedShipment;
  } catch {
    return null;
  }
};

/**
 * Quét đối soát các vận đơn đang trong hành trình.
 */
export const syncInFlightShipments = async () => {
  try {
    const thresholdDate = new Date(
      Date.now() - 2 * 60 * 1000
    );

    const inFlightShipments = await OrderShipment.find({
      shipmentStatus: {
        $in: ['preparing', 'shipped'],
      },
      isSimulated: {
        $ne: true,
      },
      trackingCode: {
        $exists: true,
        $ne: '',
        $not: /^(SHP|TRK)-/,
      },
      $or: [
        {
          lastSyncedAt: {
            $lt: thresholdDate,
          },
        },
        {
          lastSyncedAt: null,
        },
      ],
    })
      .sort({ updatedAt: 1 })
      .limit(50);

    if (!inFlightShipments.length) {
      return { synced: 0 };
    }

    let updatedCount = 0;

    for (const shipment of inFlightShipments) {
      const updated = await syncSingleShipmentFromGHN(
        shipment,
        true
      );

      if (updated) {
        updatedCount++;
      }

      // Nghỉ giữa các request để hạn chế rate limit.
      await delay(300);
    }

    return {
      synced: updatedCount,
      totalChecked: inFlightShipments.length,
    };
  } catch (error) {
    return {
      error: error.message,
    };
  }
};

/**
 * Khởi động đồng bộ định kỳ, mặc định mỗi 2 phút.
 */
export const startShipmentSyncJob = (
  intervalMinutes = 2
) => {
  const intervalMs =
    intervalMinutes * 60 * 1000;

  // Chạy lần đầu sau 15 giây khi server khởi động.
  setTimeout(() => {
    syncInFlightShipments().catch(() => {});
  }, 15 * 1000);

  return setInterval(() => {
    syncInFlightShipments().catch(() => {});
  }, intervalMs);
};