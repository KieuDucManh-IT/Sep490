import React, { useEffect, useState } from 'react';
import { addCalendarDays, rentalDateLimits, rentalToday } from '../../../services/cart/cartCalculations';
import { MAX_RENTAL_DAYS } from '../../../services/cart/cartTypes';
import './rental-date-picker.css';

export function useRentalDateLimits() {
  const [today, setToday] = useState(rentalToday);
  const limits = rentalDateLimits(today);
  useEffect(() => {
    const refresh = () => setToday(rentalToday());
    // Đổi giới hạn lúc 0 giờ Việt Nam. Khi quay lại tab đang ngủ, cập nhật cả khi bộ hẹn giờ bị trì hoãn.
    const midnight = Date.parse(`${limits.minStart}T00:00:00+07:00`);
    const timer = window.setTimeout(refresh, Math.max(0, midnight - Date.now()));
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [limits.minStart]);
  return limits;
}

function DateField({ id, label, value, min, max, disabled, onChange, error }) {
  return (
    <div className="rental-dates__field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="date" value={value} min={min} max={max} disabled={disabled}
        onChange={event => onChange(event.target.value)} aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined} />
      {error && <span role="alert" id={`${id}-error`} className="rental-dates__error">{error}</span>}
    </div>
  );
}

export default function RentalDatePicker({ prefix, startDate, dueDate, limits, validation, onStartChange, onDueChange }) {
  const invalidStart = validation.field === 'startDate';
  return (
    <div className="rental-dates">
      <DateField id={`${prefix}-start-date`} label="Ngày nhận trang phục" value={startDate}
        min={limits.minStart} max={limits.maxStart} onChange={onStartChange}
        error={invalidStart && validation.errorMessage} />
      <DateField id={`${prefix}-due-date`} label="Ngày trả trang phục" value={dueDate}
        min={startDate || limits.minStart} max={addCalendarDays(startDate, MAX_RENTAL_DAYS) || undefined}
        disabled={invalidStart} onChange={onDueChange} error={validation.field === 'dueDate' && validation.errorMessage} />
    </div>
  );
}
