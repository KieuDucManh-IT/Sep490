export const RENTAL_STATUS_MAP = {
  requested: { text: 'Chờ duyệt', chipClass: 'draft' },
  draft: { text: 'Đơn mới', chipClass: 'draft' },
  awaiting_stock: { text: 'Đang gom hàng', chipClass: 'processing' },
  confirmed: { text: 'Chờ giao hàng', chipClass: 'confirmed' },
  renting: { text: 'Đang cho thuê', chipClass: 'renting' },
  partially_returned: { text: 'Trả một phần', chipClass: 'partially_returned' },
  returned: { text: 'Đã trả đồ hoàn tất', chipClass: 'returned' },
  overdue: { text: 'Quá hạn hoàn trả', chipClass: 'overdue' },
  cancelled: { text: 'Đã hủy', chipClass: 'cancelled' },
};

export const SALES_STATUS_MAP = {
  requested: { text: 'Chờ duyệt', chipClass: 'draft' },
  draft: { text: 'Đơn mới', chipClass: 'draft' },
  awaiting_stock: { text: 'Đang gom hàng', chipClass: 'processing' },
  confirmed: { text: 'Chờ đóng gói', chipClass: 'confirmed' },
  processing: { text: 'Đang chuẩn bị hàng', chipClass: 'processing' },
  shipped: { text: 'Đang giao hàng', chipClass: 'processing' },
  completed: { text: 'Giao hàng thành công', chipClass: 'completed' },
  cancelled: { text: 'Đã hủy', chipClass: 'cancelled' },
};

export const DEPOSIT_STATUS_MAP = {
  pending: { text: 'Chưa đặt cọc', chipClass: 'pending' },
  held: { text: 'Đang giữ tiền cọc', chipClass: 'completed' },
  refunded: { text: 'Đã hoàn trả tiền cọc', chipClass: 'processing' },
  partially_refunded: { text: 'Đã hoàn cọc một phần', chipClass: 'partially_returned' },
  partially_deducted: { text: 'Trừ cọc do lỗi/hỏng', chipClass: 'pending' },
  forfeited: { text: 'Khấu trừ toàn bộ cọc', chipClass: 'cancelled' },
};

export const PAYMENT_STATUS_MAP = {
  unpaid: { text: 'Chưa thanh toán', chipClass: 'cancelled' },
  partial: { text: 'Thanh toán một phần', chipClass: 'pending' },
  paid: { text: 'Đã thanh toán đủ', chipClass: 'completed' },
  refunded: { text: 'Đã hoàn lại tiền', chipClass: 'processing' },
  partially_refunded: { text: 'Đã hoàn tiền một phần', chipClass: 'partially_returned' },
};

/**
 * Format currency strictly in VND (e.g. "1.500.000 VND")
 */
export const formatCurrency = (val) => {
  const num = Number(val || 0);
  const formatted = new Intl.NumberFormat('vi-VN').format(isNaN(num) ? 0 : num);
  return `${formatted} VND`;
};

/**
 * Format date in standard friendly Vietnamese format
 */
