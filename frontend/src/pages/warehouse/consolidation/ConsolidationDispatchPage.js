import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Shuffle } from 'lucide-react';
import WarehouseSidebar from '../../../components/WarehouseSidebar';
import { EmptyState, PageHeader, Pagination } from '../../../components/warehouse';
import {
  DISPATCH_CHANGED_EVENT, confirmDispatchApi, getDispatchMatrixApi, getDispatchQueueApi, markNoSourceApi,
} from '../../../services/orderApi';
import DispatchMatrixModal from './DispatchMatrixModal';
import '../../../styles/ShopDashboard.css';
import '../../../styles/WarehouseManager.css';
import '../../../styles/WarehouseUx.css';

const PATH = '/warehousemanager/consolidation-dispatch';
const LIMIT_OPTIONS = [10, 20, 50];

const messageOf = (err, fallback) => err?.response?.data?.message || err?.message || fallback;

// "đã chờ X giờ" tính từ lúc đơn vào hàng chờ
const waitedText = (since) => {
  const hours = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 3600000));
  return hours < 24 ? `đã chờ ${hours} giờ` : `đã chờ ${Math.floor(hours / 24)} ngày`;
};

/** Quản lý kho xem đơn chờ điều phối gom hàng, chọn nơi lấy cho từng đơn. */
export default function ConsolidationDispatchPage() {
  const [query, setQuery] = useState({ page: 1, limit: 10 });
  const [list, setList] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(false);
  const [matrix, setMatrix] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getDispatchQueueApi(query);
      setList({ items: res?.data?.items || [], total: Number(res?.data?.total || 0) });
      setError('');
    } catch (err) {
      setError(messageOf(err, 'Không tải được danh sách đơn chờ điều phối.'));
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { load(); }, [load]);

  const open = async (row) => {
    setNotice('');
    setModalError('');
    try {
      const res = await getDispatchMatrixApi(row.orderType, row._id);
      setMatrix(res?.data || null);
    } catch (err) {
      setError(messageOf(err, 'Không mở được đơn.'));
      load();
    }
  };

  // Chạy một thao tác trên đơn đang mở, xong thì đóng modal và tải lại danh sách
  const run = async (work, done) => {
    setBusy(true);
    setModalError('');
    try {
      await work();
      setNotice(done);
      setMatrix(null);
      window.dispatchEvent(new Event(DISPATCH_CHANGED_EVENT));
      load();
    } catch (err) {
      setModalError(messageOf(err, 'Không lưu được điều phối.'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = (allocations) => run(
    () => confirmDispatchApi(matrix.order.orderType, matrix.order._id, allocations),
    `Đã điều phối đơn ${matrix.order.orderCode}.`,
  );
  const noSource = () => run(
    () => markNoSourceApi(matrix.order.orderType, matrix.order._id),
    `Đã báo không còn nguồn cho đơn ${matrix.order.orderCode}.`,
  );

  return <div className="shop-dashboard-layout">
    <WarehouseSidebar mode="manager" />
    <main className="shop-main-content wm-stock-control-page">
      <PageHeader eyebrow="KHO TỔNG / GOM HÀNG" title="Điều phối gom hàng" />
      <div className="wm-stock-tabs">
        <Link className="active" to={PATH}><Shuffle size={16} />Đơn chờ điều phối</Link>
      </div>
      {error && <div className="wm-error">{error}</div>}
      {notice && <div className="wm-success">{notice}</div>}
      <section className="wm-panel wm-list-panel">
        <div className="wm-table-wrap"><table>
          <thead><tr>
            <th>Mã đơn</th><th>Chi nhánh giao</th><th>Còn thiếu</th><th>Thời điểm chờ</th><th>Ngày bắt đầu thuê</th><th />
          </tr></thead>
          <tbody>
            {loading && <tr className="wm-loading-row"><td colSpan="6">Đang tải đơn chờ điều phối...</td></tr>}
            {!loading && !list.items.length && <tr><td colSpan="6">
              <EmptyState title="Không có đơn chờ điều phối" />
            </td></tr>}
            {!loading && list.items.map((row) => <tr key={`${row.orderType}-${row._id}`}>
              <td><strong>{row.orderCode}</strong>
                <small className="wm-row-summary">{row.orderType === 'rental' ? 'Đơn thuê' : 'Đơn mua'}</small>
                {row.redispatch && <span className="wm-status-badge status-cancelled">Điều phối lại</span>}</td>
              <td>{row.location?.name || row.location?.code || '—'}</td>
              <td>{row.missingQuantity} sản phẩm<small className="wm-row-summary">{row.missingVariants} mẫu</small></td>
              <td>{new Date(row.waitingSince).toLocaleString('vi-VN')}
                <small className="wm-row-summary">{waitedText(row.waitingSince)}</small></td>
              <td>{row.startDate ? new Date(row.startDate).toLocaleDateString('vi-VN') : '—'}</td>
              <td><button type="button" className="secondary" onClick={() => open(row)}>Điều phối</button></td>
            </tr>)}
          </tbody>
        </table></div>
        <Pagination page={query.page} limit={query.limit} total={list.total} limitOptions={LIMIT_OPTIONS}
          disabled={loading} onChange={(page) => setQuery({ ...query, page })}
          onLimitChange={(limit) => setQuery({ page: 1, limit })} />
      </section>
      {matrix && <DispatchMatrixModal
        key={`${matrix.order._id}`}
        matrix={matrix}
        busy={busy}
        error={modalError}
        onConfirm={confirm}
        onNoSource={noSource}
        onHide={() => setMatrix(null)}
      />}
    </main>
  </div>;
}
