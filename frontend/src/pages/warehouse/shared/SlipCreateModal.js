import React from 'react';
import { Button, Modal, Spinner } from 'react-bootstrap';
import { Store } from 'lucide-react';
import './slipCreateModal.css';

/**
 * Khung modal tạo phiếu của chi nhánh (yêu cầu bổ sung hàng, trả hàng về kho tổng).
 * Không đóng khi bấm ra ngoài hoặc nhấn Esc, tránh mất các dòng đang chọn.
 * @param {object} props
 * @param {string} props.branchName chi nhánh đang chọn trên thanh điều hướng ('' nếu chưa có)
 * @param {React.ReactNode} props.summary tổng kết ở chân modal
 * @param {string} [props.error] lỗi của lần gửi gần nhất
 * @param {React.ComponentType} [props.icon] icon của dải nơi nhận (mặc định Store)
 * @param {string} [props.missingText] chữ hiện khi chưa có nơi nhận
 */
export default function SlipCreateModal({
  show, title, description, branchName, branchLabel, error, summary, submitText, canSubmit, busy, onSubmit, onHide, children,
  icon: Icon = Store, missingText = 'chưa chọn chi nhánh trên thanh điều hướng',
}) {
  return (
    <Modal show={show} onHide={onHide} size="xl" centered scrollable backdrop="static" keyboard={false} aria-labelledby="slip-create-title">
      <Modal.Header closeButton={!busy}>
        <div>
          <Modal.Title id="slip-create-title" className="fs-5 fw-bold">{title}</Modal.Title>
          <small className="text-muted">{description}</small>
        </div>
      </Modal.Header>
      <Modal.Body className="slip-create-body">
        <div className={`slip-create-branch ${branchName ? '' : 'is-missing'}`}>
          <Icon size={18} aria-hidden="true" />
          <span>{branchLabel}: <strong>{branchName || missingText}</strong></span>
        </div>
        {error && <div className="wm-error" role="alert">{error}</div>}
        {children}
      </Modal.Body>
      <Modal.Footer className="justify-content-between">
        <span className="text-muted small">{summary}</span>
        <div className="d-flex gap-2">
          <Button variant="outline-secondary" disabled={busy} onClick={onHide}>Đóng</Button>
          <Button variant="dark" disabled={busy || !canSubmit} onClick={onSubmit}>
            {busy && <Spinner size="sm" className="me-2" aria-hidden="true" />}
            {busy ? 'Đang gửi...' : submitText}
          </Button>
        </div>
      </Modal.Footer>
    </Modal>
  );
}

/** Khối trống bên trong modal (chưa chọn mặt hàng nào). */
export function SlipCreateEmpty({ icon: Icon, title, hint }) {
  return (
    <div className="slip-create-empty">
      <Icon size={30} aria-hidden="true" />
      <strong>{title}</strong>
      <span>{hint}</span>
    </div>
  );
}

/** Tên sản phẩm và dòng phụ "Màu · Size · SKU" của một biến thể. */
export function VariantTitle({ variant, fallback }) {
  const detail = [variant?.color, variant?.size && `Size ${variant.size}`, variant?.sku].filter(Boolean).join(' · ');
  return (
    <div className="slip-create-variant">
      <strong>{variant?.productId?.name || variant?.sku || fallback}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}
