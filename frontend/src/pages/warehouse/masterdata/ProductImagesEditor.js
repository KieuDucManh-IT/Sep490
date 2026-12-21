import React, { useEffect, useRef, useState } from 'react';
import {
  changeImageColor, ensureOnePrimary, imageGroups, moveImageInGroup, setPrimary,
} from '../../../utils/productImageGroups';
import '../../../styles/WarehouseManager.css';

let imageKeySeed = 0;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_MB = 10;
const imageFileError = (file) => {
  if (!IMAGE_TYPES.includes(file.type)) return `${file.name}: chỉ chấp nhận ảnh JPG, PNG hoặc WEBP.`;
  if (file.size > MAX_IMAGE_MB * 1024 * 1024) return `${file.name}: ảnh vượt quá ${MAX_IMAGE_MB} MB.`;
  return '';
};
export const withKey = (image) => ({ ...image, _key: image._key || image._id || `new-${imageKeySeed += 1}` });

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
export default function ProductImagesEditor({ images, onChange, colorOptions = [], readOnly = false, disabled = false }) {
  const [fileErrors, setFileErrors] = useState([]);
  const previewUrls = useRef([]);
  useEffect(() => () => previewUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);
  const acceptFiles = (files) => {
    setFileErrors(files.map(imageFileError).filter(Boolean));
    return files.filter((file) => !imageFileError(file)).map((file) => {
      const preview = URL.createObjectURL(file);
      previewUrls.current.push(preview);
      return { file, preview };
    });
  };
  const groups = imageGroups(images, colorOptions);
  const update = (next) => onChange(ensureOnePrimary(next));
  const indexOf = (image) => images.indexOf(image);
  const addImages = (color, files) => update([...images, ...acceptFiles(files).map((picked) => withKey({
    imageUrl: '', imageType: 'GALLERY', isPrimary: false, color: color || null, ...picked,
  }))]);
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
