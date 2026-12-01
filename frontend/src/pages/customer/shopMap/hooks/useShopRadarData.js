import { useState, useEffect, useMemo, useCallback } from 'react';
import { getShopsListApi, reverseGeocodeApi } from '../../../../services/shopApi';
import { getUserLocation, setUserLocation } from '../../../../utils/userLocation';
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

  //Hiện thông báo nhanh rồi tự động ẩn sau 4 giây
  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    setTimeout(() => {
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
    const handleLocationChange = () => {
      setLocationState(getUserLocation());
    };
    window.addEventListener('userLocationChanged', handleLocationChange);
    return () => window.removeEventListener('userLocationChanged', handleLocationChange);
  }, []);

  // 3. Fetch shops from database (with optional product/variant & rental date-range availability)
  useEffect(() => {
    let isMounted = true;
    async function loadShops() {
      try {
        setLoading(true);
        const params = { limit: 100 };
        if (productId) params.productId = productId;
        if (variantId) params.variantId = variantId;
        if (startDate && dueDate && validateRentalDates(startDate, dueDate).isValid) {
          params.startDate = startDate;
          params.dueDate = dueDate;
        }
        //Lấy danh sách shop
        const res = await getShopsListApi(params);
        if (isMounted && res?.success && Array.isArray(res.data)) {
          setRawShops(res.data);
        }
      } catch (err) {
        console.error('Lỗi khi tải danh sách cửa hàng:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadShops();
    return () => {
      isMounted = false;
    };
  }, [productId, variantId, startDate, dueDate]);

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
        imageUrl: shop.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(shop.name || 'Cửa hàng')}&background=1a1a1a&color=EA580C&size=120`,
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

  // dùng để luôn giữ selectedStore hợp lệ với danh sách đang hiển thị 
  // (Đảm bảo trên bản đồ và sidebar không bị kẹt trạng thái đang chọn một cửa hàng đã bị lọc ẩn đi.)
  useEffect(() => {
    if (processedShops.length === 0) {
      setSelectedStore(null);
      return;
    }
    const isCurrentStillVisible = selectedStore && processedShops.some((s) => s.id === selectedStore.id);
    if (!isCurrentStillVisible) {
      setSelectedStore(processedShops[0]);
    }
  }, [processedShops, selectedStore]);

  /**
   * [UC-43] Định vị nhanh vị trí GPS hiện tại của khách hàng từ trình duyệt (Geolocation API):
   * - Gọi API: GET /api/shops/reverse-geocode (reverseGeocodeApi) để nhận diện tên Tỉnh/Thành từ tọa độ.
   * - Bước tiếp theo: Lưu tọa độ & thành phố qua setUserLocation() (đồng thời phát sự kiện toàn cục),
   *   cập nhật userLocation trong state để useMemo tính lại khoảng cách tới từng showroom.
   */
  const handleQuickGps = useCallback(() => {
    if (!navigator.geolocation) {
      showToast('Trình duyệt của bạn chưa hỗ trợ tính năng định vị.');
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude, longitude } = pos.coords;
          let detectedCity = '';
          try {
            const res = await reverseGeocodeApi(latitude, longitude);
            if (res?.success && res.data?.city) {
              detectedCity = res.data.city;
            }
          } catch (_) {}

          const updated = setUserLocation({
            city: detectedCity || userLocation.city,
            latitude,
            longitude,
            isExactGps: true,
          });
          setLocationState(updated);
          showToast('Đã định vị thành công vị trí của quý khách.');
        } catch (err) {
          console.warn('Lỗi định vị:', err);
        } finally {
          setLocating(false);
        }
      },
      (err) => {
        setLocating(false);
        showToast(
          err.code === 1
            ? 'Bạn chưa cho phép quyền vị trí. Hãy bật định vị trên trình duyệt để tìm showroom gần nhất.'
            : 'Tín hiệu GPS đang chập chờn, xin vui lòng thử lại sau ít giây.'
        );
      },
      { timeout: 8000, enableHighAccuracy: false }
    );
  }, [userLocation?.city, showToast]);

  //Trả về (API) của custom hook: 
  // gom toàn bộ state, dữ liệu cửa hàng đã tính toán/lọc (processedShops), 
  // cờ trạng thái (locating, loading, hasProductFilter) 
  // và các hàm điều khiển để ShopMapPage lấy ra render UI.
  return {
    userLocation,
    locating,
    handleQuickGps,
    loading,
    processedShops,
    selectedRadius,
    setSelectedRadius,
    searchTerm,
    setSearchTerm,
    selectedStore,
    setSelectedStore,
    startDate,
    setStartDate,
    dueDate,
    setDueDate,
    onlyAvailable,
    setOnlyAvailable,
    hasProductFilter: Boolean(productId || variantId),
    toastMessage,
    clearToast: () => setToastMessage(null),
  };
}
