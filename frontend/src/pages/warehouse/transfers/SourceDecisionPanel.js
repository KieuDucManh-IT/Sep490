import React, { useState } from 'react';
import { Form } from 'react-bootstrap';
import stockTransferService from '../../../services/warehouse/stockTransferService';

import { VariantCell } from '../../../components/warehouse';

/**
 * Khởi tạo số lượng giao được ban đầu bằng đúng số lượng yêu cầu của từng dòng
 */
const initialQuantities = (transfer) => Object.fromEntries(
  (transfer.items || []).map((line) => [line._id, String(line.quantityRequested)]),
);

/** Chi nhánh lấy hàng xác nhận số giao được từng dòng, hoặc từ chối cả phiếu gom. Giảm hay từ chối phải có lý do. */
export default function SourceDecisionPanel({ transfer, busy, onAction, onError }) {
  const lines = transfer.items || [];
  const [quantities, setQuantities] = useState(() => initialQuantities(transfer));
  const [reason, setReason] = useState('');
  /**
   * Chuyển số lượng giao được đang nhập của một dòng phiếu sang kiểu số
   */
  const valueOf = (line) => Number(quantities[line._id]);
  /**
   * Kiểm tra số lượng giao được có nằm ngoài khoảng số nguyên từ không đến số yêu cầu
   */
  const outOfRange = (line) => !Number.isInteger(valueOf(line)) || valueOf(line) < 0
    || valueOf(line) > Number(line.quantityRequested);
  const invalid = lines.some(outOfRange);
  const reduced = !invalid && lines.some((line) => valueOf(line) < Number(line.quantityRequested));

  /**
   * Kiểm tra số lượng giao và lý do giảm số rồi gửi xác nhận phiếu gom hàng
   */
  const confirm = () => {
    if (invalid) { onError('Số giao được phải là số nguyên từ 0 đến số yêu cầu.'); return; }
    if (reduced && !reason.trim()) { onError('Nhập lý do khi giao ít hơn số yêu cầu.'); return; }
    const items = lines.map((line) => ({ detailId: line._id, quantityApproved: valueOf(line) }));
    onAction(
      () => stockTransferService.sourceDecision(transfer._id, { decision: 'confirm', reason: reason.trim(), items }),
      reduced ? 'Đã xác nhận phần giao được, kho tổng sẽ điều phối lại phần còn lại.' : 'Đã xác nhận đủ số yêu cầu.',
    );
  };

  /**
   * Kiểm tra lý do bắt buộc và gửi yêu cầu từ chối toàn bộ phiếu gom hàng
   */
  const reject = () => {
    if (!reason.trim()) { onError('Nhập lý do từ chối phiếu.'); return; }
    onAction(
      () => stockTransferService.sourceDecision(transfer._id, { decision: 'reject', reason: reason.trim() }),
      'Đã từ chối phiếu gom hàng.',
    );
  };

  return <>
    <div className="wm-table-wrap"><table>
      <thead><tr><th>Sản phẩm / SKU</th><th>Số yêu cầu</th><th>Số giao được</th></tr></thead>
      <tbody>{lines.map((line) => <tr key={line._id} className={outOfRange(line) ? 'wm-transfer-row-short' : undefined}>
        <td><VariantCell variant={line.variantId} /></td>
        <td>{line.quantityRequested}</td>
        <td><input
          className="wm-count-input" type="number" min="0" max={line.quantityRequested} aria-label="Số giao được"
          value={quantities[line._id] ?? ''}
          onChange={(event) => setQuantities({ ...quantities, [line._id]: event.target.value })}
        /></td>
      </tr>)}</tbody>
    </table></div>
    <Form.Group className="mb-3" controlId="source-decision-reason">
      <Form.Label>Lý do {reduced ? '(bắt buộc vì giao ít hơn số yêu cầu)' : '(bắt buộc khi từ chối)'}</Form.Label>
      <Form.Control as="textarea" rows={2} maxLength={500} value={reason}
        onChange={(event) => setReason(event.target.value)} placeholder="Ví dụ: món đang trưng bày, món bị lỗi" />
    </Form.Group>
    <div className="wm-stock-actions">
      <button type="button" className="danger" disabled={busy} onClick={reject}>Từ chối cả phiếu</button>
      <button type="button" disabled={busy || invalid} onClick={confirm}>Xác nhận</button>
    </div>
  </>;
}
