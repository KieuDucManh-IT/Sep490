import { PROVINCE_DEFAULT_COORDS } from '../pages/owner/branches/utils/branchConstants.js';

const STORAGE_KEY = 'vestora_user_location';

export const DEFAULT_USER_LOCATION = {
  city: 'Thành phố Hà Nội',
  shortCity: 'Hà Nội',
  latitude: 21.028511,
  longitude: 105.854167,
  isExactGps: false,
};

/**
 * Chuyển đổi và kiểm tra giá trị tọa độ địa lý nằm trong khoảng hợp lệ
 */
const toFiniteCoord = (val, min, max) => {
  if (typeof val === 'number') return Number.isFinite(val) && val >= min && val <= max ? val : null;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val.trim());
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
  }
  return null;
};

/**
 * Đọc thông tin vị trí người dùng đã lưu từ localStorage
 */
export const getUserLocation = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_USER_LOCATION;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.city !== 'string' || !parsed.city.trim()) {
      return DEFAULT_USER_LOCATION;
    }
    const city = parsed.city.trim();
    const shortCity = String(parsed.shortCity || city).replace(/^(Thành phố|Tỉnh)\s+/i, '');
    const lat = toFiniteCoord(parsed.latitude, -90, 90);
    const lng = toFiniteCoord(parsed.longitude, -180, 180);

    if (lat === null || lng === null) {
      const fallback = PROVINCE_DEFAULT_COORDS[city] || PROVINCE_DEFAULT_COORDS[shortCity];
      if (!fallback) return DEFAULT_USER_LOCATION;
      return {
        ...DEFAULT_USER_LOCATION,
        ...parsed,
        city,
        shortCity,
        latitude: fallback.lat,
        longitude: fallback.lng,
        isExactGps: false,
      };
    }

    return {
      ...DEFAULT_USER_LOCATION,
      ...parsed,
      city,
      shortCity,
      latitude: lat,
      longitude: lng,
    };
  } catch (_e) {
    return DEFAULT_USER_LOCATION;
  }
};

/**
 * Lưu thông tin vị trí mới và phát sự kiện đồng bộ toàn ứng dụng
 */
export const setUserLocation = (locationData) => {
  try {
    const current = getUserLocation();
    const city = String(locationData?.city || current.city).trim() || DEFAULT_USER_LOCATION.city;
    const shortCity = city.replace(/^(Thành phố|Tỉnh)\s+/i, '');

    const inputLat = toFiniteCoord(locationData?.latitude ?? locationData?.lat, -90, 90);
    const inputLng = toFiniteCoord(locationData?.longitude ?? locationData?.lng, -180, 180);
    const hasInputCoords = inputLat !== null && inputLng !== null;

    const provinceFallback =
      PROVINCE_DEFAULT_COORDS[city] ||
      PROVINCE_DEFAULT_COORDS[shortCity] || {
        latitude: DEFAULT_USER_LOCATION.latitude,
        longitude: DEFAULT_USER_LOCATION.longitude,
      };

    const payload = {
      city,
      shortCity,
      latitude: hasInputCoords ? inputLat : (provinceFallback.latitude ?? provinceFallback.lat),
      longitude: hasInputCoords ? inputLng : (provinceFallback.longitude ?? provinceFallback.lng),
      isExactGps: hasInputCoords && Boolean(locationData?.isExactGps),
      updatedAt: Date.now(),
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    window.dispatchEvent(new Event('userLocationChanged'));
    return payload;
  } catch (_e) {
    return DEFAULT_USER_LOCATION;
  }
};

export const GPS_FALLBACK_CITY = 'Vị trí GPS hiện tại';

/**
 * [UC-47] Lấy tọa độ GPS trình duyệt và giải mã tên Tỉnh/Thành (không tự ghi vào localStorage để tránh race condition).
 */
export const detectBrowserLocation = (reverseGeocodeFn) =>
  new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(Object.assign(new Error('Geolocation unsupported'), { code: 'UNSUPPORTED' }));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        let detectedCity = '';
        if (typeof reverseGeocodeFn === 'function') {
          try {
            const res = await reverseGeocodeFn(latitude, longitude);
            if (res?.success && res.data?.city) {
              detectedCity = String(res.data.city).trim();
            }
          } catch (_) {
            // Giữ detectedCity rỗng để caller dùng nhãn GPS trung lập thay vì giữ tên tỉnh cũ.
          }
        }
        resolve({
          city: detectedCity || GPS_FALLBACK_CITY,
          hasResolvedCity: Boolean(detectedCity),
          latitude,
          longitude,
        });
      },
      (err) => reject(err),
      { timeout: 8000, enableHighAccuracy: false }
    );
  });
