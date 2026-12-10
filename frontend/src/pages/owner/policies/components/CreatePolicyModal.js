import React, { useState, useId, useEffect, useRef, memo } from 'react';
import { Modal, Form, Spinner } from 'react-bootstrap';
import { Plus, Sparkles, FileText, CheckCircle2, AlertCircle } from 'lucide-react';

/**
 * [UC-15] Hộp thoại Tạo Chính Sách Kinh Doanh Mới cho toàn chuỗi (Shop Owner).
 * - Chức năng: Nhập tiêu đề (tối đa 200 ký tự), tóm tắt (tối đa 500 ký tự), nội dung điều khoản và trạng thái bật/ẩn;
 *   kiểm tra rỗng & trùng tên ngay trên client trước khi gửi.
 * - Bước tiếp theo: Khi submit gọi onCreate() -> OwnerPoliciesPage.handleCreatePolicy() -> POST /api/shops/policies.
 */
function CreatePolicyModal({
  show,
  onHide,
  onCreate,
  isCreating,
  existingPolicies = [],
  submitError = '',
  onClearSubmitError,
}) {
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [validationError, setValidationError] = useState('');

  const modalTitleId = useId();
  const titleInputRef = useRef(null);

  // Đặt lại toàn bộ trường nhập liệu về mặc định mỗi khi mở lại modal.
  useEffect(() => {
    if (show) {
      setTitle('');
      setSummary('');
      setContent('');
      setIsActive(true);
      setValidationError('');
    }
  }, [show]);

  // Tự động đưa con trỏ vào ô nhập Tên chính sách sau khi modal mở xong.
  const handleEntered = () => {
    if (titleInputRef.current) {
      titleInputRef.current.focus();
    }
  };

  /**
   * [UC-15] Kiểm tra tên chính sách không rỗng và không trùng (không phân biệt hoa/thường) với danh sách hiện có,
   * sau đó truyền payload sạch cho onCreate -> POST /api/shops/policies.
   */
  const handleSubmit = (e) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setValidationError('Vui lòng nhập tên chính sách.');
      return;
    }

    const isDuplicate = existingPolicies.some(
      (p) => (p.title || '').trim().toLowerCase() === cleanTitle.toLowerCase()
    );
    if (isDuplicate) {
      setValidationError(`Chính sách "${cleanTitle}" đã tồn tại. Vui lòng chọn tên khác.`);
      return;
    }

    onCreate({
      title: cleanTitle,
      summary: summary.trim(),
      content: content.trim(),
      isActive,
    });
  };

  return (
    <Modal
      show={show}
      onHide={onHide}
      onEntered={handleEntered}
      centered
      backdrop="static"
      keyboard={!isCreating}
      aria-labelledby={modalTitleId}
      dialogClassName="vestora-modal-dialog policy-create-modal-dialog"
    >
      {/* Phần đầu hộp thoại (Header) */}
      <div className="vestora-modal-header">
        <div className="modal-header-brand-wrap">
          <div className="modal-header-icon-badge gold" aria-hidden="true">
            <Plus size={20} />
          </div>
          <div>
            <h5 id={modalTitleId} className="modal-title-main">
              Tạo Chính Sách Mới
            </h5>
            <p className="modal-subtitle-text">
              Thiết lập quy chuẩn điều khoản hoạt động áp dụng thống nhất cho toàn chuỗi VESTORA
            </p>
          </div>
        </div>

        <button
          type="button"
          className="btn-close"
          onClick={onHide}
          aria-label="Đóng cửa sổ"
          disabled={isCreating}
        />
      </div>

      <form id="create-policy-form" onSubmit={handleSubmit}>
        {/* Thân hộp thoại gồm 3 phần: Nhận diện, Nội dung điều khoản và Trạng thái hiển thị */}
        <div className="vestora-modal-body">
          {validationError || submitError ? (
            <div className="alert alert-danger py-2 px-3 mb-3 d-flex align-items-center gap-2 small" role="alert">
              <AlertCircle size={15} className="flex-shrink-0" />
              <span>{validationError || submitError}</span>
            </div>
          ) : null}

          {/* Mục 1: Thông tin nhận diện (Tên chính sách & Tóm tắt) */}
          <div className="modal-section-card mb-3">
            <div className="modal-section-header">
              <span className="modal-section-title">
                <FileText size={14} className="text-gold" aria-hidden="true" />
                <span>1. Thông Tin Nhận Diện Chính Sách</span>
              </span>
              <span className="badge bg-light text-dark border">Bắt buộc</span>
            </div>

            <div className="mb-3">
              <div className="d-flex justify-content-between align-items-center mb-1">
                <label htmlFor="modal-policy-title" className="modal-field-label">
                  <span>Tên chính sách</span>
                  <span className="req" aria-hidden="true">*</span>
                </label>
                <span className="policy-char-counter small">{title.length}/200</span>
              </div>
              <input
                ref={titleInputRef}
                id="modal-policy-title"
                type="text"
                className="form-control"
                maxLength={200}
                placeholder="Ví dụ: Chính Sách Thuê Trang Phục VESTORA..."
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (validationError) setValidationError('');
                  if (submitError && onClearSubmitError) onClearSubmitError();
                }}
                required
              />
            </div>

            <div>
              <div className="d-flex justify-content-between align-items-center mb-1">
                <label htmlFor="modal-policy-summary" className="modal-field-label d-flex align-items-center gap-1">
                  <Sparkles size={13} className="text-gold" aria-hidden="true" />
                  <span>Tóm tắt nổi bật (Tùy chọn)</span>
                </label>
                <span className="policy-char-counter small">{summary.length}/500</span>
              </div>
              <textarea
                id="modal-policy-summary"
                rows={2}
                maxLength={500}
                className="form-control"
                placeholder="Tóm tắt ngắn gọn 1-2 câu điểm cốt lõi của chính sách này để hiển thị trên khung tóm lược..."
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>
          </div>

          {/* Mục 2: Soạn thảo nội dung điều khoản chi tiết */}
          <div className="modal-section-card mb-3">
            <div className="modal-section-header">
              <span className="modal-section-title">
                <Sparkles size={14} className="text-gold" aria-hidden="true" />
                <span>2. Nội Dung Điều Khoản Chi Tiết</span>
              </span>
              <span className="badge bg-light text-dark border">Văn bản</span>
            </div>

            <div className="d-flex justify-content-between align-items-center mb-1">
              <label htmlFor="modal-policy-content" className="modal-field-label">
                <span>Nội dung chi tiết</span>
              </label>
              <span className="text-muted small" style={{ fontSize: '11.5px' }}>
                Hỗ trợ đánh số (1., 2.) & gạch đầu dòng (-)
              </span>
            </div>
            <textarea
              id="modal-policy-content"
              rows={6}
              className="form-control"
              placeholder="1. Điều Kiện Áp Dụng&#10;- Điều khoản 1&#10;- Điều khoản 2&#10;&#10;2. Quyền Lợi & Trách Nhiệm&#10;- Nội dung chi tiết..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>

          {/* Mục 3: Bật/Tắt trạng thái công khai cho khách hàng */}
          <div className="modal-section-card mb-0">
            <div className="modal-section-header">
              <span className="modal-section-title">
                <CheckCircle2 size={14} className="text-emerald" aria-hidden="true" />
                <span>3. Trạng Thái Hiển Thị</span>
              </span>
              <span className={`badge ${isActive ? 'bg-success-subtle text-success border-success-subtle' : 'bg-light text-secondary border'}`}>
                {isActive ? 'Đang Kích Hoạt' : 'Tạm Ẩn'}
              </span>
            </div>

            <div className="d-flex align-items-center justify-content-between p-2">
              <div>
                <span className="fw-semibold d-block text-dark small">Hiển thị cho khách hàng</span>
                <small className="text-muted">
                  Bật để khách hàng có thể đọc chính sách này trên Cổng Khách Hàng (/policy).
                </small>
              </div>
              <Form.Check
                type="switch"
                id="modal-policy-isactive"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="m-0 fs-5"
                aria-label="Kích hoạt chính sách"
              />
            </div>
          </div>
        </div>

        {/* Chân hộp thoại chứa nút Hủy và Tạo chính sách */}
        <div className="vestora-modal-footer">
          <button
            type="button"
            className="btn-modal-secondary"
            onClick={onHide}
            disabled={isCreating}
          >
            Hủy Bỏ
          </button>
          <button
            type="submit"
            className="btn-modal-primary"
            disabled={isCreating}
          >
            {isCreating ? (
              <>
                <Spinner size="sm" animation="border" />
                <span>Đang tạo...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={15} />
                <span>Tạo Chính Sách</span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default memo(CreatePolicyModal);
