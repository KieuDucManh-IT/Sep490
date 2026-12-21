import React, { useState } from 'react';

const MODE_LABELS = { create: 'THÊM MỚI', edit: 'CẬP NHẬT', view: 'CHI TIẾT' };
const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

// Form Xem / Thêm / Sửa nhà cung cấp
export default function SupplierFormModal({ mode, record, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    supplierCode: record?.supplierCode || '',
    name: record?.name || '',
    contactName: record?.contactName || '',
    phone: record?.phone || '',
    email: record?.email || '',
    taxCode: record?.taxCode || '',
    address: record?.address || '',
    status: record?.status || '',
  }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const change = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true); setError('');
    // Ô chữ không bắt buộc để trống thì gửi chuỗi rỗng; email để trống thì không gửi
    const payload = {
      supplierCode: form.supplierCode,
      name: form.name,
      contactName: form.contactName,
      phone: form.phone,
      ...(form.email !== '' && { email: form.email }),
      taxCode: form.taxCode,
      address: form.address,
      status: form.status,
    };
    try {
      await onSave(payload);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };

  return <div className="wm-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section className="wm-crud-modal" role="dialog" aria-modal="true" aria-labelledby="wm-modal-title">
      <header>
        <div><span>{MODE_LABELS[mode]}</span><h2 id="wm-modal-title">Nhà cung cấp</h2></div>
        <button type="button" className="wm-modal-close" disabled={saving} onClick={onClose} aria-label="Đóng">×</button>
      </header>
      {error && <div className="wm-error">{error}</div>}
      {mode === 'view' ? <div className="wm-detail-grid">
        <div><small>Mã nhà cung cấp</small><strong>{textOrDash(record?.supplierCode)}</strong></div>
        <div><small>Tên nhà cung cấp</small><strong>{textOrDash(record?.name)}</strong></div>
        <div><small>Người liên hệ</small><strong>{textOrDash(record?.contactName)}</strong></div>
        <div><small>Số điện thoại</small><strong>{textOrDash(record?.phone)}</strong></div>
        <div><small>Email</small><strong>{textOrDash(record?.email)}</strong></div>
        <div><small>Mã số thuế</small><strong>{textOrDash(record?.taxCode)}</strong></div>
        <div><small>Địa chỉ</small><strong>{textOrDash(record?.address)}</strong></div>
        <div><small>Trạng thái</small><strong>{STATUS_LABELS[record?.status] || textOrDash(record?.status)}</strong></div>
      </div> : <form className="wm-form" onSubmit={submit}>
        <small className="wm-required-note wm-full-row mb-0">Trường có dấu * là bắt buộc</small>
        <label>Mã nhà cung cấp<input required value={form.supplierCode} onChange={change('supplierCode')} /></label>
        <label>Tên nhà cung cấp<input required value={form.name} onChange={change('name')} /></label>
        <label>Người liên hệ<input value={form.contactName} onChange={change('contactName')} /></label>
        <label>Số điện thoại<input value={form.phone} onChange={change('phone')} /></label>
        <label>Email<input type="email" value={form.email} onChange={change('email')} /></label>
        <label>Mã số thuế<input value={form.taxCode} onChange={change('taxCode')} /></label>
        <label>Địa chỉ<input value={form.address} onChange={change('address')} /></label>
        <label>Trạng thái<select required value={form.status} onChange={change('status')}>
          <option value="">Chọn...</option>
          <option value="active">Hoạt động</option>
          <option value="inactive">Ngừng hoạt động</option>
        </select></label>
        <footer>
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>Hủy</button>
          <button disabled={saving}>{saving ? 'Đang lưu...' : mode === 'edit' ? 'Lưu thay đổi' : 'Tạo mới'}</button>
        </footer>
      </form>}
      {mode === 'view' && <footer className="wm-modal-footer"><button type="button" className="secondary" onClick={onClose}>Đóng</button></footer>}
    </section>
  </div>;
}
