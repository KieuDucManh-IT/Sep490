import React, { useState, useEffect, useCallback, useRef } from 'react';
import HauteCoutureModal from '../HauteCoutureModal';
import { trackShipmentApi } from '../../services/shippingApi';
import { cancelRentalOrder } from '../../services/rentalOrderApi';
import { customerSalePayment, customerSalePhase } from '../../pages/orders/orderUtils';
import { cancelSalesOrder } from '../../services/salesOrderApi';
import { createRentalClaim } from '../../services/rentalReturnApi';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import ShipmentReturnModal, {
  RentalReturnWorkflow,
  RentalDeliveryVideos,
  SalesReturnWorkflow,
  SalesDeliveryVideos,
} from '../../pages/shipping/ShipmentReturnModal';
import {
  Truck,
  Package,
  CheckCircle,
  Clock,
  MapPin,
  Calendar,
  ShieldCheck,
  User,
  Store,
  ExternalLink,
  XCircle,
  RotateCcw,
  Loader2,
  AlertCircle,
  Star,
} from 'lucide-react';
import ProductReviewModal from './ProductReviewModal';
import { getOrderReviews } from '../../services/reviewApi';
import ConsolidationPanel from '../order/ConsolidationPanel';
import RentalCancellationSummary from '../order/rental-cancellation-summary';
import {
  sanitizeTimelineText,
  normalizeShipmentDisplayItems,
} from '../../pages/shipping/shippingUtils';
import '../../styles/CustomerOrderTracking.css';

/**
 * Ánh xạ trạng thái vận chuyển đơn hàng sang chỉ số bước tiến trình hiển thị trên thanh theo dõi.
 */
const getStepIndex = (status, displayStatusText = '') => {
  if (String(displayStatusText).toLowerCase().includes('chuẩn bị lại')) {
    return 1;
  }

  switch (status) {
    case 'pending_confirmation':
      return 0;
    case 'preparing':
      return 1;
    case 'shipped':
      return 2;
    case 'delivered':
      return 3;
    case 'failed':
    case 'cancelled':
      return -1;
    default:
      return 1;
  }
};

/**
 * Định dạng chuỗi ngày giờ kèm giờ phút theo chuẩn hiển thị tiếng Việt hoặc trả về dấu gạch ngang.
 */
const formatDate = (dateStr) => {
  if (!dateStr) return '—';

  try {
    const d = new Date(dateStr);

    return d.toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateStr;
  }
};

/* ==========================================================================
   SUB-COMPONENTS
   ========================================================================== */

