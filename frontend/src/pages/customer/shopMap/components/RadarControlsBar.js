import React from 'react';
import { Crosshair, RotateCw, Loader2, Search, XCircle, Calendar } from 'lucide-react';
import { RADIUS_OPTIONS } from '../hooks/useShopRadarData';
import { formatLocalDate } from '../../../../services/cart/cartCalculations';

/**
 * [UC-43] Thanh công cụ điều khiển của trang Bản đồ Radar (khách hàng).
 * - Chức năng: Hiển thị khu vực hiện tại của khách, nút định vị GPS nhanh (onQuickGps -> useShopRadarData.handleQuickGps),
 *   các nút lọc bán kính (RADIUS_OPTIONS) và ô tìm kiếm theo tên đường/quận/chi nhánh.
 * - Bước tiếp theo: Đẩy thay đổi về useShopRadarData để lọc lại danh sách showroom và cập nhật marker trên bản đồ.
 */
export default function RadarControlsBar({
  userLocation,
  locating,
  onQuickGps,
  selectedRadius,
  onSelectRadius,
  searchTerm,
  onSearchChange,
  onClearSearch,
  hasProductFilter = false,
  startDate = '',
  dueDate = '',
  onStartDateChange,
  onDueDateChange,
  onlyAvailable = false,
  onToggleOnlyAvailable,
  dateError = null,
}) {
  return (
    <div className="radar-controls-container">
      <div className="radar-controls-bar">
        {/* Nhãn khu vực hiện tại của khách & nút lấy lại tọa độ GPS */}
        <div className="radar-user-location-badge">
          <Crosshair size={16} color="#C5A880" aria-hidden="true" />
          <span>
            Khu vực của bạn: <strong>{userLocation?.city || 'Hà Nội'}</strong>
          </span>
          <button
            type="button"
            className="radar-relocate-btn"
            onClick={onQuickGps}
            disabled={locating}
            aria-label="Cập nhật lại vị trí hiện tại"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {locating ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <RotateCw size={13} aria-hidden="true" />
            )}
            <span>{locating ? 'Đang tìm vị trí...' : 'Lấy lại vị trí'}</span>
          </button>
        </div>

        {/* Cụm bộ lọc bán kính và ô tìm kiếm */}
        <div className="radar-filter-cluster">
          {/* Các nút chọn lọc theo bán kính đường bộ */}
          <div className="radar-radius-pills" role="tablist" aria-label="Lọc khoảng cách cửa hàng">
            {RADIUS_OPTIONS.map((opt) => {
              const isActive = selectedRadius === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`radius-pill-btn ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectRadius(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Ô nhập từ khóa tìm cửa hàng theo tên hoặc địa chỉ */}
          <div className="radar-search-input-wrap" style={{ display: 'flex', alignItems: 'center' }}>
            <Search size={15} color="#A1A1AA" style={{ marginLeft: 10, flexShrink: 0 }} aria-hidden="true" />
            <input
              id="radar-search-input"
              type="text"
              className="radar-search-input"
              placeholder="Tìm theo tên đường, quận huyện, tên cửa hàng..."
              aria-label="Tìm kiếm cửa hàng theo tên đường hoặc quận huyện"
              value={searchTerm}
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {searchTerm ? (
              <button
                type="button"
                className="radar-search-clear-btn"
                onClick={onClearSearch}
                aria-label="Xóa từ khóa tìm kiếm"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <XCircle size={15} color="#A1A1AA" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {hasProductFilter && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Calendar size={14} color="#C5A880" aria-hidden="true" />
              <input
                type="date"
                aria-label="Ngày nhận"
                min={formatLocalDate(new Date())}
                value={startDate}
                onChange={(e) => {
                  const v = e.target.value;
                  onStartDateChange?.(v);
                  if (v && (!dueDate || dueDate < v)) onDueDateChange?.(v);
                }}
                style={{ padding: '6px 10px', borderRadius: 999, border: '1px solid #e5e0d8', fontSize: 12 }}
              />
              <span style={{ fontSize: 12, color: '#6b7280' }}>→</span>
              <input
                type="date"
                aria-label="Ngày trả"
                min={startDate || formatLocalDate(new Date())}
                value={dueDate}
                onChange={(e) => onDueDateChange?.(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: 999, border: '1px solid #e5e0d8', fontSize: 12 }}
              />
              <button
                type="button"
                className={`radius-pill-btn ${onlyAvailable ? 'active' : ''}`}
                onClick={() => onToggleOnlyAvailable?.()}
              >
                Chỉ chi nhánh còn hàng
              </button>
              {dateError && (
                <span role="alert" style={{ fontSize: 12, color: '#DC2626', fontWeight: 500 }}>
                  {dateError}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
