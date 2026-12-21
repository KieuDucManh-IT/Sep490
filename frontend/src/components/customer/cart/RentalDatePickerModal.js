/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-005
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-009
 * @ears .sdd/features/shopping-cart/SPEC.md#NFR-UX-01
 * Custom Haute Couture Modal for Modifying Rental Dates (Zero-Native Dialogs)
 */

import React, { useState } from 'react';
import { Calendar, AlertCircle, X, Check } from 'lucide-react';
import {
  validateRentalDates,
  calculateRentalLineTotals,
  formatCurrencyVND,
} from '../../../services/cart/cartCalculations';
import RentalDatePicker, { useRentalDateLimits } from './rental-date-picker';
import './CartComponents.css';

export default function RentalDatePickerModal({
  isOpen,
  item,
  onSave,
  onCancel,
}) {
  if (!isOpen || !item) return null;
  return <RentalDateForm key={item.cartItemId} item={item} onSave={onSave} onCancel={onCancel} />;
}

function RentalDateForm({ item, onSave, onCancel }) {
  const limits = useRentalDateLimits();
  // Giữ nguyên ngày cũ để khách thấy và sửa lịch đã hết hạn, không tự dời đơn sang ngày mai.
  const [startDate, setStartDate] = useState(item.startDate?.split('T')[0] || limits.minStart);
  const [dueDate, setDueDate] = useState(item.dueDate?.split('T')[0] || startDate);

  const validation = validateRentalDates(startDate, dueDate, limits);
  const lineTotals = validation.isValid
    ? calculateRentalLineTotals(item.rentalPricePerDay, item.depositAmount, validation.rentalDays, item.quantity)
    : null;

  const handleStartDateChange = (newStart) => {
    setStartDate(newStart);
    if (newStart > dueDate) setDueDate(newStart);
  };

  const handleSave = () => {
    // Kiểm lại theo ngày hiện tại vì khách có thể mở hộp thoại từ trước nửa đêm.
    if (lineTotals?.ok && validateRentalDates(startDate, dueDate).isValid) onSave(startDate, dueDate);
  };

  return (
    <div
      className="vestora-cart-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rental-date-picker-title"
      onClick={onCancel}
    >
      <div
        className="vestora-cart-modal-container"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="vestora-cart-modal-header">
          <div className="vestora-cart-modal-header-icon">
            <Calendar size={20} color="#96723D" />
            <h3 id="rental-date-picker-title" className="vestora-cart-modal-title">
              Thay đổi thời gian thuê
            </h3>
          </div>
          <button
            type="button"
            className="vestora-cart-modal-close-btn"
            onClick={onCancel}
            aria-label="Đóng hộp thoại"
          >
            <X size={18} />
          </button>
        </div>

        <div className="vestora-cart-modal-body">
          <div className="vestora-cart-modal-product-name" style={{ marginBottom: 12 }}>
            {item.name}
          </div>

          <RentalDatePicker prefix="cart-rental" startDate={startDate} dueDate={dueDate}
            limits={limits} validation={validation} onStartChange={handleStartDateChange} onDueChange={setDueDate} />
          {lineTotals && !lineTotals.ok && (
            <div className="vestora-date-error-msg">
              <AlertCircle size={14} />
              <span role="alert">{lineTotals.errorMessage}</span>
            </div>
          )}

          <div className="vestora-date-summary-box">
            <div className="vestora-date-summary-row">
              <span>Thời gian thuê tính toán:</span>
              <strong>{lineTotals?.ok ? validation.rentalDays : 'Không hợp lệ'}</strong>
            </div>
            <div className="vestora-date-summary-row">
              <span>Đơn giá thuê:</span>
              <span>{formatCurrencyVND(item.rentalPricePerDay)}/ngày</span>
            </div>
            <div className="vestora-date-summary-row">
              <span>Thành tiền thuê ({item.quantity} sản phẩm):</span>
              <strong>{formatCurrencyVND(lineTotals?.lineRentalFee ?? null)}</strong>
            </div>
            <div className="vestora-date-summary-row">
              <span>Tiền cọc bảo hiểm (hoàn lại):</span>
              <span style={{ color: '#96723D' }}>{formatCurrencyVND(lineTotals?.lineDeposit ?? null)}</span>
            </div>
          </div>
        </div>

        <div className="vestora-cart-modal-footer">
          <button
            type="button"
            className="vestora-cart-btn-secondary"
            onClick={onCancel}
          >
            Đóng
          </button>
          <button
            type="button"
            className="vestora-cart-btn-primary"
            onClick={handleSave}
            disabled={!lineTotals?.ok}
          >
            <Check size={16} />
            Cập nhật ngày thuê
          </button>
        </div>
      </div>
    </div>
  );
}
