import React, { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Info, X } from 'lucide-react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import { useShopRadarData } from './shopMap/hooks/useShopRadarData';
import RadarControlsBar from './shopMap/components/RadarControlsBar';
import RadarSidebarList from './shopMap/components/RadarSidebarList';
import RadarMapCanvas from './shopMap/components/RadarMapCanvas';
import '../../styles/ShopMap.css';

/**
 * [UC-43] Trang Bản đồ Radar tìm kiếm & định vị showroom gần khách hàng.
 * - Kết nối dữ liệu qua hook useShopRadarData() (tải chi nhánh từ GET /api/shops và giải mã GPS qua GET /api/shops/reverse-geocode).
 * - Bước tiếp theo: Phối hợp 3 thành phần con gồm RadarControlsBar (bộ lọc/tìm kiếm/GPS), RadarSidebarList (danh sách thẻ chi nhánh)
 *   và RadarMapCanvas (bản đồ Leaflet tương tác đồng bộ marker hai chiều với sidebar).
 */
export default function ShopMapPage() {
  const navigate = useNavigate();
  const location = useLocation();

  //Đọc các tham số trên thanh địa chỉ URL
  const initialQuery = useMemo(() => {
    const sp = new URLSearchParams(location.search);
    return {
      productId: sp.get('productId') || '',
      variantId: sp.get('variantId') || '',
      startDate: sp.get('startDate') || '',
      dueDate: sp.get('dueDate') || '',
    };
  }, [location.search]);

  const {
    userLocation,
    locating,
    handleQuickGps,
    loading,
    loadError,
    dateError,
    retryLoad,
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
    hasProductFilter,
    toastMessage,
    clearToast,
  } = useShopRadarData(initialQuery);

  //Cập nhật state selectedStore khi người dùng bấm chọn một cửa hàng từ danh sách bên trái
  const handleSelectStoreFromSidebar = useCallback(
    (store) => {
      setSelectedStore(store);
    },
    [setSelectedStore]
  );

  // Xử lý khi người dùng bấm chọn trực tiếp một marker cửa hàng trên bản đồ
  const handleSelectStoreFromMarker = useCallback(
    (store) => {

      //Cập nhật state cửa hàng đang chọn để highlight trên bản đồ và danh sách
      setSelectedStore(store);
      const cardEl = document.getElementById(`radar-shop-card-${store.id}`);
      
      //Nếu thấy card thì cuộn mượt tới vị trí vừa nhìn thấy 
      // (block: 'nearest' tránh giật màn hình khi card đã nằm sẵn trong khung nhìn
      if (cardEl) {
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    [setSelectedStore]
  );

  //Chuyển sang trang danh mục sản phẩm của đúng chi nhánh được chọn
  const handleNavigateToProducts = useCallback(
    (shopId) => {
      navigate(`/catalog?shop=${shopId}`);
    },
    [navigate]
  );

  // Đặt lại bộ lọc bán kính, từ khóa và lọc còn hàng về mặc định (khi danh sách trống)
  const handleResetFilters = useCallback(() => {
    setSelectedRadius('ALL');
    setSearchTerm('');
    setOnlyAvailable(false);
  }, [setSelectedRadius, setSearchTerm, setOnlyAvailable]);

  return (
    <div className="shop-radar-page">
      <Navbar />

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div
          style={{
            position: 'fixed',
            top: 80,
            right: 24,
            zIndex: 99999,
            background: '#171717',
            color: '#F8F7F4',
            border: '1px solid #C5A880',
            borderRadius: 10,
            padding: '12px 18px',
            fontSize: 13,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            boxShadow: '0 10px 30px rgba(0,0,0,0.3)',
          }}
        >
          <Info size={16} color="#C5A880" />
          <span>{toastMessage}</span>
          <button
            onClick={clearToast}
            style={{
              background: 'none',
              border: 'none',
              color: '#A1A1AA',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              padding: 2,
              marginLeft: 8,
            }}
            aria-label="Đóng thông báo"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <section className="radar-header-hero" aria-labelledby="radar-page-title">
        <h1 id="radar-page-title" className="radar-title">Danh Sách Cửa Hàng Hoạt Động Trong Hệ Thống</h1>
      </section>

      <RadarControlsBar
        userLocation={userLocation}
        locating={locating}
        onQuickGps={handleQuickGps}
        selectedRadius={selectedRadius}
        onSelectRadius={setSelectedRadius}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        onClearSearch={() => setSearchTerm('')}
        hasProductFilter={hasProductFilter}
        startDate={startDate}
        dueDate={dueDate}
        onStartDateChange={setStartDate}
        onDueDateChange={setDueDate}
        onlyAvailable={onlyAvailable}
        onToggleOnlyAvailable={() => setOnlyAvailable((v) => !v)}
        dateError={dateError}
      />

      <main className="radar-split-layout">
        <RadarSidebarList
          stores={processedShops}
          loading={loading}
          errorMessage={loadError}
          onRetry={retryLoad}
          selectedStore={selectedStore}
          userLocation={userLocation}
          onSelectStore={handleSelectStoreFromSidebar}
          onNavigateToProducts={handleNavigateToProducts}
          onResetFilters={handleResetFilters}
        />

        <RadarMapCanvas
          stores={processedShops}
          selectedStore={selectedStore}
          userLocation={userLocation}
          onSelectStoreFromMarker={handleSelectStoreFromMarker}
          onQuickGps={handleQuickGps}
        />
      </main>

      <Footer />
    </div>
  );
}
