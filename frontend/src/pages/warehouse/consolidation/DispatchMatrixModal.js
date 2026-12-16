import React, { useMemo, useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';

// Khóa ô của cột nhập NCC
export const SUPPLIER = 'supplier';
const keyOf = (variantId, locationId) => `${variantId}|${locationId}`;

// Ô nhập điền sẵn theo gợi ý, yêu cầu bổ sung có thêm cột NCC
const suggestedValues = (matrix) => Object.fromEntries(matrix.rows.flatMap((row) => [
  ...row.cells.map((cell) => [keyOf(row.variantId, cell.locationId), String(cell.suggested || 0)]),
  ...(matrix.hasSupplierColumn ? [[keyOf(row.variantId, SUPPLIER), String(row.supplierSuggested || 0)]] : []),
]));

// Đổi các ô thành danh sách gửi lên server, bỏ ô 0
const toAllocations = (matrix, values) => matrix.rows.flatMap((row) => {
  const places = row.cells.map((cell) => ({
    variantId: row.variantId,
    fromLocationId: cell.locationId,
    quantity: Number(values[keyOf(row.variantId, cell.locationId)] || 0),
  }));
  const supplier = matrix.hasSupplierColumn
    ? [{ variantId: row.variantId, sourceType: SUPPLIER, quantity: Number(values[keyOf(row.variantId, SUPPLIER)] || 0) }]
    : [];
  return [...places, ...supplier].filter((item) => item.quantity > 0);
});

// Kiểm trên giao diện: ô hợp lệ, mỗi hàng chọn đúng bằng số còn thiếu. Server vẫn kiểm lại toàn bộ
// Cột NCC không giới hạn số còn
const checkValues = (matrix, values) => {
  const badCells = new Set();
  const rowTotals = {};
  for (const row of matrix.rows) {
    let total = 0;
    const cells = [...row.cells, ...(matrix.hasSupplierColumn ? [{ locationId: SUPPLIER, available: Infinity }] : [])];
    for (const cell of cells) {
      const key = keyOf(row.variantId, cell.locationId);
      const value = Number(values[key] || 0);
      if (!Number.isInteger(value) || value < 0 || value > cell.available) badCells.add(key);
      total += Number.isFinite(value) ? value : 0;
    }
    rowTotals[row.variantId] = total;
  }
  const badRows = matrix.rows.filter((row) => rowTotals[row.variantId] !== row.missing);
  const allocations = toAllocations(matrix, values);
  const sources = new Set(allocations.filter((item) => item.fromLocationId).map((item) => item.fromLocationId));
  const supplierQuantity = allocations.filter((item) => item.sourceType === SUPPLIER)
    .reduce((total, item) => total + item.quantity, 0);
  return {
    badCells, rowTotals, valid: !badCells.size && !badRows.length, transferCount: sources.size, supplierQuantity,
  };
};

const variantLabel = (row) => [row.productName, row.sku, row.size, row.color].filter(Boolean).join(' · ');
const kindLabel = (order) => {
  if (order.orderType === 'replenishment') return 'Bổ sung chi nhánh';
  return order.orderType === 'rental' ? 'Đơn thuê' : 'Đơn mua';
};

// Hỏi lại trước thao tác đóng phần thiếu, needReason thì bắt nhập lý do
function ConfirmStep({ text, button, needReason, busy, onConfirm, onBack }) {
  const [reason, setReason] = useState('');
  return <Alert variant="warning" className="py-2">
    <p className="mb-2">{text}</p>
    {needReason && <textarea className="form-control mb-2" rows="2" maxLength={500} value={reason}
      placeholder="Lý do (bắt buộc)" aria-label="Lý do" onChange={(event) => setReason(event.target.value)} />}
    <div className="d-flex flex-wrap gap-2">
      <button type="button" className="danger wm-button-sm" disabled={busy || (needReason && !reason.trim())}
        onClick={() => onConfirm(reason.trim())}>{button}</button>
      <button type="button" className="secondary wm-button-sm" disabled={busy} onClick={onBack}>Quay lại</button>
    </div>
  </Alert>;
}

/**
 * Ma trận điều phối: hàng là mẫu còn thiếu, cột là nơi lấy. Quản lý kho sửa số rồi xác nhận.
 * Yêu cầu bổ sung có thêm cột "Nhập NCC"; đơn khách có nút "Không còn nguồn",
 * yêu cầu chưa điều phối có "Từ chối yêu cầu", yêu cầu điều phối lại có "Bỏ phần thiếu".
 */
export default function DispatchMatrixModal({ matrix, busy, error, onConfirm, onNoSource, onReject, onDrop, onHide }) {
  const suggestion = useMemo(() => suggestedValues(matrix), [matrix]);
  const [values, setValues] = useState(suggestion);
  const [ask, setAsk] = useState('');
  const check = checkValues(matrix, values);
  const suggestionCheck = checkValues(matrix, suggestion);
  const { order, columns, rows, hasSupplierColumn } = matrix;
  const isRequest = order.orderType === 'replenishment';
  const canReject = isRequest && order.status === 'requested';
  const canDrop = isRequest && order.status === 'dispatched';
  const resultText = `Sẽ tạo ${check.transferCount} phiếu chuyển`
    + (check.supplierQuantity ? ` + phiếu nhập ${check.supplierQuantity} món` : '') + '.';

  const inputCell = (row, locationId, max) => {
    const key = keyOf(row.variantId, locationId);
    return <input
      className={`wm-count-input ${check.badCells.has(key) ? 'is-invalid' : ''}`}
      type="number" min="0" max={max} aria-label={`Số lấy ở ${locationId}`}
      value={values[key] ?? '0'}
      onChange={(event) => setValues({ ...values, [key]: event.target.value })}
    />;
  };

  return <Modal show onHide={onHide} size="xl" centered scrollable>
    <Modal.Header closeButton>
      <div>
        <small>{kindLabel(order)} · {isRequest ? 'chi nhánh xin' : 'giao ở'} {order.location?.name || order.location?.code}</small>
        <Modal.Title as="h2">{isRequest ? 'Điều phối yêu cầu' : 'Điều phối đơn'} {order.orderCode}</Modal.Title>
        {order.redispatch && <p className="mb-0 text-danger">
          Điều phối lại{order.redispatchReason ? ` · ${order.redispatchReason}` : ': chi nhánh lấy vừa giảm số hoặc từ chối.'}
        </p>}
      </div>
    </Modal.Header>
    <Modal.Body>
      {error && <Alert variant="danger" className="py-2">{error}</Alert>}
      {!rows.length && <Alert variant="info" className="py-2">Không còn mẫu nào cần lấy thêm.</Alert>}
      {rows.length > 0 && <div className="wm-table-wrap"><table>
        <thead><tr>
          <th>Mẫu còn thiếu</th>
          {columns.map((column) => <th key={column.locationId}>
            {column.type === 'warehouse' ? 'Kho tổng' : 'Chi nhánh'} {column.name || column.code}
          </th>)}
          {hasSupplierColumn && <th>Nhập NCC</th>}
          <th>Đã chọn</th>
        </tr></thead>
        <tbody>{rows.map((row) => {
          const total = check.rowTotals[row.variantId];
          return <tr key={row.variantId} className={total !== row.missing ? 'wm-transfer-row-short' : undefined}>
            <td>{variantLabel(row)}</td>
            {row.cells.map((cell) => {
              const bad = check.badCells.has(keyOf(row.variantId, cell.locationId));
              return <td key={cell.locationId}>
                {inputCell(row, cell.locationId, cell.available)}
                <small className={`d-block ${bad ? 'text-danger' : 'text-muted'}`}>(còn {cell.available})</small>
                {cell.reason && <small className="d-block text-danger">Từ chối: {cell.reason}</small>}
              </td>;
            })}
            {hasSupplierColumn && <td>{inputCell(row, SUPPLIER)}<small className="d-block text-muted">nhập từ NCC</small></td>}
            <td><strong className={total === row.missing ? '' : 'text-danger'}>Đã chọn {total}/{row.missing}</strong></td>
          </tr>;
        })}</tbody>
      </table></div>}
      {rows.length > 0 && <p className="mb-2">{resultText}
        {check.supplierQuantity > 0 && ' Xác nhận xong sẽ mở form tạo phiếu nhập đã điền sẵn.'}</p>}
      {ask === 'noSource' && <ConfirmStep busy={busy} button="Xác nhận không còn nguồn" onBack={() => setAsk('')}
        text="Phần còn thiếu sẽ được báo cho chi nhánh giao để chọn giao một phần hoặc hủy đơn. Tiếp tục?"
        onConfirm={() => onNoSource()} />}
      {ask === 'reject' && <ConfirmStep busy={busy} needReason button="Từ chối yêu cầu" onBack={() => setAsk('')}
        text="Yêu cầu bị từ chối sẽ đóng lại, chi nhánh xin thấy lý do." onConfirm={onReject} />}
      {ask === 'drop' && <ConfirmStep busy={busy} needReason button="Bỏ phần thiếu" onBack={() => setAsk('')}
        text="Toàn bộ phần còn thiếu sẽ không được giao, chi nhánh xin sẽ được báo." onConfirm={onDrop} />}
      <div className="wm-stock-actions">
        {!isRequest && !matrix.order.consolidationRequestId && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('noSource')}>Không còn nguồn</button>}
        {canReject && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('reject')}>Từ chối yêu cầu</button>}
        {canDrop && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('drop')}>Bỏ phần thiếu</button>}
        <button type="button" className="secondary" disabled={busy} onClick={() => setValues(suggestion)}>Khôi phục gợi ý</button>
        <button type="button" className="secondary" disabled={busy || !suggestionCheck.valid}
          onClick={() => onConfirm(toAllocations(matrix, suggestion))}>Duyệt theo gợi ý</button>
        <button type="button" disabled={busy || !check.valid}
          onClick={() => onConfirm(toAllocations(matrix, values))}>Xác nhận</button>
      </div>
    </Modal.Body>
  </Modal>;
}
