import React, { useState, useEffect, useRef } from 'react';
import {
  MapPin,
  ChevronDown,
  Crosshair,
  Loader2,
  Search,
  Check,
  AlertCircle,
} from 'lucide-react';
import { getUserLocation, setUserLocation, detectBrowserLocation } from '../utils/userLocation';
import { PROVINCE_DEFAULT_COORDS } from '../pages/owner/branches/utils/branchConstants';
import { reverseGeocodeApi } from '../services/shopApi';

/**
 * Chuẩn hóa chuỗi tiếng Việt về chữ thường không dấu để phục vụ tìm kiếm tỉnh thành
 */
const normalizeViText = (str = '') =>
  String(str)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');

const ALL_PROVINCES = Object.keys(PROVINCE_DEFAULT_COORDS)
  .filter((name) => !name.startsWith('Thành phố ') && name !== 'Huế')
  .sort((a, b) => a.localeCompare(b, 'vi'));

/**
 * Component hiển thị nút và hộp chọn vị trí tỉnh thành hoặc định vị GPS trên thanh điều hướng
 */
export default function NavbarLocationWidget() {
  const [currentLocation, setCurrentLocation] = useState(getUserLocation);
  const [isOpen, setIsOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const popoverRef = useRef(null);
  const mountedRef = useRef(true);
  const gpsSeqRef = useRef(0);

  // Tự động đọc lại vị trí mới và cập nhật giao diện mỗi khi vị trí người dùng thay đổi; đồng thời hủy lắng nghe khi component biến mất (unmount) để tránh rò rỉ bộ nhớ.
  useEffect(() => {
    mountedRef.current = true;
    /**
     * Làm mới thông tin vị trí hiện tại và tắt trạng thái đang định vị khi nhận sự kiện đổi vị trí
     */
    const handleUpdate = () => {
      gpsSeqRef.current += 1;
      setLocating(false);
      setCurrentLocation(getUserLocation());
    };
    window.addEventListener('userLocationChanged', handleUpdate);
    return () => {
      mountedRef.current = false;
      gpsSeqRef.current += 1;
      window.removeEventListener('userLocationChanged', handleUpdate);
    };
  }, []);

  // Tự động đóng hộp thoại/menu chọn vị trí (setIsOpen(false)) khi người dùng click chuột ra bên ngoài vùng của nó.
  useEffect(() => {
    /**
     * Đóng hộp thoại chọn vị trí trên thanh điều hướng khi người dùng nhấn chuột ra ngoài
     */
    const handleClickOutside = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  // Chọn vị trí từ dropdown
  const handleSelectCity = (city) => {
    gpsSeqRef.current += 1;
    setLocating(false);
    setUserLocation({ city, isExactGps: false });
    setIsOpen(false);
    setSearchTerm('');
    setErrorMessage(null);
  };

  //Nút "Lấy vị trí hiện tại (GPS)"
  const handleQuickGps = async () => {
    const seq = ++gpsSeqRef.current;
    setLocating(true);
    setErrorMessage(null);
    try {
      const detected = await detectBrowserLocation(reverseGeocodeApi);
      if (!mountedRef.current || seq !== gpsSeqRef.current) return;

      setUserLocation({
        city: detected.city,
        latitude: detected.latitude,
        longitude: detected.longitude,
        isExactGps: true,
      });
      setIsOpen(false);
      setSearchTerm('');
    } catch (err) {
      if (!mountedRef.current || seq !== gpsSeqRef.current) return;
      if (err?.code === 'UNSUPPORTED') {
        setErrorMessage('Trình duyệt của bạn không hỗ trợ định vị Geolocation.');
      } else {
        setErrorMessage(
          err?.code === 1
            ? 'Quyền định vị bị từ chối. Vui lòng chọn Tỉnh/Thành từ danh sách.'
            : 'Không thể nhận tín hiệu GPS lúc này.'
        );
      }
    } finally {
      if (mountedRef.current && seq === gpsSeqRef.current) {
        setLocating(false);
      }
    }
  };

  const normalizedSearch = normalizeViText(searchTerm);
  const filteredProvinces = ALL_PROVINCES.filter((p) =>
    normalizeViText(p).includes(normalizedSearch)
  );

  return (
    <div className="navbar-location-wrapper" ref={popoverRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="navbar-location-btn"
        onClick={() => setIsOpen(!isOpen)}
        title="Chọn khu vực của bạn"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          background: 'rgba(197, 168, 128, 0.1)',
          border: '1px solid rgba(197, 168, 128, 0.4)',
          borderRadius: '999px',
          padding: '5px 12px',
          fontSize: '12.5px',
          fontWeight: '600',
          color: '#C5A880',
          cursor: 'pointer',
          transition: 'all 0.2s ease',
          outline: 'none',
        }}
      >
        <MapPin size={13} color="#C5A880" />
        <span style={{ maxWidth: '110px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentLocation?.shortCity || currentLocation?.city || 'Hà Nội'}
        </span>
        <ChevronDown size={12} style={{ opacity: 0.7 }} />
      </button>

      {isOpen && (
        <div
          className="navbar-location-popover"
          style={{
            position: 'absolute',
            top: 'calc(100% + 8px)',
            right: 0,
            width: '280px',
            maxWidth: 'calc(100vw - 24px)',
            background: '#ffffff',
            borderRadius: '12px',
            boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
            border: '1px solid #E5E0D8',
            zIndex: 1050,
            overflow: 'hidden',
            animation: 'fadeIn 0.15s ease',
          }}
        >
          {/* Header */}
          <div style={{ padding: '12px 14px', borderBottom: '1px solid #f4f4f5' }}>
            <div style={{ fontSize: '13px', fontWeight: '700', color: '#18181b', marginBottom: '8px' }}>
              Chọn khu vực của bạn
            </div>

            {/* GPS Fast Action Button */}
            <button
              type="button"
              onClick={handleQuickGps}
              disabled={locating}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '8px 12px',
                background: '#FAF5EE',
                border: '1px solid #E8DECF',
                borderRadius: '8px',
                color: '#96723D',
                fontSize: '12px',
                fontWeight: '600',
                cursor: locating ? 'not-allowed' : 'pointer',
                transition: 'background 0.15s ease',
              }}
            >
              {locating ? <Loader2 size={13} className="spin" /> : <Crosshair size={13} />}
              <span>{locating ? 'Đang định vị GPS...' : 'Lấy vị trí hiện tại (GPS)'}</span>
            </button>

            {errorMessage && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  color: '#DC2626',
                  fontSize: '11px',
                  marginTop: '8px',
                  lineHeight: 1.3,
                }}
              >
                <AlertCircle size={13} style={{ flexShrink: 0 }} />
                <span>{errorMessage}</span>
              </div>
            )}
          </div>

          {/* Search Box */}
          <div style={{ padding: '10px 14px 6px' }}>
            <div style={{ position: 'relative' }}>
              <Search
                size={13}
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: '#a1a1aa',
                }}
              />
              <input
                type="text"
                placeholder="Tìm Tỉnh / Thành phố..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{
                  width: '100%',
                  padding: '6px 10px 6px 28px',
                  fontSize: '12px',
                  border: '1px solid #E5E0D8',
                  borderRadius: '6px',
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          {/* 63 Provinces Scroll List */}
          <div
            style={{
              maxHeight: '220px',
              overflowY: 'auto',
              padding: '0 8px 8px',
            }}
          >
            {filteredProvinces.length > 0 ? (
              filteredProvinces.map((p) => {
                const normalizedCurrent = normalizeViText(
                  (currentLocation?.shortCity || currentLocation?.city || '').replace(/^(Thành phố|Tỉnh)\s+/i, '')
                );
                const normalizedProvince = normalizeViText(p);
                const isSelected =
                  normalizedProvince === normalizedCurrent ||
                  (p === 'Thừa Thiên Huế' && normalizedCurrent === 'hue');
                return (
                  <div
                    key={p}
                    onClick={() => handleSelectCity(p)}
                    style={{
                      padding: '7px 10px',
                      fontSize: '12.5px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      color: isSelected ? '#C5A880' : '#18181b',
                      background: isSelected ? '#FAF5EE' : 'transparent',
                      fontWeight: isSelected ? '700' : '400',
                      transition: 'background 0.12s ease',
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) e.currentTarget.style.background = '#f4f4f5';
                    }}
                    onMouseLeave={(e) => {
                      if (!isSelected) e.currentTarget.style.background = 'transparent';
                    }}
                  >
                    <span>{p}</span>
                    {isSelected && <Check size={13} color="#C5A880" />}
                  </div>
                );
              })
            ) : (
              <div style={{ padding: '12px', textAlign: 'center', color: '#a1a1aa', fontSize: '12px' }}>
                Không tìm thấy tỉnh thành phù hợp
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
