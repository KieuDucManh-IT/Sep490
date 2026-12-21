import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Truck } from 'lucide-react';
import { getFulfillmentApi, approveFulfillmentApi, rejectFulfillmentApi, sendConsolidationRequestApi } from '../../services/rental-fulfillment-api';
import { getSalesFulfillment, approveSalesOrder, rejectSalesOrder, cancelApprovedSalesOrder } from '../../services/salesOrderApi';
import AdminToastContainer from '../admin/accounts/AdminToastContainer';
import DecisionContext from './DecisionContext';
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

// Bảng quyết định dùng chung cho BM. Đơn mua và thuê dùng API riêng vì điều kiện chấp nhận và cách gom khác nhau.
export default function OrderFulfillmentPanel({ order, items = [], readOnly = false, onUpdated, onWait, sale = false }) {
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [customerConsent, setCustomerConsent] = useState(false);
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
    // Mỗi lần tải đánh giá mới, BM phải xác nhận lại cảnh báo theo dữ liệu vừa xem.
    setRiskAccepted(false);
    setCustomerConsent(false);
    setConfirmAction('');
    setCancelReason('');
    setCancelChoice('');
    setData(null);
    const load = sale ? getSalesFulfillment : getFulfillmentApi;
    load(order._id).then(response => {
      if (!active) return;
      const retryKey = `rental-consolidation:${order._id}`;
      const pendingKey = !sale && sessionStorage.getItem(retryKey);
      if (pendingKey && response.data.fulfillment?.consolidationRequests?.some(row => row.requestKey === pendingKey)) {
        sessionStorage.removeItem(retryKey);
      }
      setData(response.data);
    })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order._id, order.rentalStatus, order.orderStatus, sale, version]);

  const status = data?.orderStatus || data?.status || order.orderStatus || order.rentalStatus;
  const decisionBy = data?.decision?.approvedBy || data?.fulfillment?.approvedBy;
  const decidedAt = data?.decision?.approvedAt || data?.fulfillment?.approvedAt;
  const decisionActorLabel = data?.approvedByName?.trim() || decisionBy?.FullName?.trim() || 'Quản lý chi nhánh';
  // Đơn thuê cũ có lịch sử duyệt nhưng chưa lưu trường quyết định. Chỉ sửa nhãn hiển thị.
  const legacyApproval = !sale && ['confirmed', 'awaiting_stock'].includes(status) && decisionBy && decidedAt;
  const decisionLabel = data?.approvalDecision === 'rejected' ? 'Đã từ chối'
    : data?.approvalDecision === 'accepted' || legacyApproval ? 'Đã duyệt'
      : status === 'requested' ? 'Chờ duyệt' : 'Chưa ghi nhận';
  const pending = status === 'requested' && (!data?.approvalDecision || data.approvalDecision === 'pending');
  const acceptedSale = sale && data?.canManagerCancel === true && data?.approvalDecision === 'accepted' && ['confirmed', 'awaiting_stock', 'processing'].includes(status);
  const assessmentFingerprint = data?.assessmentFingerprint;

  const act = async () => {
    if ((confirmAction === 'approve' && !mayApprove) || (['reject', 'cancel'].includes(confirmAction) && !cancelReason.trim())) return;
    if (busy || loading || readOnly || !confirmAction || (confirmAction === 'cancel' ? !acceptedSale : confirmAction !== 'send' && (!pending || !assessmentFingerprint))) return;
    setBusy(true);
    setError('');
    try {
      if (sale) {
        if (confirmAction === 'approve') await approveSalesOrder(order._id, { assessmentFingerprint, customerConsent });
        else if (confirmAction === 'cancel') await cancelApprovedSalesOrder(order._id, { reason: cancelReason.trim() });
        else await rejectSalesOrder(order._id, { reason: cancelReason.trim(), assessmentFingerprint });
      } else if (confirmAction === 'approve') await approveFulfillmentApi(order._id, {
        riskAccepted, assessmentFingerprint,
      });
      else if (confirmAction === 'send') {
        if (data?.fulfillment?.lockPhase) {
          const key = `rental-consolidation:${order._id}`;
          // Giữ mã đợt gom qua lần mất phản hồi. Chỉ bỏ mã sau khi máy chủ xác nhận đã nhận yêu cầu.
          const requestKey = sessionStorage.getItem(key) || crypto.randomUUID();
          sessionStorage.setItem(key, requestKey);
          await sendConsolidationRequestApi(order._id, requestKey);
          sessionStorage.removeItem(key);
        } else await sendConsolidationRequestApi(order._id);
      }
      else await rejectFulfillmentApi(order._id, cancelReason.trim(), assessmentFingerprint);
      setConfirmAction('');
      setNotice({ id: 'decision', type: 'success', message: 'Đã cập nhật đơn hàng.' });
      await onUpdated?.();
      setVersion(value => value + 1);
    } catch (err) {
      setConfirmAction('');
      setNotice({ id: 'decision', type: 'error', message: err.status === 409
        ? err.message + ' Hãy xem lại đánh giá mới trước khi quyết định.' : err.message });
      // Có xung đột thì tải lại cả đơn và đánh giá, không tự gửi lại quyết định cũ.
      if (err.status === 409) {
        await onUpdated?.();
        setVersion(value => value + 1);
      }
    } finally { setBusy(false); }
  };
  const assessment = data?.assessment;
  const fulfillment = data?.fulfillment || order.fulfillment;
  const deadlineOrder = Boolean(fulfillment?.lockPhase);
  const willDefer = !sale && pending && (data?.decisionContext?.deferred ?? (new Date(data?.lockDeadline) > new Date()));
  const availabilityState = fulfillment?.autoLockShortfall || !assessment?.systemEnough ? 'shortage' : assessment.branchEnough ? 'ready' : 'collect';
  // Đơn mua thiếu hàng được đưa vào hàng đợi khi duyệt; chỉ đơn thuê có thao tác gửi yêu cầu gom riêng.
  const awaitingSend = !sale && (deadlineOrder ? ['confirmed', 'awaiting_stock'].includes(status)
    && assessment?.lines.some(line => line.collectQuantity > 0)
    && !fulfillment.consolidationRequests?.some(row => row.requestStatus === 'requested')
    : status === 'awaiting_stock' && fulfillment?.approvedAt && !fulfillment?.requestStatus);
  // Mua thiếu nguồn cần khách đồng ý chờ bổ sung. Với thuê, BM xác nhận rủi ro phụ thuộc lần trả trước.
  const needsConsent = sale && !assessment?.systemEnough && data?.waitConsent !== 'replenishment';
  const mayApprove = !!assessment && !!assessmentFingerprint && (!needsConsent || customerConsent) && (!data.dependencies?.length || riskAccepted);
  const label = (line, index) => {
    const item = items.find(item => String(item.variantId?._id || item.variantId) === String(line.variantId));
    const sku = item?.variantId?.sku || item?.sku || item?.productSku || line.sku;
    const title = item?.variantId?.productId?.name || item?.productName || item?.name;
    const parts = [title, item?.variantId?.color || item?.color, item?.variantId?.size || item?.size, sku]
      .filter(value => value && String(value) !== String(line.variantId) && !/^[a-f0-9]{24}$/i.test(value));
    return [...new Set(parts)].join(' · ') || `Biến thể ${index + 1}`;
  };

  const noImmediateHold = pending && !willDefer && data?.decisionContext?.projectedAccept.lines.every(line => line.projectedHoldAtDestination === 0);
  return <section className="rf-panel rf-panel--fulfillment" aria-label={sale ? 'Phê duyệt đơn mua' : 'Phê duyệt đơn thuê'}>
    <div className="rf-panel__header"><h3>{pending ? 'Đơn chờ duyệt' : 'Theo dõi đáp ứng đơn'}</h3>
      <button type="button" disabled={loading || busy} onClick={() => setVersion(value => value + 1)}><RefreshCw size={16} /> Kiểm tra lại</button></div>
    {notice && <div role="status"><AdminToastContainer toasts={[notice]} onRemoveToast={() => setNotice(null)} /></div>}
    {error && <p role="alert" className="rf-panel__error">{error}</p>}
    {loading ? <p role="status">Đang kiểm tra khả năng đáp ứng…</p> : assessment && <>
      <p>Quyết định: {decisionLabel}</p>
      {decisionBy && decidedAt && <p>Người duyệt: {decisionActorLabel} · {new Date(decidedAt).toLocaleString('vi-VN')}</p>}
      <div className={`rf-panel__availability rf-panel__availability--${availabilityState}`} role="status">
        {availabilityState === 'shortage' ? <AlertTriangle size={18} /> : availabilityState === 'ready' ? <CheckCircle2 size={18} /> : <Truck size={18} />}
        <div><strong>{fulfillment?.autoLockShortfall ? 'Đến hạn khóa, chi nhánh còn thiếu hàng' : fulfillment?.lockPhase === 'deferred'
          ? 'Đã ghi cam kết thuê, chưa khóa đủ hàng' : assessment.branchEnough ? 'Chi nhánh đủ hàng đáp ứng' : assessment.systemEnough
          ? 'Toàn hệ thống đủ — Cần gom về chi nhánh' : 'Toàn hệ thống chưa đủ hàng đáp ứng'}</strong>
          <p>{pending ? <><RequestWaitTime createdAt={order.createdAt} />{order.paymentMethod === 'cod' ? 'COD, chưa giữ hàng.' : 'Đã thanh toán, chưa giữ hàng.'}</>
            : 'Chỉ bàn giao khi hàng đã về và sẵn sàng.'}</p>
        </div>
      </div>
      {deadlineOrder && <p>Hạn khóa {new Date(data.lockDeadline).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</p>}
      {!data.decisionContext && <details className="rf-panel__inventory" open={['requested', 'awaiting_stock'].includes(status)}>
        <summary>Chi tiết tồn kho ({assessment.lines.length} biến thể)</summary>
        <ul className="rf-panel__items">{assessment.lines.map((line, index) => <li key={line.variantId}>
          <strong className="rf-panel__item-name">{label(line, index)}</strong>
          <dl className="rf-panel__quantities">
            <div><dt>{sale ? 'Cần mua' : 'Cần thuê'}</dt><dd>{line.quantity}</dd></div>
            <div><dt>{line.remainingStock ? 'Còn trống tại CN' : sale ? 'Khả dụng tại CN' : 'Cho thuê tại CN'}</dt><dd>{line.remainingStock?.branch ?? line.branchAvailable}</dd></div>
            <div><dt>{line.remainingStock ? 'Còn trống toàn hệ thống' : 'Có thể đáp ứng'}</dt><dd>{line.remainingStock?.system ?? line.systemAvailable}</dd></div>
            {line.remainingStock && !deadlineOrder && <div><dt>Đã giữ tại CN cho đơn</dt><dd>{line.remainingStock.held}</dd></div>}
            <div><dt>Còn thiếu {deadlineOrder || sale || (!pending && line.branchMissing != null) ? 'tại chi nhánh' : ''}</dt><dd>{line.branchMissing ?? line.missing}</dd></div>
            {!pending && !deadlineOrder && <>
              {sale && <div><dt>Đã giữ tại CN</dt><dd>{line.heldAtBranch}</dd></div>}
              <div><dt>Còn về</dt><dd>{line.outstandingInbound ?? '—'}</dd></div>
              <div><dt>Cần gom thêm</dt><dd>{line.collectQuantity ?? '—'}</dd></div>
            </>}
            {deadlineOrder && <>
              <div><dt>Đã khóa</dt><dd>{line.lockedQuantity}</dd></div>
              <div><dt>Cam kết chưa khóa</dt><dd>{line.committedQuantity}</dd></div>
              <div><dt>Đang vận chuyển</dt><dd>{line.inTransit}</dd></div>
            </>}
          </dl>
        </li>)}</ul>
        <details className="rf-panel__explanation"><summary>Hiểu các số này</summary>
          <p>{sale ? 'Hàng còn về chưa được tính là hàng đã giữ tại chi nhánh.' : assessment.lines.some(line => line.remainingStock)
            ? 'Số còn trống là lượng có thể dùng cho đơn khác trong kỳ thuê này. Phần đã giữ cho đơn vẫn được tính khi kiểm tra đơn còn thiếu bao nhiêu.'
            : '“Cho thuê tại CN” là số còn trống trong kỳ thuê. “Có thể đáp ứng” gồm cả nguồn từ nơi khác.'}</p>
        </details>
      </details>}
      {data.decisionContext && <DecisionContext context={data.decisionContext} history={data.decisionHistory} label={label} fingerprint={assessmentFingerprint} />}
      {!data.decisionContext && assessment.waitingOrders?.length > 0 && <div className="rf-panel__warning" role="note"><strong><AlertTriangle size={16} /> Đơn chờ trùng sản phẩm / kỳ thuê</strong>
        <p>{assessment.waitingOrders.map(row => row.orderCode).join(', ')}. Các đơn này chưa giữ hàng.</p></div>}
      {data.dependencies?.length > 0 && <div className="rf-panel__warning"><p><AlertTriangle size={16} /> Đơn này cần hàng từ lượt thuê trả trước ngày nhận chưa đầy 5 ngày:</p>
        <ul>{data.dependencies.map((row, index) => <li key={`${row.orderId}-${index}`}>{row.orderCode || 'Đơn thuê liên quan'}: {row.quantity} món, {row.startDate && `thuê từ ${new Date(row.startDate).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}, `}trả dự kiến {new Date(row.dueDate).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}.</li>)}</ul>
        {!readOnly && pending && <label><input type="checkbox" checked={riskAccepted} disabled={busy || !!confirmAction} onChange={event => setRiskAccepted(event.target.checked)} /> Tôi đã đọc và chấp nhận rủi ro nếu khách trước trả muộn.</label>}</div>}
      {awaitingSend && <div className="rf-panel__warning"><strong>Chờ gửi yêu cầu gom</strong>
        <p>Gửi yêu cầu để Kho bổ sung lượng còn thiếu tại chi nhánh.</p>
        {!readOnly && <button type="button" disabled={busy} onClick={() => setConfirmAction('send')}>Gửi yêu cầu gom</button>}
      </div>}
      {fulfillment?.requestStatus === 'requested' && <p>Đã gửi một yêu cầu gom; đang chờ Kho duyệt điều phối.</p>}
      {!readOnly && acceptedSale && <>
        <div className="rf-panel__cancel-approved">
          <label>Lý do hủy đơn đã duyệt<textarea rows={2} value={cancelReason} disabled={busy || !!confirmAction} maxLength={500} onChange={event => setCancelReason(event.target.value)} /></label>
          <div className="rf-panel__actions"><button type="button" className="rf-panel__reject" disabled={busy || !cancelReason.trim()} onClick={() => setConfirmAction('cancel')}>Hủy đơn đã duyệt</button></div>
        </div>
      </>}
      {!readOnly && pending && <>
        <div className={`rf-panel__decision${!assessment.systemEnough ? ' rf-panel__decision--shortage' : ''}`}>
          {sale && <p>Kiểm tra khả năng đóng gói và giao bằng một vận đơn trước khi duyệt.</p>}
          {needsConsent && <>
            <p>Cần liên hệ khách để xác nhận chờ bổ sung trước khi duyệt.</p>
            <label><input type="checkbox" checked={customerConsent} disabled={busy || !!confirmAction} onChange={event => setCustomerConsent(event.target.checked)} /> Khách đã đồng ý chờ bổ sung hàng</label>
          </>}
          {!needsConsent && !assessment.systemEnough && <p>{willDefer ? 'Duyệt đơn sẽ ghi cam kết cho toàn bộ số lượng cần thuê.' : 'Nếu duyệt, đơn sẽ chờ gom phần còn thiếu. Chưa thể bàn giao ngay.'}</p>}
          <label>Lý do từ chối<select value={cancelChoice} disabled={busy || !!confirmAction} onChange={event => {
            setCancelChoice(event.target.value);
            setCancelReason(event.target.value === 'other' ? '' : event.target.value);
          }}><option value="">Chọn lý do nếu cần hủy đơn</option>
            {sale ? <option value="Không đủ hàng">Không đủ hàng</option> : <option value="Hết hàng toàn hệ thống trong kỳ thuê">Hết hàng toàn hệ thống trong kỳ thuê</option>}
            <option value="Không thể gom kịp ngày nhận">Không thể gom kịp ngày nhận</option>
            {sale && <option value="Không liên hệ được khách hàng">Không liên hệ được khách hàng</option>}
            <option value="other">Lý do khác</option>
          </select></label>
          {cancelChoice === 'other' && <label>Lý do không đáp ứng<textarea rows={2} value={cancelReason} disabled={busy || !!confirmAction} maxLength={500} onChange={event => setCancelReason(event.target.value)} /></label>}
          <div className="rf-panel__actions">
            <button type="button" disabled={busy} onClick={() => { setConfirmAction(''); onWait?.(); }}>Chờ xử lý</button>
            <button type="button" disabled={busy || !mayApprove} onClick={() => setConfirmAction('approve')}>{willDefer ? 'Duyệt và ghi cam kết' : noImmediateHold ? 'Duyệt và chờ gom hàng' : 'Duyệt đơn và giữ hàng'}</button>
            <button className="rf-panel__reject" type="button" disabled={busy || !assessmentFingerprint || !cancelReason.trim()} onClick={() => setConfirmAction('reject')}>{sale ? 'Từ chối đơn' : 'Hủy đơn và hoàn 100% về Ví'}</button>
          </div>
        </div>
      </>}
    </>}
    {!readOnly && !loading && confirmAction && <div ref={confirmationRef} className="rf-panel__confirmation" role="group" aria-label="Xác nhận thao tác">
      <p>{confirmAction === 'approve' ? (willDefer ? 'Xác nhận cam kết số lượng thuê và giữ hàng khi đến hạn khóa?' : noImmediateHold ? 'Hiện chưa giữ được món nào. Xác nhận duyệt đơn để chờ gom hàng?' : 'Xác nhận duyệt và giữ lượng hàng hiện có?')
        : confirmAction === 'send' ? 'Gửi yêu cầu gom đến Kho để bổ sung nguồn còn thiếu và duyệt điều phối?'
          : confirmAction === 'cancel' ? (order.paymentMethod === 'cod' ? 'Xác nhận hủy đơn COD đã duyệt, chưa thu tiền?' : 'Xác nhận hủy đơn đã duyệt và hoàn phần tiền còn lại về ví khách?')
            : order.paymentMethod === 'cod' ? 'Xác nhận từ chối đơn COD chưa thu tiền?' : 'Xác nhận hủy và hoàn toàn bộ tiền thực thu / giữ về ví khách?'}</p>
      <button type="button" disabled={busy} onClick={act}>{busy ? 'Đang xử lý…' : 'Xác nhận'}</button>
      <button type="button" disabled={busy} onClick={() => setConfirmAction('')}>Quay lại</button>
    </div>}
  </section>;
}
