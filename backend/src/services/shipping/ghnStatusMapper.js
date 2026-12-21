/**
 * GHN Status Mapper & Descriptions
 */

export const GHN_STATUS_MAP = {
  // Chuẩn bị & lấy hàng
  ready_to_pick: {
    internalStatus: 'preparing',
    description: 'Đơn hàng đã tiếp nhận, đang chờ bưu tá GHN đến lấy hàng',
  },
  picking: {
    internalStatus: 'preparing',
    description: 'Bưu tá GHN đang trên đường tới điểm lấy hàng',
  },
  money_collect_picking: {
    internalStatus: 'preparing',
    description: 'Đang tương tác thu tiền người gửi',
  },

  // Đang vận chuyển
  picked: {
    internalStatus: 'shipped',
    description: 'Bưu tá GHN đã lấy hàng thành công và nhập kho',
  },
  storing: {
    internalStatus: 'shipped',
    description: 'Hàng hóa đang được lưu tại kho trung chuyển GHN',
  },
  transporting: {
    internalStatus: 'shipped',
    description: 'Hàng hóa đang được luân chuyển giữa các bưu cục',
  },
  sorting: {
    internalStatus: 'shipped',
    description: 'Đang phân loại bưu kiện tại trung tâm khai thác',
  },
  delivering: {
    internalStatus: 'shipped',
    description: 'Shipper GHN đang trên đường đi giao hàng tới người nhận',
  },
  money_collect_delivering: {
    internalStatus: 'shipped',
    description: 'Đang giao hàng và thu hộ tiền COD',
  },

  // Giao thành công
  delivered: {
    internalStatus: 'delivered',
    description: 'Đơn hàng đã được giao thành công cho người nhận',
  },

  // Thất bại & sự cố
  delivery_fail: {
    internalStatus: 'failed',
    description: 'Giao hàng không thành công (người nhận hẹn lại hoặc không liên lạc được)',
  },
  lost: {
    internalStatus: 'failed',
    description: 'Sự cố thất lạc bưu phẩm trong quá trình vận chuyển',
  },
  damage: {
    internalStatus: 'failed',
    description: 'Hàng hóa bị hư hỏng trong quá trình vận chuyển',
  },

  // Hoàn hàng & Hủy
  waiting_to_return: {
    internalStatus: 'cancelled',
    description: 'Đang chờ xác nhận chuyển hoàn về người gửi',
  },
  return: {
    internalStatus: 'cancelled',
    description: 'Hàng đang được chuyển hoàn về lại kho gửi',
  },
  returned: {
    internalStatus: 'cancelled',
    description: 'Đã hoàn trả hàng về cho người gửi',
  },
  cancel: {
    internalStatus: 'cancelled',
    description: 'Đơn vận chuyển đã được hủy',
  },
};

const RETURN_DESCRIPTIONS = {
  preparing: 'Đã tiếp nhận yêu cầu thu hồi, đang chờ bưu tá GHN đến lấy hàng',
  shipped: 'Bưu tá GHN đã lấy hàng thu hồi, đang chuyển về cửa hàng',
  delivered: 'Đơn hàng thu hồi đã giao về cửa hàng',
  failed: 'Thu hồi hàng không thành công (người gửi hẹn lại hoặc không liên lạc được)',
  cancelled: 'Vận đơn thu hồi đã được hủy',
};

/**
 * Map a raw GHN status code to internal status and friendly text
 * @param {string} ghnStatus - e.g. "ready_to_pick", "delivering", "delivered"
 * @param {string} [shipmentType='outbound'] - `'outbound'` | `'return'` để trả câu chữ đúng chiều giao/thu hồi
 * @returns {{ internalStatus: string, description: string }}
 */
export const mapGhnStatus = (ghnStatus, shipmentType = 'outbound') => {
  const normalized = String(ghnStatus || '').toLowerCase().trim();
  let resolved;

  if (GHN_STATUS_MAP[normalized]) {
    resolved = GHN_STATUS_MAP[normalized];
  } else if (normalized.includes('deliver') && !normalized.includes('fail')) {
    resolved = { internalStatus: 'delivered', description: 'Giao hàng thành công' };
  } else if (normalized.includes('cancel') || normalized.includes('return')) {
    resolved = { internalStatus: 'cancelled', description: 'Đơn vận chuyển đã hủy/hoàn' };
  } else if (normalized.includes('fail')) {
    resolved = { internalStatus: 'failed', description: 'Giao hàng thất bại' };
  } else if (normalized.includes('pick')) {
    resolved = { internalStatus: 'preparing', description: 'Đang chuẩn bị lấy hàng' };
  } else {
    resolved = {
      internalStatus: 'shipped',
      description: `Trạng thái GHN: ${ghnStatus}`,
    };
  }

  if (shipmentType === 'return' && RETURN_DESCRIPTIONS[resolved.internalStatus]) {
    return {
      internalStatus: resolved.internalStatus,
      description: RETURN_DESCRIPTIONS[resolved.internalStatus],
    };
  }
  return resolved;
};

const VALID_SIMULATED_TRANSITIONS = {
  preparing: ['shipped', 'failed', 'cancelled'],
  shipped: ['delivered', 'failed', 'cancelled'],
  failed: ['shipped', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const TERMINAL_STATUSES = new Set(['delivered', 'cancelled']);

/**
 * Kiểm tra tính hợp lệ của bước chuyển trạng thái vận đơn mô phỏng và chặn sửa trạng thái cuối
 */
export const assertValidSimulatedTransition = (currentStatus, nextStatus) => {
  if (TERMINAL_STATUSES.has(currentStatus)) {
    const err = new Error(
      `Vận đơn đã ở trạng thái cuối [${currentStatus}], không thể mô phỏng thay đổi thêm.`
    );
    err.statusCode = 400;
    throw err;
  }
  const allowed = VALID_SIMULATED_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    const err = new Error(
      `Không thể chuyển trạng thái mô phỏng từ [${currentStatus}] sang [${nextStatus}].`
    );
    err.statusCode = 400;
    throw err;
  }
};

