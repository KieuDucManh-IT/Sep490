import React from 'react';
import { Spinner } from 'react-bootstrap';
import { RotateCcw, Save, Check } from 'lucide-react';

/**
 * [UC-13] Thanh tác vụ nổi cuối trang Cài đặt gian hàng (Shop Owner).
 * - Chức năng: Hiển thị trạng thái thay đổi dữ liệu (isDirty) cùng nút Hoàn tác (onReset) và Lưu thay đổi (submit form).
 * - Bước tiếp theo: Submit form sẽ kích hoạt handleSubmit trong useShopSettingsForm() gọi PUT /api/shops/:shopId/info.
 */
export default function ShopSettingsActionBar({ isDirty, saving, onReset }) {
  return (
    <div className="settings-action-bar">
      {/* Bên trái: Nhãn báo hiệu trạng thái dữ liệu chưa lưu */}
      <div className="d-flex align-items-center gap-2">
        {isDirty ? (
          <span className="settings-dirty-badge">
            <span className="settings-dirty-dot" />
            Có thay đổi chưa lưu
          </span>
        ) : (
          <span className="settings-clean-badge">
            <Check size={13} className="text-emerald-500" />
            Dữ liệu đã đồng bộ
          </span>
        )}
      </div>

      {/* Bên phải: Nút hoàn tác và nút lưu thay đổi */}
      <div className="d-flex align-items-center gap-2">
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary d-inline-flex align-items-center gap-1 settings-btn-reset"
          onClick={onReset}
          disabled={!isDirty || saving}
        >
          <RotateCcw size={14} />
          <span>Hoàn Tác</span>
        </button>

        <button
          type="submit"
          className="btn btn-sm btn-dark d-inline-flex align-items-center gap-1 settings-btn-save"
          disabled={saving || !isDirty}
        >
          {saving ? (
            <>
              <Spinner size="sm" animation="border" className="me-1" />
              <span>Đang lưu...</span>
            </>
          ) : (
            <>
              <Save size={14} />
              <span>Lưu Thay Đổi</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
