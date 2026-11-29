import React, { useState, useEffect, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Search,
  X,
  RotateCcw,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  Tag,
  Ruler,
  Palette,
  Check,
  Award,
  ArrowRight,
  AlertTriangle,
  Heart,
  Star,
  Package,
  MapPin,
  ShieldCheck,
  CreditCard,
  Headphones,
  Calendar,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import { catalogMetadataResource } from '../../services/catalogProducts';
import useCatalogProducts from '../../hooks/useCatalogProducts';
import { productThumbnail } from '../../utils/productThumbnail';
import { formatLocalDate, validateRentalDates } from '../../services/cart/cartCalculations';
import '../../styles/Catalog.css';

const COLOR_SWATCHES = [
  { name: 'Đen', code: '#111827', key: 'black' },
  { name: 'Trắng/Kem', code: '#F9FAFB', key: 'white', border: true },
  { name: 'Xám', code: '#9CA3AF', key: 'grey' },
  { name: 'Xanh nhạt', code: '#93C5FD', key: 'lightblue' },
  { name: 'Xanh dương', code: '#2563EB', key: 'blue' },
  { name: 'Xanh đậm', code: '#1E3A8A', key: 'navy' },
  { name: 'Xanh ngọc', code: '#059669', key: 'green' },
  { name: 'Olive', code: '#65A30D', key: 'olive' },
  { name: 'Vàng', code: '#EAB308', key: 'yellow' },
  { name: 'Đào', code: '#FDBA74', key: 'peach' },
  { name: 'Cam', code: '#F97316', key: 'orange' },
  { name: 'Đỏ', code: '#EF4444', key: 'red' },
  { name: 'Tím', code: '#7C3AED', key: 'purple' },
  { name: 'Tím nhạt', code: '#C084FC', key: 'lilac' },
];

export default function CatalogPage() {
  const location = useLocation();

  // Parse URL query params
  const urlParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialType = urlParams.get('type') || 'all';
  const initialCategory = urlParams.get('category') || '';
  const initialSearch = urlParams.get('search') || '';
  const initialStartDate = urlParams.get('startDate') || '';
  const initialDueDate = urlParams.get('dueDate') || '';

  // Filter States
  const [activeTab, setActiveTab] = useState(initialType);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch);
  const [rentalStartDate, setRentalStartDate] = useState(initialStartDate);
  const [rentalDueDate, setRentalDueDate] = useState(initialDueDate);
  const [sortOption, setSortOption] = useState('newest');
  const [aiTryOnOnly, setAiTryOnOnly] = useState(false);
  const [selectedCategories, setSelectedCategories] = useState(initialCategory ? [initialCategory] : []);
  const [minPrice, setMinPrice] = useState(100000);
  const [maxPrice, setMaxPrice] = useState(10000000);
  const [debouncedMinPrice, setDebouncedMinPrice] = useState(100000);
  const [debouncedMaxPrice, setDebouncedMaxPrice] = useState(10000000);
  const [selectedSizes, setSelectedSizes] = useState([]);
  const [selectedColors, setSelectedColors] = useState([]);
  const [selectedConditions, setSelectedConditions] = useState([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [categorySearchQuery, setCategorySearchQuery] = useState('');

  // Backend Data States
  const [filterMeta, setFilterMeta] = useState(() => catalogMetadataResource.peek()?.data || null);

  // Favorites
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = localStorage.getItem('vestora_favorites');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Debounce price filter để tránh bắn request dồn dập làm giật/load lại trang khi kéo thanh giá
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedMinPrice(minPrice);
      setDebouncedMaxPrice(maxPrice);
    }, 400);
    return () => clearTimeout(timer);
  }, [minPrice, maxPrice]);

  // Đồng bộ activeTab khi query param trên URL thay đổi (VD: bấm "Thuê trang phục" hoặc "Mua bán đồ cũ" từ Navbar)
  useEffect(() => {
    const typeFromUrl = urlParams.get('type');
    if (typeFromUrl && ['rental', 'sale', 'all'].includes(typeFromUrl)) {
      setActiveTab(typeFromUrl);
      setCurrentPage(1);
    }
  }, [urlParams]);

  // Load filter metadata from GET /api/products/meta/filters
  useEffect(() => {
    let isMounted = true;
    catalogMetadataResource
      .get()
      .then((res) => {
        if (isMounted && res?.data) {
          setFilterMeta(res.data);
        }
      })
      .catch((err) => console.warn('Lỗi nạp metadata bộ lọc:', err));
    return () => {
      isMounted = false;
    };
  }, []);

  const productParams = useMemo(() => {
    const params = {
      page: currentPage,
      limit: 8,
      sort: sortOption,
    };

    if (activeTab && activeTab !== 'all') params.type = activeTab;
    if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
    if (selectedCategories.length > 0) params.category = selectedCategories.join(',');
    if (selectedSizes.length > 0) params.sizes = selectedSizes.join(',');
    if (selectedColors.length > 0) params.colors = selectedColors.join(',');
    if (selectedConditions.length > 0) params.condition = selectedConditions.join(',');
    if (aiTryOnOnly) params.aiTryOn = true;
    if (debouncedMinPrice > 100000) params.minPrice = debouncedMinPrice;
    if (debouncedMaxPrice < 10000000) params.maxPrice = debouncedMaxPrice;
    if (activeTab !== 'sale' && rentalStartDate && rentalDueDate) {
      const range = validateRentalDates(rentalStartDate, rentalDueDate);
      if (range.isValid) {
        params.startDate = rentalStartDate;
        params.dueDate = rentalDueDate;
      }
    }

    return params;
  }, [
    currentPage,
    activeTab,
    debouncedSearch,
    selectedCategories,
    selectedSizes,
    selectedColors,
    selectedConditions,
    aiTryOnOnly,
    debouncedMinPrice,
    debouncedMaxPrice,
    rentalStartDate,
    rentalDueDate,
    sortOption,
  ]);
  const { products, pagination, initialLoading, isFiltering, errorMsg, retry: fetchProducts } = useCatalogProducts(productParams);

  // Toggle favorite
  const toggleFavorite = (e, productId) => {
    e.preventDefault();
    e.stopPropagation();
    setFavorites((prev) => {
      const updated = prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : [...prev, productId];
      try {
        localStorage.setItem('vestora_favorites', JSON.stringify(updated));
        window.dispatchEvent(new Event('favoritesUpdated'));
      } catch { }
      return updated;
    });
  };

  const toggleCategory = (catName) => {
    setCurrentPage(1);
    setSelectedCategories((prev) =>
      prev.includes(catName) ? prev.filter((c) => c !== catName) : [...prev, catName]
    );
  };

  const toggleSize = (size) => {
    setCurrentPage(1);
    setSelectedSizes((prev) =>
      prev.includes(size) ? prev.filter((s) => s !== size) : [...prev, size]
    );
  };

  const toggleColor = (colorKey) => {
    setCurrentPage(1);
    setSelectedColors((prev) =>
      prev.includes(colorKey) ? prev.filter((c) => c !== colorKey) : [...prev, colorKey]
    );
  };

  const toggleCondition = (cond) => {
    setCurrentPage(1);
    setSelectedConditions((prev) =>
      prev.includes(cond) ? prev.filter((c) => c !== cond) : [...prev, cond]
    );
  };

  const resetFilters = () => {
    setActiveTab('all');
    setSearchQuery('');
    setDebouncedSearch('');
    setSelectedCategories([]);
    setSelectedSizes([]);
    setSelectedColors([]);
    setSelectedConditions([]);
    setAiTryOnOnly(false);
    setMinPrice(100000);
    setMaxPrice(10000000);
    setRentalStartDate('');
    setRentalDueDate('');
    setSortOption('newest');
    setCurrentPage(1);
  };

  const formatVND = (amount) => {
    if (!amount) return '0đ';
    return new Intl.NumberFormat('vi-VN').format(amount) + 'đ';
  };

  // Danh mục tải từ backend (giữ nguyên thứ tự gốc, không đảo vị trí khi tick)
  const categoryItems = useMemo(() => {
    if (filterMeta?.categories && Array.isArray(filterMeta.categories)) {
      return filterMeta.categories
        .filter((c) => c && c.name)
        .map((c) => ({
          _id: c._id,
          name: c.name,
        }));
    }
    return [];
  }, [filterMeta]);

  // Lọc theo từ khóa tìm kiếm nhanh danh mục
  const filteredCategoryItems = useMemo(() => {
    if (!categorySearchQuery.trim()) return categoryItems;
    const q = categorySearchQuery.trim().toLowerCase();
    return categoryItems.filter((c) => c.name.toLowerCase().includes(q));
  }, [categoryItems, categorySearchQuery]);

  // Giới hạn hiển thị: mặc định 6 mục gọn gàng, mở rộng khi bấm "Xem thêm" hoặc khi tìm kiếm
  const visibleCategories = useMemo(() => {
    if (showAllCategories || categorySearchQuery.trim()) {
      return filteredCategoryItems;
    }
    return filteredCategoryItems.slice(0, 6);
  }, [filteredCategoryItems, showAllCategories, categorySearchQuery]);

  // Sizes with real counts from backend
  const sizeItems = useMemo(() => {
    if (filterMeta?.sizeCounts && typeof filterMeta.sizeCounts === 'object') {
      return Object.entries(filterMeta.sizeCounts).map(([name, count]) => ({
        name,
        count,
      }));
    }
    return [];
  }, [filterMeta]);

  // Condition items with real counts from backend
  const conditionItems = useMemo(() => {
    if (filterMeta?.conditionCounts && typeof filterMeta.conditionCounts === 'object') {
      const labels = {
        new_99: 'Mới 99%',
        new: 'Mới 100%',
        very_good: 'Rất tốt',
        good: 'Tốt',
      };
      return Object.entries(filterMeta.conditionCounts).map(([key, count]) => ({
        key,
        label: labels[key] || key,
        count,
      }));
    }
    return [];
  }, [filterMeta]);

  const hasValidDateFilter = Boolean(
    activeTab !== 'sale' &&
    rentalStartDate &&
    rentalDueDate &&
    validateRentalDates(rentalStartDate, rentalDueDate).isValid
  );

  const hasActiveFilters =
    selectedCategories.length > 0 ||
    selectedSizes.length > 0 ||
    selectedColors.length > 0 ||
    selectedConditions.length > 0 ||
    aiTryOnOnly ||
    activeTab !== 'all' ||
    hasValidDateFilter ||
    debouncedSearch.trim() !== '';

  return (
    <div className="catalog-page-container">
      <Navbar />

      {/* Header Hero Section */}
      <div className="catalog-header-hero">
        <div className="catalog-breadcrumb">
          <Link to="/">TRANG CHỦ</Link>
          <span className="catalog-breadcrumb-separator">/</span>
          <span>BỘ SƯU TẬP</span>
        </div>

        <div className="catalog-header-content">
          <h1 className="catalog-title">Thời trang dành riêng cho bạn</h1>
          <p className="catalog-subtitle">
            Khám phá các thiết kế đẹp mắt từ hệ thống cơ sở dữ liệu VESTORA, từ các set đồ cho thuê hiện đại
            đến những món đồ secondhand chất lượng, giúp bạn luôn tự tin và thể hiện phong cách riêng.
          </p>
        </div>
      </div>

      {/* Controls Bar: Search & Sort & Tabs */}
      <div className="catalog-controls-container">
        <div className="catalog-search-sort-row">
          <div className="catalog-search-wrapper">
            <Search size={18} className="catalog-search-icon" />
            <input
              type="text"
              className="catalog-search-input"
              placeholder="Tìm kiếm trang phục, thương hiệu, phong cách..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                className="catalog-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Xóa tìm kiếm"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="catalog-toolbar-right">
            <span className="catalog-result-counter">
              Hiển thị <strong>{pagination.total}</strong> sản phẩm
            </span>
            <select
              className="catalog-sort-select"
              value={sortOption}
              onChange={(e) => setSortOption(e.target.value)}
            >
              <option value="newest">Sắp xếp: Mới nhất</option>
              <option value="price_asc">Giá: Thấp đến Cao</option>
              <option value="price_desc">Giá: Cao đến Thấp</option>
              <option value="rating">Được yêu thích nhất</option>
              <option value="popular">Phổ biến nhất</option>
            </select>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="catalog-tabs-row">
          <button
            className={`catalog-tab-btn ${activeTab === 'all' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('all');
              setCurrentPage(1);
            }}
          >
            Tất cả
          </button>
          <button
            className={`catalog-tab-btn ${activeTab === 'rental' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('rental');
              setCurrentPage(1);
            }}
          >
            Cho thuê
          </button>
          <button
            className={`catalog-tab-btn ${activeTab === 'sale' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('sale');
              setCurrentPage(1);
            }}
          >
            Mua sản phẩm
          </button>
        </div>

        {/* Active Filter Chips */}
        {hasActiveFilters && (
          <div className="catalog-active-chips-row">
            {activeTab !== 'all' && (
              <span className="catalog-chip-pill" style={{ borderColor: '#5b6e4e', color: '#5b6e4e', background: '#f5f7f3' }}>
                Hình thức: {activeTab === 'rental' ? 'Cho thuê' : 'Mua đồ cũ'}
                <button
                  className="catalog-chip-remove"
                  onClick={() => {
                    setActiveTab('all');
                    setCurrentPage(1);
                  }}
                  aria-label="Xóa bộ lọc hình thức"
                >
                  <X size={12} />
                </button>
              </span>
            )}

            {selectedCategories.map((cat) => (
              <span key={cat} className="catalog-chip-pill">
                {cat}
                <button
                  className="catalog-chip-remove"
                  onClick={() => toggleCategory(cat)}
                  aria-label="Xóa danh mục"
                >
                  <X size={12} />
                </button>
              </span>
            ))}

            {selectedSizes.map((sz) => (
              <span key={sz} className="catalog-chip-pill">
                Size: {sz}
                <button
                  className="catalog-chip-remove"
                  onClick={() => toggleSize(sz)}
                  aria-label="Xóa kích cỡ"
                >
                  <X size={12} />
                </button>
              </span>
            ))}

            {selectedConditions.map((cond) => {
              const label = conditionItems.find((c) => c.key === cond)?.label || cond;
              return (
                <span key={cond} className="catalog-chip-pill">
                  Tình trạng: {label}
                  <button
                    className="catalog-chip-remove"
                    onClick={() => toggleCondition(cond)}
                    aria-label="Xóa tình trạng"
                  >
                    <X size={12} />
                  </button>
                </span>
              );
            })}

            {selectedColors.map((clr) => {
              const clrItem = COLOR_SWATCHES.find((c) => c.key === clr);
              return (
                <span key={clr} className="catalog-chip-pill">
                  Màu: {clrItem?.name || clr}
                  <button
                    className="catalog-chip-remove"
                    onClick={() => toggleColor(clr)}
                    aria-label="Xóa màu"
                  >
                    <X size={12} />
                  </button>
                </span>
              );
            })}

            {aiTryOnOnly && (
              <span
                className="catalog-chip-pill"
                style={{ color: '#6e3eb3', borderColor: '#dfd1ef', background: '#f5f0fb', display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <Sparkles size={12} />
                Thử đồ AI
                <button
                  className="catalog-chip-remove"
                  onClick={() => setAiTryOnOnly(false)}
                  aria-label="Tắt thử đồ AI"
                >
                  <X size={12} />
                </button>
              </span>
            )}

            {debouncedSearch && (
              <span className="catalog-chip-pill">
                Tìm kiếm: “{debouncedSearch}”
                <button
                  className="catalog-chip-remove"
                  onClick={() => {
                    setSearchQuery('');
                    setDebouncedSearch('');
                  }}
                  aria-label="Xóa từ khóa tìm kiếm"
                >
                  <X size={12} />
                </button>
              </span>
            )}

            {hasValidDateFilter && (
              <span className="catalog-chip-pill">
                Lịch thuê: {rentalStartDate} → {rentalDueDate}
                <button
                  className="catalog-chip-remove"
                  onClick={() => {
                    setRentalStartDate('');
                    setRentalDueDate('');
                    setCurrentPage(1);
                  }}
                  aria-label="Xóa bộ lọc ngày thuê"
                >
                  <X size={12} />
                </button>
              </span>
            )}

            <button className="catalog-chip-clear-all" onClick={resetFilters} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <RotateCcw size={12} />
              Xóa tất cả
            </button>
          </div>
        )}
      </div>

      {/* Main Catalog Content */}
      <div className="catalog-content-layout">
        {/* Left Sidebar Filter Panel */}
        <aside className="catalog-sidebar">
          <div
            className="catalog-sidebar-header"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          >
            <span className="catalog-sidebar-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <SlidersHorizontal size={16} className="catalog-sidebar-icon" />
              Bộ lọc tìm kiếm
            </span>
            {sidebarCollapsed ? (
              <ChevronDown size={16} className="catalog-collapse-arrow" />
            ) : (
              <ChevronUp size={16} className="catalog-collapse-arrow" />
            )}
          </div>

          {!sidebarCollapsed && (
            <>
              {/* Lọc theo lịch thuê (UC-30 / WBS E36) */}
              {activeTab !== 'sale' && (
                <div className="catalog-filter-group">
                  <div className="catalog-filter-heading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Calendar size={14} color="#C5A880" />
                      <span>Tìm theo ngày thuê</span>
                    </div>
                    {(rentalStartDate || rentalDueDate) && (
                      <button
                        type="button"
                        className="catalog-category-clear-btn"
                        onClick={() => {
                          setRentalStartDate('');
                          setRentalDueDate('');
                          setCurrentPage(1);
                        }}
                      >
                        Xóa
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <label htmlFor="catalog-start-date" style={{ fontSize: 11, color: '#6b7280', display: 'block', marginBottom: 4 }}>Ngày nhận</label>
                      <input
                        id="catalog-start-date"
                        type="date"
                        min={formatLocalDate(new Date())}
                        value={rentalStartDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRentalStartDate(val);
                          if (val && (!rentalDueDate || rentalDueDate < val)) {
                            setRentalDueDate(val);
                          }
                          setCurrentPage(1);
                        }}
                        style={{ width: '100%', padding: '6px 8px', borderRadius: 8, border: '1px solid #e5e0d8', fontSize: 12 }}
                      />
                    </div>
                    <div>
                      <label htmlFor="catalog-due-date" style={{ fontSize: 11, color: '#6b7280', display: 'block', marginBottom: 4 }}>Ngày trả</label>
                      <input
                        id="catalog-due-date"
                        type="date"
                        min={rentalStartDate || formatLocalDate(new Date())}
                        value={rentalDueDate}
                        onChange={(e) => {
                          setRentalDueDate(e.target.value);
                          setCurrentPage(1);
                        }}
                        style={{ width: '100%', padding: '6px 8px', borderRadius: 8, border: '1px solid #e5e0d8', fontSize: 12 }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* AI Try-on Toggle */}
              <div className="catalog-ai-box">
                <div>
                  <div className="catalog-ai-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Sparkles size={14} color="#C5A880" />
                    Hỗ trợ thử đồ AI
                  </div>
                  <div className="catalog-ai-desc">Chỉ hiển thị sản phẩm có thể thử đồ AI</div>
                </div>
                <label className="catalog-switch">
                  <input
                    type="checkbox"
                    checked={aiTryOnOnly}
                    onChange={(e) => setAiTryOnOnly(e.target.checked)}
                  />
                  <span className="catalog-slider"></span>
                </label>
              </div>

              {/* Category Filter from Backend */}
              <div className="catalog-filter-group">
                <div className="catalog-filter-heading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Sparkles size={14} color="#C5A880" />
                    <span>Danh mục</span>
                    {selectedCategories.length > 0 && (
                      <span className="catalog-category-badge">{selectedCategories.length}</span>
                    )}
                  </div>
                  {selectedCategories.length > 0 && (
                    <button
                      type="button"
                      className="catalog-category-clear-btn"
                      onClick={() => {
                        setSelectedCategories([]);
                        setCurrentPage(1);
                      }}
                    >
                      Bỏ chọn
                    </button>
                  )}
                </div>

                {/* Tìm kiếm nhanh danh mục */}
                {categoryItems.length > 6 && (
                  <div className="catalog-category-search-box">
                    <Search size={12} className="catalog-category-search-icon" />
                    <input
                      type="text"
                      className="catalog-category-search-input"
                      placeholder="Tìm nhanh danh mục..."
                      value={categorySearchQuery}
                      onChange={(e) => setCategorySearchQuery(e.target.value)}
                    />
                    {categorySearchQuery && (
                      <button
                        type="button"
                        className="catalog-category-search-clear"
                        onClick={() => setCategorySearchQuery('')}
                        aria-label="Xóa tìm kiếm danh mục"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                )}

                {/* Danh sách danh mục gọn gàng (cuộn mượt max-height khi mở rộng) */}
                <div className={`catalog-checkbox-list ${showAllCategories || categorySearchQuery.trim() ? 'catalog-checkbox-scrollable' : ''}`}>
                  {visibleCategories.length > 0 ? (
                    visibleCategories.map((cat) => (
                      <label key={cat.name} className="catalog-checkbox-label">
                        <div className="catalog-checkbox-left">
                          <input
                            type="checkbox"
                            className="catalog-checkbox-input"
                            checked={selectedCategories.includes(cat.name)}
                            onChange={() => toggleCategory(cat.name)}
                          />
                          <span className={selectedCategories.includes(cat.name) ? 'catalog-checkbox-text-active' : ''}>
                            {cat.name}
                          </span>
                        </div>
                      </label>
                    ))
                  ) : (
                    <div className="catalog-category-no-result">Không tìm thấy danh mục phù hợp</div>
                  )}
                </div>

                {/* Nút Xem thêm / Thu gọn */}
                {categoryItems.length > 6 && !categorySearchQuery.trim() && (
                  <button
                    type="button"
                    className="catalog-category-toggle-btn"
                    onClick={() => setShowAllCategories(!showAllCategories)}
                  >
                    {showAllCategories ? (
                      <>
                        <span>Thu gọn</span>
                        <ChevronUp size={13} />
                      </>
                    ) : (
                      <>
                        <span>Xem thêm ({categoryItems.length - 6} danh mục)</span>
                        <ChevronDown size={13} />
                      </>
                    )}
                  </button>
                )}
              </div>

              {/* Price Filter */}
              <div className="catalog-filter-group">
                <div className="catalog-filter-heading" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Tag size={14} />
                  Khoảng giá
                </div>
                <div className="catalog-price-inputs">
                  <select
                    className="catalog-price-select"
                    value={minPrice}
                    onChange={(e) => setMinPrice(Number(e.target.value))}
                  >
                    <option value={100000}>Từ 100.000 đ</option>
                    <option value={200000}>Từ 200.000 đ</option>
                    <option value={500000}>Từ 500.000 đ</option>
                    <option value={1000000}>Từ 1.000.000 đ</option>
                  </select>
                  <select
                    className="catalog-price-select"
                    value={maxPrice}
                    onChange={(e) => setMaxPrice(Number(e.target.value))}
                  >
                    <option value={1000000}>Đến 1.000.000 đ</option>
                    <option value={2000000}>Đến 2.000.000 đ</option>
                    <option value={5000000}>Đến 5.000.000 đ</option>
                    <option value={10000000}>Đến 10.000.000 đ</option>
                    <option value={50000000}>Đến 50.000.000 đ</option>
                  </select>
                </div>
                <input
                  type="range"
                  className="catalog-range-slider"
                  min="100000"
                  max="10000000"
                  step="100000"
                  value={maxPrice}
                  onChange={(e) => setMaxPrice(Number(e.target.value))}
                />
              </div>


              {/* Color Filter */}
              {/* <div className="catalog-filter-group">
                <div className="catalog-filter-heading" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Palette size={14} />
                  Màu sắc
                </div>
                <div className="catalog-color-grid">
                  {COLOR_SWATCHES.map((clr) => {
                    const isSelected = selectedColors.includes(clr.key);
                    return (
                      <div
                        key={clr.key}
                        className={`catalog-color-dot ${isSelected ? 'active' : ''} ${clr.border ? 'border-gray' : ''
                          }`}
                        style={{ backgroundColor: clr.code }}
                        title={clr.name}
                        onClick={() => toggleColor(clr.key)}
                      >
                        {isSelected && (
                          <Check
                            size={10}
                            color={clr.code === '#F9FAFB' ? '#111827' : '#ffffff'}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div> */}




              {/* Reset Filter Button */}
              <button className="catalog-clear-btn" onClick={resetFilters} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <RotateCcw size={14} />
                Xóa bộ lọc
              </button>
            </>
          )}
        </aside>

        {/* Right Product Grid */}
        <div className={`catalog-products-column ${isFiltering ? 'is-filtering' : ''}`}>
          {isFiltering && (
            <div className="catalog-filtering-bar">
              <div className="catalog-filtering-spinner" />
              <span>Đang cập nhật danh sách...</span>
            </div>
          )}

          {initialLoading ? (
            <div className="catalog-grid-4cols">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="product-card-skeleton">
                  <div className="skeleton-img"></div>
                  <div className="skeleton-text long"></div>
                  <div className="skeleton-text short"></div>
                  <div className="skeleton-text short"></div>
                </div>
              ))}
            </div>
          ) : errorMsg ? (
            <div className="catalog-empty-state">
              <AlertTriangle size={36} style={{ color: '#dc2626' }} className="catalog-empty-icon" />
              <div className="catalog-empty-title">Không thể tải dữ liệu từ máy chủ</div>
              <p className="catalog-empty-desc">{errorMsg}</p>
              <button className="catalog-tab-btn active" onClick={() => fetchProducts(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <RotateCcw size={14} />
                Thử lại
              </button>
            </div>
          ) : products.length === 0 ? (
            <div className="catalog-empty-state">
              <Sparkles size={36} color="#A1A1AA" className="catalog-empty-icon" />
              <div className="catalog-empty-title">Không tìm thấy sản phẩm trong cơ sở dữ liệu</div>
              <p className="catalog-empty-desc">
                Không có sản phẩm nào khớp với tiêu chí lọc hiện tại của bạn.
              </p>
              <button className="catalog-tab-btn active" onClick={resetFilters}>
                Khôi phục bộ lọc
              </button>
            </div>
          ) : (
            <div className="catalog-grid-4cols">
              {products.map((item) => {
                const hasRentalPrice = Boolean(
                  (item.rentalPricePer3Days && item.rentalPricePer3Days > 0) ||
                  (item.rentalPricePerDay && item.rentalPricePerDay > 0)
                );
                const hasSalePrice = Boolean(item.salePrice && item.salePrice > 0);

                let isBoth = false;
                let isSale = false;
                let isRental = false;

                if (activeTab === 'rental') {
                  isRental = true;
                } else if (activeTab === 'sale') {
                  isSale = true;
                } else {
                  isBoth = item.tag === 'both' || (item.tag !== 'rental' && item.tag !== 'sale' && hasRentalPrice && hasSalePrice);
                  isSale = !isBoth && (item.tag === 'sale' || (hasSalePrice && !hasRentalPrice));
                  isRental = !isBoth && !isSale;
                }

                let badgeText = 'Cho thuê';
                let badgeClass = 'badge-rental';
                if (isBoth) {
                  badgeText = 'Thuê & Mua';
                  badgeClass = 'badge-both';
                } else if (isSale) {
                  badgeText = 'Mua sản phẩm';
                  badgeClass = 'badge-sale';
                }

                const rentalPriceNumber =
                  item.rentalPricePer3Days || (item.rentalPricePerDay ? item.rentalPricePerDay * 3 : 0);
                const salePriceNumber = item.salePrice || 0;

                let priceNumber = 0;
                let priceUnit = '';
                if (isBoth) {
                  priceNumber = rentalPriceNumber > 0 ? rentalPriceNumber : salePriceNumber;
                  priceUnit = rentalPriceNumber > 0 ? '/ 3 ngày' : '';
                } else if (isSale) {
                  priceNumber = salePriceNumber;
                  priceUnit = '';
                } else {
                  priceNumber = rentalPriceNumber;
                  priceUnit = rentalPriceNumber > 0 ? '/ 3 ngày' : '';
                }

                const priceMain = priceNumber > 0 ? formatVND(priceNumber) : 'Liên hệ';
                const isFavorited = favorites.includes(item._id || item.productCode);
                const mainImage =
                  item.images && item.images.length > 0 && item.images[0]
                    ? item.images[0]
                    : item.image || '';

                const conditionLabels = {
                  new_99: 'Mới 99%',
                  new: 'Mới 100%',
                  very_good: 'Rất tốt',
                  good: 'Tốt',
                };
                const conditionText = item.condition
                  ? conditionLabels[item.condition] || item.condition
                  : null;

                return (
                  <Link
                    key={item._id || item.productCode || item.sku}
                    to={`/product/${item._id || item.productCode || item.sku}`}
                    className="modern-product-card"
                  >
                    <div className="card-media-box">
                      {/* Type Badge */}
                      <span className={`product-type-badge ${badgeClass}`}>
                        {badgeText}
                      </span>

                      {/* Favorite Button (role button to prevent nested <a> issues) */}
                      <div
                        role="button"
                        tabIndex={0}
                        className={`card-heart-btn ${isFavorited ? 'favorited' : ''}`}
                        onClick={(e) => toggleFavorite(e, item._id || item.productCode)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            toggleFavorite(e, item._id || item.productCode);
                          }
                        }}
                        title={isFavorited ? 'Bỏ thích' : 'Yêu thích'}
                        aria-label="Lưu vào yêu thích"
                      >
                        <Heart
                          size={15}
                          fill={isFavorited ? '#C5A880' : 'none'}
                          color={isFavorited ? '#C5A880' : '#71717A'}
                        />
                      </div>

                      {/* Product Image */}
                      {mainImage ? (
                        <img
                          src={productThumbnail(mainImage)}
                          srcSet={productThumbnail(mainImage) !== mainImage ? `${productThumbnail(mainImage)} 400w, ${productThumbnail(mainImage, 800)} 800w` : undefined}
                          sizes="(max-width: 640px) 50vw, (max-width: 1200px) 33vw, 25vw"
                          loading="lazy"
                          decoding="async"
                          width="400"
                          height="533"
                          alt={item.name}
                          className="product-card-img"
                          onError={(e) => {
                            e.target.style.display = 'none';
                            const fallback = e.target.parentElement.querySelector('.product-card-placeholder-box');
                            if (fallback) fallback.style.display = 'flex';
                          }}
                        />
                      ) : null}
                      <div
                        className="product-card-placeholder-box"
                        style={{ display: mainImage ? 'none' : 'flex' }}
                      >
                        <Sparkles size={24} color="#D1D5DB" />
                      </div>
                    </div>

                    <div className="card-info-box">
                      {/* Title */}
                      <h3 className="card-product-name" title={item.name}>
                        {item.name}
                      </h3>

                      {/* Rating & Stock */}
                      <div className="card-meta-line">
                        {item.rating > 0 ? (
                          <>
                            <Star size={12} fill="#F59E0B" color="#F59E0B" className="rating-star" />
                            <span className="rating-score">{item.rating}</span>
                            {item.reviewsCount > 0 && <span>({item.reviewsCount})</span>}
                            <span className="meta-separator">•</span>
                          </>
                        ) : null}
                        {/* TASK-011 & TASK-012: số khả dụng lấy từ API; hiển thị Sắp có hàng khi có restock request */}
                        {(() => {
                          const availableQty = Math.max(0, Number(item.quantityAvailable ?? 0) || 0);
                          const isRestockPending = Boolean(item.restockRequestedAt);
                          if (availableQty > 0) {
                            return (
                              <span className="stock-indicator">
                                <span className="stock-dot"></span>
                                <span>Còn hàng ({availableQty})</span>
                              </span>
                            );
                          }
                          if (isRestockPending) {
                            return (
                              <span className="stock-indicator">
                                <span className="stock-dot" style={{ backgroundColor: '#3B82F6' }}></span>
                                <span style={{ color: '#2563EB', fontWeight: 500 }}>Sắp có hàng</span>
                              </span>
                            );
                          }
                          return (
                            <span className="stock-indicator">
                              <span className="stock-dot out-of-stock"></span>
                              <span>Hết hàng</span>
                            </span>
                          );
                        })()}
                      </div>

                      {/* Price */}
                      <div className="card-pricing-line">
                        <span className="price-main">{priceMain}</span>
                        {priceUnit && <span className="price-unit">{priceUnit}</span>}
                        {isBoth && salePriceNumber > 0 && rentalPriceNumber > 0 && (
                          <span
                            className="card-sale-price-hint"
                            style={{
                              fontSize: '11px',
                              color: '#854d0e',
                              background: '#fef3c7',
                              padding: '2px 6px',
                              borderRadius: '4px',
                              marginLeft: '6px',
                              fontWeight: 500,
                            }}
                          >
                            Mua: {formatVND(salePriceNumber)}
                          </span>
                        )}
                      </div>

                      {/* Attributes: 2 gọn gàng đồng nhất */}
                      <div className="card-attributes-list">
                        <div className="card-attr-row card-branch-row" title={item.branchAddress || item.branchName || 'Toàn hệ thống Vestora'}>
                          <MapPin size={12} style={{ color: '#e11d48', marginRight: '4px', flexShrink: 0 }} />
                          <span className="card-branch-text">{item.branchName || item.branchAddress || 'Chi nhánh Vestora'}</span>
                        </div>
                        <div className="card-attr-row card-secondary-attr">
                          {item.sizes && item.sizes.length > 0 ? (
                            <span>Size: <strong>{item.sizes.slice(0, 4).join(', ')}</strong></span>
                          ) : item.brand ? (
                            <span>Thương hiệu: <strong>{item.brand}</strong></span>
                          ) : conditionText ? (
                            <span>Tình trạng: <strong>{conditionText}</strong></span>
                          ) : (
                            <span>Thời trang cao cấp</span>
                          )}
                        </div>
                      </div>

                      {/* Action Button */}
                      <span className="card-action-btn">Xem chi tiết</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {pagination.totalPages > 1 && (
            <div className="catalog-pagination-row">
              <button
                className="catalog-page-btn"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Trang trước"
              >
                <ChevronLeft size={16} />
              </button>

              {(() => {
                const totalP = pagination.totalPages;
                let pages = [];
                if (totalP <= 7) {
                  pages = Array.from({ length: totalP }, (_, i) => i + 1);
                } else {
                  if (currentPage <= 4) {
                    pages = [1, 2, 3, 4, 5, '...', totalP];
                  } else if (currentPage >= totalP - 3) {
                    pages = [1, '...', totalP - 4, totalP - 3, totalP - 2, totalP - 1, totalP];
                  } else {
                    pages = [1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalP];
                  }
                }
                return pages.map((item, idx) => {
                  if (item === '...') {
                    return (
                      <span key={`dots-${idx}`} className="catalog-pagination-dots" style={{ padding: '0 6px', color: '#9ca3af', userSelect: 'none' }}>
                        ...
                      </span>
                    );
                  }
                  return (
                    <button
                      key={item}
                      className={`catalog-page-btn ${currentPage === item ? 'active' : ''}`}
                      onClick={() => setCurrentPage(item)}
                    >
                      {item}
                    </button>
                  );
                });
              })()}

              <button
                className="catalog-page-btn"
                disabled={currentPage >= pagination.totalPages}
                onClick={() => setCurrentPage((p) => Math.min(pagination.totalPages, p + 1))}
                aria-label="Trang tiếp"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Trust & Value Proposition Footer Bar */}
      <div className="catalog-trust-bar">
        <div className="catalog-trust-item">
          <div className="catalog-trust-icon-box">
            <ShieldCheck size={22} color="#C5A880" />
          </div>
          <div>
            <h4 className="catalog-trust-title">Sản phẩm được kiểm duyệt</h4>
            <p className="catalog-trust-desc">Đảm bảo chất lượng, nguồn gốc rõ ràng</p>
          </div>
        </div>

        <div className="catalog-trust-item">
          <div className="catalog-trust-icon-box">
            <CreditCard size={22} color="#C5A880" />
          </div>
          <div>
            <h4 className="catalog-trust-title">Thanh toán an toàn</h4>
            <p className="catalog-trust-desc">Bảo mật thông tin, linh hoạt phương thức</p>
          </div>
        </div>

        <div className="catalog-trust-item">
          <div className="catalog-trust-icon-box">
            <Headphones size={22} color="#C5A880" />
          </div>
          <div>
            <h4 className="catalog-trust-title">Hỗ trợ khách hàng</h4>
            <p className="catalog-trust-desc">Tư vấn 24/7, luôn đồng hành cùng bạn</p>
          </div>
        </div>
      </div>

      <Footer />
    </div>
  );
}
