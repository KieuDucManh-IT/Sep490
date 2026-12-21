import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight, CalendarRange, CircleHelp, Menu, RefreshCw, Search, ShoppingBag, Store, Users, X } from 'lucide-react';
import OwnerSidebar from '../../components/OwnerSidebar';
import NotificationBell from '../../components/common/NotificationBell';
import OwnerRentalOverview from '../../components/owner/OwnerRentalOverview';
import { useAuth } from '../../context/AuthContext';
import useOwnerPerformanceReport from '../../hooks/use-owner-performance-report';
import { AvailabilityNote, ReportValue } from '../../components/owner/analytics/owner-report-kpis';
import { OwnerReportAttention } from '../../components/owner/analytics/owner-report-operations';
import '../../styles/OwnerDashboard.css';

const PERIODS = [['TODAY', 'Hôm nay'], ['WEEK', 'Tuần này'], ['MONTH', 'Tháng này'], ['YEAR', 'Năm nay']];
const SHORTCUTS = [
  { to: '/owner/rental-orders', icon: CalendarRange, label: 'Đơn thuê', detail: 'Theo dõi bàn giao & nhận trả', number: '01' },
  { to: '/owner/sale-orders', icon: ShoppingBag, label: 'Đơn mua', detail: 'Theo dõi đơn hàng & giao vận', number: '02' },
  { to: '/owner/branches', icon: Store, label: 'Chi nhánh', detail: 'Quản lý cửa hàng & đội ngũ', number: '03' },
];
/**
 * Chuẩn hóa chuỗi tiếng Việt về chữ thường không dấu để phục vụ tìm kiếm chi nhánh.
 */
const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
/**
 * Định dạng dấu thời gian theo giờ phút và ngày tháng múi giờ Việt Nam.
 */
const stamp = (value) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(value))
  : 'Chưa xác định';

/**
 * Component thẻ hiển thị một chỉ số tổng quan kèm trạng thái sẵn sàng và liên kết điều hướng.
 */
function MetricCard({ icon: Icon, title, value, note, availability = note?.availability, detail, to }) {
  return <Link to={to} className="od-metric">
    <div className="od-metric-top"><span className="od-icon"><Icon size={19} aria-hidden="true" /></span><ArrowUpRight size={16} aria-hidden="true" /></div>
    <h2>{title}</h2>
    <div className="od-metric-value"><ReportValue value={value} availability={availability} /></div>
    <p>{detail}</p><AvailabilityNote note={note} availability={availability} />
  </Link>;
}

/**
 * Component danh bạ chi nhánh có thanh tìm kiếm, lọc trạng thái và thống kê số đơn từng cơ sở.
 */
