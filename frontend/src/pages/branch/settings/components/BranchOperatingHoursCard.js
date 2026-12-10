import React from 'react';
import { Form } from 'react-bootstrap';
import { Clock } from 'lucide-react';
import OpeningHoursInput from '../../../../components/OpeningHoursInput';

/**
 * [UC-12] Card cấu hình trạng thái vận hành (Đang mở / Tạm đóng -> ACTIVE / SUSPENDED) và khung giờ đón khách hàng tuần.
 * - Không gọi API trực tiếp; thay đổi được đẩy qua onFieldChange('isOpen' | 'openingHours', ...) về useBranchSettingsForm().
 */
export default function BranchOperatingHoursCard({
  formData,
  formErrors,
  canToggleStatus = true,
  onFieldChange,
}) {
  const isActive = Boolean(formData.isOpen);

  return (
    <div className="branch-settings-card">
      <div className="branch-card-header">
        <div className="branch-card-icon-wrap">
          <Clock size={20} />
        </div>
        <div>
          <h5 className="branch-card-title">
            Lịch Hoạt Động & Tiếp Khách
          </h5>
          <div className="branch-card-subtitle">
            Quy định khung giờ phục vụ và trạng thái nhận khách hẹn thử đồ tại cửa hàng
          </div>
        </div>
      </div>

      {/* Thẻ công tắc bật/tắt trạng thái mở cửa tiếp khách */}
      <div
        className={`branch-status-switch-card ${isActive ? 'open' : 'closed'}`}
      >
        <div className="d-flex align-items-center justify-content-between gap-3">
          <div>
            <div className="branch-status-switch-title">
              {isActive
                ? '● ĐANG MỞ CỬA PHỤC VỤ KHÁCH HÀNG'
                : '● TẠM ĐÓNG CỬA CỬA HÀNG'}
            </div>
            <div className="branch-status-switch-desc">
              {!canToggleStatus
                ? 'Chi nhánh đang chờ xét duyệt hoặc đã bị từ chối nên chưa thể thay đổi trạng thái mở cửa.'
                : isActive
                ? 'Khách hàng có thể tìm thấy cửa hàng trên ứng dụng và đặt lịch hẹn thử đồ trực tiếp.'
                : 'Tạm dừng đón khách trực tiếp (ví dụ: đang nâng cấp nội thất, kiểm kê hoặc nghỉ lễ).'}
            </div>
          </div>
          <Form.Check
            type="switch"
            id="branch-operational-switch"
            className="branch-status-switch"
            checked={formData.isOpen}
            disabled={!canToggleStatus}
            onChange={(e) => onFieldChange('isOpen', e.target.checked)}
            title={canToggleStatus ? 'Bật/Tắt trạng thái mở cửa đón khách' : 'Không thể đổi trạng thái khi đang chờ duyệt hoặc bị từ chối'}
          />
        </div>
      </div>

      {/* Bộ chọn khung giờ mở/đóng cửa theo ngày trong tuần */}
      <div id="branchOpeningHours">
        <OpeningHoursInput
          value={formData.openingHours}
          onChange={(val) => onFieldChange('openingHours', val)}
          isInvalid={Boolean(formErrors.openingHours)}
          errorMessage={formErrors.openingHours}
        />
      </div>
    </div>
  );
}
