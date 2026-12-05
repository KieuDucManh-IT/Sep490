/**
 * Shipper Portal Controller
 * Tiếp nhận các HTTP request dành riêng cho role `shipper` (tách khỏi controller của Branch Manager).
 */

import { uploadToCloudinary } from '../../config/cloudinary.js';
import { handleShippingHttpError } from '../../services/shipping/shipmentHelpers.js';
import { notifyCustomerOnShipmentStatusChange } from '../../services/shipping/shipmentNotificationHelper.js';
import * as shipperService from '../../services/shipper/shipperService.js';

/** GET /api/shipper/shipments — Lấy danh sách vận đơn toàn hệ thống (đã lọc bỏ dữ liệu tài chính). */
export const listShipperShipmentsHandler = async (req, res, next) => {
  try {
    const data = await shipperService.listShipperShipments(req.query || {});
    return res.json({ success: true, data });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

/** POST /api/shipper/ghn/simulate — Cập nhật tiến trình vận đơn GHN theo từng bước hợp lệ. */
export const simulateGhnHandler = async (req, res, next) => {
  try {
    const result = await shipperService.simulateGhnShipmentTransition(req.user, req.body || {});
    return res.json({
      success: true,
      message: `Cập nhật trạng thái [${req.body?.ghnStatus}] hoàn tất`,
      data: result,
    });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

/** PUT /api/shipper/shipments/:id/manual-status — Cập nhật trạng thái vận đơn thủ công theo FSM. */
export const updateManualStatusHandler = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { newStatus, reason } = req.body || {};
    const result = await shipperService.updateManualShipmentStatus(req.user, id, newStatus, reason);
    if (result) {
      notifyCustomerOnShipmentStatusChange(result, newStatus, { reason })
        .catch((err) => console.error('[Notification] Lỗi thông báo cập nhật vận đơn:', err.message));
    }
    return res.json({
      success: true,
      message: `Cập nhật trạng thái vận đơn thành công: [${newStatus}]`,
      data: result,
    });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

/** POST /api/shipper/upload-proof — Tải ảnh minh chứng giao/nhận hàng lên Cloudinary. */
export const uploadProofHandler = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn file hình ảnh' });
    }
    const uploaded = await uploadToCloudinary(
      req.file.buffer,
      { folder: 'vestora/shipping/proofs', resource_type: 'image' },
      req.file.mimetype || 'image/jpeg'
    );
    return res.json({
      success: true,
      imageUrl: uploaded.secure_url || uploaded.url,
    });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

/** POST /api/shipper/rental-returns/:id/simulate — Cập nhật vận đơn thu hồi đồ thuê nội bộ. */
export const simulateRentalReturnHandler = async (req, res, next) => {
  try {
    const data = await shipperService.simulateReturnProgress(
      req.user,
      req.params.id,
      req.body?.newStatus
    );
    return res.json({ success: true, data });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

/** POST /api/shipper/sales-orders/:id/return-simulate — Cập nhật vận đơn hoàn hàng mua nội bộ. */
export const simulateSalesReturnHandler = async (req, res, next) => {
  try {
    const data = await shipperService.advanceSalesReturn(
      req.user,
      req.params.id,
      req.body?.newStatus
    );
    return res.json({ success: true, data });
  } catch (error) {
    handleShippingHttpError(error, res, next);
  }
};

