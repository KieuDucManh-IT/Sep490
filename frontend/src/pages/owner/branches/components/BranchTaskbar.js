import React, { useMemo } from 'react';
import { Search, RefreshCw, Plus } from 'lucide-react';
import SearchableSelect from '../../../../components/SearchableSelect';
import { FALLBACK_PROVINCES } from '../utils/branchConstants';

/**
 * [UC-13] Thanh công cụ tìm kiếm, lọc và thao tác nhanh trên trang Quản lý mạng lưới chi nhánh (Shop Owner).
 * - Chức năng: Lọc danh sách chi nhánh theo từ khóa (tên/địa chỉ/SĐT/quản lý), theo Tỉnh/Thành (combobox SearchableSelect dùng danh mục GHN v3),
 *   theo trạng thái (ACTIVE/SUSPENDED), kèm nút làm mới (gọi lại GET /api/shops & /api/shops/managers) và nút mở modal tạo chi nhánh mới.
 * - Bước tiếp theo: Truyền sự kiện thay đổi bộ lọc về state ở OwnerBranchesPage để useBranchesData tính toán lại danh sách hiển thị.
 */
export default function BranchTaskbar({
  searchTerm,
  onSearchChange,
  selectedCity,
  onCityChange,
  selectedStatus,
  onStatusChange,
  onRefresh,
  onOpenCreateModal,
  provinces = [],
  loadingProvinces = false,
}) {
  const provinceOptions = useMemo(() => {
    const source =
      provinces && provinces.length > 0
        ? provinces
        : !loadingProvinces
          ? FALLBACK_PROVINCES
          : [];

    return source.map((province) => ({
      value: province.name,
      label: province.name,
      name: province.name,
      code: province.code || String(province.provinceId || province._id || ''),
      provinceId: province.provinceId ?? province._id,
    }));
  }, [provinces, loadingProvinces]);

  return (
    <div className="unified-branches-taskbar">
      <div className="taskbar-actions-group">
        <div className="taskbar-search-wrapper">
          <Search size={14} className="taskbar-search-icon" />
          <input
            type="text"
            className="taskbar-search-input"
            placeholder="Tìm theo tên, địa chỉ, hotline, quản lý..."
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {searchTerm.length > 0 && (
            <button
              type="button"
              className="taskbar-clear-search"
              onClick={() => onSearchChange('')}
              title="Xóa tìm kiếm"
            >
              ✕
            </button>
          )}
        </div>

        <div className="taskbar-city-select-wrap">
          <SearchableSelect
            id="taskbar-city-filter"
            options={provinceOptions}
            value={selectedCity === 'ALL' ? '' : selectedCity}
            onChange={(val) => onCityChange(val || 'ALL')}
            placeholder={loadingProvinces ? 'Đang tải Tỉnh / TP...' : 'Tất cả Tỉnh / TP'}
            searchPlaceholder="Gõ tìm nhanh Tỉnh / Thành phố..."
            clearLabel="Tất cả Tỉnh / TP"
            allowClear
            disabled={loadingProvinces && provinceOptions.length === 0}
          />
        </div>

        <div className="taskbar-status-segmented">
          <button
            type="button"
            className={`taskbar-status-btn ${selectedStatus === 'ALL' ? 'active' : ''}`}
            onClick={() => onStatusChange('ALL')}
          >
            Tất cả
          </button>
          <button
            type="button"
            className={`taskbar-status-btn ${selectedStatus === 'ACTIVE' ? 'active' : ''}`}
            onClick={() => onStatusChange('ACTIVE')}
          >
            Đang hoạt động
          </button>
          <button
            type="button"
            className={`taskbar-status-btn ${selectedStatus === 'SUSPENDED' ? 'active' : ''}`}
            onClick={() => onStatusChange('SUSPENDED')}
          >
            Tạm ngưng
          </button>
        </div>

        <button
          type="button"
          className="taskbar-refresh-btn"
          onClick={onRefresh}
          title="Làm mới danh sách"
        >
          <RefreshCw size={14} />
        </button>
      </div>

      <div>
        <button
          type="button"
          className="taskbar-add-btn"
          onClick={onOpenCreateModal}
        >
          <Plus size={15} />
          <span>Thêm Chi Nhánh Mới</span>
        </button>
      </div>
    </div>
  );
}

