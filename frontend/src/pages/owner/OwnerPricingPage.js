import React, { useState } from 'react';
import {
  RotateCcw,
  Sparkles,
  Calendar,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import OwnerSidebar from '../../components/OwnerSidebar';
import OwnerTopHeader from '../../components/OwnerTopHeader';
import ShopPagination from '../../components/ShopPagination';
import PricingTable from './pricing/components/PricingTable';
import PricingEditModal from './pricing/components/PricingEditModal';
import PricingFilterBar from './pricing/components/PricingFilterBar';
import { usePricingData } from './pricing/hooks/usePricingData';
import { fmtCurrency } from './pricing/utils/pricingHelpers';

import '../../styles/OpsShops.css';
import '../../styles/ShopDashboard.css';
import '../../styles/ShopBranches.css';
import '../../styles/AdminDashboard.css';
import '../../styles/OwnerPricing.css';

// Re-export để đảm bảo tính tương thích ngược với các modules khác
export {
  calculateAmountByPercent,
  calculateDeposit,
  calculateRentalPrice,
  clampPercent,
  validatePricingSubmission,
  fmtCurrency,
  formatDate,
} from './pricing/utils/pricingHelpers';

/**
 * [UC-14] Trang Cấu hình Giá bán, Giá thuê theo ngày & Tiền cọc cho toàn chuỗi (dành cho Shop Owner).
 * - Kết nối dữ liệu qua hook usePricingData():
 *   + Tải danh sách sản phẩm và hiển thị KPI tổng quan (Tổng mẫu, Giá thuê TB, Tiền cọc TB).
 *   + Cho phép tìm kiếm, lọc theo trạng thái/loại hình/danh mục (PricingFilterBar) và phân trang (ShopPagination).
 *   + Mở modal chỉnh sửa (PricingEditModal) để tính nhanh theo % và lưu qua PATCH /api/products/:id/pricing.
 */
export default function OwnerPricingPage() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  const {
    items,
    loading,
    errorMsg,
    search,
    setSearch,
    selectedCategory,
    setSelectedCategory,
    categoryOptions,
    filteredItems,
    paginatedItems,
    page,
    setPage,
    pageSize,
    setPageSize,
    totalPages,
    kpiStats,
    pricingFilter,
    setPricingFilter,
    pricingCounts,
    tagFilter,
    setTagFilter,
    tagCounts,
    resetFilters,
    fetchProducts,
    editingItem,
    editForm,
    submitting,
    saveSuccess,
    modalError,
    handleOpenEdit,
    closeEditModal,
    handleSalePriceChange,
    handleRentalPercentChange,
    handleQuickRentalPercent,
    handleDepositPercentChange,
    handleQuickDepositPercent,
    handleManualRentalPriceChange,
    handleManualDepositChange,
    handleSavePrice,
  } = usePricingData();

  return (
    <div className="shop-dashboard-layout">
      {/* 1. Sidebar điều hướng Shop Owner */}
      <OwnerSidebar
        isCollapsed={isSidebarCollapsed}
        onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
      />

      {/* 2. Khung nhìn chính của trang */}
      <div className="admin-main-viewport owner-branches-viewport">
        <OwnerTopHeader
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={() => setIsSidebarCollapsed((prev) => !prev)}
          breadcrumb="Cấu Hình Bảng Giá & Tiền Cọc Chuỗi"
        />

        <main className="shop-main-content owner-branches-main-content">
          <div className="store-mgmt-container owner-pricing-container">
            {/* Header & Tiêu đề trang chuẩn Shop Owner */}
            <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-3 pb-3 mb-4 border-bottom">
              <div>
                <h1 className="admin-page-title">
                  Cấu Hình Biểu Phí & Tiền Cọc Chuỗi
                </h1>
                <p className="admin-page-desc">
                  Toàn quyền cài đặt giá trị trang phục, tỷ lệ giá thuê theo ngày và mức tiền cọc bảo đảm áp dụng thống nhất cho toàn chuỗi showroom VESTORA.
                </p>
              </div>

              <div className="d-flex align-items-center gap-2">
                <button
                  type="button"
                  className="btn-tail-outline owner-pricing-refresh-btn"
                  onClick={fetchProducts}
                  disabled={loading}
                  title="Tải lại danh sách từ hệ thống"
                  aria-label="Làm mới bảng giá"
                >
                  <RotateCcw size={14} className={loading ? 'spin-anim' : ''} />
                  <span>{loading ? 'Đang cập nhật...' : 'Làm mới'}</span>
                </button>
              </div>
            </div>

            {/* Thẻ Thống Kê KPI Chuẩn Hệ Thống */}
            <section aria-label="Thống kê tổng quan bảng giá" className="clean-kpi-grid mb-4">
              {/* KPI 1: Tổng mẫu */}
              <div className="clean-kpi-card">
                <div className="clean-kpi-icon">
                  <Sparkles size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Tổng Mẫu Trang Phục</span>
                  <span className="clean-kpi-value">
                    {kpiStats.total} <span className="clean-kpi-unit">Mẫu</span>
                  </span>
                  <span className="clean-kpi-desc">Trang phục đang kinh doanh</span>
                </div>
              </div>

              {/* KPI 2: Giá thuê trung bình */}
              <div className="clean-kpi-card">
                <div className="clean-kpi-icon warning">
                  <Calendar size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Giá Thuê Trung Bình</span>
                  <span className="clean-kpi-value text-amber">
                    {fmtCurrency(kpiStats.avgRental)}{' '}
                    <span className="clean-kpi-unit">/ ngày</span>
                  </span>
                  <span className="clean-kpi-desc">
                    {kpiStats.rentalCount > 0
                      ? `Tính trên ${kpiStats.rentalCount} mẫu có giá thuê`
                      : 'Chưa có mẫu thiết lập giá thuê'}
                  </span>
                </div>
              </div>

              {/* KPI 3: Tiền cọc trung bình */}
              <div className="clean-kpi-card">
                <div className="clean-kpi-icon success">
                  <ShieldCheck size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Tiền Cọc Trung Bình</span>
                  <span className="clean-kpi-value text-emerald">
                    {fmtCurrency(kpiStats.avgDeposit)}
                  </span>
                  <span className="clean-kpi-desc">
                    {kpiStats.depositCount > 0
                      ? `Tính trên ${kpiStats.depositCount} mẫu có tiền cọc`
                      : 'Chưa có mẫu thiết lập tiền cọc'}
                  </span>
                </div>
              </div>
            </section>

            {/* Thanh thông báo lỗi nếu quá trình tải danh sách bảng giá từ máy chủ thất bại */}
            {errorMsg ? (
              <div role="alert" className="pricing-alert-banner mb-4">
                <AlertCircle size={18} className="pricing-alert-icon" />
                <span>{errorMsg}</span>
              </div>
            ) : null}

            {/* TASK-008: Lọc theo trạng thái định giá */}
            {/* TASK-008: Cảnh báo nếu có sản phẩm chưa định giá */}
            {pricingCounts.unset > 0 ? (
              <div role="status" className="alert alert-warning d-flex align-items-center gap-2 py-2 mb-3">
                <AlertCircle size={16} aria-hidden="true" />
                <span>
                  Có <strong>{pricingCounts.unset}</strong> sản phẩm chưa định giá. Khách hàng chưa nhìn thấy các sản phẩm này cho tới khi bạn lưu bảng giá.
                </span>
              </div>
            ) : null}

            {/* Thanh Công Cụ Tìm Kiếm & Bộ Lọc Dropdown Chuẩn Hệ Thống Vestora */}
            <PricingFilterBar
              search={search}
              onSearchChange={setSearch}
              onClearSearch={() => setSearch('')}
              pricingFilter={pricingFilter}
              onSelectPricingFilter={setPricingFilter}
              pricingCounts={pricingCounts}
              tagFilter={tagFilter}
              onSelectTagFilter={setTagFilter}
              tagCounts={tagCounts}
              selectedCategory={selectedCategory}
              onSelectCategory={setSelectedCategory}
              categoryOptions={categoryOptions}
              totalCount={items.length}
              filteredCount={filteredItems.length}
              hasActiveFilters={Boolean(search || selectedCategory !== 'ALL' || pricingFilter !== 'all' || tagFilter !== 'ALL')}
              onResetFilters={resetFilters}
            />

            {/* Bảng Danh Sách Trang Phục & Bảng Giá */}
            <PricingTable
              items={paginatedItems}
              loading={loading}
              onOpenEdit={handleOpenEdit}
              onResetFilters={resetFilters}
              hasActiveFilters={Boolean(search || selectedCategory !== 'ALL' || pricingFilter !== 'all' || tagFilter !== 'ALL')}
            />

            {/* Phân trang danh sách sản phẩm */}
            {!loading && filteredItems.length > 0 ? (
              <div className="pricing-pagination-bar">
                <div className="pricing-pagination-summary">
                  Hiển thị{' '}
                  <strong>{(page - 1) * pageSize + 1}</strong> -{' '}
                  <strong>{Math.min(page * pageSize, filteredItems.length)}</strong>{' '}
                  trong tổng số <strong>{filteredItems.length}</strong> mẫu trang phục
                </div>
                <ShopPagination
                  page={page}
                  pages={totalPages}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                />
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {/* Modal Cấu Hình Biểu Phí & Tiền Cọc Tự Động */}
      <PricingEditModal
        editingItem={editingItem}
        editForm={editForm}
        submitting={submitting}
        saveSuccess={saveSuccess}
        modalError={modalError}
        onClose={closeEditModal}
        onSave={handleSavePrice}
        onSalePriceChange={handleSalePriceChange}
        onRentalPercentChange={handleRentalPercentChange}
        onQuickRentalPercent={handleQuickRentalPercent}
        onDepositPercentChange={handleDepositPercentChange}
        onQuickDepositPercent={handleQuickDepositPercent}
        onManualRentalPriceChange={handleManualRentalPriceChange}
        onManualDepositChange={handleManualDepositChange}
      />
    </div>
  );
}
