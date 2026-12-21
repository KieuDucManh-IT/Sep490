import React, { useMemo, useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';

// Khóa ô của cột nhập NCC
export const SUPPLIER = 'supplier';
/**
 * Tạo khóa chuỗi duy nhất ghép từ mã biến thể và mã vị trí kho
 */
const keyOf = (variantId, locationId) => `${variantId}|${locationId}`;
/**
 * Kiểm tra đơn có phải là yêu cầu gom hàng cho đơn thuê hay không
 */
const isRentalRequest = order => order.orderType === 'rental'
  && (Boolean(order.consolidationRequestId) || order.canMarkNoSource === false);
/**
 * Kiểm tra ô nguồn tại kho có bị từ chối trong đợt điều phối lại đơn thuê không
 */
const isDeclined = (order, cell) => isRentalRequest(order) && order.redispatch && Boolean(cell.reason);
/**
 * Trả về số lượng khả dụng tại ô nguồn hoặc 0 nếu ô đã bị từ chối
 */
const capacity = (order, cell) => isDeclined(order, cell) ? 0 : cell.available;

// Ô nhập điền sẵn theo gợi ý, yêu cầu bổ sung có thêm cột NCC
const suggestedValues = (matrix) => Object.fromEntries(matrix.rows.flatMap((row) => [
  ...row.cells.map((cell) => [keyOf(row.variantId, cell.locationId),
    String(isDeclined(matrix.order, cell) ? 0 : cell.suggested || 0)]),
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
      if (!Number.isInteger(value) || value < 0 || value > capacity(matrix.order, cell)) badCells.add(key);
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

/**
 * Ghép tên sản phẩm, SKU, kích cỡ và màu sắc thành nhãn mô tả biến thể
 */
const variantLabel = (row) => [row.productName, row.sku, row.size, row.color].filter(Boolean).join(' · ');
/**
 * Trả về nhãn phân loại đơn điều phối như bổ sung chi nhánh, đơn mua hoặc đợt thuê
 */
export const dispatchLabel = order => {
  if (order.orderType === 'replenishment') return 'Bổ sung chi nhánh';
  if (order.orderType !== 'rental') return 'Đơn mua';
  return order.consolidationRequestNumber ? `Đơn thuê · Đợt ${order.consolidationRequestNumber}` : 'Đơn thuê';
};

const dateFormat = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
/**
 * Định dạng khoảng thời gian bắt đầu và trả hàng của đơn thuê theo giờ Việt Nam
 */
export const rentalPeriod = order => order.orderType === 'rental'
  ? [order.startDate, order.dueDate].filter(Boolean).map(date => dateFormat.format(new Date(date))).join(' – ')
  : '';

// Đơn thuê cần gom thì ngày nhận phải cách hôm nay ít nhất từng này ngày (CONSOLIDATION_RENTAL_LEAD_DAYS ở backend)
const RENTAL_LEAD_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// Đơn thuê có phần NCC: nhắc ngày nhận, không chặn xác nhận
function RentalSupplierWarning({ order }) {
  if (!order.startDate) return null;
  const start = new Date(order.startDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysLeft = Math.ceil((start - today) / DAY_MS);
  const urgent = daysLeft < RENTAL_LEAD_DAYS;
  return <Alert variant="warning" className="py-2">
    <span className={urgent ? 'fw-bold text-danger' : undefined}>
      Đơn nhận ngày {dateFormat.format(start)} (còn {Math.max(0, daysLeft)} ngày).
    </span>{' '}
    Hàng NCC phải nhập kho tổng rồi chuyển tới chi nhánh trước ngày này.
  </Alert>;
}

// Hỏi lại trước thao tác đóng phần thiếu, needReason thì bắt nhập lý do
function ConfirmStep({ text, button, needReason, busy, onConfirm, onBack }) {
  const [reason, setReason] = useState('');
  return <Alert variant="warning" className="py-2">
    <p className="mb-2">{text}</p>
    {needReason && <textarea className="form-control mb-2" rows="2" disabled={busy} maxLength={500} value={reason}
      placeholder="Lý do (bắt buộc)" aria-label="Lý do" onChange={(event) => setReason(event.target.value)} />}
    <div className="d-flex flex-wrap gap-2">
      <button type="button" className="danger wm-button-sm" disabled={busy || (needReason && !reason.trim())}
        onClick={() => onConfirm(reason.trim())}>{button}</button>
      <button type="button" className="secondary wm-button-sm" disabled={busy} onClick={onBack}>Quay lại</button>
    </div>
  </Alert>;
}

/** Mỗi hàng là một mẫu còn thiếu, mỗi cột là một nơi lấy. Yêu cầu bổ sung và đơn khách được nhập từ NCC (trừ đơn thuê theo đợt gom). */
export default function DispatchMatrixModal({ matrix, busy, error, onConfirm, onNoSource, onReject, onDrop, onHide, onReload }) {
  const suggestion = useMemo(() => suggestedValues(matrix), [matrix]);
  const [values, setValues] = useState(suggestion);
  const [ask, setAsk] = useState('');
  const check = checkValues(matrix, values);
  const suggestionCheck = checkValues(matrix, suggestion);
  const { order, columns, rows, hasSupplierColumn } = matrix;
  const isRequest = order.orderType === 'replenishment';
  const rental = isRentalRequest(order);
  const canMarkNoSource = !isRequest && !rental;
  const insufficient = rental && !hasSupplierColumn && rows.some(row => row.cells.reduce((sum, cell) => sum + capacity(order, cell), 0) < row.missing);
  const period = rentalPeriod(order);
  const canReject = isRequest && order.status === 'requested';
  const canDrop = isRequest && order.status === 'dispatched';
  const resultText = `Sẽ tạo ${check.transferCount} phiếu chuyển`
    + (check.supplierQuantity ? ` + phiếu nhập ${check.supplierQuantity} món` : '') + '.';

  /**
   * Render ô nhập số lượng lấy hàng cho cặp biến thể và vị trí trong ma trận điều phối
   */
  const inputCell = (row, locationId, max, label, blocked = false) => {
    const key = keyOf(row.variantId, locationId);
    return <input
      className={`wm-count-input ${check.badCells.has(key) ? 'is-invalid' : ''}`}
      type="number" min="0" max={max} disabled={busy || blocked} aria-invalid={check.badCells.has(key)}
      aria-label={`Số lấy ở ${label} cho ${row.sku || row.productName || row.variantId}`}
      value={values[key] ?? '0'}
      onChange={(event) => setValues({ ...values, [key]: event.target.value })}
    />;
  };

  return <Modal show onHide={busy ? undefined : onHide} backdrop={busy ? 'static' : true} keyboard={!busy}
    size="xl" centered scrollable aria-labelledby="dispatch-title">
    <Modal.Header closeButton={!busy} closeLabel="Đóng">
      <div className="text-break">
        <small>{dispatchLabel(order)} · {isRequest ? 'chi nhánh xin' : 'giao ở'} {order.location?.name || order.location?.code}</small>
        <Modal.Title as="h2" id="dispatch-title">{isRequest ? 'Điều phối yêu cầu' : 'Điều phối đơn'} {order.orderCode}</Modal.Title>
        {period && <small>Kỳ thuê {period}</small>}
        {order.redispatch && <p className="mb-0 text-danger">
          Điều phối lại · {order.redispatchReason || 'Chi nhánh đã giảm số lượng hoặc từ chối phiếu.'}
        </p>}
      </div>
    </Modal.Header>
    <Modal.Body>
      {error && <Alert variant="danger" className="py-2" role="alert">{error}
        {onReload && <button type="button" className="secondary ms-2" disabled={busy} onClick={onReload}>Tải lại ma trận</button>}
      </Alert>}
      {!rows.length && <Alert variant="info" className="py-2">Không còn mẫu nào cần lấy thêm.
        {rental && ' Đóng yêu cầu sẽ không tạo phiếu chuyển.'}</Alert>}
      {insufficient && <Alert variant="warning" className="py-2">
        Chưa đủ nguồn cho kỳ thuê này. Yêu cầu vẫn chờ Kho xử lý, chi nhánh không cần gửi lại.
        {onReload && !error && <button type="button" className="secondary ms-2" disabled={busy} onClick={onReload}>Tải lại ma trận</button>}
      </Alert>}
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
            {row.cells.map((cell, index) => {
              const bad = check.badCells.has(keyOf(row.variantId, cell.locationId));
              const column = columns[index];
              const blocked = isDeclined(order, cell);
              return <td key={cell.locationId}>
                {inputCell(row, cell.locationId, capacity(order, cell), column.name || column.code, blocked)}
                <small className={`d-block ${bad ? 'text-danger' : 'text-muted'}`}>
                  {blocked ? 'Không thể chọn lại' : `Còn ${cell.available}`}
                </small>
                {cell.reason && <small className="d-block text-danger">{cell.reason}</small>}
              </td>;
            })}
            {hasSupplierColumn && <td>{inputCell(row, SUPPLIER, undefined, 'nhà cung cấp')}<small className="d-block text-muted">nhập từ NCC</small></td>}
            <td><strong className={total === row.missing ? '' : 'text-danger'}>Đã chọn {total}/{row.missing}</strong></td>
          </tr>;
        })}</tbody>
      </table></div>}
      {order.orderType === 'rental' && check.supplierQuantity > 0 && <RentalSupplierWarning order={order} />}
      {check.badCells.size > 0 && <p className="text-danger" role="alert">Nhập số nguyên từ 0 đến số còn tại từng nguồn.</p>}
      {rows.length > 0 && check.valid && <p className="mb-2">{resultText}
        {check.supplierQuantity > 0 && ' Xác nhận xong sẽ mở form tạo phiếu nhập đã điền sẵn.'}</p>}
      {ask === 'noSource' && <ConfirmStep busy={busy} button="Xác nhận không còn nguồn" onBack={() => setAsk('')}
        text="Phần còn thiếu sẽ được báo cho chi nhánh giao để chọn giao một phần hoặc hủy đơn. Tiếp tục?"
        onConfirm={() => onNoSource()} />}
      {ask === 'reject' && <ConfirmStep busy={busy} needReason button="Từ chối yêu cầu" onBack={() => setAsk('')}
        text="Yêu cầu bị từ chối sẽ đóng lại, chi nhánh xin thấy lý do." onConfirm={onReject} />}
      {ask === 'drop' && <ConfirmStep busy={busy} needReason button="Bỏ phần thiếu" onBack={() => setAsk('')}
        text="Toàn bộ phần còn thiếu sẽ không được giao, chi nhánh xin sẽ được báo." onConfirm={onDrop} />}
      <div className="wm-stock-actions">
        {canMarkNoSource && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('noSource')}>Không còn nguồn</button>}
        {canReject && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('reject')}>Từ chối yêu cầu</button>}
        {canDrop && <button type="button" className="danger" disabled={busy}
          onClick={() => setAsk('drop')}>Bỏ phần thiếu</button>}
        {rental && !rows.length
          ? <button type="button" disabled={busy} onClick={() => onConfirm([])}>Đóng yêu cầu</button>
          : <>
            <button type="button" className="secondary" disabled={busy} onClick={() => setValues(suggestion)}>Khôi phục gợi ý</button>
            <button type="button" className="secondary" disabled={busy || !suggestionCheck.valid}
              onClick={() => onConfirm(toAllocations(matrix, suggestion))}>Duyệt theo gợi ý</button>
            <button type="button" disabled={busy || !check.valid}
              onClick={() => onConfirm(toAllocations(matrix, values))}>Xác nhận</button>
          </>}
      </div>
    </Modal.Body>
  </Modal>;
}
