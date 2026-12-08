import Notification from '../../models/system/Notification.js';
import { SalesOrder } from '../../models/sale&rental/SalesOrder.js';
import { RentalOrder } from '../../models/sale&rental/RentalOrder.js';
import { createNotification } from '../system/notificationService.js';

/**
 * Gửi thông báo đến Khách hàng khi trạng thái vận chuyển / giao hàng của đơn thay đổi
 * @param {Object} shipment - Bản ghi OrderShipment
 * @param {string} newStatus - Trạng thái mới: 'preparing', 'shipped', 'delivered', 'failed', 'cancelled'
 * @param {Object} [options]
 * @param {string} [options.ghnStatus] - Mã trạng thái thô từ GHN (ready_to_pick, picking, delivering, delivered,...)
 * @param {string} [options.reason] - Lý do hoặc mô tả bổ sung
 * @param {string} [options.failReason] - Lý do giao thất bại
 * @param {string} [options.description] - Mô tả chi tiết
 */
export const notifyCustomerOnShipmentStatusChange = async (shipment, newStatus, options = {}) => {
  if (!shipment || !shipment.orderId) return;

  // Bỏ qua trạng thái preparing, chỉ thông báo khi đơn thực sự được giao / thay đổi vận chuyển
  if (newStatus === 'preparing') return;

  try {
    const { orderType, orderId, trackingCode, shipmentType = 'outbound' } = shipment;
    const isOutbound = shipmentType === 'outbound';
    const isRental = orderType === 'rental';

    let order = null;
    if (orderType === 'sale') {
      order = await SalesOrder.findById(orderId).select('orderCode customerId').lean();
    } else if (orderType === 'rental') {
      order = await RentalOrder.findById(orderId).select('orderCode customerId').lean();
    }

    if (!order || !order.customerId) return;

    const customerId = order.customerId?._id || order.customerId;
    const orderCode = order.orderCode || shipment.orderCode || 'đơn hàng';
    const displayTracking = trackingCode ? ` (Mã vận đơn: ${trackingCode})` : '';
    const rawReason = options.failReason || options.reason || '';
    const reasonText = rawReason && !/^Cập nhật thủ công/i.test(rawReason) ? rawReason : '';

    let title = '';
    let message = '';

    if (newStatus === 'shipped') {
      title = isOutbound ? 'Đơn hàng đang trên đường giao đến bạn' : 'Kiện hàng hoàn trả đang được vận chuyển';
      message = isOutbound
        ? `Đơn hàng #${orderCode}${displayTracking} đang trên đường giao đến bạn. Hãy chú ý điện thoại để nhận hàng nhé!`
        : `Kiện hàng hoàn trả của đơn #${orderCode}${displayTracking} đang được vận chuyển về showroom.`;
    } else if (newStatus === 'delivered') {
      title = isOutbound ? 'Giao hàng thành công' : 'Showroom đã nhận kiện hàng hoàn trả';
      if (isOutbound) {
        message = isRental
          ? `Đơn thuê #${orderCode} đã được giao thành công đến bạn. Thời gian thuê trang phục bắt đầu tính từ hôm nay. Chúc bạn có trải nghiệm tuyệt vời!`
          : `Đơn mua #${orderCode} đã được giao thành công đến bạn. Cảm ơn bạn đã tin tưởng mua sắm tại VESTORA!`;
      } else {
        message = `Cửa hàng đã nhận được kiện hàng hoàn trả cho đơn #${orderCode}. Showroom sẽ kiểm tra và hoàn tất thủ tục cọc/đổi trả cho bạn.`;
      }
    } else if (newStatus === 'failed') {
      title = isOutbound ? 'Giao hàng không thành công' : 'Lấy hàng hoàn trả không thành công';
      const reasonSuffix = reasonText ? `: ${reasonText}` : '';
      message = isOutbound
        ? `Kiện hàng đơn #${orderCode} chưa thể giao thành công${reasonSuffix}. Đơn vị vận chuyển sẽ liên hệ lại để giao trong lần tới.`
        : `Bưu tá chưa lấy được kiện hàng hoàn trả của đơn #${orderCode}${reasonSuffix}. Vui lòng chú ý điện thoại để bưu tá liên hệ lại.`;
    } else if (newStatus === 'cancelled') {
      title = isOutbound ? 'Vận đơn giao hàng đã bị hủy' : 'Vận đơn thu hồi đã bị hủy';
      const reasonSuffix = reasonText ? `: ${reasonText}` : '';
      message = isOutbound
        ? `Vận đơn ${trackingCode || ''} của đơn hàng #${orderCode} đã bị hủy${reasonSuffix}. Cửa hàng sẽ cập nhật lại thông tin vận chuyển cho bạn.`
        : `Vận đơn thu hồi ${trackingCode || ''} của đơn #${orderCode} đã bị hủy${reasonSuffix}.`;
    }

    if (!title || !message) return;

    // Chặn gửi lặp thông báo cùng tiêu đề trong vòng 20 giây cho cùng 1 đơn hàng
    const duplicate = await Notification.findOne({
      userId: customerId,
      type: 'order_status',
      referenceId: order._id,
      title,
      createdAt: { $gte: new Date(Date.now() - 20000) },
    }).lean();

    if (duplicate) return;

    const tabParam = orderType === 'sale' ? 'sale' : 'rental';
    const link = `/rental-orders?tab=${tabParam}&code=${encodeURIComponent(orderCode)}`;

    await createNotification({
      userId: customerId,
      type: 'order_status',
      title,
      message,
      link,
      referenceType: orderType === 'sale' ? 'SalesOrder' : 'RentalOrder',
      referenceId: order._id,
      metadata: {
        orderCode,
        trackingCode,
        shipmentStatus: newStatus,
        ghnStatus: options.ghnStatus || '',
        shipmentType,
        orderType,
      },
    });
  } catch (err) {
    console.error('[Notification] Lỗi khi tạo thông báo trạng thái vận đơn cho khách:', err.message);
  }
};
