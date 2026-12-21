import React from 'react';
import { FileText, MapPin } from 'lucide-react';
import GhnAddressSelector from '../../common/GhnAddressSelector';
import { CheckoutError, CheckoutSection } from './CheckoutLayout';

// Hai trang dùng chung trường nhập; trang cha quản lý dữ liệu hồ sơ và những thay đổi cần xác nhận lại.
export default function CheckoutShippingAddress({ address, onChange, onDivisionsChange, rental = false, loading, error }) {
  return (
    <CheckoutSection icon={MapPin} title={rental ? 'Địa chỉ nhận trang phục' : 'Địa chỉ nhận hàng'}>
      <p className="checkout__muted">
        {rental ? 'Vestora sẽ giao trang phục đến tận nơi theo địa chỉ này trước ngày bắt đầu thuê.'
          : 'Vestora sẽ giao hàng tiêu chuẩn tận nơi theo địa chỉ này.'}
      </p>
      {loading && <p role="status" className="checkout__muted">Đang tải thông tin người nhận từ hồ sơ...</p>}
      <CheckoutError message={error} />
      <div className="checkout__fields">
        <div className="checkout__contact-fields">
          <label className="checkout__field">
            Họ và tên người nhận *
            <input type="text" required value={address.receiverName} placeholder="Ví dụ: Nguyễn Văn A"
              onChange={event => onChange('receiverName', event.target.value)} />
          </label>
          <label className="checkout__field">
            Số điện thoại liên hệ *
            <input type="tel" inputMode="numeric" required maxLength={rental ? 10 : undefined}
              value={address.phone} placeholder={rental ? 'Ví dụ: 0912 345 678' : 'Ví dụ: 0912345678'}
              onChange={event => onChange('phone', event.target.value)} />
          </label>
        </div>
        <GhnAddressSelector provinceId={address.provinceId} districtId={address.districtId}
          wardCode={address.wardCode} onChange={onDivisionsChange} required />
        <label className="checkout__field">
          <span>Số nhà, tên đường chi tiết <span className="checkout__hint">(không nhập lại Phường/Quận/Tỉnh)</span> *</span>
          <input type="text" required value={address.street} onChange={event => onChange('street', event.target.value)}
            placeholder="Chỉ nhập số nhà, ngõ, tên đường — không nhập lại Phường/Quận/Tỉnh" />
        </label>
      </div>
    </CheckoutSection>
  );
}

function CheckoutOrderNote({ note, onChange, rental }) {
  const shared = { value: note, onChange: event => onChange(event.target.value) };
  return (
    <label className="checkout__field checkout__note">
      <span><FileText size={14} /> Ghi chú (tuỳ chọn)</span>
      {rental ? <textarea {...shared} maxLength={500} placeholder="Ghi chú thêm cho đơn thuê..." />
        : <input {...shared} type="text" placeholder="Giao giờ hành chính, gọi trước..." />}
    </label>
  );
}

export function CheckoutBranchSection({ rental = false, note, onNoteChange, children }) {
  return (
    <CheckoutSection icon={MapPin} title={`Chi nhánh tiếp nhận đơn ${rental ? 'thuê' : 'mua'}`}>
      {children}
      <CheckoutOrderNote rental={rental} note={note} onChange={onNoteChange} />
    </CheckoutSection>
  );
}
