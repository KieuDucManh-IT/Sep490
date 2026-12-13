import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Truck } from 'lucide-react';
import { getFulfillmentApi, approveFulfillmentApi, rejectFulfillmentApi, sendConsolidationRequestApi } from '../../services/rental-fulfillment-api';
import '../../styles/rental-fulfillment.css';

function RequestWaitTime({ createdAt }) {
  const start = Date.parse(createdAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    let timer;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = setTimeout(tick, 60000 - Math.max(0, current - start) % 60000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [start]);
  if (!Number.isFinite(start)) return null;
  const minutes = Math.max(0, Math.floor((now - start) / 60000));
  return minutes ? `Đã chờ ${minutes} phút. ` : 'Đã chờ dưới 1 phút. ';
}

export default function RentalFulfillmentPanel({ order, items = [], readOnly = false, onUpdated }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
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
    setData(null);
    getFulfillmentApi(order._id).then(response => {
      if (!active) return;
      const retryKey = `rental-consolidation:${order._id}`;
      const pendingKey = sessionStorage.getItem(retryKey);
      if (pendingKey && response.data.fulfillment?.consolidationRequests?.some(row => row.requestKey === pendingKey)) {
        sessionStorage.removeItem(retryKey);
      }
      setData(response.data);
    })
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
        riskAccepted,
      });
      else if (confirmAction === 'send') {
        if (data?.fulfillment?.lockPhase) {
          const key = `rental-consolidation:${order._id}`;
          const requestKey = sessionStorage.getItem(key) || crypto.randomUUID();
          sessionStorage.setItem(key, requestKey);
          await sendConsolidationRequestApi(order._id, requestKey);
          sessionStorage.removeItem(key);
        } else await sendConsolidationRequestApi(order._id);
      }
      else await rejectFulfillmentApi(order._id, cancelReason);
      setConfirmAction('');
      await onUpdated?.();
      setVersion(value => value + 1);
    } catch (err) {
      setError(err.message);
      setConfirmAction('');
      setVersion(value => value + 1);
    } finally { setBusy(false); }
  };
  const assessment = data?.assessment;
  const fulfillment = data?.fulfillment || order.fulfillment;
  const deadlineOrder = Boolean(fulfillment?.lockPhase);
  const willDefer = order.rentalStatus === 'requested' && new Date(data?.lockDeadline) > new Date();
  const availabilityState = fulfillment?.autoLockShortfall || !assessment?.systemEnough ? 'shortage' : assessment.branchEnough ? 'ready' : 'collect';
  const awaitingSend = deadlineOrder ? ['confirmed', 'awaiting_stock'].includes(order.rentalStatus)
    && assessment?.lines.some(line => line.collectQuantity > 0)
    && !fulfillment.consolidationRequests?.some(row => row.requestStatus === 'requested')
    : order.rentalStatus === 'awaiting_stock' && fulfillment?.approvedAt && !fulfillment?.requestStatus;
  const mayApprove = !!assessment && (!data.dependencies?.length || riskAccepted);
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
        <div><strong>{fulfillment?.autoLockShortfall ? 'Đến hạn khóa, chi nhánh còn thiếu hàng' : fulfillment?.lockPhase === 'deferred'
          ? 'Đã ghi cam kết thuê, chưa khóa đủ hàng' : assessment.branchEnough ? 'Chi nhánh đủ hàng đáp ứng' : assessment.systemEnough
          ? 'Toàn hệ thống đủ — Cần gom về chi nhánh' : 'Toàn hệ thống chưa đủ hàng đáp ứng'}</strong>
          <p>{order.rentalStatus === 'requested' ? <><RequestWaitTime createdAt={order.createdAt} />Đã thanh toán, chưa giữ hàng.</>
            : 'Chỉ bàn giao khi hàng đã về và sẵn sàng.'}</p>
        </div>
      </div>
      {deadlineOrder && <p>Hạn khóa {new Date(data.lockDeadline).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</p>}
      <details className="rf-panel__inventory" open={['requested', 'awaiting_stock'].includes(order.rentalStatus)}>
        <summary>Chi tiết tồn kho ({assessment.lines.length} biến thể)</summary>
        <ul className="rf-panel__items">{assessment.lines.map(line => <li key={line.variantId}>
          <strong className="rf-panel__item-name">{label(line.variantId)}</strong>
          <dl className="rf-panel__quantities">
            <div><dt>Cần thuê</dt><dd>{line.quantity}</dd></div>
            <div><dt>{line.remainingStock ? 'Còn trống tại CN' : 'Cho thuê tại CN'}</dt><dd>{line.remainingStock?.branch ?? line.branchAvailable}</dd></div>
            <div><dt>{line.remainingStock ? 'Còn trống toàn hệ thống' : 'Có thể đáp ứng'}</dt><dd>{line.remainingStock?.system ?? line.systemAvailable}</dd></div>
            {line.remainingStock && !deadlineOrder && <div><dt>Đã giữ tại CN cho đơn</dt><dd>{line.remainingStock.held}</dd></div>}
            <div><dt>Còn thiếu {deadlineOrder ? 'tại chi nhánh' : ''}</dt><dd>{deadlineOrder ? line.branchMissing : line.missing}</dd></div>
            {deadlineOrder && <>
              <div><dt>Đã khóa</dt><dd>{line.lockedQuantity}</dd></div>
              <div><dt>Cam kết chưa khóa</dt><dd>{line.committedQuantity}</dd></div>
              <div><dt>Đang vận chuyển</dt><dd>{line.inTransit}</dd></div>
            </>}
          </dl>
        </li>)}</ul>
        <details className="rf-panel__explanation"><summary>Hiểu các số này</summary>
          <p>{assessment.lines.some(line => line.remainingStock)
            ? 'Số còn trống là lượng có thể dùng cho đơn khác trong kỳ thuê này. Phần đã giữ cho đơn vẫn được tính khi kiểm tra đơn còn thiếu bao nhiêu.'
            : '“Cho thuê tại CN” là số còn trống trong kỳ thuê. “Có thể đáp ứng” gồm cả nguồn từ nơi khác.'}</p>
        </details>
      </details>
      {assessment.waitingOrders?.length > 0 && <div className="rf-panel__warning" role="note"><strong><AlertTriangle size={16} /> Đơn chờ trùng sản phẩm / kỳ thuê</strong>
        <p>{assessment.waitingOrders.map(row => row.orderCode).join(', ')}. Các đơn này chưa giữ hàng.</p></div>}
      {data.dependencies?.length > 0 && <div className="rf-panel__warning"><p><AlertTriangle size={16} /> Phụ thuộc đơn trả cách dưới 5 ngày:</p>
        <ul>{data.dependencies.map((row, index) => <li key={`${row.orderId}-${index}`}>{row.orderCode || row.orderId}: {row.quantity} món, trả dự kiến {new Date(row.dueDate).toLocaleDateString('vi-VN')}.</li>)}</ul>
        {!readOnly && order.rentalStatus === 'requested' && <label><input type="checkbox" checked={riskAccepted} onChange={event => setRiskAccepted(event.target.checked)} /> Tôi đã đọc và chấp nhận rủi ro phụ thuộc.</label>}</div>}
      {awaitingSend && <div className="rf-panel__warning"><strong>Chờ gửi yêu cầu gom</strong>
        <p>Gửi yêu cầu để Kho bổ sung lượng còn thiếu tại chi nhánh.</p>
        {!readOnly && <button type="button" disabled={busy} onClick={() => setConfirmAction('send')}>Gửi yêu cầu gom</button>}
      </div>}
      {fulfillment?.requestStatus === 'requested' && <p>Đã gửi một yêu cầu gom; đang chờ Kho duyệt điều phối.</p>}
      {!readOnly && order.rentalStatus === 'requested' && <>
        <div className={`rf-panel__decision${!assessment.systemEnough ? ' rf-panel__decision--shortage' : ''}`}>
          {!assessment.systemEnough && <p><strong>Toàn hệ thống còn thiếu hàng.</strong> {willDefer ? 'Duyệt đơn sẽ ghi cam kết cho toàn bộ số lượng cần thuê.' : 'Bạn có thể duyệt để chờ gom phần còn thiếu.'}</p>}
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
            <button type="button" disabled={busy || !mayApprove} onClick={() => setConfirmAction('approve')}>{willDefer ? 'Duyệt và ghi cam kết' : 'Duyệt đơn và giữ hàng'}</button>
            <button className="rf-panel__reject" type="button" disabled={busy || !cancelReason.trim()} onClick={() => setConfirmAction('reject')}>Hủy đơn và hoàn 100% về Ví</button>
          </div>
        </div>
      </>}
    </>}
    {confirmAction && <div ref={confirmationRef} className="rf-panel__confirmation" role="group" aria-label="Xác nhận thao tác">
      <p>{confirmAction === 'approve' ? (willDefer ? 'Xác nhận cam kết số lượng thuê và giữ hàng khi đến hạn khóa?' : 'Xác nhận duyệt và giữ lượng hàng hiện có?')
        : confirmAction === 'send' ? 'Gửi yêu cầu gom đến Kho để bổ sung nguồn còn thiếu và duyệt điều phối?'
          : 'Xác nhận hủy và hoàn toàn bộ tiền thực thu / giữ về ví khách?'}</p>
      <button type="button" disabled={busy} onClick={act}>{busy ? 'Đang xử lý…' : 'Xác nhận'}</button>
      <button type="button" disabled={busy} onClick={() => setConfirmAction('')}>Quay lại</button>
    </div>}
  </section>;
}
