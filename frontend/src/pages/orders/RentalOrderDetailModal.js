import React, { useState, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import {
  User,
  Truck,
  ShieldCheck,
  Printer,
  Search,
  CalendarRange,
  Clock,
  AlertCircle,
  MapPin,
  Phone,
  Mail,
  Store,
} from 'lucide-react';
import { getRentalOrderDetailApi } from '../../services/orderApi';
import {
  formatCurrency,
  formatDate,
  formatDateOnly,
  DEPOSIT_STATUS_MAP,
  PAYMENT_STATUS_MAP,
  canPrepareOrder,
  printCheckedOrder,
  resolveOrderDisplayStatus,
} from './orderUtils';
import {
  ShipmentTrackingTimeline,
  ShipmentCreateModal,
  ShipmentReturnModal,
} from '../shipping';
import { cancelShipmentApi } from '../../services/shippingApi';
import '../../styles/ShopBranches.css';
import '../../styles/OrderMonitoring.css';
import ConsolidationPanel from '../../components/order/ConsolidationPanel';
import RentalFulfillmentPanel from '../../components/order/rental-fulfillment-panel';
import RentalCancellationSummary from '../../components/order/rental-cancellation-summary';
import RentalConsolidationHistory from '../../components/order/rental-consolidation-history';
import {
  RentalReturnWorkflow,
  RentalDeliveryVideos,
} from '../shipping/ShipmentReturnModal';

/**
 * Component modal hiển thị chi tiết đơn thuê, vận đơn, chứng từ giao nhận và quy trình trả đồ.
 */
export default function RentalOrderDetailModal({
  isOpen,
  onClose,
  orderId,
  initialOrder = null,
  isReadOnly = false,
  onAction = () => { },
}) {
  const [loading, setLoading] = useState(false);
  const [detailData, setDetailData] = useState(null);
  const [error, setError] = useState('');
  const [isCreateShipmentOpen, setIsCreateShipmentOpen] = useState(false);
  const [isReturnShipmentOpen, setIsReturnShipmentOpen] = useState(false);
  const [retryShipment, setRetryShipment] = useState(null);
  const [returnFlowOpen, setReturnFlowOpen] = useState(false);
  const [deliveryEvidence, setDeliveryEvidence] = useState(null);

  /**
   * Tải lại thông tin chi tiết đơn thuê mới nhất và báo cập nhật cho danh sách đơn.
   */
  const refetchOrder = () => {
    if (!orderId) return Promise.resolve();
    onAction('updated');
    return getRentalOrderDetailApi(orderId)
      .then((res) => {
        if (res.success && res.data) {
          setDetailData(res.data);
        }
      })
      .catch((err) => {
        console.error('Lỗi làm mới chi tiết đơn thuê:', err?.message || err);
      });
  };

  /**
   * Gửi yêu cầu hủy vận đơn của đơn thuê theo lý do và làm mới chi tiết đơn.
   */
  const handleCancelShipment = async (shipmentId, reason) => {
    try {
      const res = await cancelShipmentApi(shipmentId, reason);
      if (res?.success) {
        refetchOrder();
        return { success: true };
      }
      return { success: false, message: res?.message || 'Không thể hủy vận đơn.' };
    } catch (err) {
      return { success: false, message: err?.message || 'Lỗi khi hủy vận đơn.' };
    }
  };

  useEffect(() => {
    if (!isOpen || !orderId) {
      setDetailData(null);
      setError('');
      return;
    }

    setReturnFlowOpen(false);
    setDeliveryEvidence(null);
    let isMounted = true;
    setLoading(true);
    setError('');

    getRentalOrderDetailApi(orderId)
      .then((res) => {
        if (!isMounted) return;
        if (res.success && res.data) {
          setDetailData(res.data);
        } else {
          setError(res.message || 'Không thể tải chi tiết đơn thuê.');
        }
        setLoading(false);
      })
      .catch((err) => {
        if (isMounted) {
          setError(err.message || 'Không thể tải chi tiết đơn thuê.');
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, orderId]);

  if (!isOpen) return null;

  const order = detailData?.order || detailData || initialOrder || {};
  const customer = order.customerId || order.customerInfo || order.customer || {};
  const customerInfo = Array.isArray(customer.Information) ? customer.Information[0] : (customer.Information || {});
  const customerName = order.shippingAddress?.receiverName || customer.FullName || customer.fullName || customer.name || 'Khách vãng lai';
  const customerPhone = order.shippingAddress?.phone || customerInfo?.Phone || customer.phone || 'Chưa cập nhật';
  const customerEmail = customer.Email || customer.email || '';
  const customerAddress = order.shippingAddress?.street
    ? [order.shippingAddress.street, order.shippingAddress.ward, order.shippingAddress.city].filter(Boolean).join(', ')
    : (order.shippingAddress?.address || customerInfo?.Address || customerInfo?.AddressDetail || customer.address || 'Nhận tại cửa hàng');
  const items = detailData?.items || order.items || initialOrder?.items || [];
  const rawShipments = detailData?.shipments || order.shipments || [];
  const shipments = Array.isArray(rawShipments)
    ? [...rawShipments].sort((a, b) => {
      const timeA = new Date(a.createdAt || a.updatedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.updatedAt || 0).getTime();
      return timeB - timeA; // Vận đơn mới nhất lên trên đầu
    })
    : [];

  const rentalStart = order.startDate || order.rentalStartDate;
  const rentalDue = order.dueDate || order.rentalEndDate;
  const canPrepare = canPrepareOrder(order);
  const showEvidence = canPrepare || ['ready_to_ship', 'shipped', 'renting', 'overdue', 'partially_returned', 'returned', 'completed'].includes(order.rentalStatus);
  const canPrintHandover = !loading && !error && showEvidence;
  /**
   * Kiểm tra trạng thái đơn thuê hợp lệ trước khi kích hoạt thao tác in phiếu bàn giao.
   */
  const printOrder = () => printCheckedOrder({ order, orderId, load: getRentalOrderDetailApi, onAction, setDetailData, setError });
  const actualReturned = order.actualReturnedAt || order.actualReturnDate;
  const isReturned = order.rentalStatus === 'returned';
  const isDepositRefunded = order.depositStatus === 'refunded';

  const statusDef = resolveOrderDisplayStatus(
    { ...order, shipments, shipment: detailData?.shipment || order.shipment },
    'rental',
    !isReadOnly
  );

  const depositDef = DEPOSIT_STATUS_MAP[order.depositStatus] || {
    text: order.depositStatus || 'Chưa đặt cọc',
    chipClass: 'pending',
  };

  const paymentDef = PAYMENT_STATUS_MAP[order.paymentStatus] || {
    text: order.paymentStatus || 'Chưa thanh toán',
    chipClass: 'cancelled',
  };

  const branchName =
    order.locationId?.shopId?.name ||
    order.locationId?.name ||
    order.branchId?.name ||
    order.branchId?.shopName ||
    order.branchName ||
    'Chi nhánh hệ thống';

  if (returnFlowOpen) {
    return (
      <RentalReturnWorkflow
        show
        orderId={orderId}
        readOnly={isReadOnly}
        onClose={() => {
          setReturnFlowOpen(false);
          refetchOrder();
        }}
      />
    );
  }

  const hasReturnActivity =
    ['partially_returned', 'returned'].includes(order.rentalStatus) ||
    shipments.some((s) => s.shipmentType === 'return');
  const canOpenReturnFlow = isReadOnly
    ? hasReturnActivity
    : showEvidence;

  return (
    <>
    <Modal
      show={isOpen}
      onHide={onClose}
      dialogClassName="vestora-modal-dialog"
      centered
      backdrop="static"
      enforceFocus={!isCreateShipmentOpen && !isReturnShipmentOpen}
      animation
      size="lg"
    >
      {/* 1. Modal Header */}
      <div className="vestora-modal-header">
        <div className="modal-header-brand-wrap">
          <div className="modal-header-icon-badge create">
            <CalendarRange size={20} />
          </div>
          <div>
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <h5 className="modal-title-main">
                Đơn Thuê #{order.orderCode || String(order._id || '').slice(-6).toUpperCase()}
              </h5>
              <span className={`order-badge ${statusDef.chipClass}`}>
                <span className="order-badge-dot" />
                {statusDef.text}
              </span>
              <span className={`order-badge ${depositDef.chipClass}`}>
                <ShieldCheck size={12} className="me-1" />
                {depositDef.text}
              </span>
              {isReadOnly ? (
                <span className="order-readonly-badge">
                  <ShieldCheck size={12} />
                  <span>Chỉ xem</span>
                </span>
              ) : (
                <span className="order-active-branch-badge">
                  <MapPin size={12} />
                  <span>{branchName}</span>
                </span>
              )}
            </div>
            <p className="modal-subtitle-text">
              Ngày tạo: {formatDate(order.createdAt)} • Kỳ thuê: {formatDate(rentalStart)} – {formatDate(rentalDue)} • Chi nhánh: {branchName}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="btn-close"
          onClick={onClose}
          aria-label="Đóng"
        />
      </div>

      {/* 2. Modal Body */}
      <div className="vestora-modal-body">
        {loading ? (
          <div className="p-4 text-center">
            <div className="order-skeleton" style={{ height: '70px', marginBottom: '16px' }} />
            <div className="order-skeleton" style={{ height: '140px', marginBottom: '16px' }} />
            <div className="order-skeleton" style={{ height: '90px' }} />
          </div>
        ) : error ? (
          <div className="order-error-banner m-3">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        ) : (
          <>
            {order.requestConfirmation?.paymentConfirmed && ['requested', 'confirmed', 'awaiting_stock'].includes(order.rentalStatus) &&
              <RentalFulfillmentPanel key={order._id} onWait={onClose} order={order} items={items} readOnly={isReadOnly} onUpdated={refetchOrder} />}
            <ConsolidationPanel key={'settle-' + order._id} items={items} orderType="rental" orderId={order._id} status={order.rentalStatus || order.status}
              fulfillment={order.fulfillment}
              required={order.consolidation?.required} allowSettle={!isReadOnly}
              onSettled={refetchOrder} />
            <RentalConsolidationHistory fulfillment={order.fulfillment} />
            <RentalCancellationSummary order={order} />

            {/* Section 1: Khách hàng & Lịch trình thuê */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <User size={16} className="text-primary me-2" />
                  <span>1. Khách Hàng & Thời Gian Thuê</span>
                </span>
                <span className="modal-section-badge">
                  {branchName}
                </span>
              </div>

              <div className="row g-3">
                <div className="col-12 col-md-6 border-end">
                  <div className="small text-muted mb-1">Người nhận</div>
                  <div className="fw-semibold text-dark fs-6">
                    {customerName}
                  </div>
                  <div className="small text-muted d-flex align-items-center gap-1 mt-1">
                    <Phone size={13} />
                    <span>{customerPhone}</span>
                  </div>
                  {customerEmail && (
                    <div className="small text-muted d-flex align-items-center gap-1 mt-1">
                      <Mail size={13} />
                      <span>{customerEmail}</span>
                    </div>
                  )}
                </div>

                <div className="col-12 col-md-6 ps-md-3">
                  <div className="small text-muted mb-1">Địa chỉ giao nhận</div>
                  <div className="d-flex align-items-start gap-2 mb-2">
                    <MapPin size={16} className="text-primary mt-1 flex-shrink-0" />
                    <div className="text-dark fw-medium small">
                      {customerAddress}
                    </div>
                  </div>

                  <div className="d-flex align-items-start gap-2 pt-2 border-top">
                    <Clock size={15} className="text-primary mt-1 flex-shrink-0" />
                    <div>
                      <div className="small">
                        Bắt đầu:{' '}
                        <strong>
                          {rentalStart ? formatDateOnly(rentalStart) : 'Chưa giao đồ'}
                        </strong>
                      </div>
                      <div className="small mt-1">
                        Hạn trả:{' '}
                        <strong className="text-danger">
                          {rentalDue ? formatDateOnly(rentalDue) : 'Chưa ấn định'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {actualReturned && (
                    <div className="small text-success mt-2 pt-2 border-top">
                      Đã trả ngày: {formatDate(actualReturned)}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Section 2: Danh sách trang phục thuê */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <CalendarRange size={16} className="text-primary me-2" />
                  <span>2. Danh Sách Trang Phục Thuê ({items.length})</span>
                </span>
              </div>

              <div className="order-items-table-wrap">
                <table className="order-items-table">
                  <thead>
                    <tr>
                      <th>Sản phẩm / Mẫu đồ</th>
                      <th style={{ width: '90px' }}>Phân loại</th>
                      <th style={{ width: '80px', textAlign: 'center' }}>SL</th>
                      <th style={{ width: '140px', textAlign: 'right' }}>Tiền thuê (VND)</th>
                      <th style={{ width: '140px', textAlign: 'right' }}>Tiền cọc (VND)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center py-3 text-muted">
                          Không có thông tin sản phẩm
                        </td>
                      </tr>
                    ) : (
                      items.map((it, idx) => {
                        const qty = Math.max(1, Number(it.quantity || 1));
                        const unitDaily =
                          it.unitRentalFee ??
                          it.rentalPrice ??
                          it.price ??
                          it.variantId?.productId?.rentalPricePerDay;
                        const rowRentalTotal = it.lineTotal ?? (Number(unitDaily || 0) * qty);
                        const unitDeposit =
                          it.depositPerUnit ??
                          it.depositAmount ??
                          it.deposit ??
                          it.variantId?.productId?.deposit;
                        const rowDepositTotal = Number(unitDeposit || 0) * qty;

                        return (
                        <tr key={it._id || idx}>
                          <td>
                            <div className="order-product-name">
                              {it.variantId?.productId?.name || it.productName || it.name || 'Trang phục'}
                            </div>
                            <div className="order-product-variant">
                              SKU: {it.variantId?.sku || it.sku || it.productSku || '—'}
                              {Number(it.returnedQuantity || 0) > 0 && (
                                <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle ms-2">
                                  {Number(it.remainingQuantity || 0) === 0
                                    ? 'Đã trả đủ'
                                    : `Đã trả: ${it.returnedQuantity}/${qty}`}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <span className="badge bg-light text-dark border">
                              {it.variantId?.size || it.size || 'F'} • {it.variantId?.color || it.color || 'Mặc định'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 600 }}>
                            {qty}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>
                            <div>{formatCurrency(rowRentalTotal)}</div>
                            {unitDaily != null && (
                              <div className="text-muted fw-normal" style={{ fontSize: '11px' }}>
                                {formatCurrency(unitDaily)}/ngày/sp
                              </div>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', color: '#D97706', fontWeight: 600 }}>
                            <div>{formatCurrency(rowDepositTotal)}</div>
                            {qty > 1 && unitDeposit != null && (
                              <div className="text-muted fw-normal" style={{ fontSize: '11px' }}>
                                {formatCurrency(unitDeposit)}/sp
                              </div>
                            )}
                          </td>
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Section 3: Tiền cọc & Tài chính */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <ShieldCheck size={16} className="text-success me-2" />
                  <span>3. Tiền Cọc & Thanh Toán Đơn Hàng</span>
                </span>
                <span className={`order-badge ${depositDef.chipClass}`}>
                  <span className="order-badge-dot" />
                  {depositDef.text}
                </span>
              </div>

              <div className="d-flex justify-content-between align-items-center flex-wrap gap-3">
                <div>
                  <div className="small text-muted">
                    Phương thức thanh toán:{' '}
                    <strong>
                      {order.paymentMethod === 'wallet'
                        ? 'Ví Vestora'
                        : order.paymentMethod === 'bank_transfer'
                          ? 'Chuyển khoản / PayOS'
                          : order.paymentMethod || 'Ví Vestora'}
                    </strong>
                  </div>
                  <div className="small text-muted mt-1">
                    Trạng thái thanh toán:{' '}
                    <strong className="text-dark">{paymentDef.text}</strong>
                  </div>
                  <div className="small text-muted mt-1">
                    Trạng thái tiền cọc: <strong>{depositDef.text}</strong>
                  </div>
                  {order.note && (
                    <div className="small text-muted mt-1">
                      <strong>Ghi chú:</strong> {order.note}
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div className="small text-muted">
                    Tiền thuê trang phục:{' '}
                    <strong className="text-dark" style={{ fontFeatureSettings: 'tnum' }}>
                      {formatCurrency(order.rentalFee)}
                    </strong>
                  </div>
                  <div className="small text-muted mt-1">
                    {isDepositRefunded ? 'Tiền cọc đã hoàn:' : 'Tiền cọc giữ đồ:'}{' '}
                    <strong style={{ color: '#D97706', fontFeatureSettings: 'tnum' }}>
                      {formatCurrency(order.depositAmount)}
                    </strong>
                    {(Number(order.refundedDepositAmount || 0) > 0 || Number(order.deductedDepositAmount || 0) > 0) && (
                      <div className="text-muted" style={{ fontSize: '12px' }}>
                        Đã hoàn: {formatCurrency(order.refundedDepositAmount || 0)}
                        {' · '}
                        Còn giữ: {formatCurrency(Math.max(0, Number(order.depositAmount || 0) - Number(order.refundedDepositAmount || 0) - Number(order.deductedDepositAmount || 0)))}
                      </div>
                    )}
                  </div>
                  <div className="mt-2 pt-2 border-top">
                    <span className="small text-muted me-2">Tổng thanh toán ban đầu:</span>
                    <strong style={{ fontSize: '18px', color: '#059669', fontFeatureSettings: 'tnum' }}>
                      {formatCurrency((order.rentalFee || 0) + (order.depositAmount || 0))}
                    </strong>
                  </div>
                </div>
              </div>
            </div>

            {/* Section 4: Vận Chuyển & Giao Nhận */}
            {(() => {
              const isPickup =
                order?.deliveryMethod === 'pickup' ||
                order?.shippingAddress?.deliveryMethod === 'pickup' ||
                Boolean(order?.note && order.note.includes('Nhận tại Showroom'));
              const hasActiveOutbound = shipments.some(
                (s) => s.shipmentType === 'outbound' && ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus)
              );
              // Kiểm tra còn vận đơn thu hồi GHN đang chạy hoặc đã giao về shop nhưng chưa nghiệm thu (settled)
              const hasActiveReturn = shipments.some(
                (s) =>
                  s.shipmentType === 'return' &&
                  (['preparing', 'shipped'].includes(s.shipmentStatus) ||
                    (s.shipmentStatus === 'delivered' && !s.settled))
              );
              const isFinished = ['returned', 'cancelled'].includes(order.rentalStatus || order.status);
              const canCreateOutbound = canPrepare && !isReadOnly && !isPickup && !hasActiveOutbound && !isFinished && (order.rentalStatus || order.status) === 'confirmed';
              // Cho phép tạo vận đơn thu hồi đồ thuê qua GHN khi chưa có vận đơn thu hồi đang chạy và đơn đang thuê/trả dở/quá hạn
              const canCreateReturn = !isReadOnly && !hasActiveReturn && !isFinished && ['renting', 'partially_returned', 'overdue'].includes(order.rentalStatus || order.status);

              return (
                <div className="modal-section-card">
                  <div className="modal-section-header d-flex justify-content-between align-items-center flex-wrap gap-2">
                    <span className="modal-section-title">
                      <Truck size={16} className="text-primary me-2" />
                      <span>4. Vận Chuyển & Giao Nhận (GHN)</span>
                    </span>
                    <div className="d-flex align-items-center gap-2">
                      {isPickup && (
                        <span className="badge bg-light text-secondary border px-2 py-1 d-flex align-items-center gap-1">
                          <Store size={13} />
                          <span>Nhận tại Showroom</span>
                        </span>
                      )}
                      {canCreateOutbound && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary d-flex align-items-center gap-1"
                          disabled={!deliveryEvidence?.packingVideo || !deliveryEvidence?.inventoryReady}
                          title="Chọn đủ hiện vật và tải video đóng hàng ở mục 5 trước khi tạo vận đơn"
                          onClick={() => {
                            setRetryShipment(null);
                            setIsCreateShipmentOpen(true);
                          }}
                        >
                          <Truck size={14} />
                          <span>+ Tạo vận đơn GHN</span>
                        </button>
                      )}
                      {canCreateReturn && (
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-info d-flex align-items-center gap-1"
                          onClick={() => {
                            setRetryShipment(null);
                            setIsReturnShipmentOpen(true);
                          }}
                        >
                          <Truck size={14} />
                          <span>+ Thu hồi đồ thuê</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {isReturned && (
                    <div
                      role="status"
                      className={`alert ${isDepositRefunded ? 'alert-success' : 'alert-warning'
                        } mt-3 mb-0`}
                    >
                      <div className="fw-semibold">Đã trả đồ hoàn tất</div>

                      {isDepositRefunded ? (
                        <div>
                          Đã hoàn {formatCurrency(order.refundedDepositAmount || order.depositAmount)} tiền cọc
                          vào Ví Vestora của khách hàng.
                        </div>
                      ) : (
                        <div>
                          Trạng thái tiền cọc: {depositDef.text}.
                          {Number(order.refundedDepositAmount || 0) > 0 && (
                            <span> Đã hoàn: {formatCurrency(order.refundedDepositAmount)}.</span>
                          )}
                        </div>
                      )}

                      {actualReturned && (
                        <div className="small mt-1">
                          Hoàn tất lúc: {formatDate(actualReturned)}
                        </div>
                      )}
                    </div>
                  )}

                  {shipments.length > 0 ? (
                    <div className="mt-3">
                      {shipments.map((s, idx) => {
                        const rentalStatus = order.rentalStatus || order.status;
                        const canRetryThis = !isFinished && (
                          s.shipmentType === 'return'
                            ? (!hasActiveReturn && ['renting', 'partially_returned', 'overdue'].includes(rentalStatus))
                            : (canPrepare && !hasActiveOutbound && deliveryEvidence?.inventoryReady && deliveryEvidence?.packingVideo && rentalStatus === 'confirmed')
                        );
                        return (
                          <ShipmentTrackingTimeline
                            key={s._id}
                            shipment={s}
                            isLatest={idx === 0}
                            onCancel={handleCancelShipment}
                            onStatusUpdated={refetchOrder}
                            rentalStatus={order.rentalStatus}
                            orderItems={items}
                            onRetry={
                              canRetryThis
                                ? (targetShipment) => {
                                  const target = targetShipment || s;
                                  setRetryShipment(target);
                                  if (target?.shipmentType === 'return') {
                                    setIsReturnShipmentOpen(true);
                                  } else {
                                    setIsCreateShipmentOpen(true);
                                  }
                                }
                                : null
                            }
                            isBranchManager={!isReadOnly}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="small text-muted py-2 fst-italic">
                      Đơn hàng chưa tạo vận đơn chuyển phát nào qua GHN.
                    </div>
                  )}
                </div>
              );
            })()}
            {showEvidence && <RentalDeliveryVideos
              orderId={orderId}
              readOnly={isReadOnly}
              onChange={setDeliveryEvidence}
            />}
          </>
        )}
      </div>

      {/* 3. Modal Footer */}
      <div className="vestora-modal-footer">
        {isReadOnly ? (
          <div className="d-flex justify-content-end align-items-center gap-2 w-100">
            {canOpenReturnFlow && (
              <button
                type="button"
                className="btn-modal-primary d-flex align-items-center gap-1"
                style={{
                  background: '#059669',
                  borderColor: '#059669',
                }}
                onClick={() => setReturnFlowOpen(true)}
              >
                <Search size={15} />
                <span>Xem video / Kết quả trả đồ</span>
              </button>
            )}

            <button
              type="button"
              className="btn-modal-secondary px-4"
              onClick={onClose}
            >
              Đóng
            </button>
          </div>
        ) : (
          <div className="d-flex justify-content-between align-items-center w-100">
            <button
              type="button"
              className="btn-modal-secondary"
              onClick={onClose}
            >
              Đóng
            </button>

            <div className="d-flex align-items-center gap-2">
              <button
                type="button"
                className="btn-modal-secondary d-flex align-items-center gap-1"
                disabled={!canPrintHandover}
                title={canPrintHandover ? 'In phiếu bàn giao' : 'Chỉ in sau khi đơn đã duyệt và đủ hàng'}
                onClick={printOrder}
              >
                <Printer size={15} />
                <span>In Phiếu Bàn Giao</span>
              </button>

              {canOpenReturnFlow && (
                <button
                  type="button"
                  className="btn-modal-primary d-flex align-items-center gap-1"
                  style={{
                    background: '#059669',
                    borderColor: '#059669',
                  }}
                  onClick={() => setReturnFlowOpen(true)}
                >
                  <Search size={15} />
                  <span>
                    {isReturned
                      ? 'Xem video / Kết quả trả đồ'
                      : 'Video bàn giao / Nghiệm thu trả đồ'}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

    </Modal>

      {/* Shipment Create Modal (nằm ngoài Modal cha để không bị kẹt focus/overflow) */}
      <ShipmentCreateModal
        show={isCreateShipmentOpen}
        onClose={() => {
          setIsCreateShipmentOpen(false);
          setRetryShipment(null);
        }}
        order={order}
        initialShipment={retryShipment}
        orderType="rental"
        onSuccess={() => refetchOrder()}
      />

      {/* [Đồng phụ trách - Trả hàng GHN] Modal tạo mới hoặc tạo lại (initialShipment={retryShipment}) vận đơn thu hồi đồ thuê qua GHN (gọi createReturnShipmentApi -> POST /api/shipping/create-return) rồi tải lại đơn */}
      <ShipmentReturnModal
        show={isReturnShipmentOpen}
        onClose={() => {
          setIsReturnShipmentOpen(false);
          setRetryShipment(null);
        }}
        order={order}
        orderType="rental"
        orderItemsProp={items}
        initialShipment={retryShipment}
        onSuccess={() => refetchOrder()}
      />
    </>
  );
}

