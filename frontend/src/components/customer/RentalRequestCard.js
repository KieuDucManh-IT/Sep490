import React, { useState } from 'react';
import { CalendarDays, ChevronRight, X } from 'lucide-react';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import { getRentalRequestByIdApi } from '../../services/rentalRequestApi';
import RentalCancellationSummary from '../order/rental-cancellation-summary';
import OrderHistoryItems from './order-history-items';
import './RentalRequestCard.css';

const dateLabel = value => value ? new Date(value).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
const statusLabel = request => {
  if (request.rentalStatus === 'confirmed') return 'Đã xác nhận đơn thuê';
  if (request.rentalStatus === 'awaiting_stock') return 'Đang gom hàng';
  if (request.rentalStatus === 'cancelled') {
    const label = request.fulfillment?.cancellationSource === 'sla' ? 'Đã hủy tự động'
      : request.fulfillment?.cancellationSource === 'manager' ? 'Không thể đáp ứng' : 'Đã hủy';
    return request.paymentStatus === 'refunded' ? `${label} — đã hoàn tiền về ví` : label;
  }
  return 'Đang chờ cửa hàng xác nhận';
};
const moneyLabel = request => request.paymentStatus === 'refunded' ? 'Đã hoàn tiền về ví' :
  request.paymentStatus === 'paid' ? `Đã thanh toán ${formatCurrencyVND(request.paidAmount)}` : 'Chưa thanh toán';

export default function RentalRequestCard({ request, onOpenDetail }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const openDetail = async () => {
    if (onOpenDetail) {
      onOpenDetail(request);
      return;
    }
    setError('');
    try {
      const response = await getRentalRequestByIdApi(request._id);
      setDetail(response?.data || request);
    } catch (err) {
      setError(err.message || 'Không thể tải chi tiết yêu cầu.');
    }
  };
  const items = request.items || request.orderDetails || [];
  return <article className="rental-order-card">
    <header className="rental-order-card__header">
      <div>
        <div className="rental-order-card__code">#{request.requestCode || request.orderCode || '—'}</div>
        <div className="rental-order-card__date">Ngày đặt: {dateLabel(request.createdAt)}</div>
      </div>
      <span className="rental-order-status-badge rental-request-status">{statusLabel(request)}</span>
    </header>
    <div className="rental-order-card__meta">
      <OrderHistoryItems items={items} />
      <div className="rental-order-card__meta-item">
        <CalendarDays size={14} color="#C5A880" aria-hidden="true" />
        <span>{dateLabel(request.startDate)} → {dateLabel(request.dueDate)}</span>
      </div>
    </div>
    <footer className="rental-order-card__footer">
      <div className="rental-order-card__price-block">
        <span className="rental-order-card__price-label">Tiền thuê</span>
        <span className="rental-order-card__price-value">{formatCurrencyVND(request.rentalFee)}</span>
        <span className="rental-order-card__price-deposit">Cọc: {formatCurrencyVND(request.depositAmount)}</span>
      </div>
      <button type="button" className="rental-order-card__view-btn" onClick={openDetail}><span>Xem Chi Tiết</span><ChevronRight size={15} /></button>
    </footer>
    {error && <p className="rental-request-card__error" role="alert">{error}</p>}
    {detail && <div className="rental-request-card__overlay" role="dialog" aria-modal="true" aria-label="Chi tiết yêu cầu thuê">
      <div className="rental-request-card__dialog">
        <button type="button" className="rental-request-card__close" onClick={() => setDetail(null)} aria-label="Đóng chi tiết"><X size={16} /></button>
        <h3>{detail.requestCode || detail.orderCode}</h3>
        <p>Trạng thái: {statusLabel(detail)}. {moneyLabel(detail)}.</p>
        <RentalCancellationSummary order={detail} />
        <p>{detail.depositStatus === 'held' ? `Đang giữ cọc ${formatCurrencyVND(detail.depositAmount)}` :
          detail.depositStatus === 'refunded' ? `Đã hoàn cọc ${formatCurrencyVND(detail.refundedDepositAmount)}` : 'Chưa giữ cọc'}</p>
        <p>{detail.location?.name || 'Chi nhánh đã chọn'} · {dateLabel(detail.startDate)} – {dateLabel(detail.dueDate)}</p>
        <p>{detail.shippingAddress?.receiverName} · {detail.shippingAddress?.phone}</p>
        <p>Phí thuê {formatCurrencyVND(detail.rentalFee)} · Cọc dự tính {formatCurrencyVND(detail.depositAmount)}</p>
        <OrderHistoryItems items={detail.items || detail.orderDetails || items} showRentalTotals />
      </div>
    </div>}
  </article>;
}
