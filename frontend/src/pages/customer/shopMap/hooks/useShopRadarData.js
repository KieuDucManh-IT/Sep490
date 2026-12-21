import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getShopsListApi, reverseGeocodeApi } from '../../../../services/shopApi';
import { getUserLocation, setUserLocation, detectBrowserLocation } from '../../../../utils/userLocation';
import { validateRentalDates } from '../../../../services/cart/cartCalculations';
import {
  calculateHaversineDistanceKm,
  estimateRoadDistanceKm,
  estimateTravelTimeMinutes,
  formatDistanceLabel,
  formatTravelTimeLabel,
  isValidCoordinate,
} from '../../../../utils/geoUtils';

export const RADIUS_OPTIONS = [
  { id: 'ALL', label: 'Tất cả' },
  { id: '3km', label: 'Dưới 3 km', km: 3 },
  { id: '5km', label: 'Dưới 5 km', km: 5 },
  { id: '10km', label: 'Dưới 10 km', km: 10 },
  { id: '20km', label: 'Dưới 20 km', km: 20 },
];

/**
 * [UC-43] Custom hook quản lý dữ liệu bản đồ showroom, đồng bộ vị trí khách hàng, tính khoảng cách đường bộ và lọc/sắp xếp chi nhánh gần nhất.
 * - Gọi API:
 *   + GET /api/shops (getShopsListApi) tải danh sách cửa hàng trong hệ thống.
 *   + GET /api/shops/reverse-geocode (reverseGeocodeApi) nhận diện Tỉnh/Thành khi khách bấm định vị GPS nhanh (handleQuickGps).
 * - Lắng nghe sự kiện toàn cục 'userLocationChanged' để tự tính lại khoảng cách khi khách đổi vị trí trên Header.
 */
