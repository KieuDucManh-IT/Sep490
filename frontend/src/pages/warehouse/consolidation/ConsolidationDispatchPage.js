import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Shuffle } from 'lucide-react';
import WarehouseSidebar from '../../../components/WarehouseSidebar';
import { dispatchConsolidationRequestApi } from '../../../services/rental-fulfillment-api';
import {
  EmptyState, PageHeader, Pagination, TableLoadingRows, clickableRow, stopRowClick,
} from '../../../components/warehouse';
import {
  DISPATCH_CHANGED_EVENT, confirmDispatchApi, dropShortageApi, getDispatchMatrixApi, getDispatchQueueApi,
  markNoSourceApi,
} from '../../../services/orderApi';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { INBOUND_PREFILL_PATH } from '../inboundReceipts/inboundHelpers';
import DispatchMatrixModal from './DispatchMatrixModal';
import '../../../styles/ShopDashboard.css';
import '../../../styles/WarehouseManager.css';
import '../../../styles/WarehouseShared.css';
import '../../../styles/WarehouseUx.css';
import useWarehouseScope from '../shared/useWarehouseScope';

const PATH = '/warehousemanager/consolidation-dispatch';
const LIMIT_OPTIONS = [10, 20, 50];
const TABS = [
  { kind: 'all', label: 'Tất cả' },
  { kind: 'order', label: 'Đơn khách' },
  { kind: 'replenishment', label: 'Bổ sung chi nhánh' },
];
const KIND_LABELS = { sale: 'Đơn mua', rental: 'Đơn thuê', replenishment: 'Bổ sung' };

const messageOf = (err, fallback) => err?.response?.data?.message || err?.message || fallback;

// "đã chờ X giờ" tính từ lúc vào hàng chờ
const waitedText = (since) => {
  const hours = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 3600000));
  return hours < 24 ? `đã chờ ${hours} giờ` : `đã chờ ${Math.floor(hours / 24)} ngày`;
};

