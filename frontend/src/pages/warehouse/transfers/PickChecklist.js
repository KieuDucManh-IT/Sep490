import React, { useMemo, useState } from 'react';
import { Alert } from 'react-bootstrap';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { idOf, itemCodeOf, lineName } from './transferHelpers';

const SWAP_REASONS = [
  { value: 'not_found', label: 'Không tìm thấy' },
  { value: 'damaged', label: 'Món hỏng' },
];

const byCode = (a, b) => String(a || '').localeCompare(String(b || ''), 'vi', { numeric: true, sensitivity: 'base' });

// Danh sách món đã gán cho phiếu, xếp theo kệ rồi theo mã món
const rowsOf = (transfer) => (transfer.items || [])
  .filter((line) => Number(line.quantityApproved) > 0)
  .flatMap((line) => (line.pickAllocations || []).flatMap((allocation) => (allocation.itemIds || []).map((item) => ({
    lineId: line._id,
    line,
    itemId: idOf(item),
    itemCode: itemCodeOf(item),
    shelfCode: allocation.storageId?.code || '',
  }))))
  .sort((a, b) => byCode(a.shelfCode, b.shelfCode) || byCode(a.itemCode, b.itemCode));

// Phân bổ hiện có của phiếu để gửi lại khi xác nhận đã lấy
const savedAllocations = (transfer, fromStore) => (transfer.items || [])
  .filter((line) => (line.pickAllocations || []).length)
  .map((line) => ({
    detailId: line._id,
    allocations: line.pickAllocations.map((allocation) => ({
      storageId: fromStore ? null : (allocation.storageId ? idOf(allocation.storageId) : null),
      quantity: Number(allocation.quantity),
      itemIds: (allocation.itemIds || []).map(idOf),
    })),
  }));

// Lấy hàng theo danh sách: món đã giữ sẵn khi duyệt, nhân viên tích từng món đã lấy
// Không thấy món hoặc món hỏng thì bấm Đổi món, hệ thống chọn món khác cùng mẫu (ưu tiên cùng kệ)
export default function PickChecklist({ transfer, fromStore = false, busy, onAction, cancelButton, onManual }) {
  const rows = useMemo(() => rowsOf(transfer), [transfer]);
  const [checked, setChecked] = useState(() => new Set());
  const [swapping, setSwapping] = useState(null);
  const [reason, setReason] = useState('not_found');
  const [note, setNote] = useState('');
  const allChecked = rows.length > 0 && rows.every((row) => checked.has(row.itemId));

  const toggle = (itemId) => setChecked((old) => {
    const next = new Set(old);
    if (next.has(itemId)) next.delete(itemId);
    else next.add(itemId);
    return next;
  });

  const openSwap = (row) => {
    setSwapping(row);
    setReason('not_found');
    setNote('');
  };

  const swap = () => onAction(
    () => stockTransferService.swapItem(transfer._id, {
      detailId: swapping.lineId, itemId: swapping.itemId, reason, note: note.trim(),
    }),
    'Đã đổi món. Món cũ chuyển sang chờ kiểm.',
  );

  const confirm = () => onAction(
    () => stockTransferService.savePick(transfer._id, { items: savedAllocations(transfer, fromStore) }),
    'Đã xác nhận lấy đủ hàng, có thể xuất.',
  );

  return <>
    <Alert variant="info" className="py-2">
      Các món dưới đây đã được giữ cho phiếu{fromStore ? '' : ', xếp theo thứ tự kệ'}. Lấy đúng món rồi tích "Đã lấy".
      Không thấy món hoặc món hỏng thì bấm "Đổi món".
    </Alert>
    <div className="wm-table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: 70 }}>Đã lấy</th>
            {!fromStore && <th>Kệ</th>}
            <th>Mã món</th>
            <th>Sản phẩm</th>
            <th style={{ width: 120 }} />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => <React.Fragment key={row.itemId}>
            <tr>
              <td><input type="checkbox" aria-label={`Đã lấy ${row.itemCode}`} checked={checked.has(row.itemId)}
                onChange={() => toggle(row.itemId)} /></td>
              {!fromStore && <td>{row.shelfCode || '—'}</td>}
              <td><strong>{row.itemCode}</strong></td>
              <td>{lineName(row.line)}</td>
              <td><button type="button" className="secondary wm-button-sm" disabled={busy} onClick={() => openSwap(row)}>Đổi món</button></td>
            </tr>
            {swapping?.itemId === row.itemId && <tr>
              <td colSpan={fromStore ? 4 : 5}>
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <span>Đổi món {row.itemCode}:</span>
                  <select aria-label="Lý do đổi món" value={reason} onChange={(event) => setReason(event.target.value)}>
                    {SWAP_REASONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                  <input aria-label="Ghi chú đổi món" maxLength={500} placeholder="Ghi chú (không bắt buộc)"
                    value={note} onChange={(event) => setNote(event.target.value)} />
                  <button type="button" className="wm-button-sm" disabled={busy} onClick={swap}>Xác nhận đổi</button>
                  <button type="button" className="secondary wm-button-sm" onClick={() => setSwapping(null)}>Thôi</button>
                </div>
              </td>
            </tr>}
          </React.Fragment>)}
          {!rows.length && <tr><td colSpan={5}>Phiếu chưa có món nào được giữ.</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="wm-stock-actions">
      {cancelButton}
      {onManual && <button type="button" className="secondary" disabled={busy} onClick={onManual}>Sửa phân bổ thủ công</button>}
      <button type="button" disabled={busy || !allChecked} onClick={confirm}>
        Xác nhận đã lấy đủ ({checked.size}/{rows.length})
      </button>
    </div>
  </>;
}
