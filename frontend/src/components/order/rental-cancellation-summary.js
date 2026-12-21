import React from 'react';
import './rental-cancellation-summary.css';

const UNKNOWN = 'Chưa ghi nhận';
const ROLE_LABELS = { customer: 'Khách hàng', branch_manager: 'Quản lý chi nhánh',
  owner: 'Chủ cửa hàng', shop_owner: 'Chủ cửa hàng', admin: 'Quản trị viên' };

/**
 * Component hiển thị thông tin người hủy, vai trò, thời điểm theo giờ Việt Nam và lý do hủy đơn thuê.
 */
export default function RentalCancellationSummary({ order, compact = false }) {
  if ((order?.rentalStatus || order?.status) !== 'cancelled') return null;

  const source = order.fulfillment?.cancellationSource;
  const actor = order.fulfillment?.cancelledBy;
  const name = typeof actor?.FullName === 'string' ? actor.FullName.trim() : '';
  const actorId = actor?._id || actor;
  const customerId = order.customerId?._id || order.customerId;
  const isCustomer = actorId && customerId && String(actorId) === String(customerId);
  const role = isCustomer ? 'Khách hàng' : ROLE_LABELS[String(actor?.Role || '').toLowerCase()]
    || (source === 'manager' ? 'Quản lý chi nhánh' : '');
  const actorLabel = source === 'sla' ? 'Hệ thống tự động (quá hạn xác nhận)'
    : [name, role].filter(Boolean).join(' · ') || UNKNOWN;
  const date = order.cancelledAt ? new Date(order.cancelledAt) : null;
  const hasDate = date && Number.isFinite(date.getTime());
  const time = hasDate ? new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date) : UNKNOWN;
  // Only an explicit order-cancellation note can supply a legacy reason.
  const reason = order.cancelReason?.trim()
    || String(order.note || '').match(/(?:^|;\s*)Hủy đơn:\s*([^;]+)/)?.[1]?.trim() || UNKNOWN;

  return <section className={`rental-cancellation${compact ? ' rental-cancellation--compact' : ''}`} aria-label="Thông tin hủy đơn">
    {!compact && <p className="rental-cancellation__title">Thông tin hủy đơn</p>}
    <dl className="rental-cancellation__details">
      <div><dt>Người hủy</dt><dd>{actorLabel}</dd></div>
      <div><dt>Thời điểm hủy</dt><dd>{hasDate ? <time dateTime={date.toISOString()}>{time} (giờ Việt Nam)</time> : time}</dd></div>
      <div className="rental-cancellation__reason"><dt>Lý do hủy</dt><dd>{reason}</dd></div>
    </dl>
  </section>;
}
