import React, { useEffect, useState, useMemo } from 'react';
import {
  CalendarRange,
  ShoppingBag,
  Store,
  Building2,
  MapPin,
  Eye,
  AlertTriangle,
  RotateCcw,
  Inbox,
  CreditCard,
  ShieldCheck,
} from 'lucide-react';
import OwnerSidebar from '../../components/OwnerSidebar';
import BranchSidebar from '../../components/BranchSidebar';
import OwnerTopHeader from '../../components/OwnerTopHeader';
import OrderFilterBar, { OrderPagination } from './OrderFilterBar';
import OrderKpiCards from './OrderKpiCards';
import { BranchOverview, BranchOrderRow, WorkFilters } from './branch-order-worklist';
import RentalPriorityAudit from '../../components/order/rental-priority-audit';
import RentalOrderDetailModal from './RentalOrderDetailModal';
import SaleOrderDetailModal from './SaleOrderDetailModal';
import { useOrders } from './useOrders';
import {
  formatCurrency,
  formatDate,
  formatPeriod,
  truncateText,
  DEPOSIT_STATUS_MAP,
  PAYMENT_STATUS_MAP,
  resolveOrderDisplayStatus,
} from './orderUtils';
import '../../styles/ShopDashboard.css';
import '../../styles/ShopBranches.css';
import '../../styles/OrderMonitoring.css';


/**
 * Trang theo dõi và quản lý danh sách đơn thuê hoặc đơn bán cho chủ chuỗi và chi nhánh.
 */
