import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Banknote, CalendarRange, ShieldCheck, Wallet } from 'lucide-react';
import { AvailabilityNote, ReportValue } from './analytics/owner-report-kpis';

const RENTAL_STATES = [
  ['confirmed', 'Chờ bàn giao'], ['renting', 'Đang thuê'], ['overdue', 'Quá hạn'],
  ['partially_returned', 'Trả một phần'], ['returned', 'Đã trả'], ['cancelled', 'Đã hủy'], ['draft', 'Nháp'],
];
/**
 * Kiểm tra giá trị chỉ số có phải số nguyên hợp lệ và khả dụng để hiển thị
 */
const known = (value, availability) => Number.isSafeInteger(value) && value >= 0 && availability !== 'UNAVAILABLE';
/**
 * Lấy ghi chú mức độ sẵn có của chỉ số tiền tệ theo trường và kênh
 */
const moneyNote = (report, field, channel) => report.metricAvailability?.[`${field}.${channel}`] || report.metricAvailability?.[field];
/**
 * Xác định trạng thái sẵn có dữ liệu của chỉ số theo trường và kênh
 */
const availabilityOf = (report, field, channel) => report.metricAvailability?.[`${field}.${channel}`]?.availability
  || report.metrics?.[field]?.availability || report.metricAvailability?.[field]?.availability;

/**
 * Component hiển thị thẻ chỉ số KPI cho tổng quan hoạt động cho thuê
 */
function RentalKpi({ icon: Icon, title, value, money, note, availability, detail, emphasis }) {
  return <article className={`od-rental-kpi ${emphasis ? 'is-emphasized' : ''}`} aria-label={title}>
    <div className="od-rental-kpi-heading"><span className="od-icon"><Icon size={19} aria-hidden="true" /></span><h3>{title}</h3></div>
    <div className="od-rental-kpi-value"><ReportValue value={value} money={money} availability={availability} /></div>
    <p>{detail}</p><AvailabilityNote note={note} availability={availability} />
  </article>;
}

/**
 * Component hiển thị biểu đồ cột và bảng số liệu diễn biến đơn thuê theo kỳ
 */
function RentalTrend({ report }) {
  const [field, setField] = useState('orderValue');
  const money = field === 'orderValue';
  const rows = report.series || [];
  const points = rows.map((row) => {
    const availability = row.metricAvailability?.[`${field}.rental`]?.availability || row[field]?.availability || row.metricAvailability?.[field]?.availability;
    const value = row[field]?.rental;
    return { label: row.label, startAt: row.startAt, availability, value: known(value, availability) ? value : null };
  });
  const values = points.filter((point) => point.value !== null);
  const max = Math.max(1, ...values.map((point) => point.value));
  const incomplete = values.length !== points.length || points.some((point) => point.availability === 'PARTIAL');
  const label = money ? 'Giá trị đơn thuê' : 'Số đơn thuê';
  const width = 600 / Math.max(points.length, 1);
  return <section className="od-panel od-rental-trend" aria-label="Diễn biến cho thuê">
    <div className="od-panel-heading"><div><p className="od-eyebrow">THEO KỲ ĐANG CHỌN</p><h2>Diễn biến cho thuê</h2></div>
      <div className="od-trend-switch" role="group" aria-label="Chỉ số cho thuê">
        <button type="button" aria-pressed={money} onClick={() => setField('orderValue')}>Giá trị thuê</button>
        <button type="button" aria-pressed={!money} onClick={() => setField('orders')}>Số đơn</button>
      </div></div>
    <p className="od-rental-note">Đơn tạo trong kỳ · {money ? 'Giá trị tiền thuê, không gồm cọc' : 'Không gồm đơn nháp và đã hủy'} · Toàn chuỗi</p>
    <div aria-live="polite">
      {!values.length ? <p className="od-empty">Chưa có dữ liệu để hiển thị diễn biến cho thuê.</p>
        : values.every((point) => point.value === 0) ? <p className="od-empty">{incomplete ? 'Các mốc đã xác minh đều bằng 0; một phần dữ liệu còn thiếu.' : 'Chưa phát sinh đơn thuê hợp lệ trong kỳ này.'}</p>
          : <>
            <p className="od-chart-unit">Đơn vị: {money ? 'đồng (₫)' : 'đơn'}</p>
            <svg className="od-rental-chart" viewBox="0 0 740 220" role="img" aria-label={`${label} theo kỳ trên toàn chuỗi. Xem bảng số liệu bên dưới.`}>
              {[0, .5, 1].map((ratio) => <g key={ratio}><line x1="110" x2="715" y1={180 - ratio * 145} y2={180 - ratio * 145} /><text x="100" y={184 - ratio * 145} textAnchor="end">{new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 1 }).format(max * ratio)}</text></g>)}
              {points.map((point, index) => point.value === null ? null : <rect key={`${point.startAt}-${index}`} x={112 + index * width + width * .15} y={180 - point.value / max * 145} width={width * .7} height={point.value / max * 145} rx="2" className={point.availability === 'PARTIAL' ? 'is-partial' : ''}>
                <title>{point.label}: {point.value.toLocaleString('vi-VN')}{money ? ' ₫' : ' đơn'}{point.availability === 'PARTIAL' ? ' · Dữ liệu một phần' : ''}</title></rect>)}
              {[...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])].map((index) => <text key={index} x={index === 0 ? 112 : index === points.length - 1 ? 712 : 412} y="210" textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'}>{points[index].label}</text>)}
            </svg>
          </>}
      {incomplete && points.length > 0 && <p className="od-rental-note">Dữ liệu một phần; mốc chưa xác minh để trống, không tính thành 0.</p>}
    </div>
    {points.length > 0 && <details className="od-trend-details"><summary>Xem số liệu theo mốc thời gian</summary>
      <div className="od-trend-table" role="region" aria-label="Bảng diễn biến cho thuê" tabIndex={0}><table><caption>{label} theo mốc thời gian</caption><thead><tr><th scope="col">Thời gian</th><th scope="col">{label}</th></tr></thead>
        <tbody>{points.map((point, index) => <tr key={`${point.startAt}-${index}`}><th scope="row">{point.label}</th><td><ReportValue value={point.value} money={money} availability={point.availability} /></td></tr>)}</tbody>
      </table></div></details>}
  </section>;
}

