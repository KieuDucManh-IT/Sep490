import React from 'react';
import { AlertTriangle, CalendarCheck, Clock, Package, PackageCheck, RotateCcw, Truck, ClipboardList } from 'lucide-react';
import { formatCurrency, formatDate, resolveOrderDisplayStatus, DEPOSIT_STATUS_MAP, PAYMENT_STATUS_MAP } from './orderUtils';
import '../../styles/branch-order-worklist.css';

const stages = {
  renting: ['Đang cho thuê', 'Chi tiết'], partialReturn: ['Trả một phần', 'Kiểm tra'],
  shipping: ['Đang giao hàng', 'Theo dõi'], delivered: ['Đã giao hàng', 'Chi tiết'],
  review: ['Chờ duyệt', 'Xét duyệt'], deferred: ['Chờ khóa hàng', 'Xem lịch'],
  warehouse: ['Chờ Kho duyệt gom', 'Theo dõi'], source: ['Chờ nguồn xác nhận', 'Theo dõi'],
  preparingTransfer: ['Nguồn đang chuẩn bị', 'Theo dõi'], transit: ['Đang vận chuyển về', 'Xem phiếu'],
  partialReceipt: ['Đã nhận một phần', 'Xem phiếu'], collecting: ['Đang gom hàng', 'Theo dõi'],
  noSource: ['Chưa đủ nguồn hàng', 'Xử lý thiếu'], send: ['Chờ gửi yêu cầu gom', 'Gửi yêu cầu'],
  ready: ['Sẵn sàng chuẩn bị', 'Chuẩn bị'], handover: ['Chờ bàn giao', 'Bàn giao'],
  overdue: ['Quá hạn trả', 'Xem liên hệ'], reconcile: ['Cần đối soát', 'Kiểm tra'],
};
const alerts = {
  missed: 'Quá kỳ thuê, chưa giao', lateDelivery: 'Quá hạn giao', overdue: 'Quá hạn trả',
  expired: 'Đã đến hạn duyệt', deadline: 'Sắp hết hạn duyệt', reminder: 'Chờ duyệt từ 90 phút',
  shortToday: 'Chậm chuẩn bị', deliveryToday: 'Giao hôm nay', receipt: 'Chờ nhận hàng',
  review: 'Đơn mới chờ duyệt', noSource: 'Thiếu nguồn', send: 'Cần gửi yêu cầu gom',
  reconcile: 'Cần đối soát', returnToday: 'Nhận trả hôm nay', tomorrow: 'Nhận ngày mai', prepare: 'Cần chuẩn bị',
};
const rentalOnly = new Set(['missed', 'lateDelivery', 'overdue', 'expired', 'deadline', 'shortToday', 'deliveryToday', 'returnToday', 'tomorrow', 'send']);
const critical = new Set(['missed', 'lateDelivery', 'overdue', 'expired', 'deadline', 'shortToday']);
const cards = [ ['requested', 'Chờ duyệt', Clock, 'gold'], ['awaiting_stock', 'Đang gom hàng', Package, 'purple'] ];
const rentalCards = [...cards, ['deliveryToday', 'Cần giao hôm nay', Truck, 'blue'],
  ['returnToday', 'Nhận trả hôm nay', RotateCcw, 'orange'], ['overdue', 'Quá hạn trả', AlertTriangle, 'red']];
const saleCards = [...cards, ['ready', 'Sẵn sàng chuẩn bị', PackageCheck, 'blue'],
  ['receipt', 'Chờ nhận hàng', CalendarCheck, 'orange'], ['shipped', 'Đang giao hàng', Truck, 'blue']];
const calendar = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
/**
 * Định dạng mốc thời gian theo ngày tháng năm Việt Nam hoặc trả về dấu gạch ngang khi trống.
 */
const date = value => value && Number.isFinite(Date.parse(value)) ? calendar.format(new Date(value)) : '—';

/**
 * Tạo chuỗi mô tả cảnh báo vận hành chi tiết dựa trên loại cảnh báo và thời gian trễ của đơn.
 */