/** Tiến trình vận chuyển 4 bước */
function TrackingStepper({ currentStep, shipmentStatus }) {
  const steps = [
    {
      label:
        shipmentStatus === 'pending_confirmation'
          ? 'Chờ xác nhận'
          : 'Tiếp nhận',
      icon: shipmentStatus === 'pending_confirmation' ? Clock : Package,
      step: 0,
    },
    { label: 'Chờ lấy hàng', icon: ShieldCheck, step: 1 },
    { label: 'Đang giao hàng', icon: Truck, step: 2 },
    { label: 'Giao thành công', icon: CheckCircle, step: 3 },
  ];

  return (
    <div
      className="tracking-stepper-wrap"
      style={{ margin: '16px 0 20px 0' }}
    >
      <div className="tracking-stepper">
        <div className="stepper-progress-bg" />
        <div
          className="stepper-progress-fill"
          data-step={currentStep}
        />

        {steps.map((item, idx) => {
          const isDone = currentStep >= item.step;
          const isActive = currentStep === item.step;
          const StepIcon = item.icon;

          return (
            <div
              key={idx}
              className={`stepper-step ${isDone ? 'completed' : ''} ${
                isActive ? 'active' : ''
              }`}
            >
              <div className="stepper-circle">
                <StepIcon size={16} />
              </div>

              <div className="stepper-label">
                {item.label}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 4. Lưới 3 khối thông tin chi tiết */
function TrackingInfoGrid({
  receiverInfo,
  storeInfo,
  expectedDeliveryTime,
  deliveredAt,
}) {
  return (
    <div
      className="tracking-info-grid"
      style={{ marginBottom: '16px' }}
    >
      {/* Card 1: Người nhận */}
      <div className="info-block">
        <div className="info-block-header">
          <span className="info-block-title">
            <User size={14} /> Người nhận
          </span>

          {receiverInfo?.isMasked === false ? (
            <span
              className="info-block-badge"
              style={{
                backgroundColor: '#ECFDF5',
                color: '#059669',
                borderColor: '#A7F3D0',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
              }}
            >
              <ShieldCheck size={11} /> Đã xác thực
            </span>
          ) : (
            <span className="info-block-badge">
              Bảo mật
            </span>
          )}
        </div>

        <div className="info-main-text">
          {receiverInfo?.name}
        </div>

        <div className="info-sub-text">
          {receiverInfo?.phone}
        </div>

        <div className="info-sub-text info-address-row">
          <MapPin size={13} className="info-icon-green" />
          <span>
            {receiverInfo?.address || receiverInfo?.maskedAddress}
          </span>
        </div>
      </div>

      {/* Card 2: Cửa hàng gửi đồ */}
      <div className="info-block">
        <div className="info-block-header">
          <span className="info-block-title">
            <Store size={14} /> Cửa hàng gửi đồ
          </span>
        </div>

        <div className="info-main-text">
          {storeInfo?.name || 'Vestora Showroom'}
        </div>

        <div className="info-sub-text info-address-row">
          <MapPin size={13} className="info-icon-green" />
          <span>
            {storeInfo?.address || 'Hệ thống Showroom Vestora'}
          </span>
        </div>

        {storeInfo?.latitude && storeInfo?.longitude && (
          <a
            href={`https://www.google.com/maps?q=${storeInfo.latitude},${storeInfo.longitude}`}
            target="_blank"
            rel="noopener noreferrer"
            className="info-map-pill"
            title="Mở chỉ đường trên Google Maps"
          >
            <ExternalLink size={11} /> Google Maps
          </a>
        )}
      </div>

      {/* Card 3: Dự kiến giao nhận */}
      <div className="info-block">
        <div className="info-block-header">
          <span className="info-block-title">
            <Calendar size={14} /> Dự kiến giao nhận
          </span>
        </div>

        {expectedDeliveryTime ? (
          <>
            <div className="info-sub-text">
              Thời gian dự kiến:
            </div>

            <div className="info-main-text info-main-text-green">
              {formatDate(expectedDeliveryTime)}
            </div>
          </>
        ) : (
          <div className="info-sub-text">
            Đang cập nhật lịch trình...
          </div>
        )}

        {deliveredAt && (
          <div className="info-delivered-tag">
            <CheckCircle size={13} className="info-icon-shrink" />
            <span>
              Đã giao thành công lúc {formatDate(deliveredAt)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** 5. Bằng chứng giao hàng & Lý do hủy/thất bại */
function TrackingProofAndFailureAlerts({
  deliveryProofImage,
  failureReason,
  cancellationReason,
  onImageClick,
}) {
  return (
    <>
      {deliveryProofImage && (
        <div
          style={{
            margin: '0 0 16px 0',
            padding: '10px 14px',
            background: '#F0FDF4',
            borderRadius: '8px',
            border: '1px solid #BBF7D0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <img
              src={deliveryProofImage}
              alt="Ảnh xác nhận nhận hàng"
              style={{
                width: '44px',
                height: '44px',
                objectFit: 'cover',
                borderRadius: '6px',
                cursor: 'pointer',
                border: '1px solid #86EFAC',
              }}
              onClick={() => onImageClick(deliveryProofImage)}
              title="Bấm để xem ảnh phóng to"
            />

            <div>
              <div
                style={{
                  fontSize: '12.5px',
                  fontWeight: 600,
                  color: '#166534',
                }}
              >
                ✓ Ảnh chụp khi giao hàng thành công
              </div>

              <div
                style={{
                  fontSize: '11px',
                  color: '#15803D',
                }}
              >
                Ảnh do shipper chụp khi giao kiện hàng cho bạn.
              </div>
            </div>
          </div>

          <button
            type="button"
            style={{
              padding: '4px 10px',
              fontSize: '11.5px',
              background: '#FFFFFF',
              color: '#166534',
              border: '1px solid #86EFAC',
              borderRadius: '4px',
              cursor: 'pointer',
              fontWeight: 500,
            }}
            onClick={() => onImageClick(deliveryProofImage)}
          >
            Xem ảnh
          </button>
        </div>
      )}

      {(failureReason || cancellationReason) && (
        <div
          style={{
            margin: '0 0 16px 0',
            padding: '10px 14px',
            background: '#FEF2F2',
            borderRadius: '8px',
            border: '1px solid #FECACA',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            color: '#B91C1C',
            fontSize: '12.5px',
          }}
        >
          <AlertCircle size={16} />

          <span>
            <strong>
              {cancellationReason && !failureReason
                ? 'Lý do hủy đơn:'
                : 'Lý do chưa giao được / hủy:'}
            </strong>{' '}
            {failureReason || cancellationReason}
          </span>
        </div>
      )}
    </>
  );
}

/** 6. Lịch sử hành trình vận chuyển chi tiết */
function TrackingTimeline({ statusHistory, onImageClick }) {
  return (
    <div
      className="tracking-timeline-section"
      style={{ margin: 0, padding: '16px' }}
    >
      <h3
        className="timeline-heading"
        style={{ fontSize: '13px', marginBottom: '12px' }}
      >
        <Clock size={16} className="timeline-heading-icon" />
        Lịch Sử Hành Trình Chi Tiết
      </h3>

      {Array.isArray(statusHistory) && statusHistory.length > 0 ? (
        <div className="timeline-list">
          {statusHistory
            .slice()
            .reverse()
            .map((item, idx) => {
              const isLatest = idx === 0;

              return (
                <div
                  key={
                    item._id ||
                    `${item.status}-${item.timestamp || idx}`
                  }
                  className={`timeline-item ${
                    isLatest ? 'latest' : ''
                  }`}
                >
                  <div className="timeline-node" />

                  <div
                    className="timeline-item-title"
                    style={{ fontSize: '12px' }}
                  >
                    {sanitizeTimelineText(
                      item.description || item.status
                    )}
                  </div>

                  <div
                    className="timeline-item-time"
                    style={{ fontSize: '11px' }}
                  >
                    <Clock size={11} />
                    {formatDate(item.timestamp)}
                    {item.location && (
                      <span>• {item.location}</span>
                    )}
                  </div>

                  {item.evidenceImage && (
                    <div style={{ marginTop: '6px' }}>
                      <img
                        src={item.evidenceImage}
                        alt="Ảnh khi nhận hàng"
                        style={{
                          width: '44px',
                          height: '44px',
                          objectFit: 'cover',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          border: '1px solid #D1D5DB',
                        }}
                        onClick={() =>
                          onImageClick(item.evidenceImage)
                        }
                        title="Bấm để xem ảnh phóng to"
                      />
                    </div>
                  )}

                  {item.failReason && (
                    <div
                      style={{
                        marginTop: '4px',
                        fontSize: '11.5px',
                        color: '#DC2626',
                      }}
                    >
                      Lý do chưa giao được:{' '}
                      <em>{item.failReason}</em>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      ) : (
        <div
          className="timeline-empty-msg"
          style={{ fontSize: '12px', padding: '12px' }}
        >
          Đơn hàng đang chờ bưu tá GHN tiếp nhận gói hàng tại cửa hàng.
        </div>
      )}
    </div>
  );
}

/**
 * Trích xuất chuỗi ID sản phẩm từ nhiều cấu trúc dữ liệu khác nhau của một mục trong đơn hàng.
 */
const extractItemProductId = (item) => {
  if (!item) return '';
  return String(
    item.productId?._id ||
    (typeof item.productId === 'string' ? item.productId : null) ||
    item.variantId?.productId?._id ||
    (typeof item.variantId?.productId === 'string' ? item.variantId?.productId : null) ||
    (item._id && !item.variantId ? item._id : null) ||
    item.variantId?._id ||
    item._id ||
    ''
  );
};

/** 7. Danh sách trang phục trong đơn */
function OrderProductsList({ orderItems, order, isRental, orderReviews = [], onReviewItem }) {
  const isEligibleForReview = isRental
    ? ['renting', 'returned', 'partially_returned'].includes(order?.rentalStatus)
    : order?.orderStatus === 'completed';

  const reviewByProductId = new Map(
    (orderReviews || []).map((rev) => [String(rev.productId?._id || rev.productId || ''), rev])
  );

  const unreviewedItems = orderItems.filter((it) => !reviewByProductId.get(extractItemProductId(it)));

  return (
    <div
      style={{
        padding: '16px',
        background: '#FFFFFF',
        borderRadius: '12px',
        border: '1px solid #E5E0D8',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          margin: '0 0 12px 0',
        }}
      >
        <h4
          style={{
            fontSize: '14px',
            fontWeight: 600,
            color: '#171717',
            margin: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <Package size={16} color="#96723D" />
          <span>
            Danh Sách Trang Phục ({orderItems.length} món)
          </span>
        </h4>

        {isEligibleForReview && unreviewedItems.length > 1 && onReviewItem && (
          <button
            type="button"
            onClick={() => onReviewItem(null)}
            style={{
              padding: '5px 12px',
              borderRadius: '6px',
              border: '1px solid #c59b27',
              background: '#fffdf5',
              color: '#b45309',
              fontSize: '11.5px',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            <Star size={12} fill="#f59e0b" color="#f59e0b" />
            <span>Đánh giá tất cả ({unreviewedItems.length} món)</span>
          </button>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {orderItems.map((item, idx) => {
          const prodName =
            item.productName ||
            item.name ||
            item.variantId?.productId?.name ||
            `Trang phục #${idx + 1}`;

          const prodSize =
            item.size || item.variantId?.size || 'Chưa cập nhật';

          const unitPrice =
            item.rentalPrice ??
            item.unitPrice ??
            item.unitRentalFee ??
            0;

          const prodQty = item.quantity || 1;
          const totalLinePrice = item.lineTotal != null ? item.lineTotal : unitPrice * prodQty;
          const existingReview = reviewByProductId.get(extractItemProductId(item));

          return (
            <div
              key={idx}
              style={{
                padding: '10px 14px',
                background: '#FAF9F6',
                borderRadius: '8px',
                border: '1px solid #E5E0D8',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: '#171717',
                    }}
                  >
                    {prodName}
                  </div>

                  <div
                    style={{
                      fontSize: '11px',
                      color: '#78716C',
                      marginTop: '2px',
                    }}
                  >
                    Size: {prodSize} • Số lượng: {prodQty}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <strong
                    style={{
                      fontSize: '13px',
                      color: '#96723D',
                    }}
                  >
                    {formatCurrencyVND(totalLinePrice)}
                  </strong>

                  {isEligibleForReview && !existingReview && onReviewItem && (
                    <button
                      type="button"
                      onClick={() => onReviewItem(item)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: '1px solid #c59b27',
                        background: '#fffdf5',
                        color: '#b45309',
                        fontSize: '11px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        transition: 'all 0.2s',
                      }}
                      title="Đánh giá trang phục này"
                    >
                      <Star size={11} fill="#f59e0b" color="#f59e0b" />
                      <span>Đánh giá</span>
                    </button>
                  )}
                </div>
              </div>

              {existingReview && (
                <div
                  style={{
                    marginTop: '10px',
                    paddingTop: '10px',
                    borderTop: '1px dashed #E5E0D8',
                    fontSize: '12px',
                    color: '#27272a',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontWeight: 600, color: '#96723D' }}>Đánh giá của bạn:</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            size={12}
                            fill={existingReview.rating >= s ? '#f59e0b' : 'transparent'}
                            color="#f59e0b"
                          />
                        ))}
                      </span>
                    </div>
                    {existingReview.createdAt && (
                      <span style={{ fontSize: '11px', color: '#78716C' }}>
                        {new Date(existingReview.createdAt).toLocaleDateString('vi-VN')}
                      </span>
                    )}
                  </div>
                  <div style={{ color: '#3f3f46', lineHeight: 1.45 }}>{existingReview.comment}</div>
                  {existingReview.reply?.content && (
                    <div
                      style={{
                        marginTop: '6px',
                        padding: '6px 10px',
                        background: '#ffffff',
                        borderLeft: '2px solid #c59b27',
                        borderRadius: '4px',
                        fontSize: '11.5px',
                      }}
                    >
                      <strong style={{ color: '#96723D' }}>Phản hồi từ VESTORA: </strong>
                      <span>{existingReview.reply.content}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Danh sách sản phẩm đính kèm trực tiếp trong thẻ vận đơn (chiều đi / chiều về) */
function ShipmentItemsSummary({ items = [], orderItems = [], isReturn = false }) {
  const normalized = normalizeShipmentDisplayItems(items, orderItems);
  if (normalized.length === 0) return null;

  return (
    <div
      style={{
        marginTop: '10px',
        marginBottom: '12px',
        padding: '10px 12px',
        borderRadius: '8px',
        border: '1px solid #E5E0D8',
        backgroundColor: '#FAF9F6',
      }}
    >
      <div
        className="d-flex align-items-center gap-1 fw-semibold text-dark mb-2"
        style={{ fontSize: '12px' }}
      >
        <Package size={14} className={isReturn ? 'text-warning' : 'text-primary'} />
        <span>
          {isReturn
            ? `Sản phẩm trong vận đơn hoàn trả (${normalized.length})`
            : `Sản phẩm trong vận đơn giao đi (${normalized.length})`}
        </span>
      </div>
      <div className="d-flex flex-column gap-1">
        {normalized.map((item, i) => (
          <div
            key={`${item.sku || item.name}-${i}`}
            className="d-flex justify-content-between align-items-center py-1"
            style={{ fontSize: '12px', borderTop: i > 0 ? '1px solid #EFECE6' : 'none' }}
          >
            <div>
              <span className="fw-medium text-dark">{item.name}</span>
              {(item.size || item.color) && (
                <span className="text-muted ms-2">
                  {[item.size && `Size ${item.size}`, item.color].filter(Boolean).join(' • ')}
                </span>
              )}
            </div>
            <span className="badge bg-white text-dark border">
              {isReturn ? `Hoàn: x${item.quantity}` : `SL: x${item.quantity}`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 8. Bảng kê tài chính đơn hàng */
function OrderFinancialSummary({ order, isRental }) {
  return (
    <div
      style={{
        padding: '16px',
        background: '#FAFAF9',
        borderRadius: '12px',
        border: '1px solid #E5E0D8',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginBottom: '8px',
          fontSize: '13px',
        }}
      >
        <span style={{ color: '#78716C' }}>
          {isRental ? 'Tiền thuê trang phục:' : 'Tiền hàng:'}
        </span>

        <strong style={{ color: '#171717' }}>
          {formatCurrencyVND(
            isRental ? order.rentalFee : order.totalAmount
          )}
        </strong>
      </div>

      {isRental && order.depositAmount > 0 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginBottom: '8px',
            fontSize: '13px',
          }}
        >
          <span style={{ color: '#78716C' }}>
            Tiền đặt cọc bảo đảm:
          </span>

          <strong style={{ color: '#C5A880' }}>
            {formatCurrencyVND(order.depositAmount)}
          </strong>
        </div>
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginBottom: '8px',
          fontSize: '13px',
        }}
      >
        <span style={{ color: '#78716C' }}>
          Phương thức thanh toán:
        </span>

        <strong
          style={{
            color:
              order.paymentMethod === 'wallet'
                ? '#15803D'
                : '#B45309',
          }}
        >
          {!isRental ? customerSalePayment(order) : order.paymentMethod === 'wallet'
            ? 'Ví nội bộ Vestora (Đã thanh toán)'
            : 'Thanh toán khi nhận hàng (COD)'}
        </strong>
      </div>

      <hr
        style={{
          border: 'none',
          borderTop: '1px solid #E5E0D8',
          margin: '10px 0',
        }}
      />

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: '14px',
        }}
      >
        <span style={{ fontWeight: 600, color: '#171717' }}>
          {!isRental && order.consolidation?.shortageResolution === 'partial' ? 'Tổng sau điều chỉnh:' : 'Tổng thanh toán:'}
        </span>

        <strong
          style={{
            fontSize: '16px',
            color: '#96723D',
          }}
        >
          {formatCurrencyVND(
            isRental
              ? (order.rentalFee || 0) + (order.depositAmount || 0)
              : order.totalAmount || 0
          )}
        </strong>
      </div>
      {!isRental && order.refundedAmount > 0 && order.returnStatus !== 'completed' && (
        <p>Đã hoàn {formatCurrencyVND(order.refundedAmount)} vào Ví Vestora.</p>
      )}
    </div>
  );
}

/** 9. Form hủy đơn */
function CancelOrderForm({
  isRental = true,
  isRequested = false,
  cancelReason,
  setCancelReason,
  isSubmitting,
  onBack,
  onSubmit,
}) {
  return (
    <form
      onSubmit={onSubmit}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
      }}
    >
      <div
        style={{
          fontSize: '13px',
          color: '#57534E',
          lineHeight: 1.6,
        }}
      >
        {isRental && isRequested ? <>Cửa hàng chưa xác nhận đơn. Khi hủy, bạn được hoàn 100% tiền thuê và tiền cọc đã thanh toán về ví Vestora, không thu phí hủy.</> : isRental ? <>Đơn đã xác nhận và chưa bàn giao được hủy tự động. Hủy trước
        thời điểm bắt đầu thuê từ 24 giờ trở lên: hoàn toàn bộ tiền
        thuê và tiền cọc vào ví Vestora. Hủy khi còn dưới 24 giờ: giữ
        phí một ngày thuê, hoàn phần tiền thuê còn lại và toàn bộ
        tiền cọc.</> : <>Bạn được hủy khi đơn chưa có vận đơn, kể cả đã đóng gói xong.
        Tiền đã thanh toán bằng ví được hoàn toàn bộ về ví Vestora, không thu phí hủy.
        Đơn COD chưa thanh toán sẽ không phát sinh hoàn tiền.</>}
      </div>

      <div>
        <label
          htmlFor="rental-cancel-reason"
          style={{
            display: 'block',
            fontSize: '12px',
            fontWeight: 600,
            color: '#171717',
            marginBottom: '6px',
          }}
        >
          Lý Do Hủy Đơn:{' '}
          {isRental ? <span style={{ color: '#DC2626' }}>*</span> : <span>(không bắt buộc)</span>}
        </label>

        <textarea
          id="rental-cancel-reason"
          rows={3}
          required={isRental}
          minLength={isRental ? 3 : undefined}
          maxLength={500}
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
          placeholder="VD: Thay đổi kế hoạch sự kiện, chọn nhầm kích thước..."
          style={{
            width: '100%',
            padding: '10px 12px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            fontSize: '13px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: '10px',
          marginTop: '10px',
        }}
      >
        <button
          type="button"
          onClick={onBack}
          disabled={isSubmitting}
          style={{
            padding: '8px 16px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            background: '#FFFFFF',
            color: '#44403C',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Quay Lại
        </button>

        <button
          type="submit"
          disabled={
            isSubmitting ||
            (isRental && cancelReason.trim().length < 3) ||
            cancelReason.trim().length > 500
          }
          style={{
            padding: '8px 18px',
            borderRadius: '6px',
            border: 'none',
            background: '#DC2626',
            color: '#FFFFFF',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {isSubmitting ? 'Đang Hủy...' : 'Xác Nhận Hủy Đơn'}
        </button>
      </div>
    </form>
  );
}

/** 10. Form Khiếu Nại Đổi Trả 24h */
function DisputeOrderForm({
  disputeReason,
  setDisputeReason,
  disputeDesc,
  setDisputeDesc,
  evidenceUrl,
  setEvidenceUrl,
  isSubmitting,
  onBack,
  onSubmit,
}) {
  return (
    <form
      onSubmit={onSubmit}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
      }}
    >
      <div
        style={{
          padding: '12px 14px',
          background: '#EFF6FF',
          border: '1px solid #BFDBFE',
          borderRadius: '8px',
          color: '#1E40AF',
          fontSize: '12px',
        }}
      >
        Chính sách bảo đảm Haute Couture: Quý khách được quyền
        khiếu nại đổi trả trong vòng 24 giờ kể từ thời điểm shipper
        GHN giao đồ thành công.
      </div>

      <div>
        <label
          style={{
            display: 'block',
            fontSize: '12px',
            fontWeight: 600,
            color: '#171717',
            marginBottom: '6px',
          }}
        >
          Lý Do Đổi Trả:
        </label>

        <select
          value={disputeReason}
          onChange={(e) => setDisputeReason(e.target.value)}
          style={{
            width: '100%',
            padding: '10px 12px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            fontSize: '13px',
            boxSizing: 'border-box',
          }}
        >
          <option value="manufacturing_defect">
            Lỗi từ xưởng may / rách chỉ / thiếu cúc
          </option>
          <option value="stain_damage">
            Trang phục bị ố bẩn trước khi nhận
          </option>
          <option value="wrong_item">
            Giao sai mẫu / sai kích thước yêu cầu
          </option>
          <option value="other">
            Lý do kỹ thuật khác
          </option>
        </select>
      </div>

      <div>
        <label
          style={{
            display: 'block',
            fontSize: '12px',
            fontWeight: 600,
            color: '#171717',
            marginBottom: '6px',
          }}
        >
          Mô Tả Chi Tiết Lỗi:{' '}
          <span style={{ color: '#DC2626' }}>*</span>
        </label>

        <textarea
          rows={3}
          required
          value={disputeDesc}
          onChange={(e) => setDisputeDesc(e.target.value)}
          placeholder="Mô tả cụ thể vị trí lỗi trên trang phục (tối thiểu 10 ký tự)..."
          style={{
            width: '100%',
            padding: '10px 12px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            fontSize: '13px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <div>
        <label
          style={{
            display: 'block',
            fontSize: '12px',
            fontWeight: 600,
            color: '#171717',
            marginBottom: '6px',
          }}
        >
          Đường Dẫn Ảnh Minh Chứng (URL):
        </label>

        <input
          type="text"
          value={evidenceUrl}
          onChange={(e) => setEvidenceUrl(e.target.value)}
          placeholder="https://... (phân cách bằng dấu phẩy nếu nhiều ảnh)"
          style={{
            width: '100%',
            padding: '10px 12px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            fontSize: '13px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: '10px',
          marginTop: '10px',
        }}
      >
        <button
          type="button"
          onClick={onBack}
          disabled={isSubmitting}
          style={{
            padding: '8px 16px',
            borderRadius: '6px',
            border: '1px solid #D6D3D1',
            background: '#FFFFFF',
            color: '#44403C',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Quay Lại
        </button>

        <button
          type="submit"
          disabled={isSubmitting}
          style={{
            padding: '8px 18px',
            borderRadius: '6px',
            border: 'none',
            background: '#D97706',
            color: '#FFFFFF',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {isSubmitting ? 'Đang Gửi...' : 'Nộp Đơn Khiếu Nại'}
        </button>
      </div>
    </form>
  );
}

/** 11. Lightbox phóng to ảnh bằng chứng */
function EvidenceLightboxModal({ imageSrc, onClose }) {
  if (!imageSrc) return null;

  return (
    <div
      role="dialog"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(0,0,0,0.75)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          position: 'relative',
          maxWidth: '90vw',
          maxHeight: '90vh',
          background: '#FFFFFF',
          padding: '8px',
          borderRadius: '12px',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 8px',
            borderBottom: '1px solid #E5E7EB',
            marginBottom: '8px',
          }}
        >
          <strong
            style={{
              fontSize: '13px',
              color: '#166534',
            }}
          >
            Ảnh chụp khi giao hàng thành công
          </strong>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              fontSize: '18px',
              cursor: 'pointer',
              lineHeight: 1,
              color: '#6B7280',
            }}
          >
            ✕
          </button>
        </div>

        <img
          src={imageSrc}
          alt="Ảnh xác nhận khi nhận hàng"
          style={{
            maxWidth: '100%',
            maxHeight: '75vh',
            objectFit: 'contain',
            borderRadius: '8px',
            display: 'block',
          }}
        />
      </div>
    </div>
  );
}

/* ==========================================================================
   MAIN COMPONENT: OrderTrackingDetailModal
   ========================================================================== */

/**
 * Component modal hiển thị chi tiết theo dõi vận chuyển, hủy đơn, khiếu nại đổi trả và đánh giá đơn hàng.
 */
export default function OrderTrackingDetailModal({
  isOpen,
  onClose,
  order,
  orderType = 'rental',
  onOrderUpdated,
}) {
  const [trackingData, setTrackingData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Các chế độ: tracking | cancel | dispute | return.
  const [viewMode, setViewMode] = useState('tracking');
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [disputeReason, setDisputeReason] = useState(
    'manufacturing_defect'
  );
  const [disputeDesc, setDisputeDesc] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [saleCancellationBlocked, setSaleCancellationBlocked] = useState(false);
  const [selectedEvidenceImage, setSelectedEvidenceImage] =
    useState(null);

  // UC-41: State modal đánh giá sản phẩm từ chi tiết đơn hàng
  const [reviewModalProduct, setReviewModalProduct] = useState(null);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [orderReviews, setOrderReviews] = useState([]);

  /**
   * Gọi API tải danh sách đánh giá sản phẩm hiện có của đơn hàng và lưu vào state.
   */
  const fetchOrderReviewsList = useCallback(async (oid) => {
    if (!oid) {
      setOrderReviews([]);
      return;
    }
    try {
      const res = await getOrderReviews(oid);
      setOrderReviews(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setOrderReviews([]);
    }
  }, []);

  /**
   * Lưu sản phẩm được chọn và mở modal đánh giá chất lượng sản phẩm trong đơn hàng.
   */
  const handleOpenReview = (item = null) => {
    setReviewModalProduct(item);
    setIsReviewModalOpen(true);
  };

  // Giữ cơ chế xử lý hủy đơn từ main2.
  const cancellationInFlight = useRef(false);
  const cancellationContext = useRef(0);
  const cancelCloseTimer = useRef(null);

  // Nạp dữ liệu vận chuyển thời gian thực từ GHN.
  const fetchTracking = useCallback(async (code, force = false) => {
    if (!code) return;

    if (!force) {
      setLoading(true);
    }

    setErrorMsg('');

    try {
      const res = await trackShipmentApi(code, { force });

      if (res?.success && res.data) {
        setTrackingData(res.data);
      } else {
        setErrorMsg(
          res?.message || 'Không tìm thấy dữ liệu vận chuyển.'
        );
      }
    } catch (err) {
      setErrorMsg(
        err?.response?.data?.message ||
          err?.message ||
          'Lỗi khi tải dữ liệu vận chuyển.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const modalOrderId = order?._id;
  const targetTrackingCode = order?.orderCode || order?.shipment?.trackingCode || modalOrderId;

  useEffect(() => {
    cancellationContext.current += 1;

    if (isOpen && modalOrderId) {
      setViewMode('tracking');
      setActionError('');
      setActionSuccess('');
      cancellationInFlight.current = false;
      setIsSubmitting(false);
      setCancelReason('');
      setSaleCancellationBlocked(false);
      setDisputeDesc('');

      fetchTracking(targetTrackingCode);
      fetchOrderReviewsList(modalOrderId);
    } else {
      setTrackingData(null);
      setErrorMsg('');
      setOrderReviews([]);
    }

    return () => {
      cancellationContext.current += 1;
      clearTimeout(cancelCloseTimer.current);
    };
  }, [isOpen, modalOrderId, orderType, targetTrackingCode, fetchTracking, fetchOrderReviewsList]);

  if (!isOpen || !order) return null;

  const isRental =
    orderType === 'rental' ||
    Boolean(order.rentalFee !== undefined && order.rentalStatus);

  const saleHasOutbound = [...(order.shipments || []), order.shipment].some(
    (shipment) => shipment?.shipmentType === 'outbound'
  );
  const canCancelSale = !isRental && !saleCancellationBlocked && order.canCancel === true &&
    ['draft', 'requested', 'awaiting_stock', 'confirmed', 'processing'].includes(order.orderStatus) &&
    !saleHasOutbound && !order.outboundCreationPending;

  // Đơn thuê đang gom hàng vẫn hủy được, backend chặn khi đã có phiếu gom xuất kho
  const canCancelRental = isRental && ['requested', 'confirmed', 'awaiting_stock'].includes(order.rentalStatus);

  const orderItems =
    order.items || order.orderDetails || order.details || [];

  // Kiểm tra điều kiện nộp khiếu nại đổi trả 24h của đơn thuê.
  const isWithin24hWindow = () => {
    if (
      !['renting', 'ready_for_pickup'].includes(order.rentalStatus)
    ) {
      return false;
    }

    const baseDate =
      order.actualPickupDate ||
      order.actualDeliveryDate ||
      order.startDate ||
      order.updatedAt;

    const elapsed = Date.now() - new Date(baseDate).getTime();

    return elapsed <= 24 * 60 * 60 * 1000;
  };

  /**
   * Kiểm tra điều kiện, gửi yêu cầu hủy đơn thuê hoặc đơn mua lên server và hiển thị kết quả hoàn tiền.
   */
  const handleCancelSubmit = async (e) => {
    e.preventDefault();

    if (cancellationInFlight.current || actionSuccess) return;

    const reason = cancelReason.trim();

    if ((!isRental && !canCancelSale) || (isRental && !canCancelRental)) {
      setActionError('Đơn hàng không còn đủ điều kiện hủy. Vui lòng tải lại.');
      return;
    }
    if ((isRental && reason.length < 3) || reason.length > 500) {
      setActionError(isRental ? 'Lý do hủy đơn cần từ 3 đến 500 ký tự' : 'Lý do hủy tối đa 500 ký tự');
      return;
    }

    cancellationInFlight.current = true;

    const requestContext = cancellationContext.current;

    setIsSubmitting(true);
    setActionError('');

    try {
      const result = await (isRental ? cancelRentalOrder : cancelSalesOrder)(order._id, reason);

      if (onOrderUpdated) onOrderUpdated();

      if (requestContext !== cancellationContext.current) return;

      const summary = result?.data?.refundSummary;

      setActionSuccess(
        !isRental
          ? `Hủy đơn mua thành công!${summary?.totalRefunded > 0 ? ` Hoàn vào ví ${formatCurrencyVND(summary.totalRefunded)}. Không thu phí hủy.` : ''}`
          : summary
          ? `Hủy đơn thuê thành công! Hoàn vào ví ${formatCurrencyVND(
              summary.rentalFeeRefunded +
                summary.totalDepositRefunded
            )}. Phí hủy: ${formatCurrencyVND(
              summary.cancellationFee
            )}.`
          : 'Hủy đơn thuê thành công!'
      );

      cancelCloseTimer.current = setTimeout(onClose, 1200);
    } catch (err) {
      if (requestContext === cancellationContext.current) {
        setActionError(
          err?.response?.data?.message ||
            err?.message ||
            (isRental ? 'Không thể hủy đơn thuê.' : 'Không thể hủy đơn mua.')
        );
        if (!isRental && err?.status === 409) {
          setSaleCancellationBlocked(true);
          setViewMode('tracking');
          onOrderUpdated?.();
        }
      }
    } finally {
      if (requestContext === cancellationContext.current) {
        cancellationInFlight.current = false;
        setIsSubmitting(false);
      }
    }
  };

  /**
   * Xác thực mô tả lỗi và gửi phiếu khiếu nại đổi trả 24 giờ cho đơn thuê lên hệ thống.
   */
  const handleDisputeSubmit = async (e) => {
    e.preventDefault();

    if (!disputeDesc.trim() || disputeDesc.trim().length < 10) {
      setActionError(
        'Vui lòng mô tả chi tiết lỗi phát hiện (tối thiểu 10 ký tự)'
      );
      return;
    }

    setIsSubmitting(true);
    setActionError('');

    try {
      const images = evidenceUrl.trim()
        ? evidenceUrl
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [
            'https://images.unsplash.com/photo-1515886657613-9f3515b0c78f?auto=format&fit=crop&w=400&q=80',
          ];

      await createRentalClaim(order._id, {
        reason: disputeReason,
        description: disputeDesc,
        evidenceImages: images,
      });

      setActionSuccess(
        'Đã nộp phiếu yêu cầu đổi trả 24h thành công! CSKH sẽ phản hồi trong 72h.'
      );

      setTimeout(() => {
        if (onOrderUpdated) onOrderUpdated();
        onClose();
      }, 1500);
    } catch (err) {
      setActionError(
        err?.response?.data?.message ||
          err?.message ||
          'Không thể gửi khiếu nại đổi trả.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // Mở đúng luồng trả hàng theo loại đơn.
  if (viewMode === 'return') {
    const ReturnWorkflow = isRental
      ? RentalReturnWorkflow
      : SalesReturnWorkflow;

    return (
      <ReturnWorkflow
        show
        orderId={order._id}
        onClose={() => {
          setViewMode('tracking');
          onOrderUpdated?.();
        }}
      />
    );
  }

  return (
    <HauteCoutureModal
      isOpen={isOpen}
      onClose={onClose}
      title={
        viewMode === 'cancel'
          ? (isRental ? 'Hủy Đơn Thuê Trang Phục' : 'Hủy Đơn Mua')
          : viewMode === 'dispute'
            ? 'Yêu Cầu Đổi Trả Do Lỗi Sản Xuất (24h)'
            : `Tiến Trình & Chi Tiết Đơn Hàng #${
                order.orderCode ||
                order._id?.slice(-6).toUpperCase()
              }`
      }
      subtitle={
        viewMode === 'tracking'
          ? `${
              isRental ? 'Đơn thuê trang phục' : 'Đơn mua sắm'
            } • Ngày đặt: ${formatDate(order.createdAt)}`
          : undefined
      }
      maxWidth="780px"
    >
      {/* Thông báo lỗi / thành công khi thao tác */}
      {actionError && (
        <div
          style={{
            padding: '12px 16px',
            background: '#FEF2F2',
            border: '1px solid #FECACA',
            borderRadius: '8px',
            color: '#DC2626',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {actionError}
        </div>
      )}

      {actionSuccess && (
        <div
          style={{
            padding: '12px 16px',
            background: '#F0FDF4',
            border: '1px solid #BBF7D0',
            borderRadius: '8px',
            color: '#16A34A',
            marginBottom: '16px',
            fontSize: '13px',
          }}
        >
          {actionSuccess}
        </div>
      )}

      {/* MODE 1: HỦY ĐƠN */}
      {viewMode === 'cancel' && !actionSuccess && (
        <CancelOrderForm
          isRental={isRental}
          isRequested={order.rentalStatus === 'requested'}
          cancelReason={cancelReason}
          setCancelReason={setCancelReason}
          isSubmitting={isSubmitting}
          onBack={() => setViewMode('tracking')}
          onSubmit={handleCancelSubmit}
        />
      )}

      {/* MODE 2: KHIẾU NẠI ĐỔI TRẢ 24H */}
      {viewMode === 'dispute' && (
        <DisputeOrderForm
          disputeReason={disputeReason}
          setDisputeReason={setDisputeReason}
          disputeDesc={disputeDesc}
          setDisputeDesc={setDisputeDesc}
          evidenceUrl={evidenceUrl}
          setEvidenceUrl={setEvidenceUrl}
          isSubmitting={isSubmitting}
          onBack={() => setViewMode('tracking')}
          onSubmit={handleDisputeSubmit}
        />
      )}

      {/* MODE 3: TIẾN TRÌNH VẬN CHUYỂN & CHI TIẾT ĐƠN HÀNG */}
      {viewMode === 'tracking' && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
          }}
        >
          {isRental && <RentalCancellationSummary order={order} />}
          {!isRental && customerSalePhase(order) && <strong>{customerSalePhase(order)}</strong>}
          {(isRental || !order.fulfillmentPhase) && (
            <ConsolidationPanel orderType={isRental ? 'rental' : 'sale'} orderId={order._id}
              status={isRental ? order.rentalStatus : order.orderStatus} required={order.consolidation?.required} />
          )}
          {loading && !trackingData ? (
            <div
              style={{
                padding: '40px 0',
                textAlign: 'center',
                color: '#78716C',
              }}
            >
              <Loader2
                size={32}
                className="animate-spin"
                style={{
                  margin: '0 auto 12px auto',
                  display: 'block',
                  color: '#96723D',
                }}
              />

              <p style={{ fontSize: '13px', margin: 0 }}>
                Đang nạp tiến trình vận chuyển thời gian thực từ GHN...
              </p>
            </div>
          ) : errorMsg && !trackingData ? (
            <div
              style={{
                padding: '16px',
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '8px',
                color: '#DC2626',
                fontSize: '13px',
              }}
            >
              {errorMsg}
            </div>
          ) : null}

          {/* KHỐI 1: TIẾN TRÌNH VẬN CHUYỂN & TRẠNG THÁI GHN (HIỂN THỊ 2 CHIỀU: GIAO ĐI & HOÀN TRẢ) */}
          {(() => {
            const allShipments = Array.isArray(order.shipments)
              ? order.shipments
              : (order.shipment ? [order.shipment] : []);

            // 1. Chiều đi: Showroom ➔ Quý khách
            const outboundShipments = allShipments.filter((s) => s && s.shipmentType !== 'return');
            const sortedOutbound = [...outboundShipments].sort(
              (a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0)
            );
            const latestOutbound = sortedOutbound[0] || (trackingData && trackingData.shipmentType !== 'return' ? trackingData : null);

            // 2. Chiều về: Quý khách ➔ Showroom
            const returnShipments = allShipments.filter((s) => s && s.shipmentType === 'return');
            const sortedReturn = [...returnShipments].sort(
              (a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0)
            );
            const latestReturn = sortedReturn[0] || (trackingData && trackingData.shipmentType === 'return' ? trackingData : null);

            const noun = isRental ? 'trang phục' : 'sản phẩm';
            const isOrderReturned = isRental
              ? order.rentalStatus === 'returned'
              : order.returnStatus === 'completed';
            const returnStatus = latestReturn?.shipmentStatus;
            const hasActiveReturn = latestReturn && ['preparing', 'shipped'].includes(returnStatus);
            const isReturnDelivered = Boolean(latestReturn && returnStatus === 'delivered' && !latestReturn.settled);
            const isPartiallyReturnedRental = isRental && order.rentalStatus === 'partially_returned';
            const remainingRentalCount = isRental
              ? orderItems.reduce(
                  (sum, it) =>
                    sum +
                    (it.remainingQuantity != null
                      ? Number(it.remainingQuantity)
                      : Number(it.quantity || 1)),
                  0
                )
              : 0;

            const saleDeliveredAt = latestOutbound?.deliveredAt || order.completedAt;
            const withinSale24h = Boolean(
              saleDeliveredAt && (Date.now() - new Date(saleDeliveredAt).getTime() <= 24 * 60 * 60 * 1000)
            );
            const canCustomerReturn = isRental
              ? (['renting', 'partially_returned', 'overdue'].includes(order.rentalStatus) && !hasActiveReturn && !isReturnDelivered && !isOrderReturned)
              : (order.orderStatus === 'completed' && order.paymentStatus === 'paid' && withinSale24h && !hasActiveReturn && !isReturnDelivered && !isOrderReturned);
            const isSaleExpired24h = !isRental && order.orderStatus === 'completed' && order.paymentStatus === 'paid' && !withinSale24h && !hasActiveReturn && !isReturnDelivered && !isOrderReturned;

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* 1. CHIỀU ĐI: GIAO HÀNG (Showroom ➔ Quý khách) */}
                <div
                  className="tracking-result-card"
                  style={{
                    margin: 0,
                    padding: '20px',
                    borderRadius: '12px',
                    border: '1px solid #E5E0D8',
                    backgroundColor: '#FFFFFF',
                  }}
                >
                  <div className="d-flex align-items-center justify-content-between mb-3 border-bottom pb-2">
                    <div className="d-flex align-items-center gap-2">
                      <div
                        style={{
                          padding: '6px',
                          borderRadius: '6px',
                          backgroundColor: '#EFF6FF',
                          color: '#2563EB',
                        }}
                      >
                        <Truck size={18} />
                      </div>
                      <div>
                        <h6 className="fw-bold mb-0 text-dark" style={{ fontSize: '14px' }}>
                          1. Chiều giao {noun} (Showroom ➔ Quý khách)
                        </h6>
                        <small className="text-muted">
                          {latestOutbound?.trackingCode
                            ? `Mã vận đơn GHN: ${latestOutbound.trackingCode}`
                            : 'Chưa có mã vận đơn chuyển phát'}
                          {sortedOutbound.length > 1 && (
                            <span className="badge bg-light text-secondary border ms-2">
                              Vận đơn mới nhất
                            </span>
                          )}
                        </small>
                      </div>
                    </div>

                    {latestOutbound?.shipmentStatus && (
                      <span className={`tracking-status-badge status-${latestOutbound.shipmentStatus}`}>
                        {latestOutbound.shipmentStatus === 'delivered'
                          ? 'Giao hàng thành công'
                          : latestOutbound.shipmentStatus === 'shipped'
                          ? 'Đang giao hàng'
                          : latestOutbound.shipmentStatus === 'preparing'
                          ? 'Đang chuẩn bị'
                          : latestOutbound.shipmentStatus === 'cancelled'
                          ? 'Vận đơn đã hủy'
                          : latestOutbound.shipmentStatus}
                      </span>
                    )}
                  </div>

                  {latestOutbound ? (
                    <>
                      <TrackingStepper
                        currentStep={getStepIndex(latestOutbound.shipmentStatus)}
                        shipmentStatus={latestOutbound.shipmentStatus}
                      />

                      <TrackingInfoGrid
                        receiverInfo={latestOutbound.receiverInfo || (trackingData?.shipmentType !== 'return' ? trackingData?.receiverInfo : null)}
                        storeInfo={latestOutbound.senderInfo || (trackingData?.shipmentType !== 'return' ? trackingData?.storeInfo : null)}
                        expectedDeliveryTime={latestOutbound.expectedDeliveryTime || (trackingData?.shipmentType !== 'return' ? trackingData?.expectedDeliveryTime : null)}
                        deliveredAt={latestOutbound.deliveredAt || (trackingData?.shipmentType !== 'return' ? trackingData?.deliveredAt : null)}
                      />

                      <TrackingProofAndFailureAlerts
                        deliveryProofImage={latestOutbound.deliveryProofImage}
                        failureReason={latestOutbound.shipmentStatus === 'failed' ? latestOutbound.failureReason : null}
                        cancellationReason={latestOutbound.shipmentStatus === 'cancelled' ? latestOutbound.cancellationReason : null}
                        onImageClick={(img) => setSelectedEvidenceImage(img)}
                      />

                      <ShipmentItemsSummary
                        items={latestOutbound.items?.length ? latestOutbound.items : orderItems}
                        orderItems={orderItems}
                        isReturn={false}
                      />

                      <TrackingTimeline
                        statusHistory={latestOutbound.statusHistory}
                        onImageClick={(img) => setSelectedEvidenceImage(img)}
                      />
                    </>
                  ) : (
                    <div className="small text-muted py-2 fst-italic">
                      Showroom đang chuẩn bị {noun} và sẽ tạo vận đơn chuyển phát GHN sớm nhất.
                    </div>
                  )}
                </div>

                {/* 2. CHIỀU VỀ: HOÀN TRẢ HÀNG (Quý khách ➔ Showroom) */}
                <div
                  className="tracking-result-card"
                  style={{
                    margin: 0,
                    padding: '20px',
                    borderRadius: '12px',
                    border: isOrderReturned
                      ? '1px solid #BBF7D0'
                      : hasActiveReturn || isReturnDelivered
                      ? '1px solid #FDE68A'
                      : '1px solid #E5E0D8',
                    backgroundColor: isOrderReturned
                      ? '#F0FDF4'
                      : hasActiveReturn || isReturnDelivered
                      ? '#FFFDF7'
                      : '#FAFAF9',
                  }}
                >
                  <div className="d-flex align-items-center justify-content-between mb-3 border-bottom pb-2">
                    <div className="d-flex align-items-center gap-2">
                      <div
                        style={{
                          padding: '6px',
                          borderRadius: '6px',
                          backgroundColor: isOrderReturned
                            ? '#DCFCE7'
                            : hasActiveReturn || isReturnDelivered
                            ? '#FEF3C7'
                            : '#F3F4F6',
                          color: isOrderReturned
                            ? '#16A34A'
                            : hasActiveReturn || isReturnDelivered
                            ? '#B45309'
                            : '#4B5563',
                        }}
                      >
                        <RotateCcw size={18} />
                      </div>
                      <div>
                        <h6 className="fw-bold mb-0 text-dark" style={{ fontSize: '14px' }}>
                          2. Chiều hoàn trả {noun} (Quý khách ➔ Showroom)
                        </h6>
                        <small className="text-muted">
                          {latestReturn?.trackingCode
                            ? `Mã vận đơn GHN: ${latestReturn.trackingCode}`
                            : isOrderReturned
                            ? `Đã hoàn tất trả ${noun} tại Showroom`
                            : 'Chưa có mã vận đơn trả'}
                          {sortedReturn.length > 1 && (
                            <span className="badge bg-light text-secondary border ms-2">
                              Vận đơn mới nhất
                            </span>
                          )}
                        </small>
                      </div>
                    </div>

                    {/* Badge trạng thái chiều về */}
                    {isOrderReturned ? (
                      <span className="tracking-badge-delivered" style={{ background: '#DCFCE7', color: '#15803D' }}>
                        <CheckCircle size={13} /> {isRental ? 'Đã trả đồ & hoàn cọc' : 'Đã trả hàng & hoàn tiền'}
                      </span>
                    ) : latestReturn?.shipmentStatus && (!isPartiallyReturnedRental || hasActiveReturn || isReturnDelivered) ? (
                      <span className={`tracking-status-badge status-${latestReturn.shipmentStatus}`}>
                        {latestReturn.shipmentStatus === 'delivered'
                          ? 'Đã về shop, chờ nghiệm thu'
                          : latestReturn.shipmentStatus === 'shipped'
                          ? 'Đang chuyển về shop'
                          : latestReturn.shipmentStatus === 'preparing'
                          ? 'Chờ shipper lấy hàng trả'
                          : latestReturn.shipmentStatus === 'failed'
                          ? 'Thu hồi thất bại'
                          : latestReturn.shipmentStatus === 'cancelled'
                          ? 'Vận đơn trả đã hủy'
                          : latestReturn.shipmentStatus}
                      </span>
                    ) : null}
                  </div>

                  {/* NỘI DUNG CHI TIẾT CHIỀU VỀ */}
                  {isOrderReturned ? (
                    <div>
                      <div className="alert alert-success py-2 px-3 small d-flex align-items-center gap-2 mb-2">
                        <CheckCircle size={16} className="text-success flex-shrink-0" />
                        <span>
                          {isRental
                            ? 'Đơn thuê đã hoàn tất trả đồ thành công. Tiền cọc đã được quyết toán vào Ví Vestora của quý khách.'
                            : 'Đơn mua đã hoàn tất trả hàng. Tiền hoàn đã được quyết toán vào Ví Vestora của quý khách.'}
                        </span>
                      </div>
                      <ShipmentItemsSummary
                        items={latestReturn?.items?.length ? latestReturn.items : (order.returnItems?.length ? order.returnItems : orderItems)}
                        orderItems={orderItems}
                        isReturn={true}
                      />
                      {latestReturn?.statusHistory && (
                        <TrackingTimeline
                          statusHistory={latestReturn.statusHistory}
                          onImageClick={(img) => setSelectedEvidenceImage(img)}
                        />
                      )}
                    </div>
                  ) : hasActiveReturn || isReturnDelivered ? (
                    <div>
                      {returnStatus === 'preparing' && (
                        <div className="alert alert-warning py-2 px-3 small d-flex align-items-center gap-2 mb-2">
                          <Clock size={16} className="text-warning flex-shrink-0" />
                          <span>
                            Yêu cầu thu hồi qua GHN đã tạo thành công! Shipper GHN sẽ liên hệ quý khách để lấy hàng.
                          </span>
                        </div>
                      )}
                      {returnStatus === 'delivered' && (
                        <div className="alert alert-info py-2 px-3 small d-flex align-items-center gap-2 mb-2">
                          <Package size={16} className="text-info flex-shrink-0" />
                          <span>
                            {isRental
                              ? 'Trang phục đã giao về Showroom an toàn. Chi nhánh đang kiểm định nghiệm thu KCS để hoàn cọc vào ví cho bạn.'
                              : 'Sản phẩm đã giao về Showroom an toàn. Chi nhánh đang kiểm định KCS để hoàn tiền vào Ví Vestora cho bạn.'}
                          </span>
                        </div>
                      )}

                      <div className="d-flex justify-content-end mb-2">
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-dark"
                          onClick={() => setViewMode('return')}
                        >
                          {returnStatus === 'preparing'
                            ? `Tải / Xem video trả ${noun}`
                            : `Xem video trả ${noun}`}
                        </button>
                      </div>

                      <ShipmentItemsSummary
                        items={latestReturn?.items?.length ? latestReturn.items : (order.returnItems?.length ? order.returnItems : orderItems)}
                        orderItems={orderItems}
                        isReturn={true}
                      />

                      {latestReturn?.statusHistory && (
                        <TrackingTimeline
                          statusHistory={latestReturn.statusHistory}
                          onImageClick={(img) => setSelectedEvidenceImage(img)}
                        />
                      )}
                    </div>
                  ) : canCustomerReturn ? (
                    /* NƠI HIỂN THỊ NÚT TRẢ HÀNG / TRẢ ĐỒ KHI CẦN TẠO ĐƠN */
                    <div
                      style={{
                        padding: '16px',
                        backgroundColor: '#FFFBEB',
                        borderRadius: '8px',
                        border: '1px dashed #FDE68A',
                        textAlign: 'center',
                      }}
                    >
                      {isPartiallyReturnedRental && (
                        <div className="alert alert-success py-2 px-3 small mb-2 text-start">
                          Đơn thuê đã hoàn trả một phần (đã hoàn cọc{' '}
                          <strong>{formatCurrencyVND(order.refundedDepositAmount || 0)}</strong>). Còn{' '}
                          <strong>{remainingRentalCount}</strong> trang phục cần gửi trả tiếp.
                        </div>
                      )}
                      {latestReturn?.shipmentStatus === 'cancelled' && (
                        <div className="alert alert-warning py-1 px-2 small mb-2 text-start">
                          Vận đơn thu hồi trước đó đã bị hủy. Quý khách có thể gửi lại yêu cầu trả mới bất kỳ lúc nào.
                        </div>
                      )}
                      <p className="mb-2 text-dark" style={{ fontSize: '13px' }}>
                        {isRental
                          ? 'Quý khách đã sẵn sàng trả đồ? Nhấn nút bên dưới để shipper GHN tới tận nơi nhận đồ hoàn trả về Showroom.'
                          : 'Sản phẩm mặc không vừa hoặc cần hoàn trả? Nhấn nút bên dưới (trong vòng 24h từ lúc nhận) để shipper GHN tới lấy hàng miễn phí ship chiều về.'}
                      </p>
                      <button
                        type="button"
                        className="btn btn-warning d-inline-flex align-items-center gap-2 fw-semibold px-4 py-2"
                        style={{
                          backgroundColor: '#D97706',
                          borderColor: '#D97706',
                          color: '#FFFFFF',
                          borderRadius: '8px',
                          fontSize: '13px',
                          cursor: 'pointer',
                        }}
                        onClick={() => setIsReturnModalOpen(true)}
                      >
                        <RotateCcw size={16} />
                        <span>{isRental ? 'Yêu Cầu Trả Đồ Qua GHN' : 'Yêu Cầu Trả Hàng Qua GHN'}</span>
                      </button>
                    </div>
                  ) : isSaleExpired24h ? (
                    <div className="small text-muted py-2 fst-italic">
                      Đã quá thời hạn 24 giờ kể từ lúc nhận hàng thành công để gửi yêu cầu trả hàng.
                    </div>
                  ) : (
                    <div className="small text-muted py-2 fst-italic">
                      {isRental
                        ? (['draft', 'confirmed'].includes(order.rentalStatus)
                          ? 'Mục hoàn trả sẽ tự động kích hoạt sau khi quý khách nhận được trang phục.'
                          : 'Đơn hàng đang trong trạng thái xử lý.')
                        : 'Mục hoàn trả sẽ kích hoạt trong vòng 24 giờ sau khi giao hàng thành công và đã thanh toán đủ.'}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* KHỐI 2: DANH SÁCH SẢN PHẨM TRONG ĐƠN (KÈM NÚT ĐÁNH GIÁ / KẾT QUẢ ĐÁNH GIÁ) */}
          <OrderProductsList
            orderItems={orderItems}
            order={order}
            isRental={isRental}
            orderReviews={orderReviews}
            onReviewItem={handleOpenReview}
          />

          {/* KHỐI 3: CHI TIẾT TÀI CHÍNH & THANH TOÁN */}
          <OrderFinancialSummary
            order={order}
            isRental={isRental}
          />

          {/* VIDEO GIAO HÀNG VÀ NHẬN HÀNG */}
          {isRental ? (
            <RentalDeliveryVideos orderId={order._id} />
          ) : (
            <SalesDeliveryVideos orderId={order._id} />
          )}

          {/* KẾT QUẢ TRẢ HÀNG MUA */}
          {!isRental && order.returnStatus === 'completed' && (
            <div role="status" className="alert alert-success">
              Đã trả hàng hoàn tất.

              {['refunded', 'partially_refunded'].includes(order.paymentStatus) && (
                <>
                  {' '}Đã hoàn{' '}
                  {formatCurrencyVND(order.refundedAmount)}
                  {' '}vào Ví Vestora của bạn.
                </>
              )}
            </div>
          )}

          {/* KHỐI 4: CÁC NÚT HÀNH ĐỘNG */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
              paddingTop: '8px',
            }}
          >
            <div>
              {(canCancelRental || canCancelSale) && (
                <button
                  type="button"
                  onClick={() => setViewMode('cancel')}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '6px',
                    border: '1px solid #FECACA',
                    backgroundColor: '#FEF2F2',
                    color: '#DC2626',
                    fontSize: '12px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <XCircle size={15} />
                  <span>{isRental ? 'Hủy Đơn Thuê' : 'Hủy Đơn Mua'}</span>
                </button>
              )}
              {!isRental && saleHasOutbound && ['draft', 'confirmed', 'processing'].includes(order.orderStatus) && (
                <p style={{ fontSize: '12px', color: '#57534E' }}>Đơn đã có vận đơn, không thể hủy.</p>
              )}

              {/* KHIẾU NẠI ĐƠN THUÊ */}
              {isRental && isWithin24hWindow() && (
                <button
                  type="button"
                  onClick={() => setViewMode('dispute')}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '6px',
                    border: '1px solid #FED7AA',
                    backgroundColor: '#FFFBEB',
                    color: '#D97706',
                    fontSize: '12px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <RotateCcw size={15} />
                  <span>Khiếu Nại Đổi Trả (24h)</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '8px 20px',
                borderRadius: '6px',
                border: '1px solid #E5E0D8',
                background: '#171717',
                color: '#F8F7F4',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Đóng
            </button>
          </div>
        </div>
      )}

      {/* Modal gửi yêu cầu trả hàng/đồ qua GHN của Khách hàng */}
      <ShipmentReturnModal
        show={isReturnModalOpen}
        onClose={() => setIsReturnModalOpen(false)}
        order={order}
        orderType={isRental ? 'rental' : 'sale'}
        orderItemsProp={orderItems}
        isCustomer={true}
        onSuccess={() => {
          setIsReturnModalOpen(false);
          const targetCode =
            order.orderCode ||
            order.shipment?.trackingCode ||
            order._id;
          if (targetCode) fetchTracking(targetCode);
          if (onOrderUpdated) onOrderUpdated();
        }}
      />

      {/* Lightbox xem ảnh bằng chứng giao hàng */}
      <EvidenceLightboxModal
        imageSrc={selectedEvidenceImage}
        onClose={() => setSelectedEvidenceImage(null)}
      />

      {/* UC-41: Modal Đánh giá sản phẩm */}
      {isReviewModalOpen && (
        <ProductReviewModal
          isOpen={isReviewModalOpen}
          onClose={() => setIsReviewModalOpen(false)}
          order={order}
          orderType={isRental ? 'rental' : 'sale'}
          initialProduct={reviewModalProduct}
          allProducts={
            reviewModalProduct
              ? [reviewModalProduct]
              : orderItems.filter((it) => !orderReviews.some((r) => String(r.productId?._id || r.productId || '') === extractItemProductId(it)))
          }
          onSuccess={() => {
            fetchOrderReviewsList(modalOrderId);
            if (onOrderUpdated) onOrderUpdated();
          }}
        />
      )}
    </HauteCoutureModal>
  );
}
