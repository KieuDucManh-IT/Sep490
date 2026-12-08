import React from 'react';
import { Modal, Spinner } from 'react-bootstrap';
import { AlertTriangle, Trash2 } from 'lucide-react';

/**
 * [UC-13] Modal xác nhận xóa chi nhánh (chỉ dành cho Shop Owner, bảo vệ tối thiểu 1 cơ sở trên chuỗi).
 */
export default function DeleteBranchModal({
  show,
  onHide,
  branch,
  onConfirm,
  deleting = false,
}) {
  if (!branch) return null;

  return (
    <Modal
      show={show}
      onHide={() => !deleting && onHide()}
      dialogClassName="vestora-modal-dialog modal-danger"
      backdrop="static"
      centered
    >
      <div className="vestora-modal-header">
        <div className="modal-header-brand-wrap">
          <div className="modal-header-icon-badge delete">
            <AlertTriangle size={20} />
          </div>
          <div>
            <h5 className="modal-title-main">Xác Nhận Xóa Chi Nhánh</h5>
            <p className="modal-subtitle-text">{branch.name}</p>
          </div>
        </div>
        <button
          type="button"
          className="btn-close"
          onClick={onHide}
          disabled={deleting}
          aria-label="Đóng"
        />
      </div>

      <div className="vestora-modal-body">
        <p className="mb-2 text-dark">
          Bạn có chắc chắn muốn xóa chi nhánh <strong>{branch.name}</strong> khỏi hệ thống không?
        </p>
        <p className="small text-muted mb-0">
          Chi nhánh sẽ ngừng hoạt động và hủy phân công quản lý hiện tại (hệ thống luôn giữ lại ít nhất 1 chi nhánh trong chuỗi).
        </p>
      </div>

      <div className="vestora-modal-footer">
        <button
          type="button"
          className="btn-modal-secondary"
          onClick={onHide}
          disabled={deleting}
        >
          Hủy Bỏ
        </button>
        <button
          type="button"
          className="btn-modal-danger"
          onClick={() => onConfirm(branch._id)}
          disabled={deleting}
        >
          {deleting ? (
            <>
              <Spinner size="sm" animation="border" />
              <span>Đang xóa...</span>
            </>
          ) : (
            <>
              <Trash2 size={14} />
              <span>Xóa Chi Nhánh</span>
            </>
          )}
        </button>
      </div>
    </Modal>
  );
}

