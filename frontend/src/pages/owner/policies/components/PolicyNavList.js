import React, { memo, useCallback, useMemo } from 'react';
import { Plus, Check, Layers } from 'lucide-react';

/**
 * [UC-15] Danh sách điều hướng các tab chính sách kinh doanh bên cột trái của trang Cấu hình Chính sách (Shop Owner).
 * - Chức năng: Hiển thị số lượng chính sách, trạng thái BẬT/ẨN, dấu kiểm tra đã có nội dung và hỗ trợ chuyển tab bằng phím mũi tên, Home/End.
 * - Bước tiếp theo: Khi chọn mục -> gọi onSelectId(itemId) để PolicyEditorCard hiển thị nội dung tương ứng; bấm nút thêm -> gọi onOpenCreateModal() mở CreatePolicyModal.
 */
function PolicyNavList({
  policies = [],
  activeId,
  onSelectId,
  onOpenCreateModal,
  disabled = false,
}) {
  const list = useMemo(() => (Array.isArray(policies) ? policies : []), [policies]);

  // Hỗ trợ di chuyển vòng tròn giữa các tab chính sách bằng phím mũi tên Lên/Xuống/Trái/Phải và Home/End.
  const handleKeyDown = useCallback(
    (e, currentIndex) => {
      const total = list.length;
      if (disabled || total === 0) return;

      let nextIndex = null;

      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        nextIndex = (currentIndex + 1) % total;
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        nextIndex = (currentIndex - 1 + total) % total;
      } else if (e.key === 'Home') {
        e.preventDefault();
        nextIndex = 0;
      } else if (e.key === 'End') {
        e.preventDefault();
        nextIndex = total - 1;
      }

      // Chuyển tab đang chọn và tự động đưa tiêu điểm bàn phím (focus) vào nút tab mới.
      if (nextIndex !== null) {
        const nextId = list[nextIndex]._id;
        onSelectId(nextId);
        const nextButton = document.getElementById(`policy-tab-${nextId}`);
        if (nextButton) {
          nextButton.focus();
        }
      }
    },
    [disabled, list, onSelectId]
  );

  return (
    <nav className="policy-nav-card" aria-label="Điều hướng danh mục chính sách chuỗi">
      <div className="policy-nav-header">
        <span className="d-flex align-items-center gap-2">
          <Layers size={13} className="text-gold" aria-hidden="true" />
          <span>Danh Mục Chính Sách</span>
        </span>
        <span className="policy-nav-count-badge">
          {list.length} MỤC
        </span>
      </div>

      <div
        className="policy-nav-list"
        role="tablist"
        aria-orientation="vertical"
        aria-label="Danh mục các chính sách kinh doanh toàn chuỗi"
      >
        {list.map((item, idx) => {
          const itemId = item._id;
          const isSelected = activeId === itemId;
          const isItemActive = item.isActive !== false;
          const isFilled = Boolean(item.title && item.content);
          const displayTitle = item.title || `Chính sách ${idx + 1}`;
          const displaySummary = item.summary || 'Chính sách vận hành áp dụng toàn chuỗi';

          return (
            <button
              key={itemId}
              id={`policy-tab-${itemId}`}
              role="tab"
              type="button"
              tabIndex={isSelected ? 0 : -1}
              aria-selected={isSelected}
              aria-controls={`policy-tabpanel-${itemId}`}
              onClick={() => onSelectId(itemId)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              disabled={disabled}
              className={`policy-nav-item ${isSelected ? 'active' : ''}`}
            >
              <div className="policy-nav-icon-wrapper">
                <span className="policy-nav-index">{String(idx + 1).padStart(2, '0')}</span>
              </div>

              <div className="policy-nav-body">
                <div className="policy-nav-label-row">
                  <span className="policy-nav-label">
                    {displayTitle}
                  </span>

                  <div className="d-flex align-items-center gap-1">
                    {isFilled ? (
                      <span className="policy-nav-check-badge" title="Đã có nội dung chi tiết">
                        <Check size={11} strokeWidth={3} />
                      </span>
                    ) : null}
                    <span
                      className={`policy-nav-status ${isItemActive ? 'active' : 'inactive'}`}
                      aria-label={`Trạng thái: ${isItemActive ? 'Đang kích hoạt' : 'Tạm ẩn'}`}
                    >
                      {isItemActive ? 'BẬT' : 'ẨN'}
                    </span>
                  </div>
                </div>

                <p className="policy-nav-desc">
                  {displaySummary}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Nút Tạo Chính Sách Mới (Shop Owner) */}
      <button
        type="button"
        className="btn-add-policy"
        onClick={onOpenCreateModal}
        disabled={disabled}
        title="Thêm một chính sách kinh doanh mới cho chuỗi"
      >
        <Plus size={16} />
        <span>Thêm Chính Sách Mới</span>
      </button>
    </nav>
  );
}

export default memo(PolicyNavList);