function BranchDirectory({ report }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('ALL');
  const branches = report.scope.branches;
  const branchMetrics = new Map((report.branches || []).map((branch) => [branch.shopId, branch]));
  const visible = branches.filter((branch) => normalize(branch.name).includes(normalize(query)) && (status === 'ALL' || branch.status === status));
  return <section className="od-panel od-directory" aria-labelledby="od-branches-title">
    <div className="od-panel-heading"><div><p className="od-eyebrow">TOÀN BỘ CHUỖI CỬA HÀNG</p><h2 id="od-branches-title">Tổng hợp theo chi nhánh <span className="od-count">{branches.length}</span></h2></div>
      <Link className="od-text-link" to="/owner/branches">Quản lý <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
    <div className="od-directory-tools">
      <label className="od-search"><Search size={17} aria-hidden="true" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm tên chi nhánh..." aria-label="Tìm chi nhánh" />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Xóa tìm kiếm"><X size={15} /></button>}</label>
      <label className="od-status-filter"><span className="od-sr-only">Trạng thái chi nhánh</span><select value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="ALL">Tất cả trạng thái</option><option value="ACTIVE">Hoạt động</option><option value="SUSPENDED">Tạm ngưng</option>
      </select></label>
    </div>
    <ul className="od-branch-list">
      {visible.map((branch) => {
        const row = branchMetrics.get(branch.shopId);
        return <li key={branch.shopId}>
        <span className="od-branch-avatar" aria-hidden="true"><Store size={20} /></span>
        <div className="od-branch-name"><h3>{branch.name || 'Chi nhánh chưa đặt tên'}</h3><span>Chi nhánh trong chuỗi</span></div>
        <span className={`od-badge ${branch.status === 'ACTIVE' ? 'is-active' : ''}`}><span aria-hidden="true" />{branch.status === 'ACTIVE' ? 'Hoạt động' : branch.status === 'SUSPENDED' ? 'Tạm ngưng' : 'Chưa xác định'}</span>
        <div className="od-branch-orders"><span>Đơn thuê <strong><ReportValue compact value={row?.metrics?.orders?.rental} availability={row?.metricAvailability?.['orders.rental']?.availability || row?.metrics?.orders?.availability || row?.metricAvailability?.orders?.availability} /></strong></span>
          <span>Đơn mua <strong><ReportValue compact value={row?.metrics?.orders?.sales} availability={row?.metricAvailability?.['orders.sales']?.availability || row?.metrics?.orders?.availability || row?.metricAvailability?.orders?.availability} /></strong></span>
          <span>Tổng đơn <strong><ReportValue compact value={row?.metrics?.orders?.total} availability={row?.metrics?.orders?.availability || row?.metricAvailability?.orders?.availability} /></strong></span></div>
      </li>;
      })}
    </ul>
    {!visible.length && <p className="od-empty" role="status">Không tìm thấy chi nhánh phù hợp. Hãy thử tên hoặc trạng thái khác.</p>}
    <div className="od-directory-footer" aria-live="polite">Hiển thị {visible.length} / {branches.length} chi nhánh. Tìm kiếm và lọc danh sách không thay đổi số tổng toàn chuỗi.</div>
  </section>;
}

/**
 * Component tổng hợp hiển thị toàn bộ thẻ chỉ số, cảnh báo vận hành và danh bạ chi nhánh.
 */
function OverviewData({ report, onReview }) {
  const branches = report.scope.branches;
  const orders = report.metrics?.orders;
  const customers = report.metrics?.customers;
  const notes = report.metricAvailability || {};
  const activeCount = branches.filter((branch) => branch.status === 'ACTIVE').length;
  const suspendedCount = branches.filter((branch) => branch.status === 'SUSPENDED').length;
  return <>
    <section className="od-chain-scope" aria-label="Phạm vi tổng hợp toàn chuỗi">
      <div><Store size={19} aria-hidden="true" /><span><strong>Toàn bộ {branches.length} chi nhánh</strong><small>Bao gồm chi nhánh hoạt động và tạm ngưng. Số liệu tổng hợp trên toàn chuỗi.</small></span></div>
      <div className="od-chain-orders"><span>Tổng đơn hợp lệ trong kỳ</span><strong><ReportValue value={orders?.total} availability={orders?.availability || notes.orders?.availability} /></strong></div>
    </section>
    <OwnerRentalOverview report={report} />
    <section className="od-metrics od-supporting-metrics" aria-label="Chỉ số tổng quan">
      <MetricCard icon={Store} title="Tổng chi nhánh" value={branches.length} detail={`${activeCount} hoạt động · ${suspendedCount} tạm ngưng`} to="/owner/branches" />
      <MetricCard icon={CalendarRange} title="Tổng đơn thuê hợp lệ" value={orders?.rental} note={notes['orders.rental']} availability={notes['orders.rental']?.availability || orders?.availability || notes.orders?.availability} detail="Toàn chuỗi · Theo kỳ đang chọn" to="/owner/rental-orders" />
      <MetricCard icon={ShoppingBag} title="Tổng đơn mua hợp lệ" value={orders?.sales} note={notes['orders.sales']} availability={notes['orders.sales']?.availability || orders?.availability || notes.orders?.availability} detail="Toàn chuỗi · Theo kỳ đang chọn" to="/owner/sale-orders" />
      <MetricCard icon={Users} title="Khách hoàn tất đơn" value={customers?.unique} note={notes.customers} availability={customers?.availability || notes.customers?.availability} detail="Khách có tài khoản · Không đếm trùng toàn chuỗi" to="/owner/rental-orders" />
    </section>
    <div className="od-workspace">
      <div className="od-primary-column">
        <OwnerReportAttention report={report} onReview={onReview} />
        <BranchDirectory report={report} />
      </div>
      <aside className="od-secondary-column" aria-label="Công cụ quản lý">
        <section className="od-guide"><span className="od-guide-mark" aria-hidden="true">V.</span><p className="od-eyebrow">VẬN HÀNH NHẤT QUÁN</p><h2>Một tiêu chuẩn.<br />Mọi chi nhánh.</h2><p>Quản lý chính sách, bảng giá và tiền cọc để đội ngũ cùng áp dụng trên toàn chuỗi.</p>
          <Link to="/owner/policies">Chính sách vận hành <ArrowUpRight size={17} aria-hidden="true" /></Link>
          <Link to="/owner/pricing">Bảng giá & tiền cọc <ArrowUpRight size={17} aria-hidden="true" /></Link>
        </section>
      </aside>
    </div>
  </>;
}

