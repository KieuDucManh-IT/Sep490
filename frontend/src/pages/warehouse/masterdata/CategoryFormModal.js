import React, { useState } from 'react';

const MODE_LABELS = { create: 'THÊM MỚI', edit: 'CẬP NHẬT', view: 'CHI TIẾT' };
const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

// Form Xem / Thêm / Sửa loại sản phẩm
export default function CategoryFormModal({ mode, record, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    name: record?.name || '',
    description: record?.description || '',
    status: record?.status || 'active',
  }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const change = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true); setError('');
    // Mô tả để trống thì gửi chuỗi rỗng
    const payload = { name: form.name, description: form.description, status: form.status };
    try {
      await onSave(payload);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };

  return <div className="wm-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section className="wm-crud-modal" role="dialog" aria-modal="true" aria-labelledby="wm-modal-title">
      <header>
        <div><span>{MODE_LABELS[mode]}</span><h2 id="wm-modal-title">Loại sản phẩm</h2></div>
        <button type="button" className="wm-modal-close" disabled={saving} onClick={onClose} aria-label="Đóng">×</button>
      </header>
      {error && <div className="wm-error">{error}</div>}
      {mode === 'view' ? <div className="wm-detail-grid">
        <div><small>Tên loại</small><strong>{textOrDash(record?.name)}</strong></div>
        <div><small>Mô tả</small><strong>{textOrDash(record?.description)}</strong></div>
        <div><small>Trạng thái</small><strong>{STATUS_LABELS[record?.status] || textOrDash(record?.status)}</strong></div>
      </div> : <form className="wm-form" onSubmit={submit}>
        <small className="wm-required-note wm-full-row mb-0">Trường có dấu * là bắt buộc</small>
        <label>Tên loại<input required value={form.name} onChange={change('name')} /></label>
        <label>Mô tả<input value={form.description} onChange={change('description')} /></label>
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
