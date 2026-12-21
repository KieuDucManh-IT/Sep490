import React, { useEffect, useRef, useState } from 'react';
import MultiSelect from '../MultiSelect';
import productService from '../../services/masterdata/productService';
import { categoryOptions } from '../../utils/categoryOptions';
import {
  changeImageColor, colorKey, ensureOnePrimary, imageGroups, moveImageInGroup, setPrimary, sortByDisplayOrder, toImagePayload,
} from '../../utils/productImageGroups';
import '../../styles/WarehouseManager.css';

/**
 * Khởi tạo giá trị ban đầu cho các trường biểu mẫu dựa trên cấu hình và bản ghi
 */
const getInitialValues = (config, record) => Object.fromEntries(config.fields.map(([key]) => {
  const value = record?.[key];
  const normalized = config.multipleFields?.includes(key)
    ? (Array.isArray(value) ? value.map((item) => item?._id || item).filter(Boolean) : value ? [value?._id || value] : [])
    : Array.isArray(value) ? (value[0]?._id || value[0] || '') : (value?._id || value || '');
  const initial = normalized === '' && config.defaults?.[key] !== undefined ? config.defaults[key] : normalized;
  return [key, key === 'aiTryOn' && initial !== '' ? String(initial) : initial];
}));
/**
 * Lấy chuỗi hiển thị đại diện từ đối tượng bản ghi hoặc giá trị nguyên thủy
 */
const display = (value) => value && typeof value === 'object' ? value.FullName || value.name || value.code || value._id : value ?? '—';
// Ô chi tiết: trường select hiện nhãn tiếng Việt
const detailText = ([key, , type, , options], record) => {
  const value = record?.[key];
  if (key === 'aiTryOn') return value ? 'Có' : 'Không';
  if (type === 'select' && value != null && value !== '') {
    const match = (options || []).map((option) => option.split(':')).find(([optionValue]) => optionValue === String(value));
    return match ? match[1] : String(value);
  }
  return Array.isArray(value) ? value.map(display).join(', ') : display(value) || '—';
};

let imageKeySeed = 0;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_MB = 10;
/**
 * Kiểm tra định dạng JPG, PNG, WEBP và dung lượng tối đa của tệp ảnh
 */
const imageFileError = (file) => {
  if (!IMAGE_TYPES.includes(file.type)) return `${file.name}: chỉ chấp nhận ảnh JPG, PNG hoặc WEBP.`;
  if (file.size > MAX_IMAGE_MB * 1024 * 1024) return `${file.name}: ảnh vượt quá ${MAX_IMAGE_MB} MB.`;
  return '';
};
/**
 * Gán khóa định danh duy nhất cho từng ảnh sản phẩm phục vụ hiển thị danh sách
 */
const withKey = (image) => ({ ...image, _key: image._key || image._id || `new-${imageKeySeed += 1}` });

/** Màu của các biến thể chưa xóa của sản phẩm (giữ cách viết của biến thể đầu tiên). */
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

// Lựa chọn cho ô select / relation; ô loại của sản phẩm lấy mọi loại đang hoạt động
const optionsFor = ({ key, type, optionOrResource, displayKey, choices, form }) => {
  if (key === 'categoryId' && optionOrResource === 'categories') {
    return categoryOptions(choices.categories || [], form.categoryId || []);
  }
  const items = type === 'relation'
    ? choices[optionOrResource] || []
    : (optionOrResource || []).map((option) => { const [value, text] = option.split(':'); return { _id: value, [displayKey || 'name']: text }; });
  return items.map((item) => ({ value: item._id, label: `${item[displayKey || 'name'] || item.code || item._id}` }));
};

/**
 * Component hiển thị modal xem, thêm mới, chỉnh sửa dữ liệu kho và ảnh sản phẩm
 */
