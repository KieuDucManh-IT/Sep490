import React, { useCallback, useEffect, useState } from 'react';
import { listConsolidationRequestsApi, dispatchConsolidationRequestApi } from '../../services/rental-fulfillment-api';
import '../../styles/rental-fulfillment.css';

/**
 * Component hiển thị và xử lý danh sách yêu cầu gom hàng cho đơn thuê
 */
export default function RentalConsolidationRequests({ onDispatched, readOnly = false }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  /**
   * Tải danh sách yêu cầu gom hàng từ API và cập nhật trạng thái hiển thị
   */
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { const response = await listConsolidationRequestsApi(); setRows(response.data || []); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  /**
   * Duyệt điều phối yêu cầu gom hàng, tạo phiếu chuyển và tải lại danh sách
   */
  const dispatch = async (id, requestId) => {
    if (busy) return;
    setBusy(id);
    setError('');
    try {
      if (requestId) await dispatchConsolidationRequestApi(id, requestId);
      else await dispatchConsolidationRequestApi(id);
      await load();
      await onDispatched?.();
    }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  return <section className="rf-panel" aria-label={readOnly ? 'Yêu cầu gom đã gửi' : 'Yêu cầu gom cho đơn thuê'}>
    <div className="rf-panel__header"><h3>{readOnly ? 'Yêu cầu gom đã gửi' : 'Yêu cầu gom cho đơn thuê'}</h3><button type="button" disabled={loading || Boolean(busy)} onClick={load}>Làm mới</button></div>
    {readOnly && <p>Yêu cầu gom xuất hiện tại đây ngay sau khi duyệt đơn thuê. Kho duyệt điều phối mới tạo phiếu chuyển ở danh sách bên dưới. Hiển thị tối đa 100 yêu cầu gần nhất.</p>}
    {error && <p role="alert" className="rf-panel__error">{error}</p>}
    {loading ? <p role="status">Đang tải yêu cầu…</p> : rows.length === 0 ? <p>{readOnly ? 'Chưa có yêu cầu gom đã gửi.' : 'Không có yêu cầu chờ Kho duyệt.'}</p> : rows.map(order => <details key={order.consolidationRequestId || order._id}>
      <summary>{order.orderCode} · {order.locationId?.name} · {order.rentalStatus === 'cancelled' || order.fulfillment.requestStatus === 'cancelled'
        ? 'Đã hủy' : order.fulfillment.requestStatus === 'dispatched' ? 'Kho đã duyệt điều phối' : 'Chờ Kho duyệt'} · nhận {new Date(order.startDate).toLocaleDateString('vi-VN')}</summary>
      <p>Gửi lúc: {order.fulfillment.requestedAt ? new Date(order.fulfillment.requestedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'Chưa ghi nhận'}</p>
      <p>{order.consolidationRequestId ? 'Số lượng cần gom của đợt này. Kho chọn nguồn khi duyệt điều phối.'
        : readOnly ? 'Nguồn và số lượng gom cho đơn thuê. Xem các phiếu chuyển bên dưới sau khi Kho duyệt.'
          : 'Phần hàng đã giữ theo nguồn. Duyệt điều phối sẽ tạo các phiếu chuyển để soạn, xuất và nhận hàng theo quy trình Kho.'}</p>
      <div className="rf-panel__table"><table><thead><tr>
        {!order.consolidationRequestId && <th>Nguồn</th>}<th>Biến thể</th><th>Số lượng</th>
      </tr></thead><tbody>
        {order.consolidationRequestId
          ? order.fulfillment.shortageSnapshot?.map((line, index) => <tr key={index}><td>{line.variantId?.sku || line.variantId}</td><td>{line.quantity}</td></tr>)
          : order.fulfillment.sources.map((source, index) => <tr key={index}><td>{source.locationId?.name || source.locationId}</td><td>{source.variantId?.sku || source.variantId}</td><td>{source.quantity}</td></tr>)}
      </tbody></table></div>
      {!readOnly && <button type="button" disabled={Boolean(busy)} onClick={() => dispatch(order._id, order.consolidationRequestId)}>{busy === order._id ? 'Đang duyệt…' : 'Duyệt điều phối và tạo phiếu chuyển'}</button>}
    </details>)}
  </section>;
}
