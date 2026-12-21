// Khung gom hàng trong chi tiết đơn: phiếu gom đang chạy, phần thiếu, nút xử lý cho quản lý chi nhánh giao
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Truck } from 'lucide-react';
import { getOrderConsolidationApi, settleConsolidationApi } from '../../services/orderApi';
import { TRANSFER_STATUS_LABELS } from '../../constants/warehouseLabels';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import { useAuth } from '../../context/AuthContext';

const DECISIONS = {
  partial: {
    label: 'Giao phần đang có + hoàn tiền phần thiếu',
    confirm: 'Đơn sẽ giao phần đang có, phần thiếu được hoàn tiền vào ví khách. Tiếp tục?',
    done: 'Đã chuyển đơn sang giao phần đang có và hoàn tiền phần thiếu.',
  },
  cancel: {
    label: 'Hủy đơn',
    confirm: 'Đơn sẽ bị hủy và hoàn tiền đầy đủ cho khách. Tiếp tục?',
    done: 'Đã hủy đơn và hoàn tiền cho khách.',
  },
};

// Phiếu gom từ chi nhánh đang chờ chi nhánh lấy xác nhận, không phải chờ kho tổng duyệt
const statusLabel = (row) => (row.status === 'requested' && row.direction === 'branch_to_branch'
  ? 'Chờ chi nhánh lấy xác nhận'
  : TRANSFER_STATUS_LABELS[row.status] || row.status);

// Phía cửa hàng thấy đơn đang chờ ai: kho tổng điều phối hay chi nhánh lấy xác nhận
const dispatchNoteOf = (status, consolidation, transfers) => {
  if (status !== 'awaiting_stock') return '';
  if (consolidation.dispatchStatus === 'pending') return 'Chờ kho tổng điều phối nơi lấy hàng.';
  const waiting = transfers.filter((row) => row.status === 'requested' && row.direction === 'branch_to_branch');
  if (!waiting.length) return '';
  return `Chờ ${waiting.map((row) => sourceName(row.fromLocationId)).join(', ')} xác nhận.`;
};

/**
 * Định dạng tên địa điểm nguồn cấp hàng kèm tiền tố Kho tổng hoặc Chi nhánh nếu chưa có.
 */
const sourceName = (location) => {
  if (!location) return '—';
  const kind = location.type === 'warehouse' ? 'Kho tổng' : 'Chi nhánh';
  const name = location.name || location.code || '';
  return name.toLocaleLowerCase().startsWith(kind.toLocaleLowerCase()) ? name : `${kind} ${name}`.trim();
};

