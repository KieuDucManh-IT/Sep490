import React, { useState } from 'react';
import { getPriorityAuditApi } from '../../services/rental-fulfillment-api';
import '../../styles/rental-fulfillment.css';

const reasons = { vip: 'Khách VIP / thân thiết', high_value: 'Đơn giá trị lớn', owner_commitment: 'Cam kết từ Shop Owner', other: 'Lý do khác' };
/**
 * Component hiển thị báo cáo các đơn thuê được duyệt ngoài thứ tự trong 7 ngày
 */
export default function RentalPriorityAudit() {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /**
   * Tải dữ liệu báo cáo các đơn thuê duyệt ngoài thứ tự từ API
   */
  const load = async () => {
    setBusy(true); setError('');
    try { setRows((await getPriorityAuditApi()).data || []); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <section className="rf-panel" aria-label="Báo cáo duyệt ngoài thứ tự">
    <div className="rf-panel__header"><h3>Duyệt ngoài thứ tự · 7 ngày gần nhất</h3><button type="button" disabled={busy} onClick={load}>{busy ? 'Đang tải…' : 'Xem báo cáo'}</button></div>
    {error && <p role="alert">{error}</p>}
    {rows?.length === 0 && <p>Không có đơn duyệt ngoài thứ tự trong khoảng này.</p>}
    {rows?.map(order => <details key={order._id}><summary>{order.orderCode} · {order.locationId?.name}</summary>
      <p>{order.fulfillment.approvedBy?.FullName} · {new Date(order.fulfillment.approvedAt).toLocaleString('vi-VN')}</p>
      <p>{reasons[order.fulfillment.priorityReason]} {order.fulfillment.priorityNote}</p>
      <p>Đơn bị bỏ qua: {order.fulfillment.skippedOrderIds.map(row => row.orderCode || row._id).join(', ')}</p>
    </details>)}
  </section>;
}
