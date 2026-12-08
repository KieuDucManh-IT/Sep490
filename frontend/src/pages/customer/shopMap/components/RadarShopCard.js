import React from 'react';
import {
  Zap,
  AlertTriangle,
  MapPin,
  Phone,
  ExternalLink,
  ShoppingBag,
} from 'lucide-react';
import { buildGoogleMapsUrl } from '../../../../utils/geoUtils';

/**
 * [UC-43] Thẻ hiển thị thông tin tóm tắt của một showroom trong cột danh sách bản đồ.
 * - Chức năng: Hiển thị ảnh đại diện, tồn kho khả dụng (nếu lọc sản phẩm), khoảng cách đường bộ & thời gian di chuyển dự kiến,
 *   địa chỉ, hotline và 2 nút thao tác: mở chỉ đường Google Maps hoặc chuyển tới danh mục sản phẩm của đúng chi nhánh đó (/catalog?shop=...).
 * - Bước tiếp theo: Khi người dùng click hoặc nhấn Enter/Space vào thẻ, gọi onSelect(store) để bản đồ bay mượt tới marker tương ứng.
 */
function RadarShopCard({ store, isSelected, userLocation, onSelect, onNavigateToProducts }) {
  
  //Tạo link chỉ đường Google Maps
  const gmapsDirectionUrl = buildGoogleMapsUrl(store, userLocation);

  return (

    //Thẻ nội dung độc lập (1 cửa hàng).
    <article
      id={`radar-shop-card-${store.id}`}
      role="listitem"
      tabIndex={0}
      className={`radar-shop-card ${isSelected ? 'selected' : ''}`}
      onClick={() => onSelect(store)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(store);
        }
      }}
      aria-current={isSelected ? 'true' : undefined}
    >
      <div className="radar-card-top-row">

        {/* hiển thị ảnh đại diện cửa hàng */}
        <div className="radar-card-avatar-wrap">
          <img
            src={store.imageUrl}
            alt={store.name}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(store.name)}&background=1f2421&color=C5A880`;
            }}
          />
        </div>

        <div className="radar-card-title-group">
          {store.availability && (
            <span
              className={`radar-card-status-badge ${store.availability.hasStock ? 'active' : 'inactive'}`}
              style={{ marginBottom: 4 }}
            >
              {store.availability.hasStock
                ? `Còn ${store.availability.availableQty} món khả dụng`
                : 'Hết hàng kỳ này'}
            </span>
          )}
          <h3>{store.name}</h3>
        </div>

        {store.hasGps ? (

          // Hiện icon tia sét, khoảng cách (3.2 km) và thời gian di chuyển dự kiến trong ngoặc ((~8 phút)).
          <div className="radar-card-distance-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Zap size={13} color="currentColor" aria-hidden="true" />
            <span>{store.distanceLabel}</span>
            <span style={{ opacity: 0.8 }}>({store.travelTimeLabel})</span>
          </div>
        ) : (
          <div className="radar-card-distance-badge no-gps" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <AlertTriangle size={13} color="#D97706" aria-hidden="true" />
            <span>Đang cập nhật vị trí</span>
          </div>
        )}
      </div>

      <p className="radar-card-address" style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
        <MapPin size={14} color="#5b6e4e" style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
        <span>{store.address}</span>
      </p>

      <div className="radar-card-meta-line">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Phone size={13} aria-hidden="true" />
          <a href={`tel:${store.phone}`} className="radar-phone-link" onClick={(e) => e.stopPropagation()}>
            {store.phone}
          </a>
        </span>
      </div>

      <div className="radar-card-actions">
        <a
          href={gmapsDirectionUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="radar-btn-outline"
          aria-label={`Mở Google Maps chỉ đường tới ${store.name}`}
          onClick={(e) => e.stopPropagation()}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <ExternalLink size={14} color="currentColor" aria-hidden="true" />
          <span>Mở Google Maps</span>
        </a>

        <button
          type="button"
          className="radar-btn-gold"
          aria-label={`Xem sản phẩm tại ${store.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onNavigateToProducts(store.id);
          }}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <ShoppingBag size={14} aria-hidden="true" />
          <span>Xem sản phẩm</span>
        </button>
      </div>
    </article>
  );
}

export default React.memo(RadarShopCard);
