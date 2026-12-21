export const SHIPMENT_STATUS_META = {
  preparing: { label: 'Chờ lấy hàng', bg: '#fef3c7', color: '#92400e', border: '#fcd34d', dot: '#d97706' },
  shipped: { label: 'Đang giao hàng', bg: '#dbeafe', color: '#1e40af', border: '#93c5fd', dot: '#2563eb' },
  failed: { label: 'Giao thất bại', bg: '#fee2e2', color: '#991b1b', border: '#fca5a5', dot: '#dc2626' },
  delivered: { label: 'Đã giao thành công', bg: '#dcfce7', color: '#166534', border: '#86efac', dot: '#16a34a' },
  cancelled: { label: 'Đã hủy', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1', dot: '#64748b' },
};

export const FAIL_REASON_PRESETS = [
  'Khách hẹn lại ngày mai',
  'Không liên lạc được người nhận',
  'Khách đổi địa chỉ giao hàng',
  'Khách bận đi công tác',
  'Địa chỉ không tìm thấy',
];

const VALID_GHN_TRANSITIONS = {
  preparing: ['shipped', 'failed', 'cancelled'],
  shipped: ['delivered', 'failed', 'cancelled'],
  failed: ['shipped', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const VALID_LEGACY_TRANSITIONS = {
  preparing: ['shipped'],
  shipped: ['delivered'],
  failed: [],
  delivered: [],
  cancelled: [],
};

const GHN_OUTBOUND_BUTTONS = [
  { key: 'ghn-delivering', ghnStatus: 'delivering', targetStatus: 'shipped', label: 'Đang giao hàng', tone: 'primary' },
  { key: 'ghn-delivered', ghnStatus: 'delivered', targetStatus: 'delivered', label: 'Giao thành công', tone: 'success', requiresProof: true },
  { key: 'ghn-fail', ghnStatus: 'delivery_fail', targetStatus: 'failed', label: 'Giao thất bại', tone: 'warning', requiresFailReason: true },
  { key: 'ghn-cancel', ghnStatus: 'cancel', targetStatus: 'cancelled', label: 'Hủy vận đơn', tone: 'danger' },
];

const GHN_RETURN_BUTTONS = [
  { key: 'ghn-delivering', ghnStatus: 'delivering', targetStatus: 'shipped', label: 'Bưu tá đã lấy hàng', tone: 'primary' },
  { key: 'ghn-delivered', ghnStatus: 'delivered', targetStatus: 'delivered', label: 'Đã giao về shop', tone: 'success', requiresProof: true },
  { key: 'ghn-fail', ghnStatus: 'delivery_fail', targetStatus: 'failed', label: 'Thu hồi thất bại', tone: 'warning', requiresFailReason: true },
  { key: 'ghn-cancel', ghnStatus: 'cancel', targetStatus: 'cancelled', label: 'Hủy vận đơn', tone: 'danger' },
];

const LEGACY_BUTTONS = [
  { key: 'legacy-shipped', targetStatus: 'shipped', label: 'Bưu tá đã lấy đồ', tone: 'primary' },
  { key: 'legacy-delivered', targetStatus: 'delivered', label: 'Đã giao về shop', tone: 'success' },
];

/**
 * Xác định thông báo lý do vô hiệu hóa nút thao tác chuyển trạng thái của vận đơn
 */
function computeDisabledReason({
  allowed,
  missingTracking,
  blockedByPackingVideo,
  blockedByCancelledOrder,
  blockedByClosedOrder,
  shipmentStatus,
}) {
  if (blockedByCancelledOrder) return 'Đơn hàng gốc đã bị hủy, không thể cập nhật vận đơn.';
  if (blockedByClosedOrder) return 'Đơn hàng gốc đã hoàn tất, không thể cập nhật vận đơn.';
  if (missingTracking) return 'Vận đơn chưa có mã trackingCode GHN.';
  if (blockedByPackingVideo) return 'Chưa có video đóng gói — chi nhánh phải tải video trước khi giao hàng.';
  if (!allowed) {
    return ['delivered', 'cancelled'].includes(shipmentStatus)
      ? 'Vận đơn đã hoàn tất hoặc đã hủy, không thể thay đổi thêm.'
      : 'Không thể chuyển về hoặc bỏ qua bước từ trạng thái hiện tại.';
  }
  return '';
}

/**
 * Rải toàn bộ nút chuyển trạng thái thành 1 hàng duy nhất; chỉ sáng active bước kế tiếp hợp lệ (không cho nhảy cóc).
 */
export function getNextShipperActions(shipment = {}) {
  const {
    trackingCode = '',
    shipmentStatus = 'preparing',
    shipmentType = 'outbound',
    orderType = 'rental',
    isSimulated = false,
    hasPackingVideo = true,
    parentOrderStatus = null,
  } = shipment;

  const blockedByCancelledOrder = parentOrderStatus === 'cancelled';
  const blockedByClosedOrder =
    shipmentType === 'outbound' &&
    (orderType === 'sale'
      ? parentOrderStatus === 'completed'
      : ['returned', 'partially_returned'].includes(parentOrderStatus));
  const blockedByParentOrder = blockedByCancelledOrder || blockedByClosedOrder;

  const isDemoFallback = isSimulated && /^GHN-SIM-/i.test(String(trackingCode || '').trim());
  if (isSimulated && !isDemoFallback) {
    const allowedSet = new Set(VALID_LEGACY_TRANSITIONS[shipmentStatus] || []);
    return LEGACY_BUTTONS.map((btn) => {
      const allowed = allowedSet.has(btn.targetStatus);
      return {
        ...btn,
        kind: 'legacy',
        requiresProof: false,
        requiresFailReason: false,
        disabled: blockedByParentOrder || !allowed,
        disabledReason: computeDisabledReason({
          allowed,
          blockedByCancelledOrder,
          blockedByClosedOrder,
          shipmentStatus,
        }),
      };
    });
  }

  const hasTracking = Boolean(String(trackingCode || '').trim());
  const allowedSet = new Set(VALID_GHN_TRANSITIONS[shipmentStatus] || []);
  const missingSalePackingVideo =
    orderType === 'sale' && shipmentType === 'outbound' && hasPackingVideo === false;
  const templates = shipmentType === 'return' ? GHN_RETURN_BUTTONS : GHN_OUTBOUND_BUTTONS;

  return templates.map((btn) => {
    const allowed = allowedSet.has(btn.targetStatus);
    const blockedByPackingVideo =
      missingSalePackingVideo && ['shipped', 'delivered'].includes(btn.targetStatus);
    const disabled = blockedByParentOrder || !hasTracking || !allowed || blockedByPackingVideo;
    return {
      ...btn,
      kind: 'ghn',
      requiresProof: Boolean(btn.requiresProof),
      requiresFailReason: Boolean(btn.requiresFailReason),
      disabled,
      disabledReason: computeDisabledReason({
        allowed,
        missingTracking: !hasTracking,
        blockedByPackingVideo,
        blockedByCancelledOrder,
        blockedByClosedOrder,
        shipmentStatus,
      }),
    };
  });
}