function warningText(row) {
  if (row.alert === 'reconcile' && !row.stock) return 'Còn bản ghi giữ hàng, cần đối soát';
  if (row.alert === 'missed') return `Quá kỳ thuê ${row.daysLate} ngày, chưa giao`;
  if (row.alert === 'lateDelivery') return `Quá hạn giao ${row.daysLate} ngày`;
  if (row.alert === 'overdue' && row.daysLate) return `Quá hạn trả ${row.daysLate} ngày`;
  if (row.alert === 'deadline') return `Còn ${180 - row.working} phút làm việc để duyệt`;
  if (row.alert === 'reminder') return `Đã chờ ${row.working} phút làm việc`;
  if (row.alert === 'shortToday') return 'Chậm chuẩn bị · Giao hôm nay';
  if (row.alert === 'review' && row.deliveryToday) return 'Chờ duyệt · Giao hôm nay';
  if (row.alert === 'review' && row.warnings?.includes('tomorrow')) return 'Chờ duyệt · Nhận ngày mai';
  return alerts[row.alert] || '—';
}

/**
 * Xác định nhãn nút thao tác phù hợp theo loại cảnh báo hoặc giai đoạn xử lý đơn hàng.
 */
function action(row) {
  if (['missed', 'lateDelivery', 'reconcile'].includes(row?.alert)) return 'Kiểm tra';
  if (row?.alert === 'receipt') return 'Xem phiếu';
  return stages[row?.stage]?.[1] || 'Chi tiết';
}

/**
 * Tạo mô tả tình trạng giữ hàng tại chi nhánh dựa trên dữ liệu tồn kho và giai đoạn đơn.
 */
function stockText(row) {
  const stock = row.stock;
  if (stock?.legacyHeld) return `Giữ theo lịch cũ: ${stock.legacyHeld} món · Cần đối soát`;
  if (stock?.reconcile) return 'Cần đối soát giữ hàng';
  if (!stock?.required) return '';
  if (row.stage === 'review') return `Cần ${stock.required} món · Chưa giữ`;
  if (row.stage === 'deferred') return 'Chưa đến hạn khóa';
  if (stock.missing > 0) return `Thiếu ${stock.missing} món tại đây`;
  return 'Đã giữ đủ';
}

/**
 * Component hiển thị các thẻ thống kê công việc và danh sách đơn khẩn cấp của chi nhánh.
 */
export function BranchOverview({ rental, worklist, activeTab, changeTab, openOrderDetail }) {
  const { counts, totals, urgent = [] } = worklist || {};
  return <section className="bm-work" aria-label="Công việc chi nhánh">
    <div className="bm-work__cards">
      {(rental ? rentalCards : saleCards).map(([key, label, Icon, color]) => {
        const value = counts ? counts[key] ?? 0 : '—';
        return <button key={key} type="button" className={`bm-work__card bm-work__card--${color}`}
          aria-label={`${label}: ${value}`} aria-pressed={activeTab === key} disabled={!counts}
          onClick={() => changeTab(activeTab === key ? 'all' : key)}>
          <Icon size={19} aria-hidden="true" /><span>{label}</span><strong>{value}</strong>
        </button>;
      })}
    </div>
    {counts && <div className="bm-work__totals">
      <span>Tổng đơn {rental ? 'thuê' : 'mua'}: <strong>{counts.all}</strong></span>
      {rental ? <><span>Đang thuê: <strong>{(counts.renting || 0) + (counts.overdue || 0) + (counts.partially_returned || 0)}</strong></span>
        <span>Tiền thuê đã duyệt: <strong>{formatCurrency(totals.fee)}</strong></span>
        <span>Cọc đang giữ: <strong>{formatCurrency(totals.deposit)}</strong></span></>
        : <span>Doanh thu đơn hoàn tất: <strong>{formatCurrency(totals.revenue)}</strong></span>}
    </div>}
    {urgent.length > 0 && <details className="bm-work__urgent" open>
      <summary>Cần xử lý ngay ({counts.attention})</summary>
      <ul>{urgent.map(row => <li key={row._id}>
        <span className={critical.has(row.alert) ? 'bm-work__critical' : 'bm-work__notice'}>
          {critical.has(row.alert) ? <AlertTriangle size={16} /> : <ClipboardList size={16} />}
          {critical.has(row.alert) ? 'Khẩn cấp' : 'Cần xử lý'}
        </span>
        <strong>{row.orderCode}</strong>
        <span>{warningText(row)}{stockText(row) && ` · ${stockText(row)}`}</span>
        <button type="button" aria-label={`${action(row)} ${row.orderCode}`} onClick={() => openOrderDetail(row._id)}>{action(row)}</button>
      </li>)}</ul>
      {counts.attention > urgent.length && <button type="button" onClick={() => changeTab('attention')}>Xem tất cả {counts.attention} đơn cần xử lý</button>}
    </details>}
  </section>;
}