export default function WarehouseCrudModal({ config, mode, record, choices, onClose, onSave }) {
  const [form, setForm] = useState(() => getInitialValues(config, record));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState('');
  const [images, setImages] = useState(() => ensureOnePrimary(sortByDisplayOrder(record?.images || []).map(withKey)));
  const readOnly = mode === 'view';
  const isProduct = config.service === 'products';
  const colorOptions = isProduct ? variantColors(choices.variants || [], record?._id) : [];

  /** Tải các ảnh mới chọn lên Cloudinary lúc lưu; ảnh đã tải xong được ghi lại để bấm Lưu lần nữa không tải trùng. */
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

  /**
   * Tổng hợp dữ liệu biểu mẫu, tải ảnh mới lên Cloudinary và lưu bản ghi kho
   */
  const submit = async (event) => {
    event.preventDefault();
    setSaving(true); setError('');
    const payload = {};
    config.fields.forEach(([key, , type, required]) => {
      const fieldRequired = required;
      if (config.multipleFields?.includes(key)) {
        if (form[key]?.length) payload[key] = form[key];
      } else if (form[key] !== '') payload[key] = type === 'number' ? Number(form[key]) : key === 'aiTryOn' ? form[key] === 'true' : form[key];
      else if (!fieldRequired && type === 'relation') payload[key] = null;
      else if (!fieldRequired && type === 'text') payload[key] = '';
    });
    try {
      if (isProduct) payload.images = toImagePayload(await uploadNewImages(), colorOptions);
      await onSave(payload);
      onClose();
    } catch (err) { setError(err.message); }
    finally { setSaving(false); setProgress(''); }
  };

  /**
   * Tạo trường nhập liệu tương ứng theo cấu hình loại trường trong biểu mẫu kho
   */
  const renderField = ([key, label, type, required, optionOrResource, displayKey]) => {
    const multiple = config.multipleFields?.includes(key);
    const fieldRequired = required;
    const selectItems = type === 'select' || type === 'relation' ? optionsFor({ key, type, optionOrResource, displayKey, choices, form }) : [];
    if (multiple) {
      return <div className="wm-form-field" key={key}><span className={fieldRequired ? 'wm-required' : undefined}>{label}</span>
        <MultiSelect options={selectItems} value={form[key]} onChange={(value) => setForm({ ...form, [key]: value })} placeholder="Chọn loại sản phẩm..." />
      </div>;
    }
    return <label key={key}>{label}
      {type === 'select' || type === 'relation' ? <select required={fieldRequired} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })}>
        <option value="">{fieldRequired ? 'Chọn...' : 'Không chọn'}</option>
        {selectItems.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select> : <input required={required} type={type} min={type === 'number' ? '0' : undefined} max={key === 'rating' ? '5' : key === 'discount' ? '100' : undefined} step={type === 'number' ? 'any' : undefined} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />}
    </label>;
  };

  return <div className="wm-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section className="wm-crud-modal" role="dialog" aria-modal="true" aria-labelledby="wm-modal-title">
      <header><div><span>{mode === 'create' ? 'THÊM MỚI' : mode === 'edit' ? 'CẬP NHẬT' : 'CHI TIẾT'}</span><h2 id="wm-modal-title">{config.title}</h2></div><button type="button" className="wm-modal-close" disabled={saving} onClick={onClose} aria-label="Đóng">×</button></header>
      {error && <div className="wm-error">{error}</div>}
      {readOnly ? <><div className="wm-detail-grid">{config.fields.map((field) => <div key={field[0]}><small>{field[1]}</small><strong>{detailText(field, record)}</strong></div>)}{isProduct && <div><small>Định giá</small><strong>{record?.isSetPrice === true ? 'Đã mở bán' : 'Chờ Shop Owner định giá'}</strong></div>}</div>{isProduct && <ProductImagesEditor readOnly images={images} colorOptions={colorOptions} />}</> : <form className="wm-form" onSubmit={submit}>
        <small className="wm-required-note wm-full-row mb-0">Trường có dấu * là bắt buộc</small>
        {config.fields.map(renderField)}
        {isProduct && <ProductImagesEditor images={images} onChange={setImages} colorOptions={colorOptions} disabled={saving} />}
        <footer><button type="button" className="secondary" disabled={saving} onClick={onClose}>Hủy</button><button disabled={saving}>{saving ? progress || 'Đang lưu...' : mode === 'edit' ? 'Lưu thay đổi' : 'Tạo mới'}</button></footer>
      </form>}
      {readOnly && <footer className="wm-modal-footer"><button type="button" className="secondary" onClick={onClose}>Đóng</button></footer>}
    </section>
  </div>;
}

const PRIMARY_TOOLTIP = 'Ảnh hiển thị ở danh sách sản phẩm / khi khách chọn màu này';

/** Nút chọn file ảnh (ẩn ô file của trình duyệt). */
function ImageFileButton({ children, multiple = false, disabled, onFiles }) {
  const inputRef = useRef(null);
  return <>
    <button type="button" className="secondary" disabled={disabled} onClick={() => inputRef.current.click()}>{children}</button>
    <input ref={inputRef} type="file" hidden multiple={multiple} accept={IMAGE_TYPES.join(',')} onChange={(event) => {
      const files = [...event.target.files];
      event.target.value = '';
      if (files.length) onFiles(files);
    }} />
  </>;
}

/**
 * Ảnh sản phẩm theo nhóm (TASK-014 A4): "Ảnh chung" và từng màu biến thể (ảnh dùng cho mọi size của màu đó).
 * Sắp thứ tự bằng ↑ / ↓ trong nhóm; mỗi nhóm đúng một "Ảnh đại diện". Không còn ô "Loại ảnh".
 * Ảnh mới chọn từ máy (`file`) chỉ xem trước; form tải lên Cloudinary khi bấm lưu.
 */
