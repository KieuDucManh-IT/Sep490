import OrderFulfillmentPanel from '../../components/order/rental-fulfillment-panel';
import React, { useState, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import {
  User,
  Truck,
  CreditCard,
  Printer,
  AlertCircle,
  ShieldCheck,
  ShoppingBag,
  Clock,
  MapPin,
  Phone,
  Mail,
  Store,
} from 'lucide-react';
import { getSaleOrderDetailApi } from '../../services/orderApi';
import {
  canPrepareOrder,
  printCheckedOrder,
  formatCurrency,
  formatDate,
  PAYMENT_STATUS_MAP,
  resolveOrderDisplayStatus,
  extractOrderCancelReason,
} from './orderUtils';
import {
  ShipmentTrackingTimeline,
  ShipmentCreateModal,
} from '../shipping';
import { cancelShipmentApi } from '../../services/shippingApi';
import '../../styles/ShopBranches.css';
import '../../styles/OrderMonitoring.css';
import ConsolidationPanel from '../../components/order/ConsolidationPanel';
import ShipmentReturnModal, {
  SalesDeliveryVideos,
  SalesReturnWorkflow,
} from '../shipping/ShipmentReturnModal';

/**
 * Component modal hiển thị chi tiết đơn bán, thông tin khách hàng, vận đơn và chứng từ giao hàng.
 */
export default function SaleOrderDetailModal({
  isOpen,
  onClose,
  orderId,
  initialOrder = null,
  isReadOnly = false,
  onAction = () => {},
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
   * Tải lại thông tin chi tiết đơn bán mới nhất và báo cập nhật cho danh sách đơn.
   */
  const refetchOrder = () => {
    if (!orderId) return Promise.resolve();
    onAction('updated');
    return getSaleOrderDetailApi(orderId)
      .then((res) => {
        if (res.success && res.data) {
          setDetailData(res.data);
        }
      })
      .catch((err) => {
        console.error('Lỗi làm mới chi tiết đơn bán:', err?.message || err);
      });
  };

  /**
   * Gửi yêu cầu hủy vận đơn của đơn bán theo lý do và làm mới chi tiết đơn.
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

    getSaleOrderDetailApi(orderId)
      .then((res) => {
        if (!isMounted) return;

        if (res.success && res.data) {
          setDetailData(res.data);
        } else {
          setError(res.message || 'Không thể tải chi tiết đơn bán.');
        }

        setLoading(false);
      })
      .catch((err) => {
        if (isMounted) {
          setError(err.message || 'Không thể tải chi tiết đơn bán.');
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, orderId]);

  if (!isOpen) return null;

  const order = detailData?.order || detailData || initialOrder || {};

  const canPrepare = canPrepareOrder(order);
  const showEvidence = canPrepare || ['shipped', 'completed'].includes(order.orderStatus);
  /**
   * Kiểm tra trạng thái đơn bán hợp lệ trước khi kích hoạt thao tác in phiếu.
   */
  const printOrder = () => printCheckedOrder({ order, orderId, load: getSaleOrderDetailApi, onAction, setDetailData, setError });
  const customer =
    order.customerId ||
    order.customerInfo ||
    order.customer ||
    {};

  const customerInfo = Array.isArray(customer.Information)
    ? customer.Information[0]
    : customer.Information || {};

  const customerName =
    order.shippingAddress?.receiverName ||
    customer.FullName ||
    customer.fullName ||
    customer.name ||
    'Khách vãng lai';

  const customerPhone =
    order.shippingAddress?.phone ||
    customerInfo?.Phone ||
    customer.phone ||
    'Chưa cập nhật';

  const customerEmail = customer.Email || customer.email || '';

  const customerAddress = order.shippingAddress?.street
    ? [
        order.shippingAddress.street,
        order.shippingAddress.ward,
        order.shippingAddress.city,
      ]
        .filter(Boolean)
        .join(', ')
    : customerInfo?.Address ||
      customerInfo?.AddressDetail ||
      customer.address ||
      'Nhận tại cửa hàng';

  const items =
    detailData?.items ||
    order.items ||
    initialOrder?.items ||
    [];

  const rawShipments =
    detailData?.shipments ||
    order.shipments ||
    [];

  const shipments = Array.isArray(rawShipments)
    ? [...rawShipments].sort((a, b) => {
        const timeA = new Date(
          a.createdAt || a.updatedAt || 0
        ).getTime();

        const timeB = new Date(
          b.createdAt || b.updatedAt || 0
        ).getTime();

        return timeB - timeA;
      })
    : [];

  const statusDef = resolveOrderDisplayStatus(
    {
      ...order,
      shipments,
      shipment: detailData?.shipment || order.shipment,
    },
    'sale',
    !isReadOnly
  );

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

  const hasSalesReturnActivity =
    (order.returnStatus && order.returnStatus !== 'none') ||
    shipments.some((s) => s.shipmentType === 'return');

  const returnButton =
    order.orderStatus === 'completed' && (!isReadOnly || hasSalesReturnActivity) ? (
      <button
        type="button"
        className="btn-modal-primary"
        onClick={() => setReturnFlowOpen(true)}
      >
        {order.returnStatus === 'completed'
          ? 'Xem kết quả trả hàng'
          : isReadOnly
            ? 'Xem tiến độ trả hàng'
            : 'Video / Nghiệm thu trả hàng mua'}
      </button>
    ) : null;

  if (returnFlowOpen) {
    return (
      <SalesReturnWorkflow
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
            <ShoppingBag size={20} />
          </div>

          <div>
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <h5 className="modal-title-main">
                Đơn Bán #
                {order.orderCode ||
                  String(order._id || '').slice(-6).toUpperCase()}
              </h5>

              <span className={`order-badge ${statusDef.chipClass}`}>
                <span className="order-badge-dot" />
                {statusDef.text}
              </span>

              <span className={`order-badge ${paymentDef.chipClass}`}>
                <CreditCard size={12} className="me-1" />
                {paymentDef.text}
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
              Ngày đặt: {formatDate(order.createdAt)} • Chi nhánh xuất
              hàng: {branchName}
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
            <div
              className="order-skeleton"
              style={{ height: '70px', marginBottom: '16px' }}
            />
            <div
              className="order-skeleton"
              style={{ height: '140px', marginBottom: '16px' }}
            />
            <div
              className="order-skeleton"
              style={{ height: '90px' }}
            />
          </div>
        ) : error ? (
          <div className="order-error-banner m-3">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        ) : (
          <>
            {!isReadOnly && ['requested', 'awaiting_stock', 'confirmed', 'processing'].includes(order.orderStatus) && order.approvalDecision && (
              <OrderFulfillmentPanel key={order._id} sale order={order} items={items} onUpdated={refetchOrder} onWait={onClose} />
            )}
            <ConsolidationPanel key={'settle-' + order._id} items={items} orderType="sale" orderId={order._id} status={order.orderStatus || order.status}
              required={order.orderStatus !== 'requested' && order.consolidation?.required} allowSettle={!isReadOnly}
              onSettled={refetchOrder} />
            {(order.orderStatus === 'cancelled' || order.status === 'cancelled') && (
              <div role="alert" className="alert alert-danger d-flex align-items-start gap-2 mb-3">
                <AlertCircle size={18} className="flex-shrink-0 mt-1" />
                <div>
                  <div className="fw-bold">
                    Đơn bán đã bị hủy
                    {order.cancelledAt ? ` (${formatDate(order.cancelledAt)})` : ''}
                  </div>
                  <div className="small mt-1">
                    <strong>Lý do hủy:</strong>{' '}
                    {extractOrderCancelReason(order, shipments) || 'Chưa ghi nhận lý do cụ thể.'}
                  </div>
                </div>
              </div>
            )}

            {order.returnId?.returnReason && (
              <div className="alert alert-warning d-flex align-items-start gap-2 mb-3">
                <AlertCircle size={18} className="flex-shrink-0 mt-1" />
                <div className="small">
                  <strong>Lý do trả hàng từ khách:</strong> {order.returnId.returnReason}
                </div>
              </div>
            )}

            {/* Section 1: Khách hàng & Giao nhận */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <User size={16} className="text-primary me-2" />
                  <span>1. Khách Hàng & Địa Chỉ Nhận Hàng</span>
                </span>

                <span className="modal-section-badge">
                  {branchName}
                </span>
              </div>

              <div className="row g-3">
                <div className="col-12 col-md-6 border-end">
                  <div className="small text-muted mb-1">
                    Người nhận
                  </div>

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
                  <div className="small text-muted mb-1">
                    Địa chỉ giao hàng
                  </div>

                  <div className="d-flex align-items-start gap-2">
                    <MapPin
                      size={16}
                      className="text-primary mt-1 flex-shrink-0"
                    />

                    <div>
                      <div className="text-dark fw-medium small">
                        {customerAddress}
                      </div>
                    </div>
                  </div>

                  <div className="small text-muted d-flex align-items-center gap-2 mt-2 pt-2 border-top">
                    <Clock size={13} />
                    <span>
                      Tạo lúc: {formatDate(order.createdAt)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Section 2: Danh sách sản phẩm mua */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <ShoppingBag
                    size={16}
                    className="text-primary me-2"
                  />
                  <span>
                    2. Danh Sách Sản Phẩm Mua ({items.length})
                  </span>
                </span>
              </div>

              <div className="order-items-table-wrap">
                <table className="order-items-table">
                  <thead>
                    <tr>
                      <th>Sản phẩm / Mẫu hàng</th>
                      <th style={{ width: '90px' }}>
                        Phân loại
                      </th>
                      <th
                        style={{
                          width: '80px',
                          textAlign: 'center',
                        }}
                      >
                        SL
                      </th>
                      <th
                        style={{
                          width: '140px',
                          textAlign: 'right',
                        }}
                      >
                        Đơn giá (VND)
                      </th>
                      <th
                        style={{
                          width: '140px',
                          textAlign: 'right',
                        }}
                      >
                        Thành tiền (VND)
                      </th>
                    </tr>
                  </thead>

                  <tbody>
                    {items.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="text-center py-3 text-muted"
                        >
                          Không có thông tin sản phẩm
                        </td>
                      </tr>
                    ) : (
                      items.map((it, idx) => {
                        const returnedEntry = Array.isArray(order.returnItems)
                          ? order.returnItems.find(
                              (ri) => String(ri.salesOrderDetailId) === String(it._id)
                            )
                          : null;
                        return (
                        <tr key={it._id || idx}>
                          <td>
                            <div className="order-product-name">
                              {it.variantId?.productId?.name ||
                                it.productName ||
                                it.name ||
                                'Sản phẩm thời trang'}
                            </div>

                            <div className="order-product-variant">
                              SKU:{' '}
                              {it.variantId?.sku ||
                                it.sku ||
                                it.productSku ||
                                '—'}
                              {returnedEntry && (
                                <span className="badge bg-info-subtle text-info-emphasis border border-info-subtle ms-2">
                                  {order.returnStatus === 'completed'
                                    ? `Đã hoàn trả: x${returnedEntry.quantity}`
                                    : `Đang hoàn trả: x${returnedEntry.quantity}`}
                                </span>
                              )}
                            </div>
                          </td>

                          <td>
                            <span className="badge bg-light text-dark border">
                              {it.variantId?.size || it.size || 'F'}
                              {' • '}
                              {it.variantId?.color ||
                                it.color ||
                                'Mặc định'}
                            </span>
                          </td>

                          <td
                            style={{
                              textAlign: 'center',
                              fontWeight: 600,
                            }}
                          >
                            {it.quantity || 1}
                          </td>

                          <td
                            style={{
                              textAlign: 'right',
                              fontWeight: 600,
                            }}
                          >
                            {formatCurrency(
                              it.unitPrice ||
                                it.price ||
                                it.variantId?.productId?.salePrice
                            )}
                          </td>

                          <td
                            style={{
                              textAlign: 'right',
                              color: '#0F172A',
                              fontWeight: 600,
                            }}
                          >
                            {formatCurrency(
                              (it.unitPrice ||
                                it.price ||
                                it.variantId?.productId?.salePrice ||
                                0) * (it.quantity || 1)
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

            {/* Section 3: Thanh toán & Hóa đơn */}
            <div className="modal-section-card">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <CreditCard
                    size={16}
                    className="text-primary me-2"
                  />
                  <span>3. Thanh Toán & Tổng Tiền Hóa Đơn</span>
                </span>

                <span className={`order-badge ${paymentDef.chipClass}`}>
                  <CreditCard size={12} className="me-1" />
                  {paymentDef.text}
                </span>
              </div>

              <div className="d-flex justify-content-between align-items-center flex-wrap gap-3">
                <div>
                  <div className="small text-muted">
                    Phương thức thanh toán:{' '}
                    <strong>
                      {order.paymentMethod === 'bank_transfer'
                        ? 'Chuyển khoản / PayOS'
                        : order.paymentMethod || 'Tiền mặt'}
                    </strong>
                  </div>

                  <div className="small text-muted mt-1">
                    Trạng thái hóa đơn:{' '}
                    <strong className="text-dark">
                      {paymentDef.text}
                    </strong>
                  </div>

                  {order.note && (
                    <div className="small text-muted mt-1">
                      <strong>Ghi chú:</strong> {order.note}
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div className="small text-muted">
                    Tiền hàng:{' '}
                    <strong
                      className="text-dark"
                      style={{ fontFeatureSettings: 'tnum' }}
                    >
                      {formatCurrency(
                        order.subtotal || order.totalAmount
                      )}
                    </strong>
                  </div>

                  {order.discountAmount > 0 && (
                    <div className="small text-success mt-1">
                      Giảm giá:{' '}
                      <strong
                        style={{ fontFeatureSettings: 'tnum' }}
                      >
                        -{formatCurrency(order.discountAmount)}
                      </strong>
                    </div>
                  )}

                  {Number(order.shippingFee || 0) > 0 && (
                    <div className="small text-muted mt-1">
                      Phí vận chuyển:{' '}
                      <strong
                        className="text-dark"
                        style={{ fontFeatureSettings: 'tnum' }}
                      >
                        {formatCurrency(order.shippingFee)}
                      </strong>
                    </div>
                  )}

                  <div className="mt-2 pt-2 border-top">
                    <span className="small text-muted me-2">
                      Tổng thanh toán:
                    </span>

                    <strong
                      style={{
                        fontSize: '18px',
                        color: '#0F172A',
                        fontFeatureSettings: 'tnum',
                      }}
                    >
                      {formatCurrency(
                        order.totalAmount || order.finalAmount
                      )}
                    </strong>
                  </div>
                </div>
              </div>
            </div>

            {order.returnStatus === 'completed' && (
              <div role="status" className="alert alert-success">
                Đã trả hàng hoàn tất.

                {['refunded', 'partially_refunded'].includes(order.paymentStatus) && (
                  <>
                    {' '}Đã hoàn{' '}
                    {formatCurrency(order.refundedAmount)} vào
                    Ví Vestora của khách hàng.
                  </>
                )}
              </div>
            )}

            {/* Section 4: Vận đơn giao hàng GHN */}
            {(() => {
              const isPickup =
                order?.deliveryMethod === 'pickup' ||
                order?.shippingAddress?.deliveryMethod === 'pickup' ||
                Boolean(order?.note && order.note.includes('Nhận tại Showroom'));

              const hasActiveOutbound = shipments.some(
                (s) =>
                  s.shipmentType === 'outbound' &&
                  ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus)
              );
              // Kiểm tra vận đơn thu hồi hàng mua GHN đang xử lý & giới hạn trả hàng trong 24 giờ kể từ lúc GHN giao thành công
              const hasActiveReturn = shipments.some(
                (s) =>
                  s.shipmentType === 'return' &&
                  ['preparing', 'shipped', 'delivered'].includes(s.shipmentStatus)
              );
              const latestOutbound = shipments.find((s) => s.shipmentType !== 'return');
              const baseDeliveredAt = latestOutbound?.deliveredAt || order.completedAt;
              const within24h = Boolean(
                baseDeliveredAt && (Date.now() - new Date(baseDeliveredAt).getTime() <= 24 * 60 * 60 * 1000)
              );

              const canCreateOutbound =
                canPrepare && !isReadOnly &&
                !isPickup &&
                !hasActiveOutbound &&
                ['draft', 'confirmed', 'processing'].includes(
                  order.orderStatus || order.status
                );
              // Chỉ cho phép tạo vận đơn thu hồi hàng mua GHN khi đã giao & thanh toán đủ, chưa hoàn tất trả và còn trong hạn 24h
              const canCreateReturn =
                !isReadOnly &&
                !hasActiveReturn &&
                within24h &&
                order.orderStatus === 'completed' &&
                order.paymentStatus === 'paid' &&
                order.returnStatus !== 'completed';

              return (
                <div className="modal-section-card">
                  <div className="modal-section-header d-flex justify-content-between align-items-center flex-wrap gap-2">
                    <span className="modal-section-title">
                      <Truck
                        size={16}
                        className="text-primary me-2"
                      />
                      <span>
                        4. Vận Chuyển & Giao Hàng (GHN)
                      </span>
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
                          <span>+ Thu hồi hàng mua</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {order.outboundCreationPending && !hasActiveOutbound && (
                    <div role="alert" className="alert alert-warning py-2 px-3 small mb-0 mt-2">
                      Đơn mua đang trong tiến trình tạo vận đơn GHN (hoặc vừa gặp gián đoạn kết nối). Nếu bị khóa khi tạo lại, vui lòng đợi tối đa 45 giây để hệ thống tự mở khóa &amp; đối soát.
                    </div>
                  )}

                  {shipments.length > 0 ? (
                    <div className="mt-3">
                      {shipments.map((s, idx) => {
                        const canRetryThis = s.shipmentType === 'return'
                          ? (!hasActiveReturn && within24h && order.returnStatus !== 'completed')
                          : (canPrepare && !hasActiveOutbound && deliveryEvidence?.inventoryReady && deliveryEvidence?.packingVideo && ['draft', 'confirmed', 'processing'].includes(order.orderStatus || order.status));
                        return (
                          <ShipmentTrackingTimeline
                            key={s._id}
                            shipment={s}
                            isLatest={idx === 0}
                            onCancel={handleCancelShipment}
                            onStatusUpdated={refetchOrder}
                            salesReturnStatus={order.returnStatus}
                            orderItems={items}
                            returnItems={order.returnItems || []}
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

            {/* Section 5: Video giao hàng và nhận hàng */}
            {showEvidence && <SalesDeliveryVideos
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
          <div className="d-flex justify-content-end gap-2 w-100">
            {returnButton}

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
              {returnButton}

              <button
                type="button"
                className="btn-modal-secondary d-flex align-items-center gap-1"
                disabled={loading || !!error || !showEvidence}
                onClick={printOrder}
              >
                <Printer size={15} />
                <span>In Hóa Đơn</span>
              </button>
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
        orderType="sale"
        onSuccess={() => refetchOrder()}
      />

      {/* [Đồng phụ trách - Trả hàng GHN] Modal tạo mới hoặc tạo lại vận đơn thu hồi hàng mua qua GHN v3 trong hạn 24h (gọi createReturnShipmentApi -> POST /api/shipping/create-return) rồi tải lại đơn */}
      <ShipmentReturnModal
        show={isReturnShipmentOpen}
        onClose={() => {
          setIsReturnShipmentOpen(false);
          setRetryShipment(null);
        }}
        order={order}
        orderType="sale"
        orderItemsProp={items}
        initialShipment={retryShipment}
        onSuccess={() => refetchOrder()}
      />
    </>
  );
}
