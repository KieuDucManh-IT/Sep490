import React, { useState } from 'react';
import {
  Truck,
  Clock,
  XCircle,
  Copy,
  Check,
  RotateCcw,
  Store,
  ExternalLink,
  Camera,
  AlertTriangle,
  CheckCircle2,
  Package,
  Printer,
} from 'lucide-react';

import {
  SHIPMENT_STATUS_MAP,
  formatCurrency,
  formatDate,
  sanitizeTimelineText,
  normalizeShipmentDisplayItems,
} from './shippingUtils';

import { getPrintTokenApi } from '../../services/shippingApi';

import '../../styles/ShippingModal.css';

/**
 * Component hiển thị dòng thời gian theo dõi vận đơn GHN cùng các thao tác in phiếu, hủy và thử lại
 */
export default function ShipmentTrackingTimeline({
  shipment,
  rentalStatus = null,
  salesReturnStatus = null,
  orderItems = [],
  returnItems = [],
  onCancel,
  onRetry,
  isBranchManager = false,
}) {
  const [copied, setCopied] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [actionError, setActionError] = useState('');
  const [printing, setPrinting] = useState(false);
  const [fallbackPrintUrl, setFallbackPrintUrl] = useState('');
  const [selectedImageModal, setSelectedImageModal] = useState(null);

  if (!shipment) return null;

  const completedRentalReturn =
    shipment.shipmentType === 'return' &&
    shipment.shipmentStatus === 'delivered' &&
    (rentalStatus === 'returned' || Boolean(shipment.settled));

  const completedSalesReturn =
    shipment.shipmentType === 'return' &&
    shipment.shipmentStatus === 'delivered' &&
    salesReturnStatus === 'completed';

  const waitingForInspection =
    shipment.shipmentType === 'return' &&
    (Boolean(rentalStatus) || shipment.orderType === 'sale') &&
    shipment.shipmentStatus === 'delivered';

  const statusDef = completedSalesReturn
    ? {
        text: 'Đã trả hàng hoàn tất',
        chipClass: 'completed',
      }
    : completedRentalReturn
      ? {
          text: 'Đã trả đồ hoàn tất',
          chipClass: 'completed',
        }
      : waitingForInspection
        ? {
            text: 'Đã về shop, chờ nghiệm thu',
            chipClass: 'processing',
          }
        : SHIPMENT_STATUS_MAP[shipment.shipmentStatus] || {
            text: shipment.shipmentStatus || 'Chưa xác định',
            chipClass: 'pending',
          };

  /**
   * Sao chép mã vận đơn GHN vào khay nhớ tạm và bật thông báo đã sao chép trong 2 giây
   */
  const handleCopyCode = () => {
    const code = shipment.trackingCode;

    if (code) {
      navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  /**
   * Đóng mở biểu mẫu nhập lý do hủy vận đơn và xóa thông báo lỗi thao tác trước đó
   */
  const handleCancelClick = () => {
    setActionError('');
    setConfirmingCancel((prev) => !prev);
  };

  /**
   * Kiểm tra độ dài lý do từ 3 đến 500 ký tự và gọi callback hủy vận đơn
   */
  const handleConfirmCancel = async (e) => {
    e.preventDefault();
    if (!onCancel || cancelling) return;
    const trimmedReason = cancelReason.trim();
    if (trimmedReason.length < 3 || trimmedReason.length > 500) {
      setActionError('Lý do hủy vận đơn phải từ 3 đến 500 ký tự.');
      return;
    }
    setActionError('');
    setCancelling(true);
    try {
      const res = await onCancel(shipment._id, trimmedReason);
      if (res?.success === false) {
        setActionError(res.message || 'Không thể hủy vận đơn.');
        return;
      }
      setConfirmingCancel(false);
      setCancelReason('');
    } catch (err) {
      setActionError(err?.message || 'Lỗi khi hủy vận đơn.');
    } finally {
      setCancelling(false);
    }
  };

  /**
   * [UC-53] Lấy token in phiếu gửi hàng A5 từ GHN và mở trang in ở tab mới.
   * API gọi tới: getPrintTokenApi -> GET /api/shipping/print-token/:trackingCode.
   * Bước tiếp theo: mở tab trống trước để tránh trình duyệt chặn popup; gán printUrl khi API trả về hoặc hiện nút fallback "Mở phiếu A5" nếu bị chặn.
   */
  const handlePrintA5 = async () => {
    if (!shipment.trackingCode || printing) return;
    setPrinting(true);
    setActionError('');
    setFallbackPrintUrl('');
    const printTab = window.open('', '_blank');
    try {
      const res = await getPrintTokenApi(shipment.trackingCode);
      const printUrl = res?.data?.printUrl;
      if (!printUrl) {
        if (printTab && !printTab.closed) printTab.close();
        setActionError(res?.message || 'Không lấy được link in phiếu GHN A5.');
        return;
      }
      if (printTab && !printTab.closed) {
        printTab.opener = null;
        printTab.location.href = printUrl;
      } else {
        setFallbackPrintUrl(printUrl);
      }
    } catch (err) {
      if (printTab && !printTab.closed) printTab.close();
      setActionError(
        err?.data?.message ||
        err?.response?.data?.message ||
        err?.message ||
        'Không thể tạo mã in phiếu GHN A5.'
      );
    } finally {
      setPrinting(false);
    }
  };

  const isPreparing = shipment.shipmentStatus === 'preparing';
  const isShipped = shipment.shipmentStatus === 'shipped';

  const isFailedOrCancelled = ['failed', 'cancelled'].includes(
    shipment.shipmentStatus
  );

  const isReturn = shipment.shipmentType === 'return';
  const trackingCode = shipment.trackingCode || '—';
  const isRealGhnTracking = Boolean(shipment.trackingCode && !/^(SHP|TRK)-/i.test(shipment.trackingCode));
  const canPrintA5 =
    isBranchManager &&
    !isReturn &&
    !shipment.isSimulated &&
    isRealGhnTracking &&
    (isPreparing || isShipped);

  return (
    <div className="shipment-tracking-card border rounded-3 p-3 bg-white shadow-sm mb-3">
      {/* Header Info */}
      <div className="d-flex flex-wrap justify-content-between align-items-center pb-2 mb-2 border-bottom gap-2">
        <div className="d-flex align-items-center gap-2">
          <div className="p-2 rounded-circle bg-light text-primary">
            <Truck size={20} />
          </div>

          <div>
            <div className="d-flex align-items-center gap-2">
              <span className="fw-bold fs-6">
                {shipment.carrierName || 'Giao Hàng Nhanh'}
              </span>

              <span
                className={`badge bg-${isReturn ? 'info' : 'primary'} text-white`}
              >
                {isReturn
                  ? (
                    shipment.orderType === 'sale'
                      ? 'Trả hàng mua'
                      : 'Thu hồi đồ thuê'
                  )
                  : 'Giao hàng cho khách'}
              </span>

              <span className={`order-status-chip ${statusDef.chipClass}`}>
                {statusDef.text}
              </span>
            </div>

            <div className="small text-muted d-flex align-items-center gap-1 mt-1">
              <span>Mã vận đơn:</span>

              <strong className="text-dark font-monospace">
                {trackingCode}
              </strong>

              <button
                type="button"
                className="btn btn-sm btn-link p-0 text-muted ms-1"
                onClick={handleCopyCode}
                title="Sao chép mã vận đơn"
              >
                {copied ? (
                  <Check size={14} className="text-success" />
                ) : (
                  <Copy size={14} />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="d-flex flex-wrap gap-2 align-items-center">
          {canPrintA5 && (
            <>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                onClick={handlePrintA5}
                disabled={printing}
                title="In phiếu gửi hàng A5 từ GHN"
              >
                <Printer size={14} />
                <span>{printing ? 'Đang lấy phiếu...' : 'In phiếu A5'}</span>
              </button>
              {fallbackPrintUrl && (
                <a
                  href={fallbackPrintUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm btn-link px-1 text-primary text-decoration-none d-inline-flex align-items-center gap-1"
                >
                  <ExternalLink size={13} />
                  <span>Mở phiếu A5</span>
                </a>
              )}
            </>
          )}

          {isBranchManager && !shipment.isSimulated && isPreparing && (
            <button
              type="button"
              className="btn btn-sm btn-outline-danger d-flex align-items-center gap-1"
              onClick={handleCancelClick}
              disabled={cancelling}
            >
              <XCircle size={14} />
              <span>{cancelling ? 'Đang hủy...' : 'Hủy vận đơn'}</span>
            </button>
          )}

          {isBranchManager &&
            !shipment.isSimulated &&
            isFailedOrCancelled &&
            onRetry && (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary d-flex align-items-center gap-1"
                onClick={() => onRetry(shipment)}
              >
                <RotateCcw size={14} />
                <span>Giao lại</span>
              </button>
            )}
        </div>
      </div>

      {actionError && (
        <div role="alert" className="alert alert-danger py-2 px-3 small mb-2 d-flex justify-content-between align-items-center gap-2">
          <span>{actionError}</span>
          <button
            type="button"
            className="btn-close btn-sm"
            aria-label="Đóng thông báo"
            onClick={() => setActionError('')}
          />
        </div>
      )}

      {isBranchManager && !shipment.isSimulated && isPreparing && confirmingCancel && (
        <form onSubmit={handleConfirmCancel} className="p-2 mb-3 bg-light border rounded-2 d-flex flex-wrap align-items-center gap-2">
          <input
            type="text"
            className="form-control form-control-sm flex-grow-1"
            style={{ minWidth: '180px' }}
            placeholder="Nhập lý do hủy vận đơn (bắt buộc, 3-500 ký tự)..."
            aria-label="Lý do hủy vận đơn"
            maxLength={500}
            value={cancelReason}
            onChange={(e) => {
              setCancelReason(e.target.value);
              if (actionError) setActionError('');
            }}
            disabled={cancelling}
          />
          <button type="submit" className="btn btn-sm btn-danger" disabled={cancelling}>
            {cancelling ? 'Đang hủy...' : 'Xác nhận hủy'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            disabled={cancelling}
            onClick={() => {
              setConfirmingCancel(false);
              setCancelReason('');
              setActionError('');
            }}
          >
            Đóng
          </button>
        </form>
      )}

      {/* Meta Specs Grid */}
      <div className="row g-2 small text-muted mb-3 bg-light rounded-2 p-2">
        <div className="col-6 col-md-3">
          <span className="d-block text-secondary">
            Cước vận chuyển:
          </span>

          <strong className="text-dark">
            {formatCurrency(shipment.shippingFee || 0)}
          </strong>

          <span className="badge bg-light text-muted border ms-1">
            Shop trả
          </span>
        </div>

        <div className="col-6 col-md-3">
          <span className="d-block text-secondary">
            Thu hộ COD:
          </span>

          <strong
            className={shipment.codAmount > 0 ? 'text-danger' : 'text-success'}
          >
            {formatCurrency(shipment.codAmount || 0)}
          </strong>
        </div>

        <div className="col-6 col-md-3">
          <span className="d-block text-secondary">
            Kiện hàng:
          </span>

          <span className="text-dark">
            {shipment.weight || 500}g • {shipment.length || 30}x
            {shipment.width || 20}x{shipment.height || 10}cm
          </span>
        </div>

        <div className="col-6 col-md-3">
          <span className="d-block text-secondary">
            Giao dự kiến:
          </span>

          <span className="text-dark">
            {formatDate(shipment.expectedDeliveryTime)}
          </span>
        </div>
      </div>

      {/* Danh sách sản phẩm trong vận đơn này (hiển thị rõ món đi / món hoàn về) */}
      {(() => {
        const orderItemList = Array.isArray(orderItems) ? orderItems : [];
        const returnItemList = Array.isArray(returnItems) ? returnItems : [];
        const rawCardItems =
          Array.isArray(shipment.items) && shipment.items.length > 0
            ? shipment.items
            : isReturn && returnItemList.length > 0
              ? returnItemList
              : !isReturn && orderItemList.length > 0
                ? orderItemList
                : [];

        if (rawCardItems.length === 0) return null;

        const normalizedCardItems = normalizeShipmentDisplayItems(rawCardItems, orderItemList);

        return (
          <div className="mb-3 p-2 px-3 bg-white border rounded-2">
            <div className="d-flex align-items-center gap-1 small fw-semibold text-dark mb-2">
              <Package size={14} className={isReturn ? 'text-info' : 'text-primary'} />
              <span>
                {isReturn
                  ? `Sản phẩm hoàn trả (${normalizedCardItems.length})`
                  : `Sản phẩm trong vận đơn (${normalizedCardItems.length})`}
              </span>
            </div>
            <div className="d-flex flex-column gap-1">
              {normalizedCardItems.map((item, i) => (
                <div
                  key={`${item.sku || item.name}-${i}`}
                  className="d-flex justify-content-between align-items-center small py-1 border-top"
                >
                  <div>
                    <span className="fw-medium text-dark">{item.name}</span>
                    <span className="text-muted ms-2">
                      {[item.size && `Size ${item.size}`, item.color, item.sku]
                        .filter(Boolean)
                        .join(' • ')}
                    </span>
                  </div>
                  <span className={`badge ${isReturn ? 'bg-info-subtle text-info-emphasis border border-info-subtle' : 'bg-light text-dark border'}`}>
                    {isReturn ? `Hoàn: x${item.quantity}` : `SL: x${item.quantity}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Bằng chứng giao hàng thành công */}
      {shipment.deliveryProofImage && (
        <div
          className="d-flex align-items-center justify-content-between p-2 px-3 rounded-2 mb-3"
          style={{
            backgroundColor: '#f0fdf4',
            border: '1px solid #bbf7d0',
          }}
        >
          <div className="d-flex align-items-center gap-2">
            <img
              src={shipment.deliveryProofImage}
              alt="Ảnh xác nhận nhận hàng"
              className="rounded border"
              style={{
                width: '44px',
                height: '44px',
                objectFit: 'cover',
                cursor: 'pointer',
              }}
              onClick={() =>
                setSelectedImageModal(shipment.deliveryProofImage)
              }
              title="Bấm để xem ảnh phóng to"
            />

            <div>
              <div
                className="fw-bold text-success d-flex align-items-center gap-1"
                style={{ fontSize: '12.5px' }}
              >
                <CheckCircle2 size={14} />
                Đã có ảnh chụp xác nhận khi giao hàng
              </div>

              <div
                className="text-muted"
                style={{ fontSize: '11.5px' }}
              >
                Đơn hàng đã được giao và chụp ảnh xác nhận thành công
              </div>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-outline-success py-1 px-2 d-flex align-items-center gap-1"
            style={{ fontSize: '12px' }}
            onClick={() =>
              setSelectedImageModal(shipment.deliveryProofImage)
            }
          >
            <Camera size={13} />
            <span>Xem ảnh</span>
          </button>
        </div>
      )}

      {/* Lý do giao hàng thất bại (chỉ hiện banner khi vận đơn đang failed; lịch sử bên dưới vẫn giữ failReason cũ) */}
      {shipment.shipmentStatus === 'failed' && shipment.failureReason && (
        <div
          className="d-flex align-items-center gap-2 p-2 px-3 rounded-2 mb-3 text-danger"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            fontSize: '12.5px',
          }}
        >
          <AlertTriangle size={16} />

          <div>
            <strong>Lý do chưa giao được hàng:</strong>{' '}
            {shipment.failureReason}
          </div>
        </div>
      )}

      {/* Lý do hủy vận đơn */}
      {shipment.shipmentStatus === 'cancelled' && shipment.cancellationReason && (
        <div
          className="d-flex align-items-center gap-2 p-2 px-3 rounded-2 mb-3 text-danger"
          style={{
            backgroundColor: '#fef2f2',
            border: '1px solid #fecaca',
            fontSize: '12.5px',
          }}
        >
          <XCircle size={16} />

          <div>
            <strong>Lý do hủy vận đơn:</strong>{' '}
            {shipment.cancellationReason}
          </div>
        </div>
      )}

      {/* Store Location Info */}
      {(() => {
        const storeInfo = isReturn
          ? shipment.receiverInfo
          : shipment.senderInfo;

        if (!storeInfo?.name && !storeInfo?.address) return null;

        const hasCoords = storeInfo.latitude && storeInfo.longitude;

        return (
          <div className="d-flex flex-wrap align-items-center justify-content-between p-2 mb-3 bg-light rounded-2 border small">
            <div className="d-flex align-items-center gap-1 text-dark">
              <Store
                size={14}
                className="text-primary flex-shrink-0"
              />

              <span>
                <strong>{storeInfo.name}</strong> • {storeInfo.address}

                {storeInfo.phone && (
                  <span className="text-muted ms-1">
                    ({storeInfo.phone})
                  </span>
                )}
              </span>
            </div>

            {hasCoords && (
              <a
                href={`https://www.google.com/maps?q=${storeInfo.latitude},${storeInfo.longitude}`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-link p-0 text-primary text-decoration-none d-inline-flex align-items-center gap-1 ms-auto"
              >
                <ExternalLink size={12} />
                Xem vị trí trên bản đồ
              </a>
            )}
          </div>
        );
      })()}

      {/* Status History Timeline */}
      <div className="shipment-timeline mt-2">
        <div className="small fw-bold text-uppercase text-muted mb-2 tracking-wider">
          Hành Trình Giao Nhận
        </div>

        {Array.isArray(shipment.statusHistory) &&
        shipment.statusHistory.length > 0 ? (
          <div className="position-relative ps-3 border-start border-2 border-primary ms-2">
            {shipment.statusHistory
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
                    className="mb-3 position-relative"
                  >
                    <div
                      className={`position-absolute rounded-circle shipping-timeline-bullet ${
                        isLatest ? 'bg-primary' : 'bg-secondary'
                      }`}
                    />

                    <div className="d-flex align-items-center gap-2">
                      <span
                        className={`small fw-bold ${
                          isLatest ? 'text-primary' : 'text-dark'
                        }`}
                      >
                        {sanitizeTimelineText(
                          item.description || item.status
                        )}
                      </span>

                      {isLatest && (
                        <span className="badge bg-primary-subtle text-primary border border-primary-subtle small py-0">
                          Mới nhất
                        </span>
                      )}
                    </div>

                    <div className="text-muted shipping-timeline-timestamp">
                      <Clock size={12} className="me-1 inline" />
                      {formatDate(item.timestamp)}

                      {item.location && (
                        <span> • {item.location}</span>
                      )}
                    </div>

                    {/* Ảnh chụp trong từng bước */}
                    {item.evidenceImage && (
                      <div className="mt-2 d-flex align-items-center gap-2">
                        <img
                          src={item.evidenceImage}
                          alt="Ảnh chụp xác nhận khi giao hàng"
                          className="rounded border"
                          style={{
                            width: '48px',
                            height: '48px',
                            objectFit: 'cover',
                            cursor: 'pointer',
                          }}
                          onClick={() =>
                            setSelectedImageModal(item.evidenceImage)
                          }
                          title="Bấm để xem ảnh phóng to"
                        />

                        <div className="small">
                          <span
                            className="fw-semibold text-success d-block"
                            style={{ fontSize: '11.5px' }}
                          >
                            ✓ Ảnh chụp khi giao hàng
                          </span>

                          <button
                            type="button"
                            className="btn btn-sm btn-link p-0 text-primary text-decoration-none"
                            style={{ fontSize: '11px' }}
                            onClick={() =>
                              setSelectedImageModal(item.evidenceImage)
                            }
                          >
                            Phóng to ảnh
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Lý do thất bại của từng bước */}
                    {item.failReason && (
                      <div
                        className="mt-1 py-1 px-2 rounded small text-danger d-inline-block"
                        style={{
                          backgroundColor: '#fef2f2',
                          border: '1px solid #fecaca',
                          fontSize: '11.5px',
                        }}
                      >
                        Lý do chưa giao được:{' '}
                        <strong>{item.failReason}</strong>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        ) : (
          <div className="small text-muted py-2 fst-italic">
            Chưa có lịch sử trạng thái ghi nhận từ đơn vị vận chuyển.
          </div>
        )}
      </div>

      {/* Lightbox xem ảnh bằng chứng giao hàng */}
      {selectedImageModal && (
        <div
          role="dialog"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            backgroundColor: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
          onClick={() => setSelectedImageModal(null)}
        >
          <div
            style={{
              position: 'relative',
              maxWidth: '90vw',
              maxHeight: '90vh',
              background: '#ffffff',
              padding: '8px',
              borderRadius: '12px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="d-flex align-items-center justify-content-between p-2 border-bottom mb-2">
              <strong
                style={{
                  fontSize: '13px',
                  color: '#166534',
                }}
              >
                Ảnh chụp xác nhận khi giao hàng
              </strong>

              <button
                type="button"
                className="btn-close btn-close-sm"
                onClick={() => setSelectedImageModal(null)}
              />
            </div>

            <img
              src={selectedImageModal}
              alt="Bằng chứng giao hàng"
              style={{
                maxWidth: '100%',
                maxHeight: '75vh',
                objectFit: 'contain',
                borderRadius: '8px',
                display: 'block',
              }}
            />

            <div
              className="text-center text-muted mt-2"
              style={{ fontSize: '12px' }}
            >
              Mã vận đơn:{' '}
              <span className="font-monospace fw-bold">
                {trackingCode}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}