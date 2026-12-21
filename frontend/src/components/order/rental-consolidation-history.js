import React from 'react';
import { formatDate } from '../../pages/orders/orderUtils';

const statuses = { requested: 'Chờ Kho duyệt', dispatched: 'Đã điều phối', cancelled: 'Đã hủy' };

/**
 * Component hiển thị lịch sử các đợt yêu cầu gom hàng của đơn thuê
 */
export default function RentalConsolidationHistory({ fulfillment }) {
  const batches = fulfillment?.consolidationRequests;
  const requests = batches?.length ? batches : fulfillment?.requestedAt ? [fulfillment] : [];
  if (!requests.length) return null;

  return <section className="modal-section-card" aria-label="Lịch sử yêu cầu gom hàng">
    <div className="modal-section-header"><strong>Lịch sử yêu cầu gom hàng</strong></div>
    <ol className="list-unstyled mb-0">
      {requests.slice().reverse().map((request, index) => <li key={request._id || request.requestKey || 'single'} className="py-2">
        <strong>Đợt gom {requests.length - index} · {statuses[request.requestStatus] || 'Đã gửi'}</strong>
        <div>BM gửi yêu cầu · {formatDate(request.requestedAt)}</div>
        {request.dispatchedAt && <div>Kho điều phối · {formatDate(request.dispatchedAt)}</div>}
        {request.transferIds?.length > 0 && <div>{request.transferIds.length} phiếu chuyển</div>}
      </li>)}
    </ol>
  </section>;
}
