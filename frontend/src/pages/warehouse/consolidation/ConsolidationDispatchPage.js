import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import WarehouseSidebar from '../../../components/warehouse/WarehouseSidebar';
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
import DispatchMatrixModal, { dispatchLabel, rentalPeriod } from './DispatchMatrixModal';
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
/**
 * Tạo bản sao mới của state truy vấn để kích hoạt tải lại hàng chờ điều phối
 */
const reloadQueue = (current) => ({ ...current });

/**
 * Trích xuất thông báo lỗi từ phản hồi API hoặc dùng thông báo mặc định
 */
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
  const [queueError, setQueueError] = useState('');
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');
  const [opening, setOpening] = useState(false);
  const matrixRequest = useRef(0);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setQueueError('');
    getDispatchQueueApi({ ...query, kind }).then(({ data }) => {
      if (!active) return;
      const total = Number(data.total || 0);
      const lastPage = Math.max(1, Math.ceil(total / query.limit));
      if (query.page > lastPage) {
        setQuery({ ...query, page: lastPage });
        return;
      }
      setList({ items: data.items || [], total, reminders: data.receiptReminders || [] });
    }).catch((err) => {
      if (active) setQueueError(messageOf(err, 'Không tải được danh sách chờ điều phối.'));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [query, kind]);

  /**
   * Tải ma trận điều phối cho đơn hoặc đợt gom và kiểm tra tính nhất quán dữ liệu
   */
  const open = useCallback(async (row) => {
    const request = ++matrixRequest.current;
    setOpening(true);
    setMatrix(null);
    setNotice('');
    setError('');
    setModalError('');
    try {
      const { data } = await getDispatchMatrixApi(row.orderType, row._id);
      if (request !== matrixRequest.current) return;
      if (data?.order?._id !== row._id || data.order.orderType !== row.orderType) {
        throw new Error('Đơn chờ điều phối đã thay đổi. Vui lòng chọn lại.');
      }
      if (row.consolidationRequestId && row.consolidationRequestId !== data.order.consolidationRequestId) {
        throw new Error('Đợt gom đã thay đổi. Vui lòng chọn lại yêu cầu.');
      }
      setMatrix(data);
    } catch (err) {
      if (request !== matrixRequest.current) return;
      setError(messageOf(err, 'Không mở được dòng chờ điều phối.'));
      setQuery(reloadQueue);
    } finally {
      if (request === matrixRequest.current) setOpening(false);
    }
  }, []);

  // Bỏ tham số đã dùng để có thể mở tiếp thông báo khác trên cùng màn hình.
  useEffect(() => {
    const target = params.get('open');
    if (!target || busy) return;
    const remaining = new URLSearchParams(params);
    remaining.delete('open');
    remaining.delete('consolidationRequestId');
    setParams(remaining, { replace: true });
    const match = /^(sale|rental|replenishment):([a-zA-Z0-9_-]+)$/.exec(target);
    if (match) open({ orderType: match[1], _id: match[2], consolidationRequestId: params.get('consolidationRequestId') });
    else setError('Liên kết điều phối không hợp lệ.');
  }, [params, setParams, open, busy]);

  /**
   * Chuyển tab loại đơn chờ điều phối, reset trang về đầu và xóa thông báo cũ
   */
  const changeTab = (next) => {
    matrixRequest.current += 1;
    setOpening(false);
    setError('');
    setNotice('');
    setParams(next === 'all' ? {} : { kind: next });
    setQuery({ ...query, page: 1 });
  };

  // Sang màn nhập kho với form tạo phiếu nhập đã điền sẵn cho yêu cầu, hoặc cho phần NCC của đơn khách
  const openInboundForm = (request, lines) => navigate(INBOUND_PREFILL_PATH, {
    state: { inboundPrefill: {
      forTransferId: request._id, transferCode: request.transferCode, orderCode: request.orderCode || '',
      locationName: request.locationName || '', lines,
    } },
  });
  /**
   * Tải chi tiết phiếu chuyển và điều hướng sang form tạo phiếu nhập kho điền sẵn
   */
  const continueReceipt = async (reminder) => {
    try {
      const transfer = await stockTransferService.get(reminder._id);
      openInboundForm({
        _id: reminder._id, transferCode: reminder.transferCode, orderCode: reminder.orderCode,
        locationName: reminder.location?.name || reminder.location?.code,
      }, transfer.supplierLines || []);
    } catch (err) {
      setError(messageOf(err, 'Không mở được yêu cầu.'));
    }
  };

  // Chạy một thao tác trên dòng đang mở, xong thì đóng modal và tải lại danh sách
  const run = async (work, done) => {
    if (submitting.current) return null;
    submitting.current = true;
    setBusy(true);
    setModalError('');
    try {
      const result = await work();
      setNotice(done);
      setMatrix(null);
      window.dispatchEvent(new Event(DISPATCH_CHANGED_EVENT));
      setQuery(reloadQueue);
      return result;
    } catch (err) {
      setModalError(messageOf(err, 'Không lưu được điều phối.'));
      return null;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  /**
   * Gửi xác nhận phân bổ điều phối và mở form nhập kho nếu có phần nhà cung cấp
   */
  const confirm = async (allocations) => {
    const { order } = matrix;
    const res = await run(
      () => order.orderType === 'rental' && order.consolidationRequestId
        ? dispatchConsolidationRequestApi(order._id, order.consolidationRequestId, allocations)
        : confirmDispatchApi(order.orderType, order._id, allocations),
      order.orderType === 'rental' && !matrix.rows.length
        ? `Đã đóng yêu cầu gom của ${order.orderCode}. Không cần tạo phiếu chuyển.`
        : `Đã điều phối ${order.orderCode}.`,
    );
    // Có phần NCC thì mở form phiếu nhập gắn vào phiếu cha (yêu cầu bổ sung hoặc phiếu NCC của đơn)
    const lines = res?.data?.supplierLines || [];
    const requestId = res?.data?.supplierRequestId;
    if (lines.length && requestId) {
      const isOrder = order.orderType !== 'replenishment';
      openInboundForm({
        _id: requestId,
        transferCode: isOrder ? '' : order.orderCode,
        orderCode: isOrder ? order.orderCode : '',
        locationName: order.location?.name || order.location?.code,
      }, lines);
    }
  };
  /**
   * Đánh dấu đơn hàng không còn nguồn cung ứng trên hệ thống
   */
  const noSource = () => run(
    () => markNoSourceApi(matrix.order.orderType, matrix.order._id),
    `Đã báo không còn nguồn cho đơn ${matrix.order.orderCode}.`,
  );
  /**
   * Gửi quyết định từ chối yêu cầu bổ sung hàng kèm ghi chú lý do
   */
  const reject = (note) => run(
    () => stockTransferService.decide(matrix.order._id, { decision: 'reject', note }),
    `Đã từ chối yêu cầu ${matrix.order.orderCode}.`,
  );
  /**
   * Bỏ qua phần hàng còn thiếu của yêu cầu bổ sung kèm lý do
   */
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
          {tab.label}
        </Link>)}
      </div>
      {error && <div className="wm-error" role="alert">{error}</div>}
      {queueError && <div className="wm-error" role="alert">{queueError}
        <button type="button" className="secondary ms-2" onClick={() => setQuery(reloadQueue)}>Thử lại</button>
      </div>}
      {notice && <div className="wm-success" role="status">{notice}</div>}
      {opening && <div role="status">Đang tải nguồn hàng…</div>}
      {!queueError && list.reminders.map((reminder) => <div key={reminder._id} className="wm-action-guidance">
        <div>
          <strong>{reminder.orderCode ? `Đơn ${reminder.orderCode}` : `Yêu cầu ${reminder.transferCode}`}</strong>
          Chưa tạo phiếu nhập cho {reminder.uncovered} món.
          <button type="button" className="secondary ms-2" onClick={() => continueReceipt(reminder)}>Tạo tiếp</button>
        </div>
      </div>)}
      {!queueError && <section className="wm-panel wm-list-panel">
        <div className="wm-table-wrap"><table>
          <thead><tr>
            <th>Mã</th><th>Chi nhánh nhận</th><th>Còn thiếu</th><th>Thời điểm chờ</th><th>Kỳ thuê</th><th />
          </tr></thead>
          <tbody>
            {loading && <TableLoadingRows colSpan={6} />}
            {!loading && !list.items.length && <tr><td colSpan="6">
              <EmptyState title="Không có dòng nào chờ điều phối" />
            </td></tr>}
            {!loading && list.items.map((row) => <tr key={`${row.orderType}-${row._id}`}
              {...(!opening && !row.assessmentError ? clickableRow(() => open(row)) : {})}>
              <td><strong>{row.orderCode}</strong>
                <small className="wm-row-summary">{dispatchLabel(row)}</small>
                {row.redispatch && <>
                  <span className="wm-status-badge status-cancelled">Điều phối lại</span>
                  {row.redispatchReason && <small className="wm-row-summary text-danger">{row.redispatchReason}</small>}
                </>}</td>
              <td>{row.location?.name || row.location?.code || '—'}</td>
              <td>{row.assessmentError
                ? <small className="wm-field-error">{row.assessmentError.message}</small>
                : <>{row.missingQuantity} {row.orderType === 'rental' ? 'bộ' : 'sản phẩm'}
                  <small className="wm-row-summary">{row.missingVariants} mẫu</small></>}</td>
              <td>{new Date(row.waitingSince).toLocaleString('vi-VN')}
                <small className="wm-row-summary">{waitedText(row.waitingSince)}</small></td>
              <td>{rentalPeriod(row) || '—'}</td>
              <td><button type="button" className="secondary wm-button-sm" disabled={opening || Boolean(row.assessmentError)}
                onClick={stopRowClick(() => open(row))}>Điều phối</button></td>
            </tr>)}
          </tbody>
        </table></div>
        <Pagination page={query.page} limit={query.limit} total={list.total} limitOptions={LIMIT_OPTIONS}
          disabled={loading} onChange={(page) => setQuery({ ...query, page })}
          onLimitChange={(limit) => setQuery({ page: 1, limit })} />
      </section>}
      {matrix && <DispatchMatrixModal
        key={matrix.order.consolidationRequestId || matrix.order._id}
        matrix={matrix}
        busy={busy}
        error={modalError}
        onReload={() => open(matrix.order)}
        onConfirm={confirm}
        onNoSource={noSource}
        onReject={reject}
        onDrop={drop}
        onHide={() => setMatrix(null)}
      />}
    </main>
  </div>;
}
