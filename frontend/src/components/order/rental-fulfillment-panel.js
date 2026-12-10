import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Truck } from 'lucide-react';
import { getFulfillmentApi, approveFulfillmentApi, rejectFulfillmentApi, sendConsolidationRequestApi } from '../../services/rental-fulfillment-api';
import '../../styles/rental-fulfillment.css';

export default function RentalFulfillmentPanel({ order, items = [], readOnly = false, onUpdated }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [priorityReason, setPriorityReason] = useState('');
  const [priorityNote, setPriorityNote] = useState('');
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelChoice, setCancelChoice] = useState('');
  const [confirmAction, setConfirmAction] = useState('');
  const confirmationRef = useRef(null);
  useEffect(() => {
    if (confirmAction) confirmationRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [confirmAction]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setRiskAccepted(false);
    getFulfillmentApi(order._id).then(response => { if (active) setData(response.data); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order._id, order.rentalStatus, version]);

  const act = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (confirmAction === 'approve') await approveFulfillmentApi(order._id, {
        ...(priorityReason ? { priorityReason, priorityNote } : {}), riskAccepted,
      });
      else if (confirmAction === 'send') await sendConsolidationRequestApi(order._id);
      else await rejectFulfillmentApi(order._id, cancelReason);
      setConfirmAction('');
      await onUpdated?.();
      setVersion(value => value + 1);
    } catch (err) {
      setError(err.message);
      setConfirmAction('');
      setData(null);
    } finally { setBusy(false); }
  };
  const assessment = data?.assessment;
  const availabilityState = !assessment?.systemEnough ? 'shortage' : assessment.branchEnough ? 'ready' : 'collect';
  const fulfillment = data?.fulfillment || order.fulfillment;
  const awaitingSend = order.rentalStatus === 'awaiting_stock' && fulfillment?.approvedAt &&
    fulfillment?.sources?.length > 0 && !fulfillment?.requestStatus;
  const mayApprove = assessment?.systemEnough && (!data.olderOrders?.length || (priorityReason && (priorityReason !== 'other' || priorityNote.trim())))
    && (!data.dependencies?.length || riskAccepted);
  const label = variantId => {
    const item = items.find(item => String(item.variantId?._id || item.variantId) === String(variantId));
    return item?.variantId?.sku || item?.sku || variantId;
  };

  return <section className="rf-panel rf-panel--fulfillment" aria-label="Phê duyệt đơn thuê">
    <div className="rf-panel__header"><h3>{order.rentalStatus === 'requested' ? 'Đơn chờ duyệt' : 'Theo dõi đáp ứng đơn'}</h3>
      <button type="button" disabled={loading || busy} onClick={() => setVersion(value => value + 1)}><RefreshCw size={16} /> Kiểm tra lại</button></div>
    {error && <p role="alert" className="rf-panel__error">{error}</p>}
    {loading ? <p role="status">Đang kiểm tra khả năng đáp ứng…</p> : assessment && <>
      <div className={`rf-panel__availability rf-panel__availability--${availabilityState}`} role="status">
        {availabilityState === 'shortage' ? <AlertTriangle size={18} /> : availabilityState === 'ready' ? <CheckCircle2 size={18} /> : <Truck size={18} />}
        <div><strong>{assessment.branchEnough ? 'Chi nhánh đủ hàng đáp ứng' : assessment.systemEnough
          ? 'Toàn hệ thống đủ — Cần gom về chi nhánh' : 'Toàn hệ thống chưa đủ hàng đáp ứng'}</strong>
          <p>{order.rentalStatus === 'requested' ? `Đã chờ ${Math.floor(data.workingMinutes)} phút làm việc. Đã thanh toán, chưa giữ hàng.`
            : 'Chỉ bàn giao khi hàng đã về và sẵn sàng.'}</p>
        </div>
      </div>
      <details className="rf-panel__inventory" open={['requested', 'awaiting_stock'].includes(order.rentalStatus)}>
        <summary>Chi tiết tồn kho ({assessment.lines.length} biến thể)</summary>
        <ul className="rf-panel__items">{assessment.lines.map(line => <li key={line.variantId}>
          <strong className="rf-panel__item-name">{label(line.variantId)}</strong>
          <dl className="rf-panel__quantities">
            <div><dt>Cần thuê</dt><dd>{line.quantity}</dd></div>
            <div><dt>Cho thuê tại CN</dt><dd>{line.branchAvailable}</dd></div>
            <div><dt>Có thể đáp ứng</dt><dd>{line.systemAvailable}</dd></div>
            <div><dt>Còn thiếu</dt><dd>{line.missing}</dd></div>
          </dl>
        </li>)}</ul>
        <details className="rf-panel__explanation"><summary>Hiểu các số này</summary>
          <p>“Cho thuê tại CN” là số còn trống trong kỳ thuê. “Có thể đáp ứng” gồm cả nguồn từ nơi khác.</p>
        </details>
      </details>
      {assessment.waitingOrders?.length > 0 && <div className="rf-panel__warning" role="note"><strong><AlertTriangle size={16} /> Đơn chờ trùng sản phẩm / kỳ thuê</strong>
        <p>{assessment.waitingOrders.map(row => row.orderCode).join(', ')}. Các đơn này chưa giữ hàng.</p></div>}
      {data.dependencies?.length > 0 && <div className="rf-panel__warning"><p><AlertTriangle size={16} /> Phụ thuộc đơn trả cách dưới 5 ngày:</p>
        <ul>{data.dependencies.map((row, index) => <li key={`${row.orderId}-${index}`}>{row.orderCode || row.orderId}: {row.quantity} món, trả dự kiến {new Date(row.dueDate).toLocaleDateString('vi-VN')}.</li>)}</ul>
        {!readOnly && order.rentalStatus === 'requested' && <label><input type="checkbox" checked={riskAccepted} onChange={event => setRiskAccepted(event.target.checked)} /> Tôi đã đọc và chấp nhận rủi ro phụ thuộc.</label>}</div>}
      {awaitingSend && <div className="rf-panel__warning"><strong>Chờ gửi yêu cầu gom</strong>
        <p>Đã duyệt và giữ nguồn hàng. Gửi yêu cầu để Kho tiếp nhận điều phối.</p>
        {!readOnly && <button type="button" disabled={busy} onClick={() => setConfirmAction('send')}>Gửi yêu cầu gom</button>}
      </div>}
      {fulfillment?.requestStatus === 'requested' && <p>Đã gửi một yêu cầu gom; đang chờ Kho duyệt điều phối.</p>}
      {!readOnly && order.rentalStatus === 'requested' && <>
        {data.olderOrders?.length > 0 && <div className="rf-panel__fields"><p>Đơn chờ trước: {data.olderOrders.map(row => row.orderCode).join(', ')}.</p>
          <label>Lý do duyệt ngoài thứ tự<select value={priorityReason} onChange={event => setPriorityReason(event.target.value)}>
            <option value="">Chọn lý do</option><option value="vip">Khách VIP / thân thiết</option><option value="high_value">Đơn giá trị lớn</option>
            <option value="owner_commitment">Cam kết từ Shop Owner</option><option value="other">Lý do khác</option></select></label>
          {priorityReason === 'other' && <label>Nội dung lý do<textarea value={priorityNote} maxLength={500} onChange={event => setPriorityNote(event.target.value)} /></label>}</div>}
        <div className={`rf-panel__decision${!assessment.systemEnough ? ' rf-panel__decision--shortage' : ''}`}>
          {!assessment.systemEnough && <strong>Xử lý đơn không đủ hàng</strong>}
          <label>Lý do từ chối<select value={cancelChoice} disabled={busy} onChange={event => {
            setCancelChoice(event.target.value);
            setCancelReason(event.target.value === 'other' ? '' : event.target.value);
          }}><option value="">Chọn lý do nếu cần hủy đơn</option>
            <option value="Hết hàng toàn hệ thống trong kỳ thuê">Hết hàng toàn hệ thống trong kỳ thuê</option>
            <option value="Không thể gom kịp ngày nhận">Không thể gom kịp ngày nhận</option>
            <option value="other">Lý do khác</option>
          </select></label>
          {cancelChoice === 'other' && <label>Lý do không đáp ứng<textarea rows={2} value={cancelReason} disabled={busy} maxLength={500} onChange={event => setCancelReason(event.target.value)} /></label>}
          <div className="rf-panel__actions">
            <button type="button" disabled={busy || !mayApprove} onClick={() => setConfirmAction('approve')}>Duyệt đơn và giữ hàng</button>
            <button className="rf-panel__reject" type="button" disabled={busy || !cancelReason.trim()} onClick={() => setConfirmAction('reject')}>Hủy đơn và hoàn 100% về Ví</button>
          </div>
        </div>
      </>}
    </>}
    {confirmAction && <div ref={confirmationRef} className="rf-panel__confirmation" role="group" aria-label="Xác nhận thao tác">
      <p>{confirmAction === 'approve' ? 'Xác nhận duyệt và giữ hàng? Nếu cần gom, bạn sẽ gửi yêu cầu cho Kho ở bước tiếp theo.'
        : confirmAction === 'send' ? 'Gửi yêu cầu gom các nguồn đã giữ đến Kho để duyệt điều phối?'
          : 'Xác nhận hủy và hoàn toàn bộ tiền thực thu / giữ về ví khách?'}</p>
      <button type="button" disabled={busy} onClick={act}>{busy ? 'Đang xử lý…' : 'Xác nhận'}</button>
      <button type="button" disabled={busy} onClick={() => setConfirmAction('')}>Quay lại</button>
    </div>}
  </section>;
}
