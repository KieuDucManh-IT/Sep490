import React, { useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';
import { Link, useNavigate } from 'react-router-dom';
import { PackageCheck } from 'lucide-react';
import WarehouseWorkflowProgress from '../../../components/WarehouseWorkflowProgress';
import { StatusBadge } from '../../../components/warehouse';
import { WarehouseCancelledNote } from '../../../components/WarehouseCancelSlipModal';
import { INBOUND_STATUS_LABELS, formatVariantName, labelOf } from '../../../constants/warehouseLabels';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { INBOUND_PREFILL_PATH } from '../inboundReceipts/inboundHelpers';
import TransferLinesTable from './TransferLinesTable';
import PickPanel from './PickPanel';
import ReceivePanel from './ReceivePanel';
import SourceDecisionPanel from './SourceDecisionPanel';
import {
  idOf, isDispatchedSource, isOrderSupplierParent, isReplenishmentRequest, locationName, transferStatusLabel,
} from './transferHelpers';

// TASK-016 D1: nhận một phần (chưa chốt) phiếu vẫn ở `shipped`; chốt nhận → `completed`.
const RECEIVING_STATUSES = ['shipped'];
const DISPATCH_PATH = '/warehousemanager/consolidation-dispatch';
const CHILD_KIND_LABELS = { dispatch: 'Điều phối', forward: 'Chuyển tiếp hàng nhập NCC' };

/** Panel nhập liệu ứng với vai trò + trạng thái phiếu; null = chỉ xem. */
// outgoing: chi nhánh đang xem là nơi xuất của phiếu chi nhánh sang chi nhánh
function panelFor(mode, status, outgoing) {
  if (outgoing && status === 'requested') return 'source';
  if (outgoing) return status === 'approved' ? 'pick' : null;
  if (mode === 'staff' && status === 'approved') return 'pick';
  if (mode === 'branch' && RECEIVING_STATUSES.includes(status)) return 'receive';
  return null;
}

// Yêu cầu bổ sung đang chờ quản lý kho điều phối (lần đầu hoặc điều phối lại)
const waitingDispatch = (transfer) => isReplenishmentRequest(transfer)
  && (transfer.status === 'requested' || (transfer.status === 'dispatched' && transfer.dispatch?.status === 'pending'));

function guidanceFor(mode, transfer, outgoing) {
  const { status } = transfer;
  if (outgoing && status === 'requested') return 'Kiểm hàng tại cửa hàng, nhập số giao được từng dòng rồi xác nhận. Giao ít hơn hoặc từ chối thì ghi lý do để kho tổng điều phối lại.';
  if (outgoing && status === 'approved') return 'Món đã được giữ sẵn khi duyệt: lấy theo danh sách, tích đủ rồi xác nhận, sau đó xuất.';
  if (outgoing && status === 'preparing') return 'Kiểm lại hàng đã soạn rồi xác nhận xuất sang chi nhánh nhận.';
  if (outgoing) return '';
  if (mode === 'warehouse' && waitingDispatch(transfer)) return 'Bấm "Điều phối" để chia yêu cầu cho kho tổng, chi nhánh khác hoặc nhập NCC.';
  if (mode === 'branch' && waitingDispatch(transfer)) return 'Yêu cầu đang chờ kho tổng điều phối nơi lấy hàng.';
  if (mode === 'staff' && status === 'approved') return 'Món đã được giữ sẵn theo kệ: đi lấy theo danh sách, tích đủ rồi xác nhận. Dòng còn thiếu thì soạn bù bằng "Lấy theo gợi ý".';
  if (mode === 'staff' && status === 'preparing') return 'Rà soát phân bổ trước khi xác nhận xuất hàng khỏi kho tổng.';
  if (mode === 'branch' && RECEIVING_STATUSES.includes(status)) return 'Mặc định mọi món đã xuất là Đạt; chỉ đánh dấu món cần xử lý hoặc mất rồi xác nhận.';
  return '';
}

function canCancel(mode, status, transfer) {
  // Phiếu gom của đơn chỉ hủy theo đơn, phiếu con của yêu cầu chỉ hủy theo yêu cầu
  if (transfer.sourceOrderId || transfer.childKind) return false;
  if (transfer.isRequest) return ['requested', 'dispatched'].includes(status) && ['warehouse', 'branch'].includes(mode);
  if (mode === 'warehouse') return ['requested', 'approved', 'preparing'].includes(status);
  return mode === 'branch' && status === 'requested';
}

// Các phiếu con, phiếu nhập và phần đã bỏ của một yêu cầu bổ sung
function LinkedDocuments({ transfer }) {
  const receipts = transfer.shortageReceipts || [];
  const children = transfer.childTransfers || transfer.forwardTransfers || [];
  const dropped = transfer.dispatch?.dropped || [];
  if (!receipts.length && !children.length && !dropped.length) return null;
  return <div className="wm-detail-grid mb-3">
    {children.length > 0 && <div>
      <small>Phiếu con</small>
      {children.map((row) => <strong key={row._id} className="d-block">
        {row.transferCode} · {CHILD_KIND_LABELS[row.childKind] || 'Chuyển tiếp'} · từ {locationName(row.fromLocationId)}
        {' · '}{row.status === 'requested' ? row.quantityRequested : row.quantityApproved} món · {transferStatusLabel(row)}
        {row.sourceDecisionReason && <small className="d-block text-danger">Lý do: {row.sourceDecisionReason}</small>}
      </strong>)}
    </div>}
    {receipts.length > 0 && <div>
      <small>Phiếu nhập NCC</small>
      {receipts.map((row) => <strong key={row._id} className="d-block">
        {row.receiptCode} · {labelOf(INBOUND_STATUS_LABELS, row.status, row.status)}
      </strong>)}
    </div>}
    {dropped.length > 0 && <div>
      <small>Phần không giao</small>
      {dropped.map((row, index) => <strong key={`${idOf(row.variantId)}-${index}`} className="d-block">
        {row.quantity} món · {row.reason || 'không có lý do'}
      </strong>)}
    </div>}
  </div>;
}

// Nhắc quản lý kho tạo phiếu nhập cho phần NCC đã điều phối mà chưa có phiếu
function ReceiptReminder({ transfer }) {
  const navigate = useNavigate();
  const lines = transfer.supplierLines || [];
  if (!lines.length) return null;
  const total = lines.reduce((sum, line) => sum + line.quantityExpected, 0);
  const openForm = () => navigate(INBOUND_PREFILL_PATH, {
    state: { inboundPrefill: {
      forTransferId: transfer._id, transferCode: transfer.transferCode,
      orderCode: transfer.isOrderSupplier ? transfer.sourceOrderId?.orderCode || '' : '',
      locationName: locationName(transfer.toLocationId), lines,
    } },
  });
  return <Alert variant="warning" className="py-2 d-flex flex-wrap gap-2 align-items-center">
    Chưa tạo phiếu nhập cho {total} món ({lines.map((line) => formatVariantName(line.variant)).join(', ')}).
    <button type="button" className="secondary wm-button-sm" onClick={openForm}>Tạo tiếp</button>
  </Alert>;
}

// Quản lý kho giao nhân viên cho phiếu lấy hàng xuất từ kho tổng
function AssignStaffControl({ transfer, staff, busy, onAction }) {
  const [staffId, setStaffId] = useState('');
  const assign = () => onAction(
    () => stockTransferService.assignStaff(transfer._id, staffId),
    'Đã giao nhân viên soạn phiếu.',
  );
  return <div className="wm-stock-actions justify-content-start mb-3">
    <select aria-label="Nhân viên soạn hàng" value={staffId} onChange={(event) => setStaffId(event.target.value)}>
      <option value="">Chọn nhân viên soạn hàng</option>
      {(staff || []).map((person) => <option key={person._id} value={person._id}>{person.FullName || person.Email}</option>)}
    </select>
    <button type="button" disabled={busy || !staffId} onClick={assign}>Giao nhân viên</button>
  </div>;
}

// Dòng phụ dưới tiêu đề: người tạo, nhân viên soạn, phiếu liên quan
function headerFacts(transfer) {
  const facts = [`Người tạo: ${transfer.createdBy?.FullName || '—'}`];
  if (transfer.assignedStaffId && (transfer.sourceOrderId || transfer.childKind)) {
    facts.push(`Nhân viên soạn: ${transfer.assignedStaffId.FullName || '—'}`);
  }
  if (transfer.sourceOrderId) {
    const label = isOrderSupplierParent(transfer) ? 'Nhập NCC cho đơn' : 'Gom cho đơn';
    facts.push(`${label} ${transfer.sourceOrderId.orderCode || ''}`);
  }
  if (transfer.parentTransferId) {
    const kind = transfer.childKind === 'dispatch' ? 'Phiếu con của' : 'Chuyển tiếp từ';
    facts.push(`${kind} ${transfer.parentTransferId.transferCode}`);
  }
  return facts;
}

// Các cảnh báo gộp vào một khung vàng ở đầu thân cửa sổ
function warningsOf(transfer) {
  const warnings = [];
  if (transfer.dispatch?.redispatch) {
    warnings.push(`Điều phối lại${transfer.dispatch.redispatchReason ? `: ${transfer.dispatch.redispatchReason}` : ''}`);
  }
  if (transfer.shortShipReason) warnings.push(`Xuất thiếu: ${transfer.shortShipReason}`);
  if (transfer.sourceDecisionReason) {
    const label = transfer.status === 'rejected' ? 'Chi nhánh lấy từ chối' : 'Chi nhánh lấy giảm số';
    warnings.push(`${label}: ${transfer.sourceDecisionReason}`);
  }
  return warnings;
}

/** Chi tiết một phiếu điều chuyển kèm panel thao tác theo vai trò. */
export default function TransferDetailModal({ mode, transfer, branchId = '', staff, storages, busy, error, notice, onAction, onError, onCancel, onHide }) {
  const { status } = transfer;
  const outgoing = mode === 'branch' && transfer.direction === 'branch_to_branch' && Boolean(branchId)
    && idOf(transfer.toLocationId?.shopId) !== branchId;
  const request = isReplenishmentRequest(transfer);
  const panel = panelFor(mode, status, outgoing);
  const guidance = guidanceFor(mode, transfer, outgoing);
  const canShip = status === 'preparing' && (mode === 'staff' || outgoing);
  const canAssign = mode === 'warehouse' && isDispatchedSource(transfer) && status === 'approved'
    && transfer.fromLocationId?.type === 'warehouse' && !transfer.assignedStaffId;
  const canDispatch = mode === 'warehouse' && waitingDispatch(transfer);
  const cancelButton = canCancel(mode, status, transfer)
    ? <button type="button" className="danger" disabled={busy} onClick={onCancel}>
      {request ? 'Hủy yêu cầu' : 'Hủy phiếu'}
    </button>
    : null;
  // Panel mount lại khi phiếu được tải lại để lấy số liệu mới nhất từ server.
  const panelKey = `${transfer._id}:${status}:${transfer.updatedAt || ''}`;
  const panelProps = { transfer, busy, onAction, onError, cancelButton };
  const warnings = warningsOf(transfer);

  return <Modal show onHide={onHide} size="xl" centered scrollable dialogClassName="wm-transfer-modal">
    <Modal.Header closeButton>
      <div className="wm-stock-detail-heading mb-0">
        <div>
          <Modal.Title as="h2" className="d-flex flex-wrap align-items-center gap-2">
            {transfer.transferCode}
            <StatusBadge status={status} labels={{ [status]: transferStatusLabel(transfer) }} fallback={status} />
            {transfer.hasDiscrepancy && <span className="wm-status-badge status-cancelled">Có chênh lệch</span>}
          </Modal.Title>
          <p className="mb-0">{request
            ? `Yêu cầu bổ sung cho ${locationName(transfer.toLocationId)}`
            : `${locationName(transfer.fromLocationId)} → ${locationName(transfer.toLocationId)}`}</p>
          <small className="text-muted">{headerFacts(transfer).join(' · ')}</small>
        </div>
      </div>
    </Modal.Header>
    <Modal.Body className="wm-stock-detail">
      {error && <Alert variant="danger" className="py-2">{error}</Alert>}
      {notice && <Alert variant="success" className="py-2">{notice}</Alert>}
      <WarehouseWorkflowProgress flow={request && transfer.isRequest ? 'request' : 'transfer'} status={status} />
      {warnings.length > 0 && <Alert variant="warning" className="py-2">
        {warnings.map((text) => <div key={text}>{text}</div>)}
      </Alert>}
      <WarehouseCancelledNote slip={transfer} />
      <LinkedDocuments transfer={transfer} />
      {mode === 'warehouse' && <ReceiptReminder transfer={transfer} />}
      {canAssign && <AssignStaffControl transfer={transfer} staff={staff} busy={busy} onAction={onAction} />}
      {guidance && <div className="wm-action-guidance"><PackageCheck size={17} /><div><strong>Bước tiếp theo</strong>{guidance}</div></div>}
      {panel === 'pick' && <PickPanel key={panelKey} {...panelProps} storages={storages || []} fromStore={outgoing} />}
      {panel === 'receive' && <ReceivePanel key={panelKey} {...panelProps} />}
      {panel === 'source' && <SourceDecisionPanel key={panelKey} {...panelProps} />}
      {!panel && <>
        <TransferLinesTable transfer={transfer} />
        <div className="wm-stock-actions">
          {cancelButton}
          {canDispatch && <Link className="wm-primary-button" to={`${DISPATCH_PATH}?open=replenishment:${transfer._id}`}>
            Điều phối
          </Link>}
          {canShip && <button type="button" disabled={busy}
            onClick={() => onAction(() => stockTransferService.ship(transfer._id), outgoing
              ? 'Đã xác nhận xuất hàng sang chi nhánh nhận.'
              : 'Đã xác nhận xuất hàng khỏi kho tổng.')}>Xác nhận xuất kho</button>}
        </div>
      </>}
    </Modal.Body>
  </Modal>;
}
