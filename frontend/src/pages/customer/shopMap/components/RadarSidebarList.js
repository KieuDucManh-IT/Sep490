import React from 'react';
import { MapPin, ArrowDownNarrowWide, Store, Globe, AlertCircle, RotateCw } from 'lucide-react';
import RadarShopCard from './RadarShopCard';

/**
 * [UC-43] Khung xương chờ (skeleton) hiển thị trong lúc đang tải danh sách chi nhánh từ API.
 */
function RadarCardSkeleton() {
  return (
    <div className="radar-card-skeleton" aria-hidden="true">
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
        <div className="skeleton-shimmer" style={{ width: '46px', height: '46px', borderRadius: '12px', flexShrink: 0 }} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div className="skeleton-shimmer" style={{ width: '40%', height: '14px' }} />
          <div className="skeleton-shimmer" style={{ width: '70%', height: '18px' }} />
        </div>
      </div>
      <div className="skeleton-shimmer" style={{ width: '90%', height: '14px' }} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '6px' }}>
        <div className="skeleton-shimmer" style={{ height: '36px', borderRadius: '8px' }} />
        <div className="skeleton-shimmer" style={{ height: '36px', borderRadius: '8px' }} />
      </div>
    </div>
  );
}

/**
 * [UC-43] Cột danh sách các showroom ở bên trái màn hình Bản đồ Radar (đã sắp xếp ưu tiên theo khoảng cách gần nhất).
 * - Chức năng: Hiển thị bộ đếm số lượng cơ sở, 3 thẻ RadarCardSkeleton khi loading, trạng thái trống kèm nút đặt lại bộ lọc
 *   hoặc danh sách thẻ RadarShopCard đồng bộ với marker trên RadarMapCanvas.
 */
export default function RadarSidebarList({
  stores,
  loading,
  errorMessage = null,
  onRetry,
  selectedStore,
  userLocation,
  onSelectStore,
  onNavigateToProducts,
  onResetFilters,
}) {
  return (
    <section className="radar-sidebar" aria-label="Danh sách cửa hàng gần nhất">
      <div className="radar-sidebar-header">
        <span className="radar-sidebar-count" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <MapPin size={14} color="#C5A880" /> Có {stores.length} cửa hàng
        </span>
        <span className="radar-sidebar-sort-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <ArrowDownNarrowWide size={13} aria-hidden="true" />
          Ưu tiên nơi gần bạn nhất
        </span>
      </div>

      <div className="radar-sidebar-list" role="list">
        {loading ? (
          <>
            <RadarCardSkeleton />
            <RadarCardSkeleton />
            <RadarCardSkeleton />
          </>
        ) : errorMessage ? (
          <div className="radar-empty-state" role="alert">
            <div className="radar-empty-icon" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <AlertCircle size={36} color="#DC2626" aria-hidden="true" />
            </div>
            <h3 className="radar-empty-title">Không thể tải danh sách cửa hàng</h3>
            <p className="radar-empty-desc">{errorMessage}</p>
            {onRetry && (
              <button
                type="button"
                className="radar-empty-btn"
                onClick={onRetry}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <RotateCw size={14} aria-hidden="true" />
                Thử lại
              </button>
            )}
          </div>
        ) : stores.length === 0 ? (
          <div className="radar-empty-state">
            <div className="radar-empty-icon" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Store size={36} color="#A1A1AA" aria-hidden="true" />
            </div>
            <h3 className="radar-empty-title">Không tìm thấy cửa hàng phù hợp</h3>
            <p className="radar-empty-desc">
              Hiện chưa có cơ sở nào trong phạm vi này hoặc từ khóa chưa khớp. Bạn thử mở rộng khoảng cách xem nhé!
            </p>
            <button
              type="button"
              className="radar-empty-btn"
              onClick={onResetFilters}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <Globe size={14} aria-hidden="true" />
              Xem tất cả cửa hàng
            </button>
          </div>
        ) : (
          stores.map((store) => (
            <RadarShopCard
              key={store.id}
              store={store}
              isSelected={selectedStore?.id === store.id}
              userLocation={userLocation}
              onSelect={onSelectStore}
              onNavigateToProducts={onNavigateToProducts}
            />
          ))
        )}
      </div>
    </section>
  );
}