export default function OrdersMonitoringView({ type = 'rental', isBranch = false }) {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /**
   * Đóng mở ngăn kéo điều hướng trên màn hình nhỏ hoặc thu gọn thanh bên điều hướng.
   */
  const toggleSidebar = () => {
    if (isBranch && window.matchMedia?.('(max-width: 800px)').matches) setDrawerOpen(open => !open);
    else setIsSidebarCollapsed(prev => !prev);
  };
  useEffect(() => {
    if (!drawerOpen) return undefined;
    /**
     * Đóng ngăn kéo điều hướng di động khi người dùng nhấn phím Escape.
     */
    const close = e => { if (e.key === 'Escape') setDrawerOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [drawerOpen]);
  const Sidebar = isBranch ? BranchSidebar : OwnerSidebar;

  const {
    orders,
    metrics, worklist, filters, updateFilter, resetFilters,
    scopeInfo,
    loading,
    error,
    activeTab,
    searchQuery,
    selectedBranchId,
    branchesList,
    activeBranch,
    activeBranchName,
    isChainScope,
    pagination,
    selectedOrderId,
    isModalOpen,
    setSearchQuery,
    changeTab,
    changeBranch,
    changePage,
    openOrderDetail,
    closeOrderDetail,
    refetch,
  } = useOrders(type, '', isBranch);

  const rental = type === 'rental';
  const hasFilters = searchQuery || activeTab !== 'all' || (!isBranch && selectedBranchId) ||
    (isBranch && (filters.period !== 'all' || filters.warning !== 'all'));
  // Status tabs config with friendly customer-centric terminology
  const statusTabs = useMemo(() => {
    if (isBranch) {
      const labels = { all: 'Tất cả', attention: 'Cần xử lý', requested: 'Chờ duyệt', awaiting_stock: 'Đang gom hàng',
        ...(rental ? { confirmed: 'Chờ giao', renting: 'Đang thuê', overdue: 'Quá hạn trả', partially_returned: 'Trả một phần', returned: 'Đã trả đồ' }
          : { confirmed: 'Chờ đóng gói', processing: 'Đang chuẩn bị', shipped: 'Đang giao', completed: 'Đã giao' }), cancelled: 'Đã hủy' };
      return Object.entries(labels).map(([key, label]) => ({ key, label, count: worklist ? worklist.counts[key] ?? 0 : undefined }));
    }
    if (type === 'rental') {
      const m = metrics || {};
      return [
        { key: 'all', label: 'Tất Cả', count: m.total },
        { key: 'requested', label: 'Chờ duyệt ' },
        { key: 'awaiting_stock', label: 'Đang gom hàng' },
        { key: 'confirmed', label: 'Chờ Giao Hàng', count: m.confirmed },
        { key: 'renting', label: 'Đang Cho Thuê', count: m.renting },
        { key: 'overdue', label: 'Quá Hạn Trả', count: m.overdue },
        { key: 'partially_returned', label: 'Trả 1 Phần', count: m.partially_returned || m.partiallyReturned },
        { key: 'returned', label: 'Đã Trả Đồ', count: m.returned },
        { key: 'cancelled', label: 'Đã Hủy', count: m.cancelled },
      ];
    }
    const m = metrics || {};
    return [
      { key: 'all', label: 'Tất Cả', count: m.total },
      { key: 'requested', label: 'Chờ duyệt', count: m.requested },
      { key: 'awaiting_stock', label: 'Đang gom hàng', count: m.awaiting_stock },
      { key: 'confirmed', label: 'Chờ Đóng Gói', count: m.confirmed },
      { key: 'processing', label: 'Đang Chuẩn Bị', count: m.processing },
      { key: 'shipped', label: 'Đang Giao Hàng', count: m.shipped },
      { key: 'completed', label: 'Giao Thành Công', count: m.completed },
      { key: 'cancelled', label: 'Đã Hủy', count: m.cancelled },
    ];
  }, [type, metrics, worklist, isBranch, rental]);

  // Page title & subtitle with friendly terms
  const pageTitle = useMemo(() => {
    if (type === 'rental') {
      return isBranch
        ? 'Quản Lý Đơn Thuê Chi Nhánh'
        : 'Theo Dõi Đơn Thuê Chuỗi Cửa Hàng';
    }
    return isBranch
      ? 'Quản Lý Đơn Bán Chi Nhánh'
      : 'Theo Dõi Đơn Bán Chuỗi Cửa Hàng';
  }, [type, isBranch]);

  const pageDesc = useMemo(() => {
    if (type === 'rental') {
      return isBranch
        ? 'Theo dõi và xử lý giao nhận trang phục, bảo lưu tiền cọc và tiếp nhận hoàn trả tại chi nhánh phụ trách.'
        : 'Theo dõi toàn bộ chu kỳ thuê trang phục, trạng thái tiền cọc và lịch trình hoàn trả trên toàn chuỗi cửa hàng.';
    }
    return isBranch
      ? 'Theo dõi và xử lý đóng gói, xuất kho và bàn giao trang phục cho khách tại chi nhánh phụ trách.'
      : 'Theo dõi toàn bộ đơn bán hàng, tiến độ giao vận và doanh thu bán lẻ trên toàn chuỗi cửa hàng.';
  }, [type, isBranch]);

  const breadcrumbText = useMemo(() => {
    if (type === 'rental') {
      return isBranch ? 'Theo Dõi Đơn Thuê Chi Nhánh' : 'Theo Dõi Đơn Thuê Chuỗi';
    }
    return isBranch ? 'Theo Dõi Đơn Bán Chi Nhánh' : 'Theo Dõi Đơn Bán Chuỗi';
  }, [type, isBranch]);

  return (
    <div className={isBranch ? `shop-dashboard-layout bm-layout${drawerOpen ? ' bm-layout--open' : ''}` : 'shop-dashboard-layout'}>
      {drawerOpen && <button type="button" className="bm-layout__shade" aria-label="Đóng thanh bên" onClick={() => setDrawerOpen(false)} />}
      {/* 1. Left Sidebar */}
      <Sidebar
        isCollapsed={isSidebarCollapsed && !drawerOpen}
        onToggle={toggleSidebar}
      />

      {/* 2. Main Viewport */}
      <div className="owner-branches-viewport">
        {/* Top Header */}
        <OwnerTopHeader
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={toggleSidebar}
          breadcrumb={breadcrumbText}
        />

        {/* Content Container */}
        <main className="owner-branches-main-content">
          <div className={isBranch ? 'store-mgmt-container bm-orders' : 'store-mgmt-container'}>
            {/* Page Hero Bar */}
            <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-2 mb-4">
              <div>
                <h1 className="admin-page-title d-flex align-items-center gap-2">
                  {type === 'rental' ? (
                    <CalendarRange size={24} color="#B45309" />
                  ) : (
                    <ShoppingBag size={24} color="#B45309" />
                  )}
                  <span>{pageTitle}</span>
                </h1>
                <p className="admin-page-desc mb-0">{pageDesc}</p>
              </div>

              <div className="d-flex align-items-center gap-2 flex-wrap">
                {activeBranchName || scopeInfo?.shop?.name ? (
                  <span className="badge bg-light text-dark border px-3 py-2 d-flex align-items-center gap-1">
                    <MapPin size={13} color="#B45309" />
                    <span>Cơ sở: <strong>{activeBranchName || scopeInfo?.shop?.name}</strong></span>
                  </span>
                ) : (
                  <span className="badge bg-light text-dark border px-3 py-2 d-flex align-items-center gap-1">
                    <Building2 size={13} color="#B45309" />
                    <span>Toàn Hệ Thống</span>
                  </span>
                )}
                <span className="badge bg-light text-dark border px-3 py-2">
                  {isBranch && loading ? 'Đang tải…' : <>Hiển thị <strong>{orders.length}</strong> / {error ? '—' : pagination?.totalItems || orders.length} đơn</>}
                </span>
              </div>
            </div>

            {/* Clean KPI Cards */}
            {type === 'rental' && !isBranch && <RentalPriorityAudit />}
            {isBranch ? <BranchOverview rental={rental} worklist={worklist} activeTab={activeTab}
              changeTab={changeTab} openOrderDetail={openOrderDetail} /> : <OrderKpiCards
              type={type}
              metrics={metrics}
              isChainScope={isChainScope}
              branchName={activeBranchName || scopeInfo?.shop?.name}
              loading={loading && !metrics}
            />}

            {/* Unified Taskbar */}
            <OrderFilterBar
              type={type}
              statusTabs={statusTabs}
              activeTab={activeTab}
              onTabChange={changeTab}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              branches={branchesList}
              selectedBranchId={selectedBranchId}
              onSelectBranch={changeBranch}
              isBranchMode={isBranch}
              activeBranch={activeBranch}
              onRefresh={refetch}
              loading={loading}
            >
              {isBranch && <WorkFilters rental={rental} filters={filters} update={updateFilter} />}
            </OrderFilterBar>

            {/* Error Banner */}
            {error && (
              <div className="order-error-banner mb-3">
                <AlertTriangle size={18} />
                <span>{error}</span>
              </div>
            )}

            {/* Orders Table Card */}
            <div className="order-table-card">
              <div className="order-table-responsive">
                <table className="order-table">
                  <thead>
                    {isBranch ? <tr>
                      <th>Mã đơn</th><th>Khách hàng</th>{rental && <th>Kỳ thuê</th>}<th>Đã giữ / Cần</th>
                      <th>{rental ? 'Tiền thuê & cọc' : 'Thanh toán'}</th><th>Trạng thái</th><th>Cảnh báo</th><th>Thao tác</th>
                    </tr> : type === 'rental' ? (
                      <tr>
                        <th>MÃ ĐƠN</th>
                        <th>KHÁCH HÀNG</th>
                        <th>CHI NHÁNH</th>
                        <th>THỜI HẠN THUÊ</th>
                        <th style={{ textAlign: 'center' }}>TIỀN THUÊ & CỌC (VND)</th>
                        <th style={{ textAlign: 'center' }}>TRẠNG THÁI CỌC</th>
                        <th style={{ textAlign: 'center' }}>TRẠNG THÁI</th>
                        <th style={{ textAlign: 'center' }}>CHI TIẾT</th>
                      </tr>
                    ) : (
                      <tr>
                        <th>MÃ ĐƠN</th>
                        <th>KHÁCH HÀNG</th>
                        <th>CHI NHÁNH</th>
                        <th style={{ textAlign: 'center' }}>TỔNG TIỀN (VND)</th>
                        <th style={{ textAlign: 'center' }}>THANH TOÁN</th>
                        <th style={{ textAlign: 'center' }}>TRẠNG THÁI</th>
                        <th style={{ textAlign: 'center' }}>CHI TIẾT</th>
                      </tr>
                    )}
                  </thead>

                  <tbody>
                    {loading && !orders.length ? (
                      [1, 2, 3, 4, 5].map((row) => (
                        <tr key={row}>
                          <td colSpan={type === 'rental' ? 8 : 7} style={{ padding: '12px 16px' }}>
                            <div className="order-skeleton" style={{ height: '24px' }} />
                          </td>
                        </tr>
                      ))
                    ) : orders.length === 0 ? (
                      <tr>
                        <td colSpan={type === 'rental' ? 8 : 7}>
                          <div className="branch-empty-box py-5 my-2 text-center">
                            <div className="empty-icon-wrap mb-2 mx-auto">
                              <Inbox size={28} />
                            </div>
                            <h5 className="empty-title mb-1">
                              {type === 'rental' ? 'Không Tìm Thấy Đơn Thuê Nào' : 'Không Tìm Thấy Đơn Bán Nào'}
                            </h5>
                            <p className="empty-desc text-muted small mb-0">
                              {hasFilters
                                ? 'Hãy điều chỉnh từ khóa tìm kiếm, tab trạng thái hoặc chi nhánh.'
                                : 'Hiện chưa có đơn hàng nào được ghi nhận.'}
                            </p>
                            {hasFilters && (
                              <button
                                type="button"
                                className="btn-modal-secondary d-inline-flex align-items-center gap-1 mt-3 mx-auto"
                                onClick={() => {
                                  resetFilters();
                                  if (!isBranch) changeBranch('');
                                }}
                              >
                                <RotateCcw size={13} />
                                <span>Đặt Lại Bộ Lọc</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      orders.map((o) => {
                        const cust = o.customerId || o.customerInfo || o.customer || {};
                        const custInfo = Array.isArray(cust.Information) ? cust.Information[0] : (cust.Information || {});
                        const customerName = o.shippingAddress?.receiverName || cust.FullName || cust.fullName || cust.name || 'Khách vãng lai';
                        const customerPhone = o.shippingAddress?.phone || custInfo?.Phone || cust.phone || cust.Email || cust.email || '—';
                        const branchName =
                          o.locationId?.shopId?.name ||
                          o.locationId?.name ||
                          o.branchId?.name ||
                          o.branchId?.shopName ||
                          o.branchName ||
                          'Cửa hàng chính';

                        const orderCodeText =
                          o.orderCode ||
                          `#${type === 'rental' ? 'THUE' : 'BAN'}-${String(o._id || '').slice(-6).toUpperCase()}`;

                        if (isBranch) return <BranchOrderRow key={o._id} order={o} code={orderCodeText} rental={rental}
                          customerName={customerName} customerPhone={customerPhone} open={openOrderDetail} />;
                        if (type === 'rental') {
                          const statusDef = resolveOrderDisplayStatus(o, 'rental', isBranch);
                          const depositDef = DEPOSIT_STATUS_MAP[o.depositStatus] || {
                            text: o.depositStatus || 'Chưa cọc',
                            chipClass: 'pending',
                          };

                          const isOverdue =
                            (o.rentalStatus === 'overdue' || o.status === 'overdue') ||
                            (['renting', 'partially_returned'].includes(o.rentalStatus || o.status) &&
                              (o.dueDate || o.rentalEndDate) &&
                              new Date(o.dueDate || o.rentalEndDate) < new Date());

                          return (
                            <tr key={o._id}>
                              {/* 1. Mã đơn */}
                              <td>
                                <div className="order-code-title" title={orderCodeText}>
                                  {truncateText(orderCodeText, 20)}
                                </div>
                                <div className="order-code-date">{formatDate(o.createdAt)}</div>
                              </td>

                              {/* 2. Khách hàng */}
                              <td>
                                <div className="order-customer-name" title={customerName}>
                                  {truncateText(customerName, 24)}
                                </div>
                                <div className="order-customer-sub" title={customerPhone}>
                                  {truncateText(customerPhone, 24)}
                                </div>
                              </td>

                              {/* 3. Chi nhánh */}
                              <td>
                                <div className="order-branch-col-name d-flex align-items-center gap-1 flex-wrap">
                                  <Store size={13} className="text-muted" />
                                  <span title={branchName}>{truncateText(branchName, 22)}</span>
                                </div>
                              </td>

                              {/* 5. Thời hạn thuê */}
                              <td>
                                <div className="order-period-text">
                                  {formatPeriod(o.rentalStartDate || o.startDate, o.dueDate || o.rentalEndDate)}
                                </div>
                                {isOverdue && (
                                  <div className="order-overdue-tag">
                                    <AlertTriangle size={11} /> Quá hạn
                                  </div>
                                )}
                              </td>

                              {/* 6. Tiền thuê & tiền cọc */}
                              <td style={{ textAlign: 'center' }}>
                                <div className="order-fee-primary">
                                  {formatCurrency(o.rentalFee || o.totalRentalFee || o.totalAmount)}
                                </div>
                                <div className="order-deposit-sub">
                                  Cọc: {formatCurrency(o.depositAmount)}
                                </div>
                              </td>

                              {/* 7. Trạng thái tiền cọc (đồng bộ cột Thanh toán của đơn mua) */}
                              <td style={{ textAlign: 'center' }}>
                                <span className={`order-badge ${depositDef.chipClass}`}>
                                  <ShieldCheck size={12} />
                                  {depositDef.text}
                                </span>
                              </td>

                              {/* 8. Trạng thái */}
                              <td style={{ textAlign: 'center' }}>
                                <span className={`order-badge ${statusDef.chipClass}`}>
                                  <span className="order-badge-dot" />
                                  {statusDef.text}
                                </span>
                              </td>

                              {/* 9. Thao tác */}
                              <td style={{ textAlign: 'center' }}>
                                <button
                                  type="button"
                                  className="order-action-btn"
                                  onClick={() => openOrderDetail(o._id)}
                                  title="Xem chi tiết đơn thuê"
                                >
                                  <Eye size={13} />
                                  <span>Xem</span>
                                </button>
                              </td>
                            </tr>
                          );
                        }

                        // type === 'sale'
                        const salesStatusDef = resolveOrderDisplayStatus(o, 'sale', isBranch);
                        const payDef = PAYMENT_STATUS_MAP[o.paymentStatus] || {
                          text: o.paymentStatus || 'Chưa thanh toán',
                          chipClass: 'cancelled',
                        };

                        return (
                          <tr key={o._id}>
                            {/* 1. Mã đơn & Ngày tạo */}
                            <td>
                              <div className="order-code-title" title={orderCodeText}>
                                {truncateText(orderCodeText, 20)}
                              </div>
                              <div className="order-code-date">{formatDate(o.createdAt)}</div>
                            </td>

                            {/* 2. Khách hàng */}
                            <td>
                              <div className="order-customer-name" title={customerName}>
                                {truncateText(customerName, 24)}
                              </div>
                              <div className="order-customer-sub" title={customerPhone}>
                                {truncateText(customerPhone, 24)}
                              </div>
                            </td>

                            {/* 3. Chi nhánh */}
                            <td>
                              <div className="order-branch-col-name d-flex align-items-center gap-1 flex-wrap">
                                <Store size={13} className="text-muted" />
                                <span title={branchName}>{truncateText(branchName, 22)}</span>
                              </div>
                            </td>

                            {/* 4. Tổng tiền */}
                            <td style={{ textAlign: 'center' }}>
                              <div className="order-fee-primary">
                                {formatCurrency(o.totalAmount || o.finalAmount)}
                              </div>
                            </td>

                            {/* 6. Thanh toán */}
                            <td style={{ textAlign: 'center' }}>
                              <span className={`order-badge ${payDef.chipClass}`} style={{ fontSize: '11px', padding: '2px 6px' }}>
                                <CreditCard size={11} className="me-1" />
                                {payDef.text}
                              </span>
                            </td>

                            {/* 7. Trạng thái */}
                            <td style={{ textAlign: 'center' }}>
                              <span className={`order-badge ${salesStatusDef.chipClass}`}>
                                <span className="order-badge-dot" />
                                {salesStatusDef.text}
                              </span>
                            </td>

                            {/* 8. Thao tác */}
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className="order-action-btn"
                                onClick={() => openOrderDetail(o._id)}
                                title="Xem chi tiết đơn bán"
                              >
                                <Eye size={13} />
                                <span>Xem</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <OrderPagination
                pagination={pagination}
                onPageChange={changePage}
                entityName={type === 'rental' ? 'đơn thuê' : 'đơn bán'}
              />
            </div>
          </div>
        </main>
      </div>

      {/* Modals */}
      {type === 'rental' ? (
        <RentalOrderDetailModal
          isOpen={isModalOpen}
          onClose={() => {
            closeOrderDetail();
            refetch();
          }}
          orderId={selectedOrderId}
          isReadOnly={!isBranch}
          onAction={act => {
            if (act === 'print') window.print();
            if (act === 'updated') refetch();
          }}
        />
      ) : (
        <SaleOrderDetailModal
          isOpen={isModalOpen}
          onClose={() => {
            closeOrderDetail();
            refetch();
          }}
          orderId={selectedOrderId}
          isReadOnly={!isBranch}
          onAction={act => {
            if (act === 'print') window.print();
            if (act === 'updated') refetch();
          }}
        />
      )}
    </div>
  );
}

/**
 * Component bao bọc hiển thị giao diện theo dõi đơn hàng ở chế độ đơn thuê.
 */
export const RentalOrdersView = (props) => (
  <OrdersMonitoringView type="rental" {...props} />
);

/**
 * Component bao bọc hiển thị giao diện theo dõi đơn hàng ở chế độ đơn bán.
 */
export const SaleOrdersView = (props) => (
  <OrdersMonitoringView type="sale" {...props} />
);