// orderType là sale hoặc rental; allowSettle là màn hình cho phép thao tác (không phải chỉ xem)
// Nút xử lý thiếu hàng chỉ hiện cho quản lý chi nhánh, backend còn kiểm đúng chi nhánh giao
export default function ConsolidationPanel({ orderType, orderId, status, required, fulfillment, items = [], allowSettle = false, onSettled }) {
  const { user } = useAuth() || {};
  const role = String(user?.Role || user?.role || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  const canSettle = allowSettle && role === 'BRANCHMANAGER';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [asking, setAsking] = useState('');
  const [customerConfirmed, setCustomerConfirmed] = useState(false);
  const [agreementNote, setAgreementNote] = useState('');
  const [version, setVersion] = useState(0);
  const sale = orderType === 'sale';
  const [busy, setBusy] = useState(false);
  const visible = Boolean(orderId) && (status === 'awaiting_stock' || required);

  useEffect(() => {
    let active = true;
    setData(null);
    setAsking('');
    setAgreementNote('');
    setCustomerConfirmed(false);
    if (!visible) return;
    getOrderConsolidationApi(orderType, orderId)
      .then(res => { if (active) setData(res?.data || null); })
      .catch(err => { if (active) setError(err?.message || 'Không tải được thông tin gom hàng.'); });
    return () => { active = false; };
  }, [visible, orderType, orderId, version, status]);

  if (!visible || (!data && !error)) return null;

  // Phiếu cha NCC của đơn không phải phiếu chuyển hàng, hiện riêng ở dòng "Chờ hàng NCC"
  const allTransfers = data?.transfers || [];
  const transfers = allTransfers.filter((row) => !(row.dispatch?.status && !row.parentTransferId));
  const supplierWaiting = data?.supplierWaiting || [];
  const supplierQuantity = supplierWaiting.reduce((total, row) => total + (row.quantity || 0), 0);
  const shortage = data?.shortage || [];
  const consolidation = data?.consolidation || {};
  const waitingDecision = status === 'awaiting_stock' && consolidation.shortage;
  const adjustment = data?.adjustment;
  const agreedQuantities = adjustment?.agreedQuantities || (data?.items || []).map(item => ({
    variantId: String(item.variantId?._id || item.variantId),
    originalQuantity: Number(item.quantity || 0),
    quantity: Math.max(0, Number(item.quantity || 0) - (shortage.find(row => String(row.variantId) === String(item.variantId?._id || item.variantId))?.missing || 0)),
  }));
  const hasItems = agreedQuantities.some(row => row.quantity > 0);
  const canConfirm = customerConfirmed && agreementNote.trim() && hasItems &&
    (!sale || Number.isSafeInteger(adjustment?.adjustedTotalAmount));
  /**
   * Lấy mã SKU hoặc tên hiển thị dự phòng của biến thể sản phẩm từ danh sách mặt hàng trong đơn.
   */
  const variantName = (row, index) => {
    const item = items.find(it => String(it.variantId?._id || it.variantId) === row.variantId);
    return item?.variantId?.sku || item?.sku || ('Biến thể ' + (index + 1));
  };
  if (orderType === 'rental' && fulfillment?.approvedAt && !allTransfers.length && !waitingDecision && !error) return null;
  // Khách chỉ thấy đang gom hàng, cửa hàng thấy thêm đang chờ ai
  const dispatchNote = role === 'CUSTOMER' ? '' : dispatchNoteOf(status, consolidation, transfers);

  /**
   * Gửi quyết định xử lý đơn thiếu hàng như giao một phần hoặc hủy đơn lên API và cập nhật trạng thái.
   */
  const settle = async (decision) => {
    setBusy(true);
    setError('');
    try {
      if (decision === 'partial' && !canConfirm) {
        setError('Cần xác nhận đã liên hệ khách và ghi chú thỏa thuận.');
        return;
      }
      await settleConsolidationApi(orderType, orderId, decision, decision === 'partial' ? {
        customerConfirmed, agreementNote: agreementNote.trim(), agreedQuantities,
        ...(sale && { expectedTotalAmount: adjustment.adjustedTotalAmount }),
      } : {});
      setNotice(sale ? 'Đã điều chỉnh đơn mua theo thỏa thuận.' : DECISIONS[decision].done);
      setAsking('');
      setVersion(value => value + 1);
      if (onSettled) onSettled(decision);
    } catch (err) {
      if (err.status === 409) setVersion(value => value + 1);
      setError(err?.message || 'Không xử lý được đơn thiếu hàng.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border rounded-3 p-3 mb-3" style={{ background: '#FBFAF7', borderColor: '#E5E0D8' }}>
      <div className="d-flex align-items-center gap-2 fw-bold mb-2">
        <Truck size={18} />
        {fulfillment?.approvedAt ? 'Phiếu gom hàng' : status === 'awaiting_stock' ? 'Đang gom hàng từ nơi khác' : 'Đơn có gom hàng từ nơi khác'}
      </div>
      {status === 'awaiting_stock' && !waitingDecision && (
        <div className="small text-muted mb-2">
          Chi nhánh giao chưa đủ hàng, cửa hàng đang chuyển thêm từ kho hoặc chi nhánh khác. Đơn có thể giao muộn
          1–2 ngày.
        </div>
      )}
      {dispatchNote && <div className="small fw-semibold mb-2">{dispatchNote}</div>}
      {error && <div role="alert" className="alert alert-danger py-2 small mb-2">{error}</div>}
      {notice && <div role="status" className="alert alert-success py-2 small mb-2">{notice}</div>}

      {supplierQuantity > 0 && (
        <div className="small fw-semibold mb-2">
          {role === 'CUSTOMER'
            ? 'Đang chờ nhập thêm hàng từ nhà cung cấp.'
            : `Đang chờ hàng NCC: ${supplierQuantity} món (${supplierWaiting.map((row) => row.transferCode).join(', ')}).`}
        </div>
      )}

      {transfers.length > 0 && (
        <ul className="list-unstyled small mb-2">
          {transfers.map((row) => (
            <li key={row._id || row.transferCode} className="d-flex flex-wrap gap-2 py-1 border-bottom">
              <strong>{row.transferCode}</strong>
              <span>từ {sourceName(row.fromLocationId)}</span>
              <span className="text-muted">· {statusLabel(row)}</span>
              {row.shortShipReason && <span className="text-danger">· Xuất thiếu: {row.shortShipReason}</span>}
              {row.sourceDecisionReason && role !== 'CUSTOMER' && (
                <span className="text-danger">· Chi nhánh lấy báo: {row.sourceDecisionReason}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {waitingDecision && (
        <div role="alert" className="alert alert-warning py-2 small mb-2 d-flex gap-2">
          <AlertTriangle size={16} className="flex-shrink-0 mt-1" />
          <div>
            Không gom đủ hàng, còn thiếu {shortage.reduce((total, row) => total + (row.missing || 0), 0)} sản phẩm.
            {canSettle ? ' Vui lòng chọn cách xử lý.' : ' Cửa hàng đang xử lý, bạn sẽ nhận thông báo khi có kết quả.'}
          </div>
        </div>
      )}

      {waitingDecision && canSettle && !asking && (
        <div className="d-flex flex-wrap gap-2">
          {Object.entries(DECISIONS).filter(([key]) => !sale || key === 'partial').map(([key, row]) => (
            <button
              key={key}
              type="button"
              disabled={busy || (key === 'partial' && !hasItems)}
              className={`btn btn-sm ${key === 'cancel' ? 'btn-outline-danger' : 'btn-dark'}`}
              onClick={() => { setCustomerConfirmed(false); setAgreementNote(''); setError(''); setAsking(key); }}
            >
              {sale ? 'Điều chỉnh đơn mua' : row.label}
            </button>
          ))}
        </div>
      )}

      {asking && (
        <div className="d-flex flex-wrap align-items-center gap-2 small">
          {asking === 'partial' && <>
            <div className="w-100">
              {agreedQuantities.map((row, index) => <p key={row.variantId}>{variantName(row, index)}: {row.quantity}/{row.originalQuantity} món, thiếu {row.originalQuantity - row.quantity}.</p>)}
              {sale && <>
                <p>Tổng sau điều chỉnh: {formatCurrencyVND(adjustment.adjustedTotalAmount)}</p>
                <strong>{adjustment.paymentMethod === 'cod' ? 'COD còn thu: ' + formatCurrencyVND(adjustment.adjustedTotalAmount)
                  : 'Hoàn ví: ' + formatCurrencyVND(adjustment.refundAmount)}</strong>
              </>}
            </div>
            <label><input type="checkbox" checked={customerConfirmed} disabled={busy} onChange={event => setCustomerConfirmed(event.target.checked)} /> Khách đã đồng ý nhận phần có thể giao</label>
            <textarea rows={2} maxLength={500} value={agreementNote} disabled={busy} onChange={event => setAgreementNote(event.target.value)} placeholder="Ghi chú thỏa thuận với khách" />
          </>}
          <span>{sale ? 'Chỉ xác nhận khi khách đã đồng ý đúng số lượng và số tiền trên.' : DECISIONS[asking].confirm}</span>
          <button type="button" className="btn btn-sm btn-dark" disabled={busy || (asking === 'partial' && !canConfirm)} onClick={() => settle(asking)}>
            {busy ? 'Đang xử lý...' : 'Xác nhận'}
          </button>
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy}
            onClick={() => setAsking('')}>
            Quay lại
          </button>
        </div>
      )}

      {consolidation.shortageResolution && (
        <div className="small text-muted mt-2">
          {consolidation.shortageResolution === 'partial'
            ? (sale ? 'Đơn mua đã được điều chỉnh theo thỏa thuận.' : 'Đơn thiếu hàng, cửa hàng đã giao phần đang có và hoàn tiền phần thiếu.')
            : 'Đơn thiếu hàng, cửa hàng đã hủy đơn và hoàn tiền.'}
        </div>
      )}
    </div>
  );
}