export function useShopRadarData(initialQuery = {}) {
  const [userLocation, setLocationState] = useState(getUserLocation);
  const [locating, setLocating] = useState(false);
  const [rawShops, setRawShops] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  // Các state bộ lọc bán kính, tìm kiếm, cửa hàng đang chọn và thông báo GPS
  const [selectedRadius, setSelectedRadius] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedStore, setSelectedStore] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const [startDate, setStartDate] = useState(initialQuery.startDate || '');
  const [dueDate, setDueDate] = useState(initialQuery.dueDate || '');
  const [onlyAvailable, setOnlyAvailable] = useState(Boolean(initialQuery.variantId || initialQuery.productId));
  const productId = initialQuery.productId || '';
  const variantId = initialQuery.variantId || '';
  const toastTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const gpsSeqRef = useRef(0);

  useEffect(() => {
    setStartDate(initialQuery.startDate || '');
    setDueDate(initialQuery.dueDate || '');
    setOnlyAvailable(Boolean(initialQuery.variantId || initialQuery.productId));
  }, [initialQuery.productId, initialQuery.variantId, initialQuery.startDate, initialQuery.dueDate]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      gpsSeqRef.current += 1;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  //Hiện thông báo nhanh rồi tự động ẩn sau 4 giây
  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage((current) => (current === msg ? null : current));
    }, 4000);
  }, []);

  // 1. Trì hoãn từ khóa tìm kiếm 180ms sau khi ngừng gõ để tránh lọc lại liên tục
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  // 2. Đồng bộ vị trí người dùng vào trang bản đồ 
  // Khi người dùng đổi tỉnh/thành hoặc bấm GPS ở nơi khác (như trên NavbarLocationWidget),
  //  sự kiện 'userLocationChanged' được phát ra → handleLocationChange đọc lại getUserLocation()
  //  và cập nhật userLocation cho hook này để tính lại khoảng cách & sắp xếp lại các cửa hàng gần nhất.
  // Khi rời trang (unmount), removeEventListener gỡ lắng nghe để tránh rò rỉ bộ nhớ.
  useEffect(() => {
    /**
     * Cập nhật lại vị trí GPS hiện tại của người dùng khi dữ liệu định vị thay đổi.
     */
    const handleLocationChange = () => {
      gpsSeqRef.current += 1;
      setLocating(false);
      setLocationState(getUserLocation());
    };
    window.addEventListener('userLocationChanged', handleLocationChange);
    return () => window.removeEventListener('userLocationChanged', handleLocationChange);
  }, []);

  const dateError = useMemo(() => {
    if (!startDate && !dueDate) return null;
    if (!startDate || !dueDate) return 'Vui lòng chọn đầy đủ ngày nhận và ngày trả.';
    const check = validateRentalDates(startDate, dueDate);
    return check.isValid ? null : check.errorMessage;
  }, [startDate, dueDate]);

  // 3. Fetch active shops from database (with optional product/variant & valid rental date-range availability)
  useEffect(() => {
    if (dateError) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    /**
     * Gọi API tải danh sách chi nhánh đang hoạt động theo sản phẩm, biến thể và khoảng ngày thuê.
     */
    async function loadShops() {
      try {
        setLoading(true);
        setLoadError(null);
        // shortcut: BE caps limit at 100; switch to paginated/all-active loading if active branches exceed 100.
        const params = { limit: 100, status: 'ACTIVE' };
        if (productId) params.productId = productId;
        if (variantId) params.variantId = variantId;
        if (startDate && dueDate) {
          params.startDate = startDate;
          params.dueDate = dueDate;
        }
        const res = await getShopsListApi(params, { signal: controller.signal });
        if (!controller.signal.aborted && res?.success && Array.isArray(res.data)) {
          setRawShops(res.data);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        console.error('Lỗi khi tải danh sách cửa hàng:', err);
        setLoadError(err?.message || 'Không thể tải danh sách cửa hàng.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    loadShops();
    return () => {
      controller.abort();
    };
  }, [productId, variantId, startDate, dueDate, dateError, reloadTick]);

  // 4. Tính khoảng cách đường chim bay/đường bộ, thời gian di chuyển ước tính rồi lọc và sắp xếp các showroom gần nhất
  const processedShops = useMemo(() => {
    const userLat = userLocation?.latitude;
    const userLng = userLocation?.longitude;
    const hasUserGps = isValidCoordinate(userLat, userLng);

    const enriched = rawShops.map((shop) => {
      const hasShopCoords = isValidCoordinate(shop.latitude, shop.longitude);
      let haversineKm = null;
      let roadDistanceKm = null;
      let travelTimeMinutes = null;

      if (hasUserGps && hasShopCoords) {
        haversineKm = calculateHaversineDistanceKm(
          userLat,
          userLng,
          shop.latitude,
          shop.longitude
        );
        roadDistanceKm = estimateRoadDistanceKm(haversineKm);
        travelTimeMinutes = estimateTravelTimeMinutes(roadDistanceKm);
      }

      return {
        id: shop._id,
        name: shop.name,
        address: [shop.address, shop.ward, shop.city].filter(Boolean).join(', ') || 'Đang cập nhật địa chỉ',
        phone: shop.phone || '0988 888 888',
        latitude: hasShopCoords ? parseFloat(shop.latitude) : null,
        longitude: hasShopCoords ? parseFloat(shop.longitude) : null,
        status: shop.status || 'ACTIVE',
        hasGps: hasShopCoords,
        haversineKm,
        roadDistanceKm,
        travelTimeMinutes,
        distanceLabel: formatDistanceLabel(roadDistanceKm),
        travelTimeLabel: formatTravelTimeLabel(travelTimeMinutes),
        availability: shop.availability || null,
        imageUrl: shop.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(shop.name || 'Cửa hàng')}&background=1f2421&color=C5A880&size=120`,
      };
    });

    // Lọc danh sách theo từ khóa tìm kiếm (tên hoặc địa chỉ cửa hàng)
    const cleanSearch = debouncedSearch.trim().toLowerCase();
    const filtered = enriched.filter((s) => {
      if (onlyAvailable && (productId || variantId) && !s.availability?.hasStock) return false;
      if (!cleanSearch) return true;
      return (
        s.name.toLowerCase().includes(cleanSearch) ||
        s.address.toLowerCase().includes(cleanSearch)
      );
    });

    // Lọc theo bán kính đường bộ được chọn (ALL sẽ giữ toàn bộ)
    const radiusConfig = RADIUS_OPTIONS.find((r) => r.id === selectedRadius);
    const radiusFiltered = filtered.filter((s) => {
      if (!radiusConfig || radiusConfig.id === 'ALL') return true;
      if (s.roadDistanceKm == null) return false;
      return s.roadDistanceKm <= radiusConfig.km;
    });

    // Sắp xếp tăng dần theo khoảng cách đường bộ gần nhất; cơ sở chưa có GPS đẩy xuống cuối theo tên
    return radiusFiltered.sort((a, b) => {
      if (a.roadDistanceKm != null && b.roadDistanceKm != null) {
        return a.roadDistanceKm - b.roadDistanceKm;
      }
      if (a.roadDistanceKm != null) return -1;
      if (b.roadDistanceKm != null) return 1;
      return a.name.localeCompare(b.name, 'vi');
    });
  }, [rawShops, userLocation, debouncedSearch, selectedRadius, onlyAvailable, productId, variantId]);

  // Giữ selectedStore đồng bộ trong cùng lượt render với processedShops (tránh render phụ ghi đè fitBounds trên bản đồ).
  const activeSelectedStore = useMemo(() => {
    if (processedShops.length === 0) return null;
    if (selectedStore) {
      const matched = processedShops.find((s) => s.id === selectedStore.id);
      if (matched) return matched;
    }
    return processedShops[0];
  }, [processedShops, selectedStore]);

  /**
   * [UC-43] Định vị nhanh vị trí GPS hiện tại của khách hàng từ trình duyệt (Geolocation API):
   * - Gọi API: GET /api/shops/reverse-geocode (reverseGeocodeApi) để nhận diện tên Tỉnh/Thành từ tọa độ.
   * - Bước tiếp theo: Lưu tọa độ & thành phố qua setUserLocation() (đồng thời phát sự kiện toàn cục),
   *   cập nhật userLocation trong state để useMemo tính lại khoảng cách tới từng showroom.
   */
  const handleQuickGps = useCallback(async () => {
    const seq = ++gpsSeqRef.current;
    setLocating(true);
    try {
      const detected = await detectBrowserLocation(reverseGeocodeApi);
      if (!mountedRef.current || seq !== gpsSeqRef.current) return;

      const updated = setUserLocation({
        city: detected.city,
        latitude: detected.latitude,
        longitude: detected.longitude,
        isExactGps: true,
      });
      setLocationState(updated);
      showToast(
        detected.hasResolvedCity
          ? 'Đã định vị thành công vị trí của quý khách.'
          : 'Đã cập nhật tọa độ GPS (chưa xác định được tên tỉnh/thành).'
      );
    } catch (err) {
      if (!mountedRef.current || seq !== gpsSeqRef.current) return;
      if (err?.code === 'UNSUPPORTED') {
        showToast('Trình duyệt của bạn chưa hỗ trợ tính năng định vị.');
      } else {
        showToast(
          err?.code === 1
            ? 'Bạn chưa cho phép quyền vị trí. Hãy bật định vị trên trình duyệt để tìm showroom gần nhất.'
            : 'Tín hiệu GPS đang chập chờn, xin vui lòng thử lại sau ít giây.'
        );
      }
    } finally {
      if (mountedRef.current && seq === gpsSeqRef.current) {
        setLocating(false);
      }
    }
  }, [showToast]);

  //Trả về (API) của custom hook: 
  // gom toàn bộ state, dữ liệu cửa hàng đã tính toán/lọc (processedShops), 
  // cờ trạng thái (locating, loading, hasProductFilter) 
  // và các hàm điều khiển để ShopMapPage lấy ra render UI.
  return {
    userLocation,
    locating,
    handleQuickGps,
    loading,
    loadError,
    dateError,
    /**
     * Tăng biến đếm tải lại để kích hoạt gọi lại API lấy danh sách chi nhánh.
     */
    retryLoad: () => setReloadTick((v) => v + 1),
    processedShops,
    selectedRadius,
    setSelectedRadius,
    searchTerm,
    setSearchTerm,
    selectedStore: activeSelectedStore,
    setSelectedStore,
    startDate,
    setStartDate,
    dueDate,
    setDueDate,
    onlyAvailable,
    setOnlyAvailable,
    hasProductFilter: Boolean(productId || variantId),
    toastMessage,
    /**
     * Xóa thông báo toast hiện tại trên giao diện radar tìm cửa hàng.
     */
    clearToast: () => setToastMessage(null),
  };
}
