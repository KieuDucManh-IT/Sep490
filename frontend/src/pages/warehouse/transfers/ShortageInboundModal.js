import React, { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import supplierService from '../../../services/masterdata/supplierService';
import { lineName } from './transferHelpers';

// Mỗi dòng thiếu điền sẵn số lượng bằng phần thiếu, giá nhập để trống cho quản lý nhập
const initialRows = (lines) => lines.map((line) => ({
  variantId: String(line.variantId?._id || line.variantId),
  name: lineName(line),
  short: line.short,
  quantity: String(line.short),
  unitCost: '',
}));

const isWholeNumber = (value) => /^\d+$/.test(String(value).trim());

// Kiểm tra form, trả về câu báo lỗi hoặc chuỗi rỗng
const validate = ({ supplierId, receiverStaffId, rows }) => {
  if (!supplierId) return 'Chọn nhà cung cấp.';
  if (!receiverStaffId) return 'Chọn nhân viên nhận hàng.';
  if (rows.some((row) => !isWholeNumber(row.quantity))) return 'Số lượng nhập phải là số nguyên từ 0 trở lên.';
  const used = rows.filter((row) => Number(row.quantity) > 0);
  if (!used.length) return 'Cần ít nhất một mặt hàng có số lượng lớn hơn 0.';
  if (used.some((row) => row.unitCost === '' || !(Number(row.unitCost) >= 0))) return 'Nhập giá nhập không âm cho từng mặt hàng.';
  return '';
};

// Quản lý kho chọn nhà cung cấp, người nhận hàng và số lượng cho phiếu nhập phần thiếu
export default function ShortageInboundModal({ lines, staff, busy, onHide, onSubmit }) {
  const [suppliers, setSuppliers] = useState([]);
  const [supplierId, setSupplierId] = useState('');
  const [receiverStaffId, setReceiverStaffId] = useState('');
  const [rows, setRows] = useState(() => initialRows(lines));
  const [receiptNote, setReceiptNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    supplierService.list()
      .then((data) => { if (active) setSuppliers((data || []).filter((row) => row.status === 'active')); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, []);

  const setRow = (index, key, value) => setRows((old) => old.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  const submit = (event) => {
    event.preventDefault();
    const message = validate({ supplierId, receiverStaffId, rows });
    if (message) { setError(message); return; }
    const items = rows.filter((row) => Number(row.quantity) > 0).map((row) => ({
      variantId: row.variantId, quantityExpected: Number(row.quantity), unitCost: Number(row.unitCost),
    }));
    onSubmit({ supplierId, receiverStaffId, items, receiptNote: receiptNote.trim() });
  };

  return <Modal show onHide={onHide} centered size="lg" className="wm-transfer-stacked" backdropClassName="wm-transfer-stacked-backdrop">
    <Form onSubmit={submit}>
      <Modal.Header closeButton>
        <div>
          <small className="text-muted">Duyệt phần đang có và nhập thêm phần còn thiếu</small>
          <Modal.Title as="h5">Tạo phiếu nhập cho phần thiếu</Modal.Title>
        </div>
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger" className="py-2">{error}</Alert>}
        <p className="small text-muted">
          Kho tổng duyệt ngay số đang có. Khi phiếu nhập này được xếp kệ xong, hệ thống tự tạo phiếu chuyển tiếp
          cho chi nhánh và giữ hàng cho chi nhánh.
        </p>
        <Form.Group className="mb-3" controlId="shortage-supplier">
          <Form.Label>Nhà cung cấp</Form.Label>
          <Form.Select value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
            <option value="">Chọn nhà cung cấp</option>
            {suppliers.map((row) => <option key={row._id} value={row._id}>{row.supplierCode} · {row.name}</option>)}
          </Form.Select>
        </Form.Group>
        <Form.Group className="mb-3" controlId="shortage-receiver">
          <Form.Label>Nhân viên nhận hàng</Form.Label>
          <Form.Select value={receiverStaffId} onChange={(event) => setReceiverStaffId(event.target.value)}>
            <option value="">Chọn nhân viên</option>
            {staff.map((member) => <option key={member._id} value={member._id}>{member.FullName} · {member.Email}</option>)}
          </Form.Select>
        </Form.Group>
        <div className="wm-table-wrap mb-3">
          <table>
            <thead>
              <tr><th>Mặt hàng</th><th>Còn thiếu</th><th>Số lượng nhập</th><th>Giá nhập / cái</th></tr>
            </thead>
            <tbody>
              {rows.map((row, index) => <tr key={row.variantId}>
                <td>{row.name}</td>
                <td>{row.short}</td>
                <td><input className="wm-count-input" type="number" min="0" aria-label="Số lượng nhập"
                  value={row.quantity} onChange={(event) => setRow(index, 'quantity', event.target.value)} /></td>
                <td><input className="wm-count-input" type="number" min="0" aria-label="Giá nhập"
                  value={row.unitCost} onChange={(event) => setRow(index, 'unitCost', event.target.value)} /></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <small className="text-muted d-block mb-3">Để số lượng là 0 nếu không muốn nhập mặt hàng đó.</small>
        <Form.Group controlId="shortage-note">
          <Form.Label>Ghi chú phiếu nhập</Form.Label>
          <Form.Control as="textarea" rows={2} maxLength={1000} value={receiptNote}
            onChange={(event) => setReceiptNote(event.target.value)} />
        </Form.Group>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" type="button" onClick={onHide}>Đóng</Button>
        <Button variant="dark" type="submit" disabled={busy}>Duyệt và tạo phiếu nhập</Button>
      </Modal.Footer>
    </Form>
  </Modal>;
}
