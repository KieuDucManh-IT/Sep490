import React, { useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';
import { PackageCheck } from 'lucide-react';
import WarehouseWorkflowProgress from '../../../components/WarehouseWorkflowProgress';
import { WarehouseCancelledNote } from '../../../components/WarehouseCancelSlipModal';
import { INBOUND_STATUS_LABELS, TRANSFER_STATUS_LABELS, labelOf } from '../../../constants/warehouseLabels';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import TransferLinesTable from './TransferLinesTable';
import ApprovePanel from './ApprovePanel';
import PickPanel from './PickPanel';
import ReceivePanel from './ReceivePanel';
import SourceDecisionPanel from './SourceDecisionPanel';
import { idOf, locationName, transferStatusLabel } from './transferHelpers';

// TASK-016 D1: nhận một phần (chưa chốt) phiếu vẫn ở `shipped`; chốt nhận → `completed`.
const RECEIVING_STATUSES = ['shipped'];

/** Panel nhập liệu ứng với vai trò + trạng thái phiếu; null = chỉ xem. */
// outgoing: chi nhánh đang xem là nơi xuất của phiếu chi nhánh sang chi nhánh
function panelFor(mode, status, outgoing) {
  if (outgoing && status === 'requested') return 'source';
  if (outgoing) return status === 'approved' ? 'pick' : null;
  if (mode === 'warehouse' && status === 'requested') return 'approve';
  if (mode === 'staff' && status === 'approved') return 'pick';
  if (mode === 'branch' && RECEIVING_STATUSES.includes(status)) return 'receive';
  return null;
}

function guidanceFor(mode, status, outgoing) {
  if (outgoing && status === 'requested') return 'Kiểm hàng tại cửa hàng, nhập số giao được từng dòng rồi xác nhận. Giao ít hơn hoặc từ chối thì ghi lý do để kho tổng điều phối lại.';
  if (outgoing && status === 'approved') return 'Lấy hàng tại cửa hàng cho đơn cần gom, lưu phân bổ rồi xác nhận xuất.';
  if (outgoing && status === 'preparing') return 'Kiểm lại hàng đã soạn rồi xác nhận xuất sang chi nhánh nhận.';
  if (outgoing) return '';
  if (mode === 'warehouse' && status === 'requested') return 'Kiểm tra số lượng khả dụng, chọn nhân viên phụ trách rồi duyệt phiếu.';
  if (mode === 'staff' && status === 'approved') return 'Bấm "Lấy theo gợi ý" để điền sẵn kệ và món, sửa nếu cần rồi lưu phân bổ.';
  if (mode === 'staff' && status === 'preparing') return 'Rà soát phân bổ trước khi xác nhận xuất hàng khỏi kho tổng.';
  if (mode === 'branch' && RECEIVING_STATUSES.includes(status)) return 'Mặc định mọi món đã xuất là Đạt; chỉ đánh dấu món cần xử lý hoặc mất rồi xác nhận.';
  return '';
}

function canCancel(mode, status, transfer) {
  // Phiếu gom hàng của đơn chỉ hủy theo đơn
  if (transfer.sourceOrderId) return false;
  if (mode === 'warehouse') return ['requested', 'approved', 'preparing'].includes(status);
  return mode === 'branch' && status === 'requested';
}

// Phiếu nhập cho phần thiếu và phiếu chuyển tiếp sinh ra từ yêu cầu này
function LinkedDocuments({ transfer }) {
  const receipts = transfer.shortageReceipts || [];
  const forwards = transfer.forwardTransfers || [];
  if (!receipts.length && !forwards.length) return null;
  return <div className="wm-detail-grid mb-3">
    {receipts.length > 0 && <div>
      <small>Phiếu nhập cho phần thiếu</small>
      {receipts.map((row) => <strong key={row._id} className="d-block">
        {row.receiptCode} · {labelOf(INBOUND_STATUS_LABELS, row.status, row.status)}
      </strong>)}
    </div>}
    {forwards.length > 0 && <div>
      <small>Phiếu chuyển tiếp</small>
      {forwards.map((row) => <strong key={row._id} className="d-block">
        {row.transferCode} · {labelOf(TRANSFER_STATUS_LABELS, row.status, row.status)}
      </strong>)}
    </div>}
  </div>;
}

// Quản lý kho giao nhân viên cho phiếu gom hàng xuất từ kho tổng
function AssignStaffControl({ transfer, staff, busy, onAction }) {
  const [staffId, setStaffId] = useState('');
  const assign = () => onAction(
    () => stockTransferService.assignStaff(transfer._id, staffId),
    'Đã giao nhân viên soạn phiếu gom hàng.',
  );
  return <div className="wm-stock-actions justify-content-start mb-3">
    <select aria-label="Nhân viên soạn hàng" value={staffId} onChange={(event) => setStaffId(event.target.value)}>
      <option value="">Chọn nhân viên soạn hàng</option>
      {(staff || []).map((person) => <option key={person._id} value={person._id}>{person.FullName || person.Email}</option>)}
    </select>
    <button type="button" disabled={busy || !staffId} onClick={assign}>Giao nhân viên</button>
  </div>;
}

/** Chi tiết một phiếu điều chuyển kèm panel thao tác theo vai trò. */
export default function TransferDetailModal({ mode, transfer, branchId = '', staff, storages, busy, error, notice, onAction, onError, onCancel, onHide }) {
  const { status } = transfer;
  const outgoing = mode === 'branch' && transfer.direction === 'branch_to_branch' && Boolean(branchId)
    && idOf(transfer.toLocationId?.shopId) !== branchId;
  const panel = panelFor(mode, status, outgoing);
  const guidance = guidanceFor(mode, status, outgoing);
  const canShip = status === 'preparing' && (mode === 'staff' || outgoing);
  const canAssign = mode === 'warehouse' && transfer.sourceOrderId && status === 'approved'
    && transfer.fromLocationId?.type === 'warehouse' && !transfer.assignedStaffId;
  const cancelButton = canCancel(mode, status, transfer)
    ? <button type="button" className="danger" disabled={busy} onClick={onCancel}>Hủy phiếu</button>
    : null;
  // Panel mount lại khi phiếu được tải lại để lấy số liệu mới nhất từ server.
  const panelKey = `${transfer._id}:${status}:${transfer.updatedAt || ''}`;
  const panelProps = { transfer, busy, onAction, onError, cancelButton };

  return <Modal show onHide={onHide} size="xl" centered scrollable dialogClassName="wm-transfer-modal">
    <Modal.Header closeButton>
      <div className="wm-stock-detail-heading mb-0">
        <div>
          <small>{transfer.transferCode} · {transferStatusLabel(transfer)}
            {transfer.hasDiscrepancy && <span className="wm-status-badge status-cancelled ms-2">Có chênh lệch</span>}</small>
          <Modal.Title as="h2">{locationName(transfer.toLocationId)}</Modal.Title>
          <p>Kho xuất: {locationName(transfer.fromLocationId)} · Người tạo: {transfer.createdBy?.FullName || '—'}</p>
          {transfer.parentTransferId && <p className="mb-0">Chuyển tiếp từ {transfer.parentTransferId.transferCode}</p>}
          {transfer.sourceOrderId && <p className="mb-0">
            Gom cho đơn {transfer.sourceOrderId.orderCode || ''}
            {transfer.assignedStaffId ? ` · Nhân viên soạn: ${transfer.assignedStaffId.FullName || '—'}` : ''}
          </p>}
          {transfer.shortShipReason && <p className="mb-0 text-danger">Xuất thiếu: {transfer.shortShipReason}</p>}
          {transfer.sourceDecisionReason && <p className="mb-0 text-danger">
            {status === 'rejected' ? 'Chi nhánh lấy từ chối' : 'Chi nhánh lấy giảm số'}: {transfer.sourceDecisionReason}
          </p>}
        </div>
      </div>
    </Modal.Header>
    <Modal.Body className="wm-stock-detail">
      {error && <Alert variant="danger" className="py-2">{error}</Alert>}
      {notice && <Alert variant="success" className="py-2">{notice}</Alert>}
      <WarehouseWorkflowProgress flow="transfer" status={status} />
      <WarehouseCancelledNote slip={transfer} />
      <LinkedDocuments transfer={transfer} />
      {canAssign && <AssignStaffControl transfer={transfer} staff={staff} busy={busy} onAction={onAction} />}
      {guidance && <div className="wm-action-guidance"><PackageCheck size={17} /><div><strong>Bước tiếp theo</strong>{guidance}</div></div>}
      {panel === 'approve' && <ApprovePanel key={panelKey} {...panelProps} staff={staff} />}
      {panel === 'pick' && <PickPanel key={panelKey} {...panelProps} storages={storages || []} fromStore={outgoing} />}
      {panel === 'receive' && <ReceivePanel key={panelKey} {...panelProps} />}
      {panel === 'source' && <SourceDecisionPanel key={panelKey} {...panelProps} />}
      {!panel && <>
        <TransferLinesTable transfer={transfer} />
        <div className="wm-stock-actions">
          {cancelButton}
          {canShip && <button type="button" disabled={busy}
            onClick={() => onAction(() => stockTransferService.ship(transfer._id), outgoing
              ? 'Đã xác nhận xuất hàng sang chi nhánh nhận.'
              : 'Đã xác nhận xuất hàng khỏi kho tổng.')}>Xác nhận xuất kho</button>}
        </div>
      </>}
    </Modal.Body>
  </Modal>;
}