export const formatDate = (dateStr) => {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

/**
 * Format date only (DD/MM/YYYY) for rental start/due dates without misleading UTC hours
 */
export const formatDateOnly = (dateStr) => {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
};

/**
 * Format rental period in friendly Vietnamese date range
 */
export const formatPeriod = (start, due) => {
  if (!start && !due) return 'Chưa ấn định';
  /**
   * Định dạng ngày bắt đầu theo ngày và tháng Việt Nam hoặc trả về dấu gạch ngang.
   */
  const formatSingle = (val) => {
    if (!val) return '—';
    const d = new Date(val);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
  };
  /**
   * Định dạng ngày kết thúc đầy đủ ngày tháng năm theo chuẩn Việt Nam.
   */
  const formatEnd = (val) => {
    if (!val) return '—';
    const d = new Date(val);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };
  return `${formatSingle(start)} → ${formatEnd(due)}`;
};

/**
 * Cắt ngắn chuỗi văn bản vượt quá độ dài tối đa và nối thêm dấu ba chấm.
 */
export const truncateText = (val, maxLength = 24) => {
  const text = String(val ?? '');
  if (!text || text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}...`;
};

/**
 * Kiểm tra đơn hàng đã được duyệt, sẵn sàng bàn giao và không bị trì hoãn khóa hàng để chuẩn bị.
 */
export function canPrepareOrder(order) {
  return order.approvalDecision === 'accepted' && order.fulfillmentPhase === 'ready_for_handover'
    && order.fulfillment?.lockPhase !== 'deferred' && order.canPrepare !== false
    && ['confirmed', 'processing'].includes(order.orderStatus || order.rentalStatus);
}

/**
 * Xác minh lại trạng thái mới nhất của đơn từ máy chủ trước khi cho phép in phiếu.
 */
export async function printCheckedOrder({ order, orderId, load, onAction, setDetailData, setError }) {
  const status = order.orderStatus || order.rentalStatus;
  if (['shipped', 'ready_to_ship', 'renting', 'overdue', 'partially_returned', 'returned', 'completed'].includes(status)) {
    return onAction('print', order);
  }
  if (!canPrepareOrder(order)) return;
  try {
    const response = await load(orderId);
    const current = response?.data?.order || response?.data;
    if (!response?.success || !current || String(current._id) !== String(orderId)) {
      setError('Không thể kiểm tra lại đơn trước khi in.');
      return;
    }
    setDetailData(response.data);
    if (canPrepareOrder(current)) onAction('print', current);
    else onAction('updated');
  } catch (err) {
    setError(err.message || 'Không thể kiểm tra lại đơn trước khi in.');
  }
}

/**
 * Trả về nhãn giai đoạn xử lý đơn mua hiển thị cho khách hàng theo trạng thái hoàn tất.
 */
export function customerSalePhase(order) {
  const status = order.customerStatus?.id || order.orderStatus;
  if (status === 'cancelled') return 'Đã hủy';
  if (status === 'requested') return 'Đang chờ cửa hàng xác nhận';
  if (!['awaiting_stock', 'confirmed'].includes(status)) return null;
  if (order.fulfillmentPhase === 'ready_for_handover') return 'Sẵn sàng chuẩn bị hàng';
  if (order.fulfillmentPhase === 'awaiting_consolidation' || status === 'awaiting_stock') return 'Đang gom hàng';
  return null;
}

/**
 * Tạo chuỗi mô tả phương thức thanh toán kết hợp trạng thái thu tiền của đơn bán.
 */
export function customerSalePayment(order) {
  const method = { wallet: 'Ví Vestora', cod: 'COD', bank_transfer: 'Chuyển khoản', cash: 'Tiền mặt' }[order.paymentMethod]
    || 'Thanh toán';
  const state = { unpaid: 'Chưa thu tiền', paid: 'Đã thanh toán', partial: 'Đã thu một phần',
    partially_refunded: 'Đã hoàn một phần', refunded: 'Đã hoàn tiền' }[order.paymentStatus];
  return state ? method + ' · ' + state : method;
}

/**
 * Xác định nhãn và màu sắc trạng thái hiển thị thông minh đồng bộ giữa Khách hàng và Branch Manager
 * Tự động cập nhật theo trạng thái vận đơn GHN (Chờ lấy hàng, Đang giao hàng, Đang thuê, Đã hoàn tất, Đã hủy)
 */
export const resolveOrderDisplayStatus = (order, type = 'rental', isBranch = false) => {
  if (!order) return { text: 'Chưa rõ', chipClass: 'draft' };

  const isSale = type === 'sale' || Boolean(order.orderStatus && !order.rentalStatus);
  const currentStatus = isSale ? (order.orderStatus || order.status) : (order.rentalStatus || order.status);
  const dueRaw = order.dueDate || order.rentalEndDate;
  const dueMs = dueRaw ? new Date(dueRaw).getTime() : NaN;
  const isOverdueRental =
    !isSale &&
    (currentStatus === 'overdue' ||
      (['renting', 'partially_returned'].includes(currentStatus) &&
        Number.isFinite(dueMs) &&
        dueMs < Date.now()));
  if (isSale) {
    const returnStates = {
      requested: {
        text: 'Chờ lấy hàng trả',
        chipClass: 'confirmed',
      },
      returning: {
        text: 'Đang chuyển hàng trả về shop',
        chipClass: 'processing',
      },
      received: {
        text: 'Đã về shop, chờ nghiệm thu',
        chipClass: 'processing',
      },
      completed: {
        text: 'Đã trả hàng hoàn tất',
        chipClass: 'returned',
      },
    };

    if (returnStates[order.returnStatus]) {
      return returnStates[order.returnStatus];
    }
  }
  // Ưu tiên kết quả nghiệm thu hoặc hủy ở cấp đơn hàng.
  if (!isSale && currentStatus === 'returned') {
    return RENTAL_STATUS_MAP.returned;
  }
  if (currentStatus === 'cancelled') {
    return { text: 'Đã hủy', chipClass: 'cancelled' };
  }

  // Approval and stock collection precede the delivery lifecycle.
  if (currentStatus === 'requested') {
    return isBranch
      ? RENTAL_STATUS_MAP.requested
      : { ...RENTAL_STATUS_MAP.requested, text: 'Đang chờ cửa hàng xác nhận' };
  }
  if (isBranch && currentStatus === 'confirmed' && !order.shipments?.some(s => ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus))) {
    if (canPrepareOrder(order)) return { text: 'Sẵn sàng chuẩn bị', chipClass: 'confirmed' };
    if (order.fulfillment?.lockPhase === 'deferred') return { text: 'Chờ khóa hàng', chipClass: 'processing' };
    return { text: 'Chưa sẵn sàng', chipClass: 'draft' };
  }
  if (isSale && currentStatus === 'awaiting_stock') return { text: 'Đang gom hàng', chipClass: 'processing' };
  if (!isSale && currentStatus === 'awaiting_stock') {
    if (isBranch && order.fulfillment?.approvedAt && !order.fulfillment?.requestStatus) {
      return { ...RENTAL_STATUS_MAP.awaiting_stock, text: 'Chờ gửi yêu cầu gom' };
    }
    return RENTAL_STATUS_MAP.awaiting_stock;
  }

  // 1. Vận đơn đang trong hành trình giao nhận thực tế (chỉ xét: preparing, shipped, delivered)
  // Ưu tiên hiển thị theo vận đơn return đang active, hoặc vận đơn active mới nhất
  const allShipments = Array.isArray(order.shipments)
    ? order.shipments
    : (order.shipment ? [order.shipment] : []);

  const activeShipments = allShipments
    .filter((s) => {
      if (!s || !['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus)) return false;
      if (s.shipmentType === 'return' && s.settled) return false;
      if (
        !isSale &&
        (currentStatus === 'partially_returned' || isOverdueRental) &&
        s.shipmentType !== 'return' &&
        s.shipmentStatus === 'delivered'
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      // Ưu tiên vận đơn return đang active trong quá trình thu hồi đồ
      const aIsReturn = a.shipmentType === 'return';
      const bIsReturn = b.shipmentType === 'return';
      if (aIsReturn && !bIsReturn) return -1;
      if (!aIsReturn && bIsReturn) return 1;
      return (new Date(b.createdAt || b.updatedAt || 0).getTime() || 0) -
        (new Date(a.createdAt || a.updatedAt || 0).getTime() || 0);
    });

  const activeShipment = activeShipments[0];

  if (activeShipment) {
    const isReturn = activeShipment.shipmentType === 'return';

    if (activeShipment.shipmentStatus === 'shipped') {
      return {
        text: isReturn
          ? (isBranch ? 'Đang thu hồi về shop' : 'Đang chuyển về cửa hàng')
          : (isBranch ? 'Đang giao hàng' : 'Đang Giao Hàng'),
        chipClass: 'processing',
      };
    }

    if (activeShipment.shipmentStatus === 'delivered') {
      if (isReturn) {
        return {
          text: 'Đã về shop, chờ nghiệm thu',
          chipClass: 'warning',
        };
      }
      if (isSale) {
        return {
          text: isBranch ? 'Giao hàng thành công' : 'Đã Hoàn Tất',
          chipClass: 'completed',
        };
      }
      return {
        text: isBranch ? 'Đang cho thuê' : 'Đang Thuê',
        chipClass: 'renting',
      };
    }

    if (activeShipment.shipmentStatus === 'preparing') {
      return {
        text: isReturn
          ? (isBranch ? 'Chờ lấy hàng thu hồi' : 'Chờ shipper lấy đồ trả')
          : (isBranch ? 'Chờ lấy hàng' : 'Chờ Lấy Hàng'),
        chipClass: 'confirmed',
      };
    }
  }

  // 2. Chỉ hiển thị "Đã hủy" khi chính đơn hàng bị hủy ở cấp đơn hàng
  if (currentStatus === 'cancelled') {
    return {
      text: 'Đã hủy',
      chipClass: 'cancelled',
    };
  }

  // 4. Trạng thái vòng đời của đơn thuê / đơn mua khi không có vận đơn đang active
  if (!isSale) {
    if (isOverdueRental) {
      return {
        text: isBranch ? 'Quá hạn hoàn trả' : 'Quá Hạn Trả',
        chipClass: 'overdue',
      };
    }
    if (currentStatus === 'renting') {
      return {
        text: isBranch ? 'Đang cho thuê' : 'Đang Thuê',
        chipClass: 'renting',
      };
    }
    if (currentStatus === 'partially_returned') {
      return {
        text: 'Trả một phần',
        chipClass: 'partially_returned',
      };
    }
    // Mặc định cho confirmed hoặc draft
    return {
      text: isBranch ? 'Chờ giao hàng' : 'Chờ Giao Hàng',
      chipClass: 'confirmed',
    };
  }

  // Đối với đơn bán (Sale)
  if (currentStatus === 'completed') {
    return {
      text: isBranch ? 'Giao hàng thành công' : 'Đã Hoàn Tất',
      chipClass: 'completed',
    };
  }
  if (currentStatus === 'shipped') {
    return {
      text: isBranch ? 'Đang giao hàng' : 'Đang Giao Hàng',
      chipClass: 'processing',
    };
  }
  if (currentStatus === 'processing') {
    return {
      text: isBranch ? 'Đang chuẩn bị hàng' : 'Đang Chuẩn Bị',
      chipClass: 'processing',
    };
  }
  return {
    text: isBranch ? 'Chờ đóng gói' : 'Đã Xác Nhận',
    chipClass: 'confirmed',
  };
};

/** Trích xuất lý do hủy đơn từ field riêng, ghi chú đơn hoặc vận đơn đã hủy. */
export const extractOrderCancelReason = (order, shipments = []) => {
  if (order?.cancelReason && String(order.cancelReason).trim()) {
    return String(order.cancelReason).trim();
  }
  const note = String(order?.note || '');
  const rentalMatch = note.match(/Hủy đơn:\s*([^;]+)/);
  if (rentalMatch?.[1]?.trim()) {
    return rentalMatch[1].trim();
  }
  const ghnMatch = note.match(/\[Hủy vận đơn GHN:\s*([^\]]+)\]/);
  if (ghnMatch?.[1]?.trim()) {
    return ghnMatch[1].trim();
  }
  const cancelledShip = (Array.isArray(shipments) ? shipments : []).find(
    (s) => s?.shipmentStatus === 'cancelled' && s?.cancellationReason
  );
  return cancelledShip?.cancellationReason ? String(cancelledShip.cancellationReason).trim() : '';
};