function ProductImagesEditor({ images, onChange, colorOptions = [], readOnly = false, disabled = false }) {
  const [fileErrors, setFileErrors] = useState([]);
  const previewUrls = useRef([]);
  useEffect(() => () => previewUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);
  /**
   * Kiểm tra tệp ảnh hợp lệ và tạo đường dẫn xem trước cho danh sách ảnh mới
   */
  const acceptFiles = (files) => {
    setFileErrors(files.map(imageFileError).filter(Boolean));
    return files.filter((file) => !imageFileError(file)).map((file) => {
      const preview = URL.createObjectURL(file);
      previewUrls.current.push(preview);
      return { file, preview };
    });
  };
  const groups = imageGroups(images, colorOptions);
  /**
   * Cập nhật danh sách ảnh sản phẩm sau khi đảm bảo luôn có một ảnh đại diện
   */
  const update = (next) => onChange(ensureOnePrimary(next));
  /**
   * Tìm vị trí chỉ mục của một ảnh trong mảng ảnh sản phẩm hiện tại
   */
  const indexOf = (image) => images.indexOf(image);
  /**
   * Thêm các tệp ảnh hợp lệ mới chọn vào nhóm màu tương ứng của sản phẩm
   */
  const addImages = (color, files) => update([...images, ...acceptFiles(files).map((picked) => withKey({
    imageUrl: '', imageType: 'GALLERY', isPrimary: false, color: color || null, ...picked,
  }))]);
  /**
   * Thay thế ảnh tại vị trí chỉ định bằng tệp ảnh mới được chọn hợp lệ
   */
  const replaceImage = (index, files) => {
    const [picked] = acceptFiles(files);
    if (picked) onChange(images.map((image, position) => (position === index ? { ...image, ...picked } : image)));
  };

  return <section className="wm-product-images">
    <div className="wm-inbound-lines-heading"><strong>Ảnh sản phẩm</strong></div>
    {!readOnly && <small>Chọn ảnh JPG, PNG hoặc WEBP từ máy, tối đa {MAX_IMAGE_MB} MB mỗi ảnh. Ảnh được tải lên khi bấm lưu.</small>}
    {fileErrors.map((message) => <div className="wm-error" key={message}>{message}</div>)}
    {!readOnly && !colorOptions.length && <small>Sản phẩm chưa có biến thể có màu: chỉ thêm được ảnh chung cho toàn sản phẩm.</small>}
    {groups.map((group) => (readOnly && !group.images.length ? null : <div className="wm-product-image-group" key={group.scope}>
      <div className="wm-inbound-lines-heading">
        <span>{group.label} · {group.images.length} ảnh</span>
        {!readOnly && !group.orphan && <ImageFileButton multiple disabled={disabled} onFiles={(files) => addImages(group.color, files)}>Tải ảnh lên</ImageFileButton>}
      </div>
      {group.orphan && <small className="wm-error">Màu này không còn biến thể — ảnh không hiện cho khách.</small>}
      {!group.images.length && <small>Chưa có ảnh.</small>}
      {group.images.map((image, order) => {
        const index = indexOf(image);
        return <div className="wm-product-image-row" key={image._key || index}>
          {(image.preview || image.imageUrl) && <img src={image.preview || image.imageUrl} alt={`${group.label} ${order + 1}`} />}
          {readOnly ? <><span>Thứ tự {order + 1}</span>{image.isPrimary && <strong title={PRIMARY_TOOLTIP}>Ảnh đại diện</strong>}</> : <>
            <ImageFileButton disabled={disabled} onFiles={(files) => replaceImage(index, files)}>Đổi ảnh</ImageFileButton>
            {image.file && <small title={image.file.name}>Chưa tải lên</small>}
            <label>Áp dụng cho<select value={image.color || ''} onChange={(event) => update(changeImageColor(images, index, event.target.value))}>
              <option value="">Ảnh chung</option>
              {colorOptions.map((color) => <option key={color} value={color}>Màu: {color}</option>)}
              {group.orphan && <option value={group.color}>Màu: {group.color} (không còn biến thể)</option>}
            </select></label>
            <div className="wm-image-order">
              <button type="button" className="secondary" aria-label="Đưa ảnh lên" disabled={order === 0} onClick={() => onChange(moveImageInGroup(images, index, -1))}>↑</button>
              <button type="button" className="secondary" aria-label="Đưa ảnh xuống" disabled={order === group.images.length - 1} onClick={() => onChange(moveImageInGroup(images, index, 1))}>↓</button>
            </div>
            <label className="wm-image-primary" title={PRIMARY_TOOLTIP}><input type="radio" name={`product-primary-image-${group.scope}`} checked={Boolean(image.isPrimary)} onChange={() => onChange(setPrimary(images, index))} /> Ảnh đại diện</label>
            <button type="button" className="danger" disabled={disabled} onClick={() => update(images.filter((_, position) => position !== index))}>Xóa ảnh</button>
          </>}
        </div>;
      })}
    </div>))}
    {readOnly && !images.length && <small>Chưa có ảnh sản phẩm.</small>}
  </section>;
}
