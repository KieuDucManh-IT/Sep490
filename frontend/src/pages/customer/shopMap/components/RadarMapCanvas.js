import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Layers, Map as MapIcon, Maximize2, Crosshair } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { isValidCoordinate, buildGoogleMapsUrl } from '../../../../utils/geoUtils';

/**
 * Thoát các ký tự HTML đặc biệt nhằm tránh lỗi hiển thị và chèn mã khi tạo popup bản đồ.
 */
const escapeHtml = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// [UC-43] Tạo biểu tượng ghim SVG thương hiệu Vestora (mặc định màu vàng, active chuyển màu cam sáng kèm vòng nhấp nháy).
const createStoreMarkerIcon = (isSelected = false) => {
  const bodyFill = isSelected ? '#ff6b00' : '#eab308';
  const centerFill = isSelected ? '#ea580c' : '#ca8a04';

  const html = `
    <div class="vestora-radar-pin ${isSelected ? 'active' : ''}">
      <div class="vestora-pin-pulse ${isSelected ? 'pulse-active' : ''}"></div>
      <svg class="vestora-pin-svg" viewBox="-16 -16 416 544" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M192 0C85.961 0 0 85.961 0 192C0 327.422 172.703 500.562 180.094 507.953C183.391 511.25 187.688 512 192 512C196.312 512 200.609 511.25 203.906 507.953C211.297 500.562 384 327.422 384 192C384 85.961 298.039 0 192 0Z" fill="${bodyFill}" stroke="#FFFFFF" stroke-width="24" stroke-linejoin="round"/>
        <circle cx="192" cy="192" r="76" fill="#FFFFFF"/>
        <circle cx="192" cy="192" r="40" fill="${centerFill}"/>
      </svg>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'custom-store-pin-container',
    iconSize: [38, 48],//Kích thước khung marker
    iconAnchor: [19, 48], //Căn đầu nhọn dưới cùng của giọt nước cắm trúng vào địa chỉ cửa hàng
    popupAnchor: [0, -48],//Vị trí mở popup tính từ điểm neo — đẩy lên trên để popup bật ra ngay phía trên đỉnh ghim, không che mất ghim.
  });
};

const DEFAULT_STORE_ICON = createStoreMarkerIcon(false);
const SELECTED_STORE_ICON = createStoreMarkerIcon(true);

// [UC-43] Tạo ghim vị trí khách hàng kèm hiệu ứng sóng radar xanh và nhãn "Vị trí của bạn".
const createCustomerMarkerIcon = () => {
  const html = `
    <div class="customer-radar-pin">
      <div class="customer-radar-pulse"></div>
      <div class="customer-radar-pulse-outer"></div>
      <div class="customer-radar-core">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"></path>
          <circle cx="12" cy="7" r="4"></circle>
        </svg>
      </div>
      <div class="customer-radar-badge">Vị trí của bạn</div>
    </div>
  `;
  return L.divIcon({
    html,
    className: 'custom-customer-pin-container',
    iconSize: [40, 40],
    iconAnchor: [20, 20],
    popupAnchor: [0, -24],
  });
};

/**
 * [UC-43] Thành phần bản đồ Leaflet tương tác hiển thị đồng thời vị trí khách hàng và hệ thống chi nhánh showroom.
 * - Chức năng: Khởi tạo bản đồ với lớp ảnh Google Maps (chuyển đổi Đường phố <-> Vệ tinh), vẽ ghim khách hàng & nhóm ghim cửa hàng,
 *   đổi icon ghim tại chỗ và bay camera mượt mà khi chọn showroom, cùng 3 nút nổi (về vị trí khách, đổi lớp bản đồ, thu phóng xem tất cả).
 * - Bước tiếp theo: Khi click marker cửa hàng -> gọi onSelectStoreFromMarker(store) để cuộn sidebar tới thẻ tương ứng.
 */
export default function RadarMapCanvas({
  stores,
  selectedStore,
  userLocation,
  onSelectStoreFromMarker,
  onQuickGps,
}) {
  const mapContainerRef = useRef(null);
  const localMapRef = useRef(null);
  const tileLayerRef = useRef(null);
  const userMarkerRef = useRef(null);
  const storeMarkersGroupRef = useRef(null);
  const markersMapRef = useRef(new Map());
  const prevSelectedStoreIdRef = useRef(null);
  const skipNextFlyRef = useRef(false);

  const [mapLayerType, setMapLayerType] = useState('roadmap');

  // 1. Khởi tạo đối tượng bản đồ Leaflet lần đầu khi component mount
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (localMapRef.current) return;

    const markersMap = markersMapRef.current; //Lưu sẵn tham chiếu vào biến cục bộ

    const hasInitCoords = isValidCoordinate(userLocation?.latitude, userLocation?.longitude);
    const initialLat = hasInitCoords ? userLocation.latitude : 21.028511;
    const initialLng = hasInitCoords ? userLocation.longitude : 105.854167;

    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: 13,
      zoomControl: false,
      scrollWheelZoom: true,
      attributionControl: false,
    });

    // Tải và dán lớp ảnh nền bản đồ đường phố lên khung
    //https://{s}.google.com/vt/...: Địa chỉ lấy các ô ảnh vuông của Google Maps
    //lyrs=m: Chế độ bản đồ đường phố
    //x={x}&y={y}&z={z}: Vị trí ô ảnh (tọa độ X, Y) và mức zoom (Z) mà Leaflet tự điền khi kéo/zoom
    const initialTile = L.tileLayer('https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', 
    {
      maxZoom: 20,
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'], //Chia tải ra 4 server phụ (mt0→mt3) để tải cùng lúc nhiều ô ảnh cho nhanh
    }).addTo(map); //Gắn lớp ảnh nền này vào bản đồ map


    //Lưu lại lớp ảnh nền hiện tại vào ref để khi người dùng bấm nút chuyển chế độ Đường phố ↔ Vệ tinh, 
    // code biết lớp cũ là gì mà gỡ ra (removeLayer) trước khi gắn lớp mới.
    tileLayerRef.current = initialTile;
    L.control.zoom({ position: 'topright' }).addTo(map);//Thêm cặp nút + / - (zoom) vào góc trên-phải bản đồ

    const storeLayer = L.layerGroup().addTo(map);//Tạo một "thư mục/nhóm lớp" riêng trên bản đồ để gom toàn bộ ghim cửa hàng vào cùng một chỗ
    storeMarkersGroupRef.current = storeLayer;//Lưu nhóm đó vào ref để sau này khi tìm kiếm/lọc lại, chỉ cần xóa sạch ghim trong nhóm này (clearLayers()) mà không làm mất bản đồ nền hay ghim "Vị trí của bạn"

    //Lưu đối tượng bản đồ map vào ref để các useEffect và nút bấm khác gọi điều khiển mà không gây re-render React
    localMapRef.current = map;

    //Hàm dọn dẹp của useEffect, chạy khi rời trang (unmount)
    return () => {
      map.stop?.();
      map.remove();
      localMapRef.current = null;
      userMarkerRef.current = null;
      storeMarkersGroupRef.current = null;
      tileLayerRef.current = null;
      markersMap.clear();
      prevSelectedStoreIdRef.current = null;
      skipNextFlyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  //Xử lý nút chuyển đổi qua lại giữa 2 kiểu nền bản đồ: 
  // Đường phố (roadmap, lyrs=m) ↔ Vệ tinh kèm tên đường (satellite, lyrs=y). 
  // Nó gỡ lớp nền cũ khỏi map, tạo L.tileLayer mới gắn vào map, cập nhật tileLayerRef.current và mapLayerType để đổi icon nút
  const handleToggleMapLayer = useCallback(() => {
    const map = localMapRef.current;
    if (!map || !tileLayerRef.current) return;

    map.removeLayer(tileLayerRef.current);

    const nextType = mapLayerType === 'roadmap' ? 'satellite' : 'roadmap';
    const tileUrl =
      nextType === 'satellite'
        ? 'https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}'
        : 'https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';

    const newLayer = L.tileLayer(tileUrl, {
      maxZoom: 20,
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
    }).addTo(map);

    tileLayerRef.current = newLayer;
    setMapLayerType(nextType);
  }, [mapLayerType]);

  // 3. Cập nhật hoặc khởi tạo ghim "Vị trí của bạn" trên bản đồ mỗi khi userLocation thay đổi
  useEffect(() => {
    const map = localMapRef.current;
    if (!map) return;

    const uLat = userLocation?.latitude;
    const uLng = userLocation?.longitude;

    if (!isValidCoordinate(uLat, uLng)) return;

    const userPopupContent = `
      <div class="popup-inner-card" style="width: 230px; padding: 14px 16px;">
        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
          <div style="width: 26px; height: 26px; border-radius: 50%; background: #2563EB; display: flex; align-items: center; justify-content: center; color: #fff; flex-shrink: 0;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
          </div>
          <div>
            <div style="font-weight: 700; font-size: 13.5px; color: #171717;">Vị trí của bạn</div>
            <div style="font-size: 11px; color: ${userLocation?.isExactGps ? '#059669' : '#D97706'}; font-weight: 600;">
              ${userLocation?.isExactGps ? '● GPS chính xác' : '● Vị trí khu vực'}
            </div>
          </div>
        </div>
        <div style="font-size: 12px; color: #555; line-height: 1.4; margin-top: 6px; border-top: 1px solid #eee; padding-top: 6px;">
          ${escapeHtml(userLocation?.city || 'Hà Nội')}
        </div>
      </div>
    `;

    //Kiểm tra xem ghim "Vị trí của bạn" chưa từng được tạo hoặc đã bị gỡ mất khỏi bản đồ map
    if (!userMarkerRef.current || !map.hasLayer(userMarkerRef.current)) {
      
      //Nếu vẫn còn tham chiếu ghim cũ bị lạc khỏi map thì dọn sạch đi trước khi tạo mới
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
      }

      //Tạo ghim mới tại [uLat, uLng], gắn icon radar xanh và đặt zIndexOffset: 1000 để luôn nổi lên trên ghim cửa hàng, rồi dán vào map
      const marker = L.marker([uLat, uLng], {
        icon: createCustomerMarkerIcon(),
        zIndexOffset: 1000,
      }).addTo(map);

      //Gắn popup thông tin cho ghim (dùng class 'vestora-popup', 
      // tắt tự trượt bản đồ autoPan: false), đồng thời lưu ghim vào ref cho các lần sau
      marker.bindPopup(userPopupContent, { className: 'vestora-popup', autoPan: false });
      userMarkerRef.current = marker;
    } else {
      userMarkerRef.current.setLatLng([uLat, uLng]); //Khi ghim đã có sẵn trên bản đồ → giữ nguyên ghim, chỉ dời nó sang tọa độ mới
      userMarkerRef.current.setPopupContent(userPopupContent); //Cập nhật lại nội dung chữ trong popup
    }
  }, [userLocation]);

  // 4. Vẽ lại nhóm ghim các showroom trên bản đồ (chỉ chạy khi danh sách stores hoặc vị trí user thay đổi)
  useEffect(() => {
    const map = localMapRef.current;
    const group = storeMarkersGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    markersMapRef.current.clear();
    prevSelectedStoreIdRef.current = null;
    skipNextFlyRef.current = true;

    //Thêm tọa độ người dùng vào (nếu hợp lệ)
    const boundsPoints = [];
    if (isValidCoordinate(userLocation?.latitude, userLocation?.longitude)) {
      boundsPoints.push([userLocation.latitude, userLocation.longitude]);
    }

    stores.forEach((store) => {

      //Bỏ qua shop thiếu tọa độ
      if (!isValidCoordinate(store.latitude, store.longitude)) return;

      //Gán icon
      const isSelected = selectedStore?.id === store.id;
      if (isSelected) {
        prevSelectedStoreIdRef.current = store.id;
      }
      const marker = L.marker([store.latitude, store.longitude], {
        icon: isSelected ? SELECTED_STORE_ICON : DEFAULT_STORE_ICON,
        zIndexOffset: isSelected ? 500 : 100,
      });

      //Tạo link Google Maps chỉ đường hoặc tìm kiếm
      const gmapsLink = buildGoogleMapsUrl(store, userLocation);

      const popupContent = `
        <div class="popup-inner-card">
          <div class="popup-store-name">${escapeHtml(store.name)}</div>
          <div class="popup-store-dist">Cách bạn ${escapeHtml(store.distanceLabel)} (${escapeHtml(store.travelTimeLabel)})</div>
          <div class="popup-store-addr">${escapeHtml(store.address)}</div>
          <div class="popup-btn-row">
            <a href="${escapeHtml(gmapsLink)}" target="_blank" rel="noopener noreferrer" class="radar-btn-outline" style="text-align:center; text-decoration:none;">
              Mở Google Maps
            </a>
            <a href="/catalog?shop=${encodeURIComponent(store.id ?? '')}" class="radar-btn-gold" style="text-align:center; text-decoration:none;">
              Xem sản phẩm
            </a>
          </div>
        </div>
      `;

      //Gắn popup
      marker.bindPopup(popupContent, { className: 'vestora-popup', autoPan: false });

      //Gọi sk click
      marker.on('click', () => {
        onSelectStoreFromMarker(store);
      });

      //Thêm marker vào group, lưu vào markersMapRef (store.id → marker), đẩy tọa độ vào boundsPoints
      marker.addTo(group);
      markersMapRef.current.set(store.id, marker);
      boundsPoints.push([store.latitude, store.longitude]);
    });

    //Tự động thu phóng bản đồ vừa khít tất cả điểm.
    if (boundsPoints.length > 0) {
      map.fitBounds(boundsPoints, { padding: [50, 50], maxZoom: 15 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stores, userLocation, onSelectStoreFromMarker]);

  // 5. Lựa chọn cửa hàng mượt mà: Thay đổi biểu tượng tại chỗ + hiệu ứng di chuyển camera êm ái (không cần tái tạo lớp hiển thị!)
  useEffect(() => {
    if (!selectedStore) return;
    const map = localMapRef.current;
    if (!map) return;

    const prevId = prevSelectedStoreIdRef.current;
    const currentId = selectedStore.id;

    // Đưa điểm đánh dấu đã chọn trước đó về trạng thái bình thường
    if (prevId && prevId !== currentId) {
      const prevMarker = markersMapRef.current.get(prevId);
      if (prevMarker) {
        prevMarker.setIcon(DEFAULT_STORE_ICON);
        prevMarker.setZIndexOffset(100);
      }
    }

    // Kích hoạt điểm đánh dấu vừa được chọn
    const currentMarker = markersMapRef.current.get(currentId);
    if (currentMarker) {
      currentMarker.setIcon(SELECTED_STORE_ICON);
      currentMarker.setZIndexOffset(500);

      // Không flyTo khi danh sách vừa nạp/lọc lại để giữ trọn khung nhìn fitBounds; chỉ flyTo khi người dùng tự chọn showroom.
      if (!skipNextFlyRef.current && isValidCoordinate(selectedStore.latitude, selectedStore.longitude)) {
        map.flyTo([selectedStore.latitude, selectedStore.longitude], 15, {
          animate: true,
          duration: 0.55,
          easeLinearity: 0.25,
        });
        currentMarker.openPopup();
      }
    }

    prevSelectedStoreIdRef.current = currentId;
  }, [selectedStore]);

  useEffect(() => {
    skipNextFlyRef.current = false;
  }, [stores, userLocation, selectedStore]);

  // Gom tọa độ của người dùng và tất cả cửa hàng vào boundsPoints, 
  // rồi gọi map.fitBounds(...) để tự động thu phóng bản đồ sao cho mọi ghim đều lọt gọn trong khung nhìn
  const handleFitAllBounds = useCallback(() => {
    const map = localMapRef.current;
    if (!map) return;

    const boundsPoints = [];
    if (isValidCoordinate(userLocation?.latitude, userLocation?.longitude)) {
      boundsPoints.push([userLocation.latitude, userLocation.longitude]);
    }
    stores.forEach((store) => {
      if (isValidCoordinate(store.latitude, store.longitude)) {
        boundsPoints.push([store.latitude, store.longitude]);
      }
    });

    if (boundsPoints.length > 0) {
      map.fitBounds(boundsPoints, { padding: [50, 50], maxZoom: 15 });
    }
  }, [stores, userLocation]);

  // 7. Đưa tâm bản đồ bay về vị trí khách hàng (hoặc kích hoạt định vị nhanh nếu chưa có tọa độ hợp lệ)
  const handleCenterOnUser = useCallback(() => {
    const map = localMapRef.current;
    if (!map) return;

    const uLat = userLocation?.latitude;
    const uLng = userLocation?.longitude;

    if (isValidCoordinate(uLat, uLng)) {

      //Bay mượt (animate: true) trong 0.6 giây tới tọa độ user ở mức zoom 15; easeLinearity: 0.25 tạo độ hãm êm lúc bắt đầu và lúc hạ cánh
      map.flyTo([uLat, uLng], 15, {
        animate: true,
        duration: 0.6,
        easeLinearity: 0.25,
      });

      if (userMarkerRef.current) {
        userMarkerRef.current.openPopup();
      }
    } else if (onQuickGps) {
      onQuickGps();
    }
  }, [userLocation, onQuickGps]);

  return (
    <section className="radar-map-wrapper" aria-label="Bản đồ tương tác showroom">
      <div ref={mapContainerRef} className="radar-leaflet-container" />

      <div className="radar-map-floating-actions" role="toolbar" aria-label="Công cụ bản đồ">
        {/* Nút đưa tâm bản đồ về vị trí hiện tại của khách hàng */}
        <button
          type="button"
          className="radar-fab-btn radar-fab-user"
          onClick={handleCenterOnUser}
          title="Xem vị trí của bạn"
          aria-label="Xem vị trí của bạn"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <Crosshair size={18} color="#2563EB" aria-hidden="true" />
        </button>

        {/* Nút chuyển đổi qua lại giữa bản đồ đường phố và ảnh vệ tinh */}
        <button
          type="button"
          className="radar-fab-btn"
          onClick={handleToggleMapLayer}
          title={mapLayerType === 'roadmap' ? 'Xem ảnh vệ tinh' : 'Xem bản đồ đường phố'}
          aria-label={mapLayerType === 'roadmap' ? 'Xem ảnh vệ tinh' : 'Xem bản đồ đường phố'}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          {mapLayerType === 'roadmap' ? (
            <Layers size={18} color="currentColor" aria-hidden="true" />
          ) : (
            <MapIcon size={18} color="currentColor" aria-hidden="true" />
          )}
        </button>

        {/* Nút thu phóng tự động để nhìn thấy toàn bộ cửa hàng trên màn hình */}
        <button
          type="button"
          className="radar-fab-btn"
          onClick={handleFitAllBounds}
          title="Xem toàn bộ cửa hàng"
          aria-label="Xem toàn bộ cửa hàng"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <Maximize2 size={18} color="currentColor" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