/**
 * Trang bảng điều khiển tổng quan của chủ cửa hàng với điều hướng thích ứng và báo cáo hiệu suất.
 */
export default function OwnerDashboardPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const state = useOwnerPerformanceReport();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButton = useRef(null);
  const navigation = useRef(null);
  const name = user?.fullName || user?.FullName || user?.name || 'Chủ cửa hàng';
  /**
   * Đóng menu điều hướng di động trên trang chủ cửa hàng và trả tiêu điểm về nút mở.
   */
  const closeMenu = () => { setMobileOpen(false); menuButton.current?.focus(); };

  useEffect(() => {
    if (!mobileOpen) return undefined;
    navigation.current?.querySelector('a, button')?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    /**
     * Xử lý phím Escape để đóng menu và giữ vòng lặp tiêu điểm bàn phím Tab trong ngăn kéo.
     */
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { setMobileOpen(false); menuButton.current?.focus(); }
      if (event.key !== 'Tab') return;
      const items = [...navigation.current.querySelectorAll('a[href], button:not([disabled])')].filter((item) => item.getClientRects().length);
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', onKeyDown); };
  }, [mobileOpen]);

  const validScope = state.data && typeof state.data.scope?.hasBranches === 'boolean' && Array.isArray(state.data.scope.branches)
    && state.data.scope.hasBranches === (state.data.scope.branches.length > 0);
  /**
   * Điều hướng chủ cửa hàng tới trang theo dõi đơn thuê để rà soát vận hành.
   */
  const reviewOperations = () => navigate('/owner/rental-orders');

  return <div className="od-shell">
    <a className="od-skip" href="#owner-overview">Đến nội dung tổng quan</a>
    <div className={`od-navigation ${mobileOpen ? 'is-open' : ''}`} ref={navigation} id="od-navigation" role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen ? true : undefined} aria-label="Điều hướng chủ cửa hàng">
      <button type="button" className="od-mobile-close" onClick={closeMenu}><X size={18} aria-hidden="true" /> Đóng menu</button>
      <OwnerSidebar isCollapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} />
    </div>
    {mobileOpen && <button type="button" className="od-backdrop" onClick={closeMenu} aria-label="Đóng điều hướng" tabIndex={-1} />}
    <div className="od-main">
      <header className="od-toolbar">
        <div><button type="button" ref={menuButton} className="od-menu-button" onClick={() => { setCollapsed(false); setMobileOpen(true); }} aria-label="Mở điều hướng" aria-controls="od-navigation" aria-expanded={mobileOpen}><Menu size={20} /></button><span className="od-toolbar-brand">VESTORA</span><span className="od-toolbar-divider">/</span><span>Tổng quan chuỗi</span></div>
        <div><NotificationBell /><button type="button" className="od-refresh" onClick={state.retry} disabled={state.loading || state.forbidden}><RefreshCw size={15} className={state.loading ? 'od-spin' : ''} aria-hidden="true" /><span>Làm mới</span></button></div>
      </header>
      <main className="od-content" id="owner-overview" tabIndex={-1} aria-busy={state.loading}>
        <section className="od-hero" aria-labelledby="od-title">
          <div><p className="od-eyebrow">KHÔNG GIAN ĐIỀU HÀNH · SHOP OWNER</p><h1 id="od-title">Kinh doanh toàn chuỗi.</h1><p className="od-greeting">Xin chào, <strong>{name}</strong>. Theo dõi đơn thuê, tiền thu và tiền cọc của mọi chi nhánh.</p><Link className="od-hero-link" to="/owner/rental-orders">Theo dõi đơn thuê <ArrowUpRight size={17} aria-hidden="true" /></Link></div>
          <div className="od-hero-emblem" aria-hidden="true"><span>V</span><small>THE OWNER'S EDIT</small></div>
        </section>
        <nav className="od-shortcuts" aria-label="Truy cập nhanh">{SHORTCUTS.map(({ to, icon: Icon, label, detail, number }) => <Link key={to} to={to}><span className="od-shortcut-number">{number}</span><Icon size={22} aria-hidden="true" /><span><strong>{label}</strong><small>{detail}</small></span><ArrowUpRight size={18} aria-hidden="true" /></Link>)}</nav>
        <div className="od-section-bar"><div><p className="od-eyebrow">BỨC TRANH VẬN HÀNH</p><h2>Tổng quan toàn bộ chi nhánh</h2></div>
          <label className="od-period"><CalendarRange size={16} aria-hidden="true" /><span className="od-sr-only">Kỳ tổng quan</span><select value={state.filters.timeRange} onChange={(event) => state.updateFilters({ timeRange: event.target.value })}>{PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </div>
        {state.loading ? <section className="od-loading" role="status"><p>Đang tải tổng quan...</p><div className="od-skeletons" aria-hidden="true"><span /><span /><span /><span /></div></section>
          : state.forbidden ? <section className="od-state"><CircleHelp size={28} aria-hidden="true" /><h2>Số liệu dành cho chủ cửa hàng</h2><p>Đăng nhập bằng tài khoản Shop Owner để xem tổng quan chuỗi của bạn.</p></section>
            : state.error || (state.data && !validScope) ? <section className="od-state" role="alert"><CircleHelp size={28} aria-hidden="true" /><h2>Chưa thể tải tổng quan</h2><p>{state.error || 'Phạm vi chi nhánh chưa được xác minh.'}</p><button type="button" onClick={state.retry}>Thử lại</button></section>
              : validScope && !state.data.scope.hasBranches ? <section className="od-state"><Store size={30} aria-hidden="true" /><h2>Bắt đầu với chi nhánh đầu tiên</h2><p>Các chỉ số vận hành sẽ xuất hiện khi bạn có chi nhánh trong chuỗi.</p><Link to="/owner/branches">Quản lý chi nhánh <ArrowUpRight size={16} aria-hidden="true" /></Link></section>
                : validScope ? <OverviewData report={state.data} onReview={reviewOperations} /> : null}
        {validScope && !state.loading && <footer className="od-footer"><span>VESTORA <span aria-hidden="true">/</span> Không gian chủ cửa hàng</span><span>Cập nhật {stamp(state.data.generatedAt)} · Giờ Việt Nam</span></footer>}
      </main>
    </div>
  </div>;
}
