import React, { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import { EmptyState, Pagination, StatusBadge } from '../../../components/warehouse';
import inventoryInsightService from '../../../services/warehouse/inventoryInsightService';
import {
  INSPECTION_LABELS, ITEM_PERFORMANCE_CLASS, ITEM_PERFORMANCE_LABELS, dateText, days, money, percent,
} from './rentalHistoryFormat';

const PAGE_LIMIT = 10;

// Tải tab khi được mở; đổi kỳ hoặc trang thì gọi lại API
function useRentalTab(itemId, active) {
  const [period, setPeriod] = useState(null);
  const [page, setPage] = useState(1);
  const [state, setState] = useState({ loading: false, error: '', data: null });
  useEffect(() => {
    if (!active || !itemId) return undefined;
    let alive = true;
    setState((old) => ({ ...old, loading: true, error: '' }));
    inventoryInsightService.getItemPerformanceDetail(itemId, { ...(period || {}), page, limit: PAGE_LIMIT })
      .then((data) => alive && setState({ loading: false, error: '', data }))
      .catch((error) => alive && setState({ loading: false, error: error.message, data: null }));
    return () => {
      alive = false;
    };
  }, [itemId, active, period, page]);
  /**
   * Cập nhật kỳ thống kê lịch sử thuê mới và đưa số trang về 1
   */
  const choosePeriod = (value) => {
    setPage(1);
    setPeriod(value);
  };
  return { ...state, period, choosePeriod, page, setPage };
}

// Dòng kỳ tính, bấm "Chọn kỳ" thì hiện 2 ô ngày
function PeriodBar({ range, period, onChange }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ from: period?.from || '', to: period?.to || '' });
  const text = range.isLifetime
    ? `Cả đời món (từ ${dateText(range.from)})`
    : `Từ ${dateText(range.from)} đến ${dateText(new Date(new Date(range.to).getTime() - 1))}`;
  /**
   * Tạo handler cập nhật ngày bắt đầu hoặc ngày kết thúc trong bộ lọc kỳ thuê
   */
  const setDay = (key) => (event) => setDraft({ ...draft, [key]: event.target.value });
  /**
   * Áp dụng khoảng ngày đã chọn cho bộ lọc kỳ thống kê và đóng khung chọn ngày
   */
  const apply = () => {
    if (!draft.from || !draft.to) return;
    onChange({ from: draft.from, to: draft.to });
    setOpen(false);
  };
  return (
    <div className="mb-2">
      <span>Kỳ tính: <strong>{text}</strong></span>
      {' '}
      <button type="button" className="secondary wm-button-sm" aria-expanded={open} onClick={() => setOpen(!open)}>Chọn kỳ</button>
      {open && (
        <div className="d-flex flex-wrap gap-2 align-items-end mt-2">
          <label>Từ ngày<input type="date" value={draft.from} onChange={setDay('from')} /></label>
          <label>Đến ngày<input type="date" value={draft.to} onChange={setDay('to')} /></label>
          <Button size="sm" variant="dark" onClick={apply} disabled={!draft.from || !draft.to}>Áp dụng</Button>
          <Button size="sm" variant="outline-secondary" onClick={() => { onChange(null); setOpen(false); }}>Về cả đời</Button>
        </div>
      )}
    </div>
  );
}

// Khối số tổng 2 cột cho hợp với ngăn hẹp
function MetricGrid({ metrics, label }) {
  const revenueNote = metrics.damageFees > 0 ? ` (gồm ${money(metrics.damageFees)} phí hư hỏng)` : '';
  return (
    <div className="wm-detail-grid mb-3">
      <div><small>Số lần thuê</small><strong>{metrics.rentalCount}</strong></div>
      <div><small>Số ngày thuê</small><strong>{days(metrics.rentalDays)} / {days(metrics.ownedDays)} ngày</strong></div>
      <div><small>% thời gian ở chỗ khách</small><strong>{percent(metrics.utilization)}</strong></div>
      <div><small>Ngày nằm xưởng</small><strong>{days(metrics.downtimeDays)}</strong></div>
      <div><small>Doanh thu</small><strong>{money(metrics.revenue)}{revenueNote}</strong></div>
      <div><small>Chi phí giặt / sửa</small><strong>{money(metrics.maintenanceCost)}</strong></div>
      <div>
        <small>Lãi gộp</small>
        <strong className={metrics.netContribution < 0 ? 'text-danger' : ''}>{money(metrics.netContribution)}</strong>
      </div>
      <div>
        <small>Hoàn vốn (ROI cả đời)</small>
        <strong>{metrics.lifetimeRoi == null ? 'Chưa có giá nhập' : percent(metrics.lifetimeRoi)}</strong>
      </div>
      <div>
        <small>Xếp loại (gợi ý)</small>
        <strong><StatusBadge status={label} labels={ITEM_PERFORMANCE_LABELS} classMap={ITEM_PERFORMANCE_CLASS} /></strong>
      </div>
    </div>
  );
}

/**
 * Component hiển thị bảng lịch sử các đơn thuê, tiền thuê, phí hư hỏng và kết quả kiểm
 */
function RentalTable({ entries }) {
  return (
    <div className="wm-table-wrap">
      <table>
        <thead>
          <tr><th>Mã đơn</th><th>Giao</th><th>Trả</th><th>Tiền thuê</th><th>Phí hư hỏng</th><th>Kết quả kiểm</th></tr>
        </thead>
        <tbody>
          {entries.map((row) => (
            <tr key={`${row.orderId}-${row.handedOverAt}`}>
              <td>{row.orderCode || '—'}</td>
              <td>{dateText(row.handedOverAt)}</td>
              <td>
                {row.returnedAt ? dateText(row.returnedAt) : 'Đang thuê'}
                {row.returnEstimated && <span title="Ngày ước tính"> ⓘ</span>}
              </td>
              <td>{money(row.fee)}</td>
              <td>{row.damageFee ? money(row.damageFee) : '—'}</td>
              <td>{INSPECTION_LABELS[row.inspectionResult] || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Tab "Lịch sử thuê" trong chi tiết mã hàng: món được thuê từ ngày nào đến ngày nào và hiệu quả cho thuê.
 * Chỉ quản lý kho thấy vì có số tiền.
 * @param {object} props
 * @param {string} props.itemId mã hàng đang xem
 * @param {boolean} props.active tab đang mở thì mới gọi API
 */
export default function RentalHistoryTab({ itemId, active }) {
  const tab = useRentalTab(itemId, active);
  if (tab.error) return <div className="wm-error">{tab.error}</div>;
  if (tab.loading && !tab.data) return <div className="wm-tree-empty">Đang tải lịch sử thuê...</div>;
  const { data } = tab;
  if (!data) return null;
  return (
    <>
      <PeriodBar range={data.range} period={tab.period} onChange={tab.choosePeriod} />
      <MetricGrid metrics={data.metrics} label={data.label} />
      {data.rentals.entries.length
        ? <RentalTable entries={data.rentals.entries} />
        : <EmptyState title={data.range.isLifetime ? 'Mã hàng chưa từng được cho thuê.' : 'Không có lần thuê trong kỳ này.'} />}
      <Pagination page={tab.page} limit={PAGE_LIMIT} total={data.rentals.total} onChange={tab.setPage} disabled={tab.loading} />
      {data.hasEstimatedDates && (
        <p className="wm-stock-subline">ⓘ Ngày trả ước tính do phiếu trả cũ chưa ghi mã hàng.</p>
      )}
    </>
  );
}
