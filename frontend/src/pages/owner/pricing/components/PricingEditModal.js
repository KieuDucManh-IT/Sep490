import React, { useRef, memo } from 'react';
import { Modal } from 'react-bootstrap';
import {
  AlertCircle,
  CheckCircle2,
  Lock,
  Info,
  ShieldCheck,
  RotateCcw,
  Calendar,
  Tag,
  Sparkles,
} from 'lucide-react';
import {
  fmtCurrency,
  requiredPriceText,
  getProductTagMeta,
  clampPercent,
  clampVndAmount,
  MAX_SALE_PRICE,
} from '../utils/pricingHelpers';

// [UC-14] Các mốc tỷ lệ % gợi ý nhanh cho Giá thuê/ngày và Tiền cọc dựa trên Giá trị trang phục.
const RENTAL_PRESETS = [5, 8, 10, 15];
const DEPOSIT_PRESETS = [30, 50, 70, 100];
const BLOCKED_VND_KEYS = ['.', ',', '-', '+', 'e', 'E'];
const BLOCKED_PERCENT_KEYS = ['-', '+', 'e', 'E'];

const preventKeys = (blocked) => (e) => {
  if (!e.ctrlKey && !e.metaKey && blocked.includes(e.key)) {
    e.preventDefault();
  }
};
const preventInvalidVndKey = preventKeys(BLOCKED_VND_KEYS);
const preventInvalidPercentKey = preventKeys(BLOCKED_PERCENT_KEYS);

const handleVndInputChange = (e, onChange) => {
  if (!onChange) return;
  const raw = e.target.value;
  if (raw === '') {
    onChange('');
    return;
  }
  const clamped = clampVndAmount(raw);
  const clampedStr = String(clamped);
  if (raw !== clampedStr) {
    e.target.value = clampedStr;
  }
  onChange(clamped);
};

// Xử lý dán chuỗi tiền Việt (vd "500.000", "5.000.000", "1,500,000 VND") để tránh bị hiểu thành 500 hoặc bị xóa trắng.
const handleVndPaste = (e, onChange) => {
  if (!onChange) return;
  const text = (e.clipboardData?.getData('text') || '').trim();
  if (!text) return;
  const stripped = text.replace(/\s*(vnd|vnđ|đ)\s*$/i, '').trim();
  if (/^\d{1,3}([.,\s]\d{3})+$/.test(stripped) || /^\d+$/.test(stripped)) {
    e.preventDefault();
    const clamped = clampVndAmount(stripped.replace(/[.,\s]/g, ''));
    e.currentTarget.value = String(clamped);
    onChange(clamped);
    return;
  }
  if (/^[+-]?\d+(\.\d+)?$/.test(stripped)) {
    e.preventDefault();
    const clamped = clampVndAmount(stripped);
    e.currentTarget.value = String(clamped);
    onChange(clamped);
    return;
  }
  e.preventDefault();
};

const handlePercentInputChange = (e, onChange) => {
  const raw = e.target.value;
  if (raw === '') {
    onChange('');
    return;
  }
  const clamped = clampPercent(raw, 100);
  const nextStr = clamped === '' ? '' : String(clamped);
  if (clamped === '' || Number(raw) !== Number(nextStr)) {
    e.target.value = nextStr;
  }
  onChange(clamped);
};

/**
 * [UC-14] Hộp thoại cấu hình Giá bán / Giá thuê theo ngày & Tiền cọc cho từng mẫu trang phục (Shop Owner).
 * - Chức năng: Nhập Giá trị định giá trang phục, chọn mốc % hoặc nhập % tùy chỉnh để hệ thống tự tính
 *   Giá thuê/ngày và Tiền cọc (bảo đảm tiền cọc không vượt quá 100% giá trị trang phục).
 * - Bước tiếp theo: Khi bấm "Lưu", gọi onSave -> usePricingData.handleSavePrice() -> PATCH /api/products/:id/pricing.
 */
