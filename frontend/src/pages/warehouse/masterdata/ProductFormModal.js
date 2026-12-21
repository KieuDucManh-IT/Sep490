import React, { useState } from 'react';
import MultiSelect from '../../../components/MultiSelect';
import productService from '../../../services/masterdata/productService';
import { categoryOptions } from '../../../utils/categoryOptions';
import { colorKey, ensureOnePrimary, sortByDisplayOrder, toImagePayload } from '../../../utils/productImageGroups';
import ProductImagesEditor, { withKey } from './ProductImagesEditor';

const MODE_LABELS = { create: 'THÊM MỚI', edit: 'CẬP NHẬT', view: 'CHI TIẾT' };
const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động', discontinued: 'Ngừng kinh doanh' };
const TAG_LABELS = { sale: 'Bán', rental: 'Cho thuê', both: 'Bán và cho thuê' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

const idOf = (value) => value?._id || value;

// Màu của các biến thể chưa xóa của sản phẩm (giữ cách viết của biến thể đầu tiên)
const variantColors = (variants, productId) => {
  const colors = [];
  variants
    .filter((variant) => String(variant.productId?._id || variant.productId) === String(productId) && !variant.isDeleted)
    .forEach((variant) => {
      const color = String(variant.color || '').trim();
      if (color && !colors.some((item) => colorKey(item) === colorKey(color))) colors.push(color);
    });
  return colors;
};

// Tên các loại của sản phẩm, nối bằng dấu phẩy
export const categoryNames = (categoryId) => {
  const list = Array.isArray(categoryId) ? categoryId : categoryId ? [categoryId] : [];
  return list.map((item) => (item && typeof item === 'object' ? item.name || item.code || item._id : item)).join(', ');
};

// Form Xem / Thêm / Sửa sản phẩm, kèm ảnh theo màu biến thể
export default function ProductFormModal({ mode, record, categories, variants, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    categoryId: (Array.isArray(record?.categoryId) ? record.categoryId : record?.categoryId ? [record.categoryId] : []).map(idOf).filter(Boolean),
    productCode: record?.productCode || '',
    name: record?.name || '',
    description: record?.description || '',
    tag: record?.tag || '',
    brand: record?.brand || '',
    material: record?.material || '',
    gender: record?.gender || '',
    // Chỉ khi đang bật mới chọn sẵn "Có"; giữ như bản cũ
    aiTryOn: record?.aiTryOn ? String(record.aiTryOn) : '',
    status: record?.status || '',
  }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState('');
  const [images, setImages] = useState(() => ensureOnePrimary(sortByDisplayOrder(record?.images || []).map(withKey)));
  const colorOptions = variantColors(variants || [], record?._id);
  const change = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  // Tải các ảnh mới chọn lên Cloudinary lúc lưu; ảnh đã tải xong được ghi lại để bấm Lưu lần nữa không tải trùng
  const uploadNewImages = async () => {
    let current = images;
    const pending = images.filter((image) => image.file);
    for (const [order, image] of pending.entries()) {
      setProgress(`Đang tải ảnh ${order + 1}/${pending.length}...`);
      const imageUrl = await productService.uploadImage(image.file);
      current = current.map((item) => (item._key === image._key ? { ...item, imageUrl, file: null } : item));
      setImages(current);
    }
    setProgress('');
    return current;
  };

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true); setError('');
    // Ô chữ để trống gửi chuỗi rỗng; Hình thức, Thử đồ AI, Loại để trống thì không gửi
    const payload = {
      ...(form.categoryId.length && { categoryId: form.categoryId }),
      productCode: form.productCode,
      name: form.name,
      description: form.description,
      ...(form.tag !== '' && { tag: form.tag }),
      brand: form.brand,
      material: form.material,
      gender: form.gender,
      ...(form.aiTryOn !== '' && { aiTryOn: form.aiTryOn === 'true' }),
      status: form.status,
    };
    try {
      payload.images = toImagePayload(await uploadNewImages(), colorOptions);
      await onSave(payload);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); setProgress(''); }
  };

  return <div className="wm-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section className="wm-crud-modal" role="dialog" aria-modal="true" aria-labelledby="wm-modal-title">
      <header>
        <div><span>{MODE_LABELS[mode]}</span><h2 id="wm-modal-title">Sản phẩm</h2></div>
        <button type="button" className="wm-modal-close" disabled={saving} onClick={onClose} aria-label="Đóng">×</button>
      </header>
      {error && <div className="wm-error">{error}</div>}
      {mode === 'view' ? <>
        <div className="wm-detail-grid">
          <div><small>Loại sản phẩm</small><strong>{textOrDash(categoryNames(record?.categoryId))}</strong></div>
          <div><small>Mã sản phẩm</small><strong>{textOrDash(record?.productCode)}</strong></div>
          <div><small>Tên sản phẩm</small><strong>{textOrDash(record?.name)}</strong></div>
          <div><small>Mô tả</small><strong>{textOrDash(record?.description)}</strong></div>
          <div><small>Hình thức</small><strong>{TAG_LABELS[record?.tag] || textOrDash(record?.tag)}</strong></div>
          <div><small>Thương hiệu</small><strong>{textOrDash(record?.brand)}</strong></div>
          <div><small>Chất liệu</small><strong>{textOrDash(record?.material)}</strong></div>
          <div><small>Giới tính</small><strong>{textOrDash(record?.gender)}</strong></div>
          <div><small>Thử đồ AI</small><strong>{record?.aiTryOn ? 'Có' : 'Không'}</strong></div>
          <div><small>Trạng thái</small><strong>{STATUS_LABELS[record?.status] || textOrDash(record?.status)}</strong></div>
          <div><small>Định giá</small><strong>{record?.isSetPrice === true ? 'Đã mở bán' : 'Chờ Shop Owner định giá'}</strong></div>
        </div>
        <ProductImagesEditor readOnly images={images} colorOptions={colorOptions} />
        <footer className="wm-modal-footer"><button type="button" className="secondary" onClick={onClose}>Đóng</button></footer>
      </> : <form className="wm-form" onSubmit={submit}>
        <small className="wm-required-note wm-full-row mb-0">Trường có dấu * là bắt buộc</small>
        <div className="wm-form-field"><span className="wm-required">Loại sản phẩm</span>
          <MultiSelect options={categoryOptions(categories || [], form.categoryId)} value={form.categoryId}
            onChange={(value) => setForm({ ...form, categoryId: value })} placeholder="Chọn loại sản phẩm..." />
        </div>
        <label>Mã sản phẩm<input required value={form.productCode} onChange={change('productCode')} /></label>
        <label>Tên sản phẩm<input required value={form.name} onChange={change('name')} /></label>
        <label>Mô tả<input value={form.description} onChange={change('description')} /></label>
        <label>Hình thức<select value={form.tag} onChange={change('tag')}>
          <option value="">Không chọn</option>
          <option value="sale">Bán</option>
          <option value="rental">Cho thuê</option>
          <option value="both">Bán và cho thuê</option>
        </select></label>
        <label>Thương hiệu<input value={form.brand} onChange={change('brand')} /></label>
        <label>Chất liệu<input value={form.material} onChange={change('material')} /></label>
        <label>Giới tính<input value={form.gender} onChange={change('gender')} /></label>
        <label>Thử đồ AI<select value={form.aiTryOn} onChange={change('aiTryOn')}>
          <option value="">Không chọn</option>
          <option value="true">Có</option>
          <option value="false">Không</option>
        </select></label>
        <label>Trạng thái<select required value={form.status} onChange={change('status')}>
          <option value="">Chọn...</option>
          <option value="active">Hoạt động</option>
          <option value="inactive">Ngừng hoạt động</option>
          <option value="discontinued">Ngừng kinh doanh</option>
        </select></label>
        <ProductImagesEditor images={images} onChange={setImages} colorOptions={colorOptions} disabled={saving} />
        <footer>
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>Hủy</button>
          <button disabled={saving}>{saving ? progress || 'Đang lưu...' : mode === 'edit' ? 'Lưu thay đổi' : 'Tạo mới'}</button>
        </footer>
      </form>}
    </section>
  </div>;
}
