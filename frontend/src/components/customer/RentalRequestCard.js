import React, { useState } from 'react';
import { CalendarDays, MapPin, Package, ShieldCheck, X } from 'lucide-react';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import { getRentalRequestByIdApi } from '../../services/rentalRequestApi';
import './RentalRequestCard.css';

const dateLabel = value => value ? new Date(value).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
const statusLabel = request => {
  if (request.rentalStatus === 'confirmed') return 'Đã xác nhận đơn thuê';
  if (request.rentalStatus === 'cancelled') return request.paymentStatus === 'refunded'
    ? 'Không thể đáp ứng — đã hoàn tiền về ví' : 'Đã hủy';
  return 'Đang chờ cửa hàng xác nhận';
};
const moneyLabel = request => request.paymentStatus === 'refunded' ? 'Đã hoàn tiền về ví' :
  request.paymentStatus === 'paid' ? `Đã thanh toán ${formatCurrencyVND(request.paidAmount)}` : 'Chưa thanh toán';

export default function RentalRequestCard({ request }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const openDetail = async () => {
    setError('');
    try {
      const response = await getRentalRequestByIdApi(request._id);
      setDetail(response?.data || request);
    } catch (err) {
      setError(err.message || 'Không thể tải chi tiết yêu cầu.');
    }
  };
  return <article className="rental-request-card">
    <header className="rental-request-card__header">
      <div><span className="rental-request-card__eyebrow">Yêu cầu thuê</span><h3>{request.requestCode || '—'}</h3></div>
      <span className="rental-request-card__status"><ShieldCheck size={14} aria-hidden="true" />{statusLabel(request)}</span>
    </header>
    <div className="rental-request-card__meta">
      <span><MapPin size={15} aria-hidden="true" />{request.location?.name || 'Chi nhánh đã chọn'}</span>
      <span><CalendarDays size={15} aria-hidden="true" />{dateLabel(request.startDate)} – {dateLabel(request.dueDate)}</span>
      <span><Package size={15} aria-hidden="true" />{request.items?.length || 0} dòng yêu cầu</span>
    </div>
    <div className="rental-request-card__items">{request.items?.map((item, index) => <div className="rental-request-card__item" key={`${item.variantId}-${index}`}>
      <span>{item.productName || item.variantName || 'Trang phục thuê'} × {item.quantity}</span><span>{formatCurrencyVND(item.lineTotal)}</span>
    </div>)}</div>
    <footer className="rental-request-card__footer">
      <span>{moneyLabel(request)} · Phí thuê {formatCurrencyVND(request.rentalFee)} · Cọc {formatCurrencyVND(request.depositAmount)}</span>
      <button type="button" onClick={openDetail}>Xem yêu cầu</button>
    </footer>
    {error && <p className="rental-request-card__error" role="alert">{error}</p>}
    {detail && <div className="rental-request-card__overlay" role="dialog" aria-modal="true" aria-label="Chi tiết yêu cầu thuê">
      <div className="rental-request-card__dialog">
        <button type="button" className="rental-request-card__close" onClick={() => setDetail(null)} aria-label="Đóng chi tiết"><X size={16} /></button>
        <h3>{detail.requestCode}</h3>
        <p>Trạng thái: {statusLabel(detail)}. {moneyLabel(detail)}.</p>
        <p>{detail.depositStatus === 'held' ? `Đang giữ cọc ${formatCurrencyVND(detail.depositAmount)}` :
          detail.depositStatus === 'refunded' ? `Đã hoàn cọc ${formatCurrencyVND(detail.refundedDepositAmount)}` : 'Chưa giữ cọc'}</p>
        <p>{detail.location?.name || 'Chi nhánh đã chọn'} · {dateLabel(detail.startDate)} – {dateLabel(detail.dueDate)}</p>
        <p>{detail.shippingAddress?.receiverName} · {detail.shippingAddress?.phone}</p>
        <p>Phí thuê {formatCurrencyVND(detail.rentalFee)} · Cọc dự tính {formatCurrencyVND(detail.depositAmount)}</p>
      </div>
    </div>}
  </article>;
}