/**
 * Component hiển thị tổng quan đơn thuê, dòng tiền và trạng thái đơn toàn chuỗi
 */
export default function OwnerRentalOverview({ report }) {
  const metrics = report.metrics || {};
  const rentalAvailability = availabilityOf(report, 'orders', 'rental');
  const cashFields = [
    ['orderValue', 'sales', 'Giá trị đơn bán', 'Đơn bán hợp lệ tạo trong kỳ'],
    ['successfulCollections', 'total', 'Tổng tiền đã thu', 'Tiền thuê + bán đã thu trong kỳ, không gồm cọc'],
    ['completedRefundOutflows', 'total', 'Tiền đã hoàn', 'Hoàn tiền thuê, bán và cọc hoàn tất trong kỳ'],
  ];
  return <section className="od-rental-overview" aria-label="Tổng quan đơn thuê và số tiền">
    <div className="od-panel-heading"><div><p className="od-eyebrow">KINH DOANH TOÀN CHUỖI</p><h2>Đơn thuê & dòng tiền</h2></div><Link className="od-text-link" to="/owner/rental-orders">Xem đơn thuê <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
    <div className="od-rental-kpis">
      <RentalKpi icon={CalendarRange} title="Số đơn thuê hợp lệ" value={metrics.orders?.rental} note={moneyNote(report, 'orders', 'rental')} availability={rentalAvailability} detail="Đơn tạo trong kỳ, không gồm nháp và đã hủy" />
      <RentalKpi icon={Banknote} title="Giá trị đơn thuê" value={metrics.orderValue?.rental} money note={moneyNote(report, 'orderValue', 'rental')} availability={availabilityOf(report, 'orderValue', 'rental')} detail="Tiền thuê của các đơn hợp lệ trong kỳ, không gồm cọc" emphasis />
      <RentalKpi icon={Wallet} title="Tiền thuê đã thu" value={metrics.successfulCollections?.rental} money note={moneyNote(report, 'successfulCollections', 'rental')} availability={availabilityOf(report, 'successfulCollections', 'rental')} detail="Khoản thanh toán thuê thành công trong kỳ, không gồm cọc" />
      <RentalKpi icon={ShieldCheck} title="Cọc đang giữ" value={metrics.heldDepositsSnapshot} money note={moneyNote(report, 'heldDepositsSnapshot')} availability={availabilityOf(report, 'heldDepositsSnapshot')} detail="Số tiền cọc hiện đang giữ, không phụ thuộc kỳ chọn" />
    </div>
    <dl className="od-cash-summary">{cashFields.map(([field, channel, title, detail]) => <div key={field}><dt>{title}</dt><dd><ReportValue value={metrics[field]?.[channel]} money availability={availabilityOf(report, field, channel)} /><p>{detail}</p><AvailabilityNote note={moneyNote(report, field, channel)} availability={availabilityOf(report, field, channel)} /></dd></div>)}</dl>
    <div className="od-rental-panels"><RentalTrend report={report} />
      <section className="od-panel od-rental-status" aria-label="Trạng thái đơn thuê trong kỳ"><div className="od-panel-heading"><div><p className="od-eyebrow">ĐƠN THUÊ TẠO TRONG KỲ</p><h2>Trạng thái đơn thuê</h2></div></div>
        <p className="od-rental-note">Trạng thái hiện tại của các đơn tạo trong kỳ đã chọn, gồm cả nháp và đã hủy.</p>
        <dl>{RENTAL_STATES.map(([key, label]) => <div key={key} className={`od-rental-state od-rental-state-${key}`}><dt><span aria-hidden="true" />{label}</dt><dd><ReportValue value={report.orderStatusBreakdown?.rental?.[key]} availability={rentalAvailability} /></dd></div>)}</dl>
        <AvailabilityNote note={moneyNote(report, 'orders', 'rental')} availability={rentalAvailability} />
      </section>
    </div>
  </section>;
}
