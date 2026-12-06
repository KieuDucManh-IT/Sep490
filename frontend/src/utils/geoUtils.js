/**
 * [UC-43 / UC-74] Bộ hàm tiện ích tính toán tọa độ địa lý, khoảng cách Haversine/đường bộ và định dạng hiển thị (không phụ thuộc thư viện ngoài).
 */

/**
 * [UC-43] Kiểm tra vĩ độ (-90..90) và kinh độ (-180..180) có phải số hữu hạn hợp lệ hay không.
 */
export const isValidCoordinate = (lat, lng) => {
  if (lat == null || lng == null) return false;
  const pLat = typeof lat === 'number' ? lat : parseFloat(lat);
  const pLng = typeof lng === 'number' ? lng : parseFloat(lng);
  if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return false;
  if (pLat < -90 || pLat > 90 || pLng < -180 || pLng > 180) return false;
  return true;
};

/**
 * [UC-43] Tính khoảng cách đường chim bay theo công thức Haversine (đơn vị km, làm tròn 1 chữ số thập phân; trả null nếu tọa độ không hợp lệ).
  a = sin²(dLat/2) + cos(lat1)·cos(lat2)·sin²(dLon/2)
  c = 2·atan2(√a, √(1-a)) 
*/
export const calculateHaversineDistanceKm = (lat1, lon1, lat2, lon2) => {
  if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) {
    return null;
  }

  //Ép kiểu sang số thực.
  const pLat1 = typeof lat1 === 'number' ? lat1 : parseFloat(lat1);
  const pLon1 = typeof lon1 === 'number' ? lon1 : parseFloat(lon1);
  const pLat2 = typeof lat2 === 'number' ? lat2 : parseFloat(lat2);
  const pLon2 = typeof lon2 === 'number' ? lon2 : parseFloat(lon2);

  if (pLat1 === pLat2 && pLon1 === pLon2) return 0;

  const R = 6371; // Bán kính trung bình Trái Đất

  //Tính hiệu vĩ độ và kinh độ rồi quy đổi từ độ (degree) sang radian
  const dLat = ((pLat2 - pLat1) * Math.PI) / 180;
  const dLon = ((pLon2 - pLon1) * Math.PI) / 180;

  //Tính giá trị bình phương nửa dây cung (sin²(Δφ/2) + cos(φ₁)·cos(φ₂)·sin²(Δλ/2)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((pLat1 * Math.PI) / 180) *
      Math.cos((pLat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
};

/**
 * [UC-43] Ước lượng quãng đường đi thực tế trên đường bộ (km) bằng cách
 *  lấy khoảng cách đường chim bay (haversineKm) nhân 
 * hệ số đường vòng đô thị 1.25 (tăng 25%), rồi làm tròn 1 chữ số thập phân.
 */
export const estimateRoadDistanceKm = (haversineKm) => {
  if (haversineKm == null || !Number.isFinite(haversineKm)) return null;
  return Math.round(haversineKm * 1.25 * 10) / 10;
};

/**
 * [UC-43] Ước tính thời gian di chuyển theo phút dựa trên quãng đường bộ và vận tốc đô thị trung bình (mặc định 25 km/h, tối thiểu 2 phút).
 */
export const estimateTravelTimeMinutes = (roadDistanceKm, avgSpeedKmH = 25) => {
  if (roadDistanceKm == null || !Number.isFinite(roadDistanceKm)) return null;
  const minutes = (roadDistanceKm / avgSpeedKmH) * 60;
  return Math.max(2, Math.round(minutes));
};

/**
 * [UC-43] Định dạng khoảng cách hiển thị cho UI:
 * Dưới 1 km hiển thị theo mét ('850 m'), 
 * từ 1 km trở lên hiển thị theo km với 1 số lẻ ('3.2 km'), 
 * giá trị lỗi/rỗng trả về 'Chưa xác định'
 */
export const formatDistanceLabel = (distanceKm) => {
  if (distanceKm == null || !Number.isFinite(distanceKm)) return 'Chưa xác định';
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m`;
  }
  return `${distanceKm.toFixed(1)} km`;
};

/**
 * [UC-43] Chuyển số phút (minutes) thành chuỗi ước lượng thời gian di chuyển cho UI:
 * không hợp lệ thì trả '', 
 * từ 60 phút trở lên tách sang giờ + phút (~1h 15p, ~2h), 
 * dưới 60 phút giữ nguyên dạng ~15 phút.
 */
export const formatTravelTimeLabel = (minutes) => {
  if (minutes == null || !Number.isFinite(minutes)) return '';
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return mins > 0 ? `~${hours}h ${mins}p` : `~${hours}h`;
  }
  return `~${minutes} phút`;
};

/**
 * [UC-43] Tạo URL Google Maps chỉ đường khi cả khách và cửa hàng có tọa độ hợp lệ, ngược lại tìm theo tên và địa chỉ.
 */
export const buildGoogleMapsUrl = (store, userLocation) => {
  if (
    isValidCoordinate(store?.latitude, store?.longitude) &&
    isValidCoordinate(userLocation?.latitude, userLocation?.longitude)
  ) {
    return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(userLocation.latitude)},${encodeURIComponent(userLocation.longitude)}&destination=${encodeURIComponent(store.latitude)},${encodeURIComponent(store.longitude)}`;
  }
  const query = [store?.name, store?.address].filter(Boolean).join(' ').trim();
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
};