/**
 * Component bộ lọc danh sách công việc đơn hàng theo khoảng ngày, cảnh báo và thứ tự sắp xếp.
 */
export function WorkFilters({ rental, filters, update }) {
  return <div className="bm-work__filters">
    <label>{rental ? 'Ngày giao / trả' : 'Ngày tạo'}
      <select value={filters.period} onChange={e => update('period', e.target.value)}>
        <option value="all">Tất cả ngày</option><option value="today">Hôm nay</option>
        {rental && <><option value="tomorrow">Ngày mai</option><option value="week">7 ngày tới</option></>}
      </select>
    </label>
    <label>Cảnh báo<select value={filters.warning} onChange={e => update('warning', e.target.value)}>
      <option value="all">Tất cả cảnh báo</option>
      {Object.entries(alerts).filter(([key]) => rental || !rentalOnly.has(key)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>Sắp xếp<select value={filters.sort} onChange={e => update('sort', e.target.value)}>
      <option value="priority">Ưu tiên cần xử lý</option><option value="newest">Mới nhất</option><option value="oldest">Cũ nhất</option>
    </select></label>
  </div>;
}

/**
 * Component hàng bảng hiển thị thông tin đơn hàng chi nhánh gồm giữ hàng, thanh toán và cảnh báo.
 */
export function BranchOrderRow({ order, rental, customerName, customerPhone, code, open }) {
  const row = order.work;
  const stock = row?.stock;
  const fallback = resolveOrderDisplayStatus(order, rental ? 'rental' : 'sale', true);
  const status = stages[row?.stage]?.[0] || fallback.text;
  const needsReceipt = row?.awaitingReceipt && row.alert !== 'receipt';
  const chip = { renting: 'renting', partialReturn: 'partially_returned', shipping: 'processing',
    overdue: 'overdue', ready: 'confirmed', handover: 'confirmed', noSource: 'warning' }[row?.stage] || fallback.chipClass;
  const pay = rental ? DEPOSIT_STATUS_MAP[order.depositStatus] : PAYMENT_STATUS_MAP[order.paymentStatus];
  const closed = ['returned', 'cancelled', 'completed'].includes(row?.tab);
  return <tr className="bm-work__row">
    <td data-label="Mã đơn"><strong>{code}</strong><small>{formatDate(order.createdAt)}</small></td>
    <td data-label="Khách hàng">{customerName}<small>{customerPhone}</small></td>
    {rental && <td data-label="Kỳ thuê">{date(order.startDate)}<small>đến {date(order.dueDate)}</small></td>}
    <td data-label="Đáp ứng hàng">{stock?.required && !stock.reconcile ? <><strong title="Đã giữ / Khách cần">{stock.held}/{stock.required}</strong>
      <small>{row.stage === 'review' ? 'Chưa giữ' : stockText(row)}</small></> : stock?.reconcile ? stockText(row) : closed || !row ? '—' : row.stage === 'shipping' ? 'Đã gửi đi' : 'Đã bàn giao'}</td>
    <td data-label="Thanh toán"><strong>{formatCurrency(rental ? order.rentalFee : order.totalAmount)}</strong>
      {rental && <small>Cọc: {formatCurrency(order.depositAmount)}</small>}<small>{pay?.text || 'Chưa ghi nhận'}</small></td>
    <td data-label="Trạng thái"><span className={`order-badge ${chip}`}>{status}</span>{needsReceipt && <small>Chờ nhận hàng</small>}</td>
    <td data-label="Cảnh báo">{row?.alert ? <span className={critical.has(row.alert) ? 'bm-work__critical' : 'bm-work__notice'}>
      <AlertTriangle size={14} />{warningText(row)}</span> : '—'}</td>
    <td><button className="order-action-btn" type="button" title={rental ? 'Xử lý đơn thuê' : 'Xử lý đơn bán'}
      onClick={() => open(order._id)}>{action(row)}</button></td>
  </tr>;
}
