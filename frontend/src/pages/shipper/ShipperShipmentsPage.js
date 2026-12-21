import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Truck,
  LogOut,
  RefreshCw,
  Search,
  AlertTriangle,
  UploadCloud,
  CheckCircle2,
  Clock,
  XCircle,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getShipperShipmentsApi,
  simulateGhnApi,
  uploadShipmentProofApi,
  advanceRentalReturnApi,
  advanceSalesReturnApi,
} from '../../services/shipperApi';
import { sanitizeTimelineText } from '../shipping/shippingUtils';
import {
  FAIL_REASON_PRESETS,
  SHIPMENT_STATUS_META,
  getNextShipperActions,
} from './shipperTransitionUtils';
import '../../styles/ShipperPortal.css';

const STATUS_ICONS = {
  preparing: Clock,
  shipped: Truck,
  failed: AlertTriangle,
  delivered: CheckCircle2,
  cancelled: XCircle,
};

/**
 * Định dạng mốc thời gian sang chuỗi giờ ngày tiếng Việt hoặc ký tự gạch ngang khi trống
 */
function formatTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
}

/**
 * Trang cổng vận chuyển cho shipper tìm kiếm, lọc vận đơn và cập nhật trạng thái giao nhận
 */
export default function ShipperShipmentsPage() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  const [direction, setDirection] = useState('');
  const [status, setStatus] = useState('');
  const [orderType, setOrderType] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [activePanel, setActivePanel] = useState(null);
  const [proofFile, setProofFile] = useState(null);
  const [reasonInput, setReasonInput] = useState('');
  const [expandedHistory, setExpandedHistory] = useState({});
  // Khóa tuần tự request tìm/lọc để phản hồi chậm của bộ lọc cũ không ghi đè danh sách mới.
  const requestSeqRef = useRef(0);
  const isAnyBusy = Boolean(busyId);

  /**
   * Đóng khung nhập minh chứng hoặc lý do giao thất bại và xóa dữ liệu đã nhập
   */
  const resetPanel = () => {
    setActivePanel(null);
    setProofFile(null);
    setReasonInput('');
  };

  /**
   * Tải danh sách vận đơn của shipper theo bộ lọc và thứ tự yêu cầu mới nhất
   */
  const fetchShipments = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const res = await getShipperShipmentsApi({
        direction: direction || undefined,
        status: status || undefined,
        orderType: orderType || undefined,
        search: appliedSearch || undefined,
        page,
        limit: 20,
      });
      if (seq !== requestSeqRef.current) return;
      const payload = res?.data || res || {};
      setShipments(Array.isArray(payload.items) ? payload.items : []);
      setTotal(Number(payload.total || 0));
      setTotalPages(Number(payload.totalPages || 1));
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setFeedback({ type: 'error', text: err?.message || 'Không thể tải danh sách vận đơn.' });
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [direction, status, orderType, appliedSearch, page]);

  useEffect(() => {
    fetchShipments();
  }, [fetchShipments]);

  /**
   * Cập nhật giá trị bộ lọc vận đơn, đưa về trang một và đóng bảng thao tác đang mở
   */
  const handleFilterChange = (setter) => (e) => {
    setter(e.target.value);
    setPage(1);
    resetPanel();
  };

  /**
   * Đăng xuất phiên làm việc của shipper và chuyển hướng về trang đăng nhập
   */
  const handleLogout = async () => {
    if (typeof logout === 'function') {
      await logout();
    }
    navigate('/login', { replace: true });
  };

  /**
   * Sao chép mã vận đơn vào khay nhớ tạm và hiển thị phản hồi đã sao chép tạm thời
   */
  const handleCopy = (id, code) => {
    if (!code || !navigator.clipboard?.writeText) return;
    navigator.clipboard.writeText(code);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  /**
   * Gửi yêu cầu chuyển trạng thái vận đơn GHN hoặc đơn trả hàng cũ rồi tải lại danh sách
   */
  const executeTransition = async (shipment, action, extra = {}) => {
    setBusyId(shipment._id);
    setFeedback(null);
    try {
      if (action.kind === 'ghn') {
        await simulateGhnApi({
          trackingCode: shipment.trackingCode,
          ghnStatus: action.ghnStatus,
          ...extra,
        });
      } else if (action.kind === 'legacy') {
        if (shipment.orderType === 'rental') {
          await advanceRentalReturnApi(shipment.orderId, action.targetStatus);
        } else {
          await advanceSalesReturnApi(shipment.orderId, action.targetStatus);
        }
      }
      resetPanel();
      setFeedback({
        type: 'success',
        text: `Đã cập nhật [${shipment.trackingCode || shipment.orderCode}] -> ${action.label}`,
      });
      await fetchShipments();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Chuyển trạng thái vận đơn thất bại.',
      });
    } finally {
      setBusyId(null);
    }
  };

  /**
   * Xử lý nhấn nút chuyển trạng thái, mở khung nhập ảnh minh chứng hoặc lý do thất bại nếu cần
   */
  const handleActionClick = (shipment, action) => {
    if (isAnyBusy || action.disabled) return;
    if (action.requiresProof) {
      setActivePanel({ shipmentId: shipment._id, mode: 'proof', action });
      setProofFile(null);
      setReasonInput('');
      setFeedback(null);
      return;
    }
    if (action.requiresFailReason) {
      setActivePanel({ shipmentId: shipment._id, mode: 'fail', action });
      setProofFile(null);
      setReasonInput('');
      setFeedback(null);
      return;
    }
    executeTransition(shipment, action);
  };

  /**
   * Tải ảnh minh chứng giao hàng lên máy chủ rồi thực hiện chuyển trạng thái vận đơn
   */
  const handleSubmitProof = async (shipment) => {
    if (!proofFile) {
      setFeedback({ type: 'error', text: 'Vui lòng chọn ảnh minh chứng giao hàng trước khi xác nhận.' });
      return;
    }
    setBusyId(shipment._id);
    setFeedback(null);
    try {
      const uploadRes = await uploadShipmentProofApi(proofFile);
      const imageUrl = uploadRes?.imageUrl || uploadRes?.data?.imageUrl || null;
      if (!imageUrl) {
        throw new Error('Không nhận được URL ảnh minh chứng sau khi tải lên.');
      }
      await executeTransition(shipment, activePanel.action, {
        evidenceImage: imageUrl,
        ...(reasonInput.trim() ? { reason: reasonInput.trim() } : {}),
      });
    } catch (err) {
      setBusyId(null);
      setFeedback({
        type: 'error',
        text: err?.message || 'Không thể tải ảnh minh chứng giao hàng.',
      });
    }
  };

  /**
   * Kiểm tra lý do giao hàng không thành công và gửi chuyển trạng thái thất bại cho vận đơn
   */
  const handleSubmitFail = (shipment) => {
    const trimmed = reasonInput.trim();
    if (!trimmed) {
      setFeedback({ type: 'error', text: 'Vui lòng nhập lý do chưa giao được hàng.' });
      return;
    }
    executeTransition(shipment, activePanel.action, {
      failReason: trimmed,
      reason: trimmed,
    });
  };

  return (
    <div className="shipper-portal">
      <header className="shipper-topbar">
        <div className="shipper-brand">
          <div className="shipper-brand-icon" aria-hidden="true">
            <Truck size={20} />
          </div>
          <div>
            <h1 className="shipper-brand-title">Cổng Vận Chuyển (Shipper)</h1>
            <p className="shipper-brand-sub">
              Cập nhật trạng thái giao nhận vận đơn theo đúng tiến trình
            </p>
          </div>
        </div>

        <div className="shipper-account-bar">
          <span className="shipper-user-pill">
            {user?.FullName || user?.fullName || user?.Email || user?.email || 'Shipper'}
          </span>
          <button type="button" onClick={handleLogout} className="shipper-btn shipper-btn-neutral">
            <LogOut size={15} aria-hidden="true" />
            Đăng xuất
          </button>
        </div>
      </header>

      <main className="shipper-main">
        <section className="shipper-toolbar" aria-label="Bộ lọc vận đơn">
          <select aria-label="Lọc chiều vận đơn" value={direction} onChange={handleFilterChange(setDirection)} className="shipper-control">
            <option value="">Tất cả chiều</option>
            <option value="outbound">Giao đi</option>
            <option value="return">Thu hồi</option>
          </select>

          <select aria-label="Lọc trạng thái" value={status} onChange={handleFilterChange(setStatus)} className="shipper-control">
            <option value="">Tất cả trạng thái</option>
            <option value="preparing">Chờ lấy hàng</option>
            <option value="shipped">Đang giao hàng</option>
            <option value="failed">Giao thất bại</option>
            <option value="delivered">Đã giao thành công</option>
            <option value="cancelled">Đã hủy</option>
          </select>

          <select aria-label="Lọc loại đơn" value={orderType} onChange={handleFilterChange(setOrderType)} className="shipper-control">
            <option value="">Tất cả loại đơn</option>
            <option value="sale">Đơn mua</option>
            <option value="rental">Đơn thuê</option>
          </select>

          <form
            className="shipper-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedSearch(searchInput.trim());
              setPage(1);
              resetPanel();
            }}
          >
            <input
              type="text"
              aria-label="Tìm mã vận đơn hoặc mã đơn"
              value={searchInput}
              onChange={(e) => {
                const nextVal = e.target.value;
                setSearchInput(nextVal);
                if (!nextVal.trim() && appliedSearch) {
                  setAppliedSearch('');
                  setPage(1);
                  resetPanel();
                }
              }}
              placeholder="Tìm mã vận đơn hoặc mã đơn..."
              className="shipper-control shipper-search-input"
            />
            <button type="submit" className="shipper-btn shipper-btn-neutral">
              <Search size={15} aria-hidden="true" />
              Tìm
            </button>
          </form>

          <button type="button" onClick={fetchShipments} disabled={loading} className="shipper-btn shipper-btn-neutral">
            <RefreshCw size={15} aria-hidden="true" />
            Làm mới ({total})
          </button>
        </section>

        {feedback && (
          <div
            role="status"
            aria-live="polite"
            style={{
              marginBottom: 14,
              padding: '10px 14px',
              borderRadius: 8,
              border: `1px solid ${feedback.type === 'error' ? '#fca5a5' : '#86efac'}`,
              background: feedback.type === 'error' ? '#fef2f2' : '#f0fdf4',
              color: feedback.type === 'error' ? '#991b1b' : '#166534',
              fontSize: 13.5,
              fontWeight: 500,
            }}
          >
            {feedback.text}
          </div>
        )}

        {loading ? (
          <div className="shipper-card" style={{ textAlign: 'center', color: '#475569' }}>
            Đang tải danh sách vận đơn...
          </div>
        ) : shipments.length === 0 ? (
          <div className="shipper-card" style={{ textAlign: 'center', color: '#475569' }}>
            Không có vận đơn phù hợp.
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            {shipments.map((shipment) => {
              const meta = SHIPMENT_STATUS_META[shipment.shipmentStatus] || SHIPMENT_STATUS_META.preparing;
              const StatusIcon = STATUS_ICONS[shipment.shipmentStatus] || Clock;
              const actions = getNextShipperActions(shipment);
              const panelForCard = activePanel?.shipmentId === shipment._id ? activePanel : null;
              const parentOrderCancelled = shipment.parentOrderStatus === 'cancelled';
              const parentOrderClosedOutbound =
                shipment.shipmentType === 'outbound' &&
                ['completed', 'returned', 'partially_returned'].includes(shipment.parentOrderStatus) &&
                !['delivered', 'cancelled'].includes(shipment.shipmentStatus);
              const showPackingWarning =
                !parentOrderCancelled &&
                !parentOrderClosedOutbound &&
                shipment.orderType === 'sale' &&
                shipment.shipmentType === 'outbound' &&
                shipment.hasPackingVideo === false &&
                ['preparing', 'shipped'].includes(shipment.shipmentStatus);
              const historyNewest = [...(shipment.statusHistory || [])].reverse();
              const isExpanded = Boolean(expandedHistory[shipment._id]);
              const visibleHistory = isExpanded ? historyNewest : historyNewest.slice(0, 2);

              return (
                <article key={shipment._id} className="shipper-card">
                  <div className="shipper-card-header">
                    <div>
                      <div className="shipper-meta-row">
                        <span className="shipper-tracking-code">
                          {shipment.trackingCode || shipment.shipmentCode || shipment._id}
                        </span>
                        {shipment.trackingCode && (
                          <button
                            type="button"
                            onClick={() => handleCopy(shipment._id, shipment.trackingCode)}
                            aria-label="Sao chép mã vận đơn"
                            title="Sao chép mã vận đơn"
                            className="shipper-btn shipper-btn-neutral"
                            style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                          >
                            {copiedId === shipment._id ? <Check size={13} /> : <Copy size={13} />}
                          </button>
                        )}
                        <span className="shipper-pill">
                          {shipment.shipmentType === 'return' ? 'Thu hồi' : 'Giao đi'} • {shipment.orderType === 'rental' ? 'Đơn thuê' : 'Đơn mua'}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, color: '#475569', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                        Mã đơn: <strong>{shipment.orderCode || shipment.orderId}</strong>
                        {shipment.items?.length > 0 && (
                          <span>
                            {' '}• {shipment.items.map((it) => `${it.quantity}x ${it.name}`).join(', ')}
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12.5,
                        fontWeight: 700,
                        padding: '5px 11px',
                        borderRadius: 999,
                        background: meta.bg,
                        color: meta.color,
                        border: `1px solid ${meta.border}`,
                      }}
                    >
                      <StatusIcon size={14} aria-hidden="true" />
                      {meta.label}
                    </span>
                  </div>

                  <div className="shipper-route-grid">
                    <div>
                      <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 2 }}>Người gửi</div>
                      <div>{shipment.senderInfo?.name || '—'} • {shipment.senderInfo?.phone || '—'}</div>
                      <div style={{ color: '#475569' }}>{shipment.senderInfo?.address || '—'}</div>
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 2 }}>Người nhận</div>
                      <div>{shipment.receiverInfo?.name || '—'} • {shipment.receiverInfo?.phone || '—'}</div>
                      <div style={{ color: '#475569' }}>{shipment.receiverInfo?.address || shipment.deliveryAddress || '—'}</div>
                    </div>
                  </div>

                  {(parentOrderCancelled || parentOrderClosedOutbound) && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 12px',
                        marginBottom: 12,
                        borderRadius: 8,
                        background: parentOrderCancelled ? '#fef2f2' : '#f8fafc',
                        border: `1px solid ${parentOrderCancelled ? '#fca5a5' : '#cbd5e1'}`,
                        color: parentOrderCancelled ? '#991b1b' : '#334155',
                        fontSize: 13,
                        fontWeight: 500,
                      }}
                    >
                      <XCircle size={16} aria-hidden="true" />
                      <span>
                        {parentOrderCancelled
                          ? 'Đơn hàng gốc đã bị hủy — toàn bộ nút cập nhật vận đơn đã bị khóa.'
                          : 'Đơn hàng gốc đã hoàn tất — các nút cập nhật vận đơn đã được khóa.'}
                      </span>
                    </div>
                  )}

                  {showPackingWarning && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 12px',
                        marginBottom: 12,
                        borderRadius: 8,
                        background: '#fffbeb',
                        border: '1px solid #fcd34d',
                        color: '#92400e',
                        fontSize: 13,
                        fontWeight: 500,
                      }}
                    >
                      <AlertTriangle size={16} aria-hidden="true" />
                      <span>Chưa có video đóng gói từ chi nhánh — nút Đang giao hàng &amp; Giao thành công đang bị khóa.</span>
                    </div>
                  )}

                  <div className="shipper-action-row">
                    <span className="shipper-action-label">Cập nhật trạng thái:</span>
                    {actions.map((action) => (
                      <button
                        key={action.key}
                        type="button"
                        disabled={isAnyBusy || action.disabled}
                        title={action.disabledReason || undefined}
                        onClick={() => handleActionClick(shipment, action)}
                        className={`shipper-btn shipper-btn-${action.tone || 'primary'}`}
                      >
                        {action.label}
                      </button>
                    ))}
                  </div>

                  {panelForCard?.mode === 'proof' && (
                    <div className="shipper-subpanel shipper-subpanel-success">
                      <label htmlFor={`proof-file-${shipment._id}`} style={{ fontSize: 13.5, fontWeight: 700, color: '#166534', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <UploadCloud size={16} aria-hidden="true" />
                        Ảnh minh chứng giao hàng (bắt buộc)
                      </label>
                      <input
                        id={`proof-file-${shipment._id}`}
                        type="file"
                        accept="image/*"
                        onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                      />
                      <input
                        type="text"
                        className="shipper-control"
                        placeholder="Ghi chú giao hàng (tuỳ chọn)"
                        value={reasonInput}
                        onChange={(e) => setReasonInput(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          disabled={isAnyBusy || !proofFile}
                          onClick={() => handleSubmitProof(shipment)}
                          className="shipper-btn shipper-btn-success"
                        >
                          Xác nhận giao thành công
                        </button>
                        <button type="button" disabled={isAnyBusy} onClick={resetPanel} className="shipper-btn shipper-btn-neutral">
                          Hủy
                        </button>
                      </div>
                    </div>
                  )}

                  {panelForCard?.mode === 'fail' && (
                    <div className="shipper-subpanel shipper-subpanel-warning">
                      <label htmlFor={`fail-reason-${shipment._id}`} style={{ fontSize: 13.5, fontWeight: 700, color: '#92400e', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        Lý do chưa giao / thu hồi được hàng (bắt buộc)
                      </label>
                      <input
                        id={`fail-reason-${shipment._id}`}
                        type="text"
                        className="shipper-control"
                        placeholder="Nhập lý do chưa giao được (ví dụ: Khách hẹn giao lại vào ngày mai)..."
                        value={reasonInput}
                        onChange={(e) => setReasonInput(e.target.value)}
                      />
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: '#475569', fontWeight: 600 }}>Gợi ý:</span>
                        {FAIL_REASON_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            className="shipper-chip"
                            onClick={() => setReasonInput(preset)}
                          >
                            + {preset}
                          </button>
                        ))}
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          disabled={isAnyBusy || !reasonInput.trim()}
                          onClick={() => handleSubmitFail(shipment)}
                          className="shipper-btn shipper-btn-warning"
                        >
                          Xác nhận chưa giao được
                        </button>
                        <button type="button" disabled={isAnyBusy} onClick={resetPanel} className="shipper-btn shipper-btn-neutral">
                          Hủy
                        </button>
                      </div>
                    </div>
                  )}

                  {historyNewest.length > 0 && (
                    <div className="shipper-history">
                      <div className="shipper-history-head">
                        <span style={{ fontSize: 12.5, fontWeight: 700, color: '#334155' }}>
                          Hành trình vận chuyển ({historyNewest.length})
                        </span>
                        {historyNewest.length > 2 && (
                          <button
                            type="button"
                            className="shipper-chip"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            onClick={() => setExpandedHistory((prev) => ({ ...prev, [shipment._id]: !prev[shipment._id] }))}
                          >
                            {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                            {isExpanded ? 'Thu gọn' : `Xem tất cả (${historyNewest.length})`}
                          </button>
                        )}
                      </div>

                      <ul className="shipper-timeline">
                        {visibleHistory.map((ev, idx) => {
                          const evMeta = SHIPMENT_STATUS_META[ev.status] || SHIPMENT_STATUS_META.preparing;
                          return (
                            <li
                              key={`${shipment._id}-hist-${idx}`}
                              className={`shipper-timeline-item ${idx === 0 ? 'shipper-timeline-item-latest' : ''}`}
                            >
                              <span
                                className="shipper-timeline-dot"
                                style={{ backgroundColor: evMeta.dot }}
                                aria-hidden="true"
                              />
                              <div className="shipper-timeline-text">
                                {sanitizeTimelineText(ev.description || ev.status)}
                              </div>
                              <div className="shipper-timeline-meta">
                                <span>{formatTime(ev.timestamp)}</span>
                                {ev.failReason && (
                                  <span className="shipper-fail-reason-tag">
                                    Lý do thất bại: {ev.failReason}
                                  </span>
                                )}
                                {ev.evidenceImage && (
                                  <a
                                    href={ev.evidenceImage}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="shipper-proof-link"
                                  >
                                    Xem ảnh xác nhận
                                  </a>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {totalPages > 1 && (
          <div style={{ marginTop: 18, display: 'flex', justifyContent: 'center', gap: 10, alignItems: 'center' }}>
            <button
              type="button"
              className="shipper-btn shipper-btn-neutral"
              disabled={page <= 1}
              onClick={() => { setPage((p) => Math.max(1, p - 1)); resetPanel(); }}
            >
              Trang trước
            </button>
            <span style={{ fontSize: 13.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
              Trang {page} / {totalPages}
            </span>
            <button
              type="button"
              className="shipper-btn shipper-btn-neutral"
              disabled={page >= totalPages}
              onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); resetPanel(); }}
            >
              Trang sau
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
