import React, { useEffect, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
import { Layers, Map } from 'lucide-react';
import 'leaflet/dist/leaflet.css';
import '../styles/LeafletMapPicker.css';

// Tạo icon ghim vị trí tùy chỉnh bằng SVG theo nhận diện thương hiệu Vestora (không gọi API).
const createVestoraMarkerIcon = () => {
  const svgHtml = `
    <div class="vestora-pin-marker">
      <div class="vestora-pin-pulse"></div>
      <svg class="vestora-pin-svg" viewBox="0 0 384 512" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M192 0C85.961 0 0 85.961 0 192C0 327.422 172.703 500.562 180.094 507.953C183.391 511.25 187.688 512 192 512C196.312 512 200.609 511.25 203.906 507.953C211.297 500.562 384 327.422 384 192C384 85.961 298.039 0 192 0Z" fill="#171717"/>
        <path d="M192 16C94.8 16 16 94.8 16 192C16 312 165.6 470.8 192 496.4C218.4 470.8 368 312 368 192C368 94.8 289.2 16 192 16Z" fill="#D97706"/>
        <circle cx="192" cy="192" r="72" fill="#FFFFFF"/>
        <circle cx="192" cy="192" r="40" fill="#171717"/>
      </svg>
    </div>
  `;

  return L.divIcon({
    html: svgHtml,
    className: 'vestora-custom-pin-container',
    iconSize: [38, 48],
    iconAnchor: [19, 48],
    popupAnchor: [0, -48],
  });
};

// Tọa độ tâm mặc định (khu vực trung tâm Hà Nội) dùng khi chưa có GPS hợp lệ.
const DEFAULT_CENTER = [21.028511, 105.854167];
const DEFAULT_ZOOM = 15;

/**
 * Kiểm tra cặp tọa độ vĩ độ và kinh độ có phải số hợp lệ trong phạm vi địa lý không
 */
const isValidCoordPair = (lat, lng) =>
  !isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

/**
 * [UC-12 / UC-13] Component bản đồ tương tác Leaflet dùng để ghim hoặc xem tọa độ chi nhánh.
 * - Tải bản đồ nền từ tile server Google Maps (Road & Satellite Hybrid), không gọi API backend Vestora.
 * - Bước tiếp theo: Khi người dùng click lên bản đồ hoặc kéo thả ghim, phát tọa độ { latitude, longitude } qua callback onChange().
 */
export default function LeafletMapPicker({
  latitude,
  longitude,
  onChange,
  readOnly = false,
  height = '320px',
  label = 'VỊ TRÍ CỬA HÀNG',
}) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerRef = useRef(null);
  const roadLayerRef = useRef(null);
  const satelliteLayerRef = useRef(null);
  const lastInternalCoordsRef = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [mapLayerType, setMapLayerType] = useState('roadmap'); // 'roadmap' | 'satellite'

  const [currentCoords, setCurrentCoords] = useState(() => {
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    if (isValidCoordPair(lat, lng)) {
      return [lat, lng];
    }
    return DEFAULT_CENTER;
  });

  const hasCoords = isValidCoordPair(parseFloat(latitude), parseFloat(longitude));

  // 1. Khởi tạo instance bản đồ Leaflet, nạp lớp nền Google Road/Hybrid, gắn ghim kéo thả,
  //    bắt sự kiện dragend/click để gọi onChange() và tự căn lại kích thước bản đồ khi mở trong Modal.
  useEffect(() => {
    if (!mapContainerRef.current) return;

    if (!mapInstanceRef.current) {
      const initialLat = parseFloat(latitude);
      const initialLng = parseFloat(longitude);
      const validInitCoords = isValidCoordPair(initialLat, initialLng);
      const initCenter = validInitCoords ? [initialLat, initialLng] : DEFAULT_CENTER;

      setMapLayerType('roadmap');
      const map = L.map(mapContainerRef.current, {
        center: initCenter,
        zoom: validInitCoords ? DEFAULT_ZOOM : 13,
        zoomControl: true,
        scrollWheelZoom: !readOnly,
        dragging: true,
        attributionControl: false,
      });

      // Google Maps Road Tiles (Bản đồ đường đi)
      const googleRoad = L.tileLayer(
        'https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
        {
          maxZoom: 20,
          subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
          attribution: '© Google Maps',
        }
      );

      // Google Maps Hybrid (Ảnh vệ tinh + tên đường)
      const googleHybrid = L.tileLayer(
        'https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
        {
          maxZoom: 20,
          subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
          attribution: '© Google Maps',
        }
      );

      roadLayerRef.current = googleRoad;
      satelliteLayerRef.current = googleHybrid;

      // Mặc định nạp lớp bản đồ đường đi
      googleRoad.addTo(map);

      // Tạo icon ghim tùy chỉnh theo nhận diện Vestora và đặt marker lên bản đồ (chỉ cho kéo khi !readOnly).
      const icon = createVestoraMarkerIcon();
      const marker = L.marker(initCenter, {
        icon,
        draggable: !readOnly,
        autoPan: true,
      }).addTo(map);

      // Khi người dùng kéo thả ghim xong: lưu tọa độ vừa kéo để effect ngoài không gọi flyTo giật khung hình, rồi gửi tọa độ lên form cha.
      marker.on('dragend', () => {
        if (readOnly) return;
        const pos = marker.getLatLng();
        const nextLat = pos.lat.toFixed(6);
        const nextLng = pos.lng.toFixed(6);
        lastInternalCoordsRef.current = { lat: Number(nextLat), lng: Number(nextLng) };
        setCurrentCoords([pos.lat, pos.lng]);
        onChangeRef.current?.({
          latitude: nextLat,
          longitude: nextLng,
        });
      });

      // Khi người dùng click trực tiếp lên nền bản đồ: dời ghim tới điểm vừa click và đẩy tọa độ lên form cha.
      map.on('click', (e) => {
        if (readOnly) return;
        const { lat, lng } = e.latlng;
        marker.setLatLng([lat, lng]);
        const nextLat = lat.toFixed(6);
        const nextLng = lng.toFixed(6);
        lastInternalCoordsRef.current = { lat: Number(nextLat), lng: Number(nextLng) };
        setCurrentCoords([lat, lng]);
        onChangeRef.current?.({
          latitude: nextLat,
          longitude: nextLng,
        });
      });

      mapInstanceRef.current = map;
      markerRef.current = marker;

      // Invalidate size theo nhiều mốc thời gian để xử lý triệt để hiệu ứng chuyển cảnh của Bootstrap Modal (300ms)
      const timer1 = setTimeout(() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      }, 150);

      const timer2 = setTimeout(() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      }, 350);

      const timer3 = setTimeout(() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      }, 600);

      // ResizeObserver xử lý khi container thay đổi kích thước linh hoạt
      const ro = new ResizeObserver(() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      });
      ro.observe(mapContainerRef.current);

      // Lắng nghe sự kiện resize của window (được kích hoạt khi Modal hoàn tất hiệu ứng mở)
      const handleWindowResize = () => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      };
      window.addEventListener('resize', handleWindowResize);

      return () => {
        clearTimeout(timer1);
        clearTimeout(timer2);
        clearTimeout(timer3);
        window.removeEventListener('resize', handleWindowResize);
        ro.disconnect();
        map.stop?.();
        map.remove();
        mapInstanceRef.current = null;
        markerRef.current = null;
      };
    }
  }, [readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. Đồng bộ lại vị trí ghim và bay mượt (flyTo) tới tọa độ mới khi prop latitude/longitude thay đổi từ bên ngoài (chọn Tỉnh, nút GPS).
  useEffect(() => {
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    const prevInternal = lastInternalCoordsRef.current;
    lastInternalCoordsRef.current = null;

    if (isValidCoordPair(lat, lng)) {
      setCurrentCoords([lat, lng]);

      if (markerRef.current) {
        markerRef.current.setLatLng([lat, lng]);
      }

      if (mapInstanceRef.current) {
        mapInstanceRef.current.invalidateSize();
        const isSameInternalMove =
          prevInternal &&
          Math.abs(lat - prevInternal.lat) < 1e-6 &&
          Math.abs(lng - prevInternal.lng) < 1e-6;
        // Chỉ bay mượt (flyTo) khi tọa độ thay đổi từ bên ngoài (chọn Tỉnh/nút GPS), bỏ qua nếu chính người dùng vừa kéo/click ghim đó.
        if (!isSameInternalMove) {
          mapInstanceRef.current.flyTo([lat, lng], DEFAULT_ZOOM, {
            duration: 1.2,
          });
        }
      }
    } else {
      setCurrentCoords(DEFAULT_CENTER);
      if (markerRef.current) {
        markerRef.current.setLatLng(DEFAULT_CENTER);
      }
      if (mapInstanceRef.current) {
        mapInstanceRef.current.setView(DEFAULT_CENTER, 13);
      }
    }
  }, [latitude, longitude]);

  // Chuyển đổi qua lại giữa 2 lớp bản đồ: bản đồ đường phố (roadmap) và ảnh vệ tinh kết hợp tên đường (satellite), không gọi API backend.
  const handleToggleMapLayer = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const nextType = mapLayerType === 'roadmap' ? 'satellite' : 'roadmap';
    if (mapLayerType === 'roadmap') {
      if (roadLayerRef.current) map.removeLayer(roadLayerRef.current);
      if (satelliteLayerRef.current) satelliteLayerRef.current.addTo(map);
    } else {
      if (satelliteLayerRef.current) map.removeLayer(satelliteLayerRef.current);
      if (roadLayerRef.current) roadLayerRef.current.addTo(map);
    }
    setMapLayerType(nextType);
  }, [mapLayerType]);

  // Đưa khung nhìn bản đồ quay về đúng tâm điểm của ghim cửa hàng hiện tại (không gọi API).
  const handleRecenter = useCallback(() => {
    if (mapInstanceRef.current && markerRef.current) {
      const pos = markerRef.current.getLatLng();
      mapInstanceRef.current.setView(pos, DEFAULT_ZOOM);
    }
  }, []);

  return (
    <div
      className="leaflet-map-picker-wrapper"
      style={{ height }}
      onMouseEnter={() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize();
        }
      }}
    >
      {/* Thanh nổi góc trên bản đồ: hiển thị nhãn vị trí, tọa độ hiện tại và nút "Về vị trí ghim" */}
      <div className="leaflet-map-overlay-top">
        <div className={`leaflet-map-badge ${hasCoords ? 'gold' : ''}`}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
          {hasCoords && <span className="leaflet-map-badge-dot" />}
          <span>{label}</span>
          {hasCoords && (
            <span className="leaflet-map-badge-coords">
              {currentCoords[0].toFixed(4)}° N, {currentCoords[1].toFixed(4)}° E
            </span>
          )}
        </div>

        <button
          type="button"
          className="leaflet-map-recenter-btn"
          onClick={handleRecenter}
          title="Đưa góc nhìn bản đồ về tâm điểm vị trí cửa hàng"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="22" y1="12" x2="18" y2="12" />
            <line x1="6" y1="12" x2="2" y2="12" />
            <line x1="12" y1="6" x2="12" y2="2" />
            <line x1="12" y1="22" x2="12" y2="18" />
          </svg>
          <span>Về vị trí ghim</span>
        </button>
      </div>

      {/* Vùng DOM chứa canvas bản đồ Leaflet */}
      <div ref={mapContainerRef} className="leaflet-map-container" />

      {/* Nút nổi chuyển đổi lớp bản đồ: Đường phố (Roadmap) <-> Vệ tinh (Satellite) */}
      <div className="leaflet-map-floating-actions" role="toolbar" aria-label="Chuyển đổi kiểu bản đồ">
        <button
          type="button"
          className="leaflet-map-fab-btn"
          onClick={handleToggleMapLayer}
          title={mapLayerType === 'roadmap' ? 'Xem ảnh vệ tinh' : 'Xem bản đồ đường phố'}
          aria-label={mapLayerType === 'roadmap' ? 'Xem ảnh vệ tinh' : 'Xem bản đồ đường phố'}
        >
          {mapLayerType === 'roadmap' ? (
            <Layers size={19} strokeWidth={2.2} />
          ) : (
            <Map size={19} strokeWidth={2.2} />
          )}
        </button>
      </div>

      {/* Thanh hướng dẫn thao tác kéo/nhấp ghim phía dưới bản đồ (ẩn ở chế độ chỉ xem) */}
      {!readOnly && (
        <div className="leaflet-map-overlay-bottom">
          <div className="leaflet-map-hint">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#D97706" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            <span>
              <strong>Mẹo:</strong> Nhấp trên bản đồ hoặc kéo giữ ghim để chọn vị trí cửa hàng chính xác.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
