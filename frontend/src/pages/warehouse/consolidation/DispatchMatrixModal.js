import React, { useMemo, useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';

const keyOf = (variantId, locationId) => `${variantId}|${locationId}`;

// Ô nhập điền sẵn theo gợi ý
const suggestedValues = (matrix) => Object.fromEntries(matrix.rows.flatMap((row) => row.cells
  .map((cell) => [keyOf(row.variantId, cell.locationId), String(cell.suggested || 0)])));

// Đổi các ô thành danh sách gửi lên server, bỏ ô 0
const toAllocations = (matrix, values) => matrix.rows.flatMap((row) => row.cells
  .map((cell) => ({
    variantId: row.variantId,
    fromLocationId: cell.locationId,
    quantity: Number(values[keyOf(row.variantId, cell.locationId)] || 0),
  }))
  .filter((item) => item.quantity > 0));

// Kiểm trên giao diện: ô hợp lệ, mỗi hàng chọn đúng bằng số còn thiếu. Server vẫn kiểm lại toàn bộ
const checkValues = (matrix, values) => {
  const badCells = new Set();
  const rowTotals = {};
  for (const row of matrix.rows) {
    let total = 0;
    for (const cell of row.cells) {
      const key = keyOf(row.variantId, cell.locationId);
      const value = Number(values[key] || 0);
      if (!Number.isInteger(value) || value < 0 || value > cell.available) badCells.add(key);
      total += Number.isFinite(value) ? value : 0;
    }
    rowTotals[row.variantId] = total;
  }
  const badRows = matrix.rows.filter((row) => rowTotals[row.variantId] !== row.missing);
  const sources = new Set(toAllocations(matrix, values).map((item) => item.fromLocationId));
  return { badCells, rowTotals, valid: !badCells.size && !badRows.length, transferCount: sources.size };
};

const variantLabel = (row) => [row.productName, row.sku, row.size, row.color].filter(Boolean).join(' · ');

/** Ma trận điều phối: hàng là mẫu còn thiếu, cột là nơi lấy. Quản lý kho sửa số rồi xác nhận. */
export default function DispatchMatrixModal({ matrix, busy, error, onConfirm, onNoSource, onHide }) {
  const suggestion = useMemo(() => suggestedValues(matrix), [matrix]);
  const [values, setValues] = useState(suggestion);
  const [askNoSource, setAskNoSource] = useState(false);
  const check = checkValues(matrix, values);
  const suggestionCheck = checkValues(matrix, suggestion);
  const { order, columns, rows } = matrix;

  return <Modal show onHide={onHide} size="xl" centered scrollable>
    <Modal.Header closeButton>
      <div>
        <small>{order.orderType === 'rental' ? 'Đơn thuê' : 'Đơn mua'} · giao ở {order.location?.name || order.location?.code}</small>
        <Modal.Title as="h2">Điều phối đơn {order.orderCode}</Modal.Title>
        {order.redispatch && <p className="mb-0 text-danger">Điều phối lại: chi nhánh lấy vừa giảm số hoặc từ chối.</p>}
      </div>
    </Modal.Header>
    <Modal.Body>
      {error && <Alert variant="danger" className="py-2">{error}</Alert>}
      {!rows.length && <Alert variant="info" className="py-2">Đơn không còn mẫu nào cần gom thêm.</Alert>}
      {rows.length > 0 && <div className="wm-table-wrap"><table>
        <thead><tr>
          <th>Mẫu còn thiếu</th>
          {columns.map((column) => <th key={column.locationId}>
            {column.type === 'warehouse' ? 'Kho tổng' : 'Chi nhánh'} {column.name || column.code}
          </th>)}
          <th>Đã chọn</th>
        </tr></thead>
        <tbody>{rows.map((row) => {
          const total = check.rowTotals[row.variantId];
          return <tr key={row.variantId} className={total !== row.missing ? 'wm-transfer-row-short' : undefined}>
            <td>{variantLabel(row)}</td>
            {row.cells.map((cell) => {
              const key = keyOf(row.variantId, cell.locationId);
              return <td key={cell.locationId}>
                <input
                  className={`wm-count-input ${check.badCells.has(key) ? 'is-invalid' : ''}`}
                  type="number" min="0" max={cell.available} aria-label={`Số lấy ở ${cell.locationId}`}
                  value={values[key] ?? '0'}
                  onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                />
                <small className={`d-block ${check.badCells.has(key) ? 'text-danger' : 'text-muted'}`}>(còn {cell.available})</small>
                {cell.reason && <small className="d-block text-danger">Từ chối: {cell.reason}</small>}
              </td>;
            })}
            <td><strong className={total === row.missing ? '' : 'text-danger'}>Đã chọn {total}/{row.missing}</strong></td>
          </tr>;
        })}</tbody>
      </table></div>}
      {rows.length > 0 && <p className="mb-2">Sẽ tạo {check.transferCount} phiếu chuyển.</p>}
      {askNoSource && <Alert variant="warning" className="py-2 d-flex flex-wrap gap-2 align-items-center">
        Phần còn thiếu sẽ được báo cho chi nhánh giao để chọn giao một phần hoặc hủy đơn. Tiếp tục?
        <button type="button" className="danger" disabled={busy} onClick={onNoSource}>Xác nhận không còn nguồn</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setAskNoSource(false)}>Quay lại</button>
      </Alert>}
      <div className="wm-stock-actions">
        <button type="button" className="danger" disabled={busy} onClick={() => setAskNoSource(true)}>Không còn nguồn</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setValues(suggestion)}>Khôi phục gợi ý</button>
        <button type="button" className="secondary" disabled={busy || !suggestionCheck.valid}
          onClick={() => onConfirm(toAllocations(matrix, suggestion))}>Duyệt theo gợi ý</button>
        <button type="button" disabled={busy || !check.valid}
          onClick={() => onConfirm(toAllocations(matrix, values))}>Xác nhận</button>
      </div>
    </Modal.Body>
  </Modal>;
}