/** Quản lý kho xem đơn khách và yêu cầu bổ sung chờ điều phối, chọn nơi lấy cho từng dòng. */
export default function ConsolidationDispatchPage() {
  useWarehouseScope();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const kind = TABS.some((tab) => tab.kind === params.get('kind')) ? params.get('kind') : 'all';
  const [query, setQuery] = useState({ page: 1, limit: 10 });
  const [list, setList] = useState({ items: [], total: 0, reminders: [] });
  const [loading, setLoading] = useState(false);
  const [matrix, setMatrix] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');
  const openedFromLink = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getDispatchQueueApi({ ...query, kind });
      setList({
        items: res?.data?.items || [],
        total: Number(res?.data?.total || 0),
        reminders: res?.data?.receiptReminders || [],
      });
      setError('');
    } catch (err) {
      setError(messageOf(err, 'Không tải được danh sách chờ điều phối.'));
    } finally {
      setLoading(false);
    }
  }, [query, kind]);

  useEffect(() => { load(); }, [load]);

  const open = useCallback(async (row) => {
    setNotice('');
    setModalError('');
    try {
      const res = await getDispatchMatrixApi(row.orderType, row._id);
      if (row.consolidationRequestId && row.consolidationRequestId !== res?.data?.order?.consolidationRequestId) {
        throw new Error('Đợt gom đã thay đổi. Vui lòng chọn lại yêu cầu.');
      }
      setMatrix(res?.data || null);
    } catch (err) {
      setError(messageOf(err, 'Không mở được dòng chờ điều phối.'));
      load();
    }
  }, [load]);

  // Mở thẳng ma trận khi đi từ chi tiết phiếu, đường dẫn dạng ?open=replenishment:<id>
  useEffect(() => {
    const target = params.get('open');
    if (!target || openedFromLink.current) return;
    openedFromLink.current = true;
    const [orderType, id] = target.split(':');
    if (orderType && id) open({ orderType, _id: id });
  }, [params, open]);

  const changeTab = (next) => {
    setParams(next === 'all' ? {} : { kind: next });
    setQuery({ ...query, page: 1 });
  };

  // Sang màn nhập kho với form tạo phiếu nhập đã điền sẵn cho yêu cầu
  const openInboundForm = (request, lines) => navigate(INBOUND_PREFILL_PATH, {
    state: { inboundPrefill: { forTransferId: request._id, transferCode: request.transferCode, lines } },
  });
  const continueReceipt = async (reminder) => {
    try {
      const transfer = await stockTransferService.get(reminder._id);
      openInboundForm({ _id: reminder._id, transferCode: reminder.transferCode }, transfer.supplierLines || []);
    } catch (err) {
      setError(messageOf(err, 'Không mở được yêu cầu.'));
    }
  };

  // Chạy một thao tác trên dòng đang mở, xong thì đóng modal và tải lại danh sách
  const run = async (work, done) => {
    setBusy(true);
    setModalError('');
    try {
      const result = await work();
      setNotice(done);
      setMatrix(null);
      window.dispatchEvent(new Event(DISPATCH_CHANGED_EVENT));
      load();
      return result;
    } catch (err) {
      setModalError(messageOf(err, 'Không lưu được điều phối.'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (allocations) => {
    const { order } = matrix;
    const res = await run(
      () => order.consolidationRequestId
        ? dispatchConsolidationRequestApi(order._id, order.consolidationRequestId, allocations)
        : confirmDispatchApi(order.orderType, order._id, allocations),
      `Đã điều phối ${order.orderCode}.`,
    );
    const lines = res?.data?.supplierLines || [];
    if (order.orderType === 'replenishment' && lines.length) {
      openInboundForm({ _id: order._id, transferCode: order.orderCode }, lines);
    }
  };
  const noSource = () => run(
    () => markNoSourceApi(matrix.order.orderType, matrix.order._id),
    `Đã báo không còn nguồn cho đơn ${matrix.order.orderCode}.`,
  );
  const reject = (note) => run(
    () => stockTransferService.decide(matrix.order._id, { decision: 'reject', note }),
    `Đã từ chối yêu cầu ${matrix.order.orderCode}.`,
  );
  const drop = (reason) => run(
    () => dropShortageApi(matrix.order._id, reason),
    `Đã bỏ phần thiếu của yêu cầu ${matrix.order.orderCode}.`,
  );

  return <div className="shop-dashboard-layout">
    <WarehouseSidebar mode="manager" />
    <main className="shop-main-content wm-stock-control-page wh-scope">
      <PageHeader eyebrow="KHO TỔNG / GOM HÀNG" title="Điều phối gom hàng" />
      <div className="wm-stock-tabs">
        {TABS.map((tab) => <Link key={tab.kind} className={kind === tab.kind ? 'active' : ''}
          to={tab.kind === 'all' ? PATH : `${PATH}?kind=${tab.kind}`}
          onClick={(event) => { event.preventDefault(); changeTab(tab.kind); }}>
          <Shuffle size={16} />{tab.label}
        </Link>)}
      </div>
      {error && <div className="wm-error">{error}</div>}
      {notice && <div className="wm-success">{notice}</div>}
      {list.reminders.map((reminder) => <div key={reminder._id} className="wm-action-guidance">
        <div>
          <strong>Yêu cầu {reminder.transferCode}</strong>
          Chưa tạo phiếu nhập cho {reminder.uncovered} món.
          <button type="button" className="secondary ms-2" onClick={() => continueReceipt(reminder)}>Tạo tiếp</button>
        </div>
      </div>)}
      <section className="wm-panel wm-list-panel">
        <div className="wm-table-wrap"><table>
          <thead><tr>
            <th>Mã</th><th>Chi nhánh nhận</th><th>Còn thiếu</th><th>Thời điểm chờ</th><th>Ngày bắt đầu thuê</th><th />
          </tr></thead>
          <tbody>
            {loading && <TableLoadingRows colSpan={6} />}
            {!loading && !list.items.length && <tr><td colSpan="6">
              <EmptyState title="Không có dòng nào chờ điều phối" />
            </td></tr>}
            {!loading && list.items.map((row) => <tr key={`${row.orderType}-${row._id}`} {...clickableRow(() => open(row))}>
              <td><strong>{row.orderCode}</strong>
                <small className="wm-row-summary">{KIND_LABELS[row.orderType] || row.orderType}</small>
                {row.redispatch && <span className="wm-status-badge status-cancelled">
                  Điều phối lại{row.redispatchReason ? ` · ${row.redispatchReason}` : ''}
                </span>}</td>
              <td>{row.location?.name || row.location?.code || '—'}</td>
              <td>{row.missingQuantity} sản phẩm<small className="wm-row-summary">{row.missingVariants} mẫu</small></td>
              <td>{new Date(row.waitingSince).toLocaleString('vi-VN')}
                <small className="wm-row-summary">{waitedText(row.waitingSince)}</small></td>
              <td>{row.startDate ? new Date(row.startDate).toLocaleDateString('vi-VN') : '—'}</td>
              <td><button type="button" className="secondary wm-button-sm" onClick={stopRowClick(() => open(row))}>Điều phối</button></td>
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
        onReject={reject}
        onDrop={drop}
        onHide={() => setMatrix(null)}
      />}
    </main>
  </div>;
}