function PricingEditModal({
  editingItem,
  editForm,
  submitting,
  saveSuccess,
  modalError,
  onClose,
  onSave,
  onSalePriceChange,
  onRentalPercentChange,
  onQuickRentalPercent,
  onDepositPercentChange,
  onQuickDepositPercent,
  onManualRentalPriceChange,
  onManualDepositChange,
}) {
  const salePriceInputRef = useRef(null);

  // Tự động đưa con trỏ vào ô nhập Giá trị trang phục ngay khi modal mở hoàn tất.
  const handleEntered = () => {
    if (salePriceInputRef.current) {
      salePriceInputRef.current.focus();
    }
  };

  if (!editingItem) return null;

  const tagKey = String(editingItem.tag || '').trim().toLowerCase();
  const isSaleOnly = tagKey === 'sale';
  const isManualAmountMode = !isSaleOnly && Number(editForm.salePrice || 0) === 0;

  return (
    <Modal
      show={Boolean(editingItem)}
      onHide={submitting ? () => {} : onClose}
      onEntered={handleEntered}
      centered
      backdrop="static"
      keyboard={!submitting}
      dialogClassName="vestora-modal-dialog pricing-modal-dialog"
      aria-labelledby="pricing-modal-title"
    >
      {/* 1. Modal Header chuẩn Vestora */}
      <div className="vestora-modal-header">
        <div className="modal-header-brand-wrap">
          <div className="modal-header-icon-badge gold" aria-hidden="true">
            <Sparkles size={20} />
          </div>
          <div>
            <h5 id="pricing-modal-title" className="modal-title-main">
              Cấu Hình Biểu Phí & Tiền Cọc Chuỗi
            </h5>
            <p className="modal-subtitle-text">
              Mẫu: <strong className="text-dark">{editingItem.name}</strong> • Mã SP: <span className="pricing-modal-code">{editingItem.code}</span> • {editingItem.category} •{' '}
              <strong className="text-dark">{getProductTagMeta(editingItem.tag).label}</strong>
            </p>
          </div>
        </div>

        <button
          type="button"
          className="btn-close"
          onClick={onClose}
          disabled={submitting}
          aria-label="Đóng cửa sổ chỉnh sửa"
        />
      </div>

      {/* 2. Modal Body với cuộn mượt */}
      <div className="vestora-modal-body">
        {/* TASK-008: giá bắt buộc theo hình thức sản phẩm */}
        <div className="alert alert-info py-2 mb-3" role="note">
          {requiredPriceText(editingItem.tag)}
          {!editingItem.isSetPrice ? ' Lưu đủ giá sẽ mở bán sản phẩm cho khách.' : ''}
        </div>

        {/* Thông báo lỗi nếu có */}
        {modalError ? (
          <div role="alert" aria-live="assertive" className="pricing-modal-error-box mb-3">
            <AlertCircle size={16} className="pricing-modal-error-icon" aria-hidden="true" />
            <span>{modalError}</span>
          </div>
        ) : null}

        {/* Trạng thái lưu thành công */}
        {saveSuccess ? (
          <div role="status" aria-live="polite" className="pricing-modal-success-box my-3">
            <div className="pricing-modal-success-icon-wrap" aria-hidden="true">
              <CheckCircle2 size={36} color="#059669" />
            </div>
            <div>
              <h4 className="pricing-modal-success-title">
                Cập Nhật Thành Công!
              </h4>
              <p className="pricing-modal-success-desc">
                {isSaleOnly
                  ? 'Đã lưu giá bán niêm yết mới cho mẫu trang phục này.'
                  : 'Đã lưu biểu phí thuê và tiền cọc mới cho mẫu trang phục này.'}
              </p>
            </div>
          </div>
        ) : (
          <form id="pricing-edit-form" onSubmit={onSave} noValidate>
            <div className="modal-section-card mb-3">
              <div className="modal-section-header">
                <span className="modal-section-title">
                  <Tag size={14} className="text-warning" aria-hidden="true" />
                  <span>
                    {isSaleOnly
                      ? '1. Giá Bán Niêm Yết Sản Phẩm'
                      : '1. Giá Trị Định Giá Sản Phẩm (Kho / Bán)'}
                  </span>
                </span>
                <span className="badge bg-light text-dark border">
                  {isSaleOnly ? 'Bắt buộc > 0' : 'Giá trị ước tính'}
                </span>
              </div>

              <div className="pricing-form-group">
                <label htmlFor="input-sale-price" className="modal-field-label">
                  <span>
                    {isSaleOnly
                      ? 'Giá bán niêm yết (VND)'
                      : 'Giá trị mặt hàng / Giá bán định giá từ kho (VND)'}
                  </span>
                  {tagKey !== 'rental' ? <span className="req" aria-hidden="true">*</span> : null}
                </label>
                <div className="pricing-currency-input-wrap">
                  <input
                    ref={salePriceInputRef}
                    id="input-sale-price"
                    type="number"
                    min="0"
                    max={MAX_SALE_PRICE}
                    step="1000"
                    inputMode="numeric"
                    value={editForm.salePrice}
                    onKeyDown={preventInvalidVndKey}
                    onPaste={(e) => handleVndPaste(e, onSalePriceChange)}
                    onChange={(e) => handleVndInputChange(e, onSalePriceChange)}
                    placeholder={
                      tagKey === 'rental'
                        ? 'Nhập giá trị trang phục (hoặc để 0 để nhập tay giá thuê & cọc)...'
                        : 'Nhập giá trị định giá của trang phục...'
                    }
                    className="pricing-input-control"
                    aria-describedby="sale-price-hint"
                  />
                  <span className="pricing-currency-suffix" aria-hidden="true">VND</span>
                </div>
                <div id="sale-price-hint" className="pricing-input-hint">
                  Định giá hiện tại: <strong>{fmtCurrency(editForm.salePrice)}</strong> (Tối đa {fmtCurrency(MAX_SALE_PRICE)}){' '}
                  {isSaleOnly
                    ? '(Sản phẩm chỉ bán, không áp dụng giá thuê và tiền cọc).'
                    : isManualAmountMode
                    ? '(Giá trị trang phục = 0 VND: nhập trực tiếp giá thuê & tiền cọc bằng VND ở bên dưới).'
                    : '(Khi thay đổi, giá thuê & tiền cọc bên dưới sẽ tự động tính lại).'}
                </div>
              </div>
            </div>

            {/* Khối 2 & 3: Chỉ hiển thị với sản phẩm có cho thuê (rental / both / chưa phân loại) */}
            {!isSaleOnly ? (
              <>
                {/* Khối 2: Giá thuê mỗi ngày (% theo giá trị hoặc nhập tay VND khi salePrice = 0) */}
                <div className="modal-section-card mb-3">
                  <div className="modal-section-header">
                    <span className="modal-section-title">
                      <Calendar size={14} className="text-warning" aria-hidden="true" />
                      <span>
                        {isManualAmountMode
                          ? '2. Giá Thuê Theo Ngày (Nhập Tay VND)'
                          : '2. Tỷ Lệ Giá Thuê Theo Ngày (%)'}
                      </span>
                    </span>
                    <span className="pricing-calc-tag amber-tag">
                      {isManualAmountMode ? 'Nhập tay VND' : `${editForm.rentalPercent || 0}% / ngày`}
                    </span>
                  </div>

                  {isManualAmountMode ? (
                    <div className="pricing-form-group">
                      <label htmlFor="input-rental-price" className="modal-field-label">
                        <span>Giá thuê mỗi ngày (VND)</span>
                        <span className="req" aria-hidden="true">*</span>
                      </label>
                      <div className="pricing-currency-input-wrap">
                        <input
                          id="input-rental-price"
                          type="number"
                          min="0"
                          max={MAX_SALE_PRICE}
                          step="1"
                          inputMode="numeric"
                          value={editForm.rentalPricePerDay}
                          onKeyDown={preventInvalidVndKey}
                          onPaste={(e) => handleVndPaste(e, onManualRentalPriceChange)}
                          onChange={(e) => handleVndInputChange(e, onManualRentalPriceChange)}
                          placeholder="Nhập giá thuê mỗi ngày (VND)..."
                          className="pricing-input-control"
                          aria-label="Giá thuê mỗi ngày (nhập tay VND)"
                        />
                        <span className="pricing-currency-suffix" aria-hidden="true">VND</span>
                      </div>
                      <div className="pricing-input-hint">
                        Khách hàng thanh toán <strong>{fmtCurrency(editForm.rentalPricePerDay)}</strong> / ngày thuê thực tế (tối đa {fmtCurrency(MAX_SALE_PRICE)}).
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Nhóm nút chọn nhanh tỷ lệ % và ô nhập % tùy chỉnh cho Giá thuê/ngày */}
                      <div className="pricing-calc-input-row">
                        <div className="pricing-preset-pills" role="group" aria-label="Các mốc gợi ý giá thuê">
                          <span className="pricing-preset-hint">Gợi ý nhanh:</span>
                          {RENTAL_PRESETS.map((pct) => {
                            const isSelected = Number(editForm.rentalPercent) === pct;
                            return (
                              <button
                                key={pct}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => onQuickRentalPercent(pct)}
                                className={`pricing-preset-btn ${isSelected ? 'active amber-preset' : ''}`}
                              >
                                {pct}%
                              </button>
                            );
                          })}
                        </div>

                        <div className="pricing-percent-input-wrap">
                          <input
                            id="input-rental-percent"
                            type="number"
                            min="0"
                            max="100"
                            inputMode="decimal"
                            value={editForm.rentalPercent}
                            onKeyDown={preventInvalidPercentKey}
                            onChange={(e) => handlePercentInputChange(e, onRentalPercentChange)}
                            placeholder="10"
                            aria-label="Tỷ lệ % giá thuê theo ngày"
                            className="pricing-percent-input"
                          />
                          <span className="pricing-percent-symbol" aria-hidden="true">%</span>
                        </div>
                      </div>

                      {/* Thẻ hiển thị Giá thuê mỗi ngày do hệ thống tự động tính (chỉ đọc) */}
                      <div className="pricing-locked-card rental-card">
                        <div className="pricing-locked-card-top">
                          <span className="pricing-locked-label rental-label">
                            <Lock size={12} aria-hidden="true" />
                            <span>Giá thuê mỗi ngày (Hệ thống tự tính):</span>
                          </span>
                          <span className="pricing-calc-tag amber-tag">
                            Khoảng {editForm.rentalPercent || 0}% giá trị
                          </span>
                        </div>

                        <output
                          htmlFor="input-sale-price input-rental-percent"
                          className="pricing-locked-val-row"
                          aria-label="Giá thuê mỗi ngày tự động tính"
                        >
                          <span className="pricing-locked-val-number text-amber">
                            {fmtCurrency(editForm.rentalPricePerDay)}
                          </span>
                          <span className="pricing-locked-val-unit">/ ngày</span>
                        </output>

                        <div className="pricing-locked-hint rental-hint">
                          <Info size={12} aria-hidden="true" />
                          <span>
                            Khách hàng thanh toán <strong>{fmtCurrency(editForm.rentalPricePerDay)}</strong> cho mỗi ngày thuê thực tế.
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Khối 3: Tiền cọc thuê (% theo giá trị hoặc nhập tay VND khi salePrice = 0) */}
                <div className="modal-section-card mb-3">
                  <div className="modal-section-header">
                    <span className="modal-section-title">
                      <ShieldCheck size={14} className="text-success" aria-hidden="true" />
                      <span>
                        {isManualAmountMode
                          ? '3. Tiền Cọc Bảo Đảm (Nhập Tay VND)'
                          : '3. Tỷ Lệ Tiền Cọc Bảo Đảm (%)'}
                      </span>
                    </span>
                    <span className="pricing-calc-tag emerald-tag">
                      {isManualAmountMode ? 'Không giới hạn %' : `${editForm.depositPercent || 0}% giá trị`}
                    </span>
                  </div>

                  {isManualAmountMode ? (
                    <div className="pricing-form-group">
                      <label htmlFor="input-deposit-amount" className="modal-field-label">
                        <span>Tiền cọc bảo đảm (VND)</span>
                      </label>
                      <div className="pricing-currency-input-wrap">
                        <input
                          id="input-deposit-amount"
                          type="number"
                          min="0"
                          max={MAX_SALE_PRICE}
                          step="1"
                          inputMode="numeric"
                          value={editForm.deposit}
                          onKeyDown={preventInvalidVndKey}
                          onPaste={(e) => handleVndPaste(e, onManualDepositChange)}
                          onChange={(e) => handleVndInputChange(e, onManualDepositChange)}
                          placeholder="Nhập tiền cọc bảo đảm (>= 0 VND)..."
                          className="pricing-input-control"
                          aria-label="Tiền cọc bảo đảm (nhập tay VND)"
                        />
                        <span className="pricing-currency-suffix" aria-hidden="true">VND</span>
                      </div>
                      <div className="pricing-input-hint">
                        Tiền cọc hiện tại: <strong>{fmtCurrency(editForm.deposit)}</strong> (cho phép ≥ 0 và tối đa {fmtCurrency(MAX_SALE_PRICE)} khi sản phẩm thuần thuê chưa đặt giá bán).
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Nhóm nút chọn nhanh tỷ lệ % và ô nhập % tùy chỉnh cho Tiền cọc bảo đảm */}
                      <div className="pricing-calc-input-row">
                        <div className="pricing-preset-pills" role="group" aria-label="Các mốc gợi ý tiền cọc">
                          <span className="pricing-preset-hint">Gợi ý nhanh:</span>
                          {DEPOSIT_PRESETS.map((pct) => {
                            const isSelected = Number(editForm.depositPercent) === pct;
                            return (
                              <button
                                key={pct}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => onQuickDepositPercent(pct)}
                                className={`pricing-preset-btn ${isSelected ? 'active emerald-preset' : ''}`}
                              >
                                {pct}%
                              </button>
                            );
                          })}
                        </div>

                        <div className="pricing-percent-input-wrap">
                          <input
                            id="input-deposit-percent"
                            type="number"
                            min="0"
                            max="100"
                            inputMode="decimal"
                            value={editForm.depositPercent}
                            onKeyDown={preventInvalidPercentKey}
                            onChange={(e) => handlePercentInputChange(e, onDepositPercentChange)}
                            placeholder="50"
                            aria-label="Tỷ lệ % tiền cọc tùy chỉnh"
                            className="pricing-percent-input"
                          />
                          <span className="pricing-percent-symbol" aria-hidden="true">%</span>
                        </div>
                      </div>

                      {/* Thẻ hiển thị Tiền cọc bảo đảm do hệ thống tự động tính (chỉ đọc) */}
                      <div className="pricing-locked-card deposit-card">
                        <div className="pricing-locked-card-top">
                          <span className="pricing-locked-label deposit-label">
                            <Lock size={12} aria-hidden="true" />
                            <span>Tiền cọc bảo đảm (Hệ thống tự tính):</span>
                          </span>
                          <span className="pricing-calc-tag emerald-tag">
                            Khoảng {editForm.depositPercent || 0}% giá trị
                          </span>
                        </div>

                        <output
                          htmlFor="input-sale-price input-deposit-percent"
                          className="pricing-locked-val-row"
                          aria-label="Tiền cọc tự động tính"
                        >
                          <span className="pricing-locked-val-number text-emerald">
                            {fmtCurrency(editForm.deposit)}
                          </span>
                        </output>

                        <div className="pricing-locked-hint deposit-hint">
                          <Info size={12} aria-hidden="true" />
                          <span>
                            Hệ thống tự động tính tiền cọc (tối đa 100% giá trị trang phục) để bảo đảm an toàn tài sản.
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </>
            ) : null}

            {/* Thông báo cam kết bảo lưu đơn giá */}
            <div className="pricing-notice-box">
              <ShieldCheck size={18} className="pricing-notice-icon" aria-hidden="true" />
              <span>
                <strong>Lưu ý:</strong> Mức giá mặc định mới áp dụng cho mẫu trang phục này (các biến thể không cấu hình giá riêng sẽ tự động kế thừa).
                Các đơn hàng khách đã chốt trước thời điểm này <strong>vẫn được bảo lưu nguyên vẹn mức giá cũ</strong>.
              </span>
            </div>
          </form>
        )}
      </div>

      {/* 3. Modal Footer chuẩn Vestora */}
      {!saveSuccess ? (
        <div className="vestora-modal-footer">
          <button
            type="button"
            className="btn-modal-secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Hủy bỏ
          </button>
          <button
            type="submit"
            form="pricing-edit-form"
            className="btn-modal-primary btn-modal-gold"
            disabled={submitting}
            aria-busy={submitting}
          >
            {submitting ? (
              <>
                <RotateCcw size={15} className="spin-anim" aria-hidden="true" />
                <span>Đang lưu...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>Lưu</span>
              </>
            )}
          </button>
        </div>
      ) : null}
    </Modal>
  );
}

export default memo(PricingEditModal);
