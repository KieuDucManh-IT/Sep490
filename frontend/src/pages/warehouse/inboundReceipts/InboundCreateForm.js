import React, { useCallback, useRef, useState } from 'react';
import { Badge, Button, Col, Form, InputGroup, Row } from 'react-bootstrap';
import { PackagePlus } from 'lucide-react';
import { VariantQuantityPicker, mergeQuantityLines } from '../../../components/warehouse';
import { codeAndName } from '../shared/slipHelpers';
import SlipCreateModal, { SlipCreateEmpty, VariantTitle } from '../shared/SlipCreateModal';
import { buildCreatePayload, validateCreate } from './inboundHelpers';
import inventoryReportService from '../../../services/warehouse/inventoryReportService';

/**
 * Định dạng số tiền sang chuỗi tiền tệ tiếng Việt kèm đơn vị đ
 */
const money = (value) => `${Number(value).toLocaleString('vi-VN')} đ`;
/**
 * Kiểm tra giá trị có phải số nguyên dương lớn hơn 0 hay không
 */
const isPositiveInt = (value) => Number.isInteger(Number(value)) && Number(value) > 0;
/**
 * Kiểm tra giá trị đơn giá nhập có hợp lệ và không âm hay không
 */
const isPrice = (value) => value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;

/** Dòng mới từ picker; `variant` chỉ để hiển thị, buildCreatePayload chỉ lấy variantId / số lượng / giá. */
const lineFromPick = (pick) => ({ variantId: pick.variantId, variant: pick.variant, quantityExpected: pick.quantity, unitCost: '' });

// Dòng điền sẵn từ phần nhập NCC của yêu cầu bổ sung: được tăng số, không giảm dưới số đã điều phối
const lineFromPrefill = (line) => ({
  variantId: line.variantId,
  variant: line.variant,
  quantityExpected: line.quantityExpected,
  unitCost: '',
  minQuantity: Number(line.quantityExpected) || 1,
});

/** Một dòng hàng nhập: tên mẫu, nút xóa; số lượng − / +, giá nhập, thành tiền. */
function InboundLine({ line, busy, onChange, onRemove }) {
  const quantity = Number(line.quantityExpected) || 0;
  const min = line.minQuantity || 1;
  const name = line.variant?.sku || 'mặt hàng';
  const lineTotal = isPositiveInt(line.quantityExpected) && isPrice(line.unitCost)
    ? money(Number(line.quantityExpected) * Number(line.unitCost)) : '—';
  return (
    <div className="slip-create-line slip-inbound-line">
      <div className="slip-inbound-line-head">
        <VariantTitle variant={line.variant} fallback={line.variantId} />
        {!line.minQuantity && <button type="button" className="slip-create-remove" disabled={busy} title="Xóa dòng"
          aria-label={`Xóa ${name}`} onClick={onRemove}>Xóa</button>}
      </div>
      <div className="slip-inbound-line-body">
        <InputGroup size="sm" className="slip-inbound-qty">
          <Button variant="outline-secondary" disabled={busy || quantity <= min} aria-label={`Giảm số lượng ${name}`}
            onClick={() => onChange({ quantityExpected: quantity - 1 })}>−</Button>
          <Form.Control inputMode="numeric" value={line.quantityExpected} disabled={busy} aria-label={`Số lượng dự kiến ${name}`}
            isInvalid={!isPositiveInt(line.quantityExpected)} onChange={(event) => onChange({ quantityExpected: event.target.value.trim() })} />
          <Button variant="outline-secondary" disabled={busy} aria-label={`Tăng số lượng ${name}`}
            onClick={() => onChange({ quantityExpected: quantity + 1 })}>+</Button>
        </InputGroup>
        <InputGroup size="sm" className="slip-inbound-price">
          <Form.Control inputMode="numeric" placeholder="Giá nhập / cái" value={line.unitCost} disabled={busy}
            aria-label={`Giá nhập ${name}`} isInvalid={line.unitCost !== '' && !isPrice(line.unitCost)}
            onChange={(event) => onChange({ unitCost: event.target.value.trim() })} />
          <InputGroup.Text>đ</InputGroup.Text>
        </InputGroup>
        <span className="slip-inbound-total">{lineTotal}</span>
      </div>
      {line.minQuantity && <small className="text-muted">Dòng của yêu cầu: tối thiểu {line.minQuantity} món.</small>}
    </div>
  );
}

/**
 * Form tạo phiếu nhập từ nhà cung cấp (chủ kho), cùng kiểu modal với "Tạo yêu cầu bổ sung hàng":
 * trái chọn sản phẩm, phải là các dòng nhập. Kho nhận luôn là kho tổng duy nhất.
 * prefill { forTransferId, transferCode, orderCode, locationName, lines } là phiếu nhập cho yêu cầu bổ sung,
 * hoặc cho phần NCC của đơn khách khi có orderCode.
 */
export default function InboundCreateForm({ show = true, centralLocation, suppliers, staff, prefill = null, onCreate, onClose }) {
  const [supplierId, setSupplierId] = useState('');
  const [assignedStaffId, setAssignedStaffId] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState(() => (prefill?.lines || []).map(lineFromPrefill));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Tồn kho tổng theo biến thể, lấy từ báo cáo tồn một lần rồi dùng lại (chỉ để xem, không giới hạn số nhập)
  const stockRef = useRef(null);
  const centralId = centralLocation?._id || '';
  /**
   * Lấy tồn kho hiện tại ở kho tổng cho danh sách biến thể và cache kết quả
   */
  const centralStock = useCallback(async (variantIds) => {
    if (!stockRef.current) {
      stockRef.current = inventoryReportService.get({ locationId: centralId, storageLevel: 'zone', itemLevel: 'variant' })
        .then((data) => (data?.items || []).reduce((map, row) => {
          const key = String(row.variantId?._id || row.variantId);
          return map.set(key, (map.get(key) || 0) + (Number(row.quantityOnHand) || 0));
        }, new Map()))
        .catch((loadError) => { stockRef.current = null; throw loadError; });
    }
    const totals = await stockRef.current;
    return new Map(variantIds.map((id) => [String(id), totals.get(String(id)) || 0]));
  }, [centralId]);

  /**
   * Cập nhật thông tin số lượng hoặc giá nhập của một dòng biến thể trong phiếu nhập
   */
  const updateLine = (variantId, changes) => setLines((old) => old
    .map((line) => (line.variantId === variantId ? { ...line, ...changes } : line)));
  /**
   * Xóa một dòng mặt hàng khỏi danh sách tạo phiếu nhập kho
   */
  const removeLine = (variantId) => setLines((old) => old.filter((line) => line.variantId !== variantId));
  /**
   * Gộp các biến thể vừa chọn từ bộ chọn vào danh sách dòng phiếu nhập
   */
  const addPicked = (picked) => setLines((old) => mergeQuantityLines(old, picked, { quantityKey: 'quantityExpected', createLine: lineFromPick }));

  const validLines = lines.filter((line) => isPositiveInt(line.quantityExpected));
  const totalQuantity = validLines.reduce((sum, line) => sum + Number(line.quantityExpected), 0);
  const totalMoney = validLines.filter((line) => isPrice(line.unitCost))
    .reduce((sum, line) => sum + Number(line.quantityExpected) * Number(line.unitCost), 0);

  /**
   * Kiểm tra hợp lệ các dòng hàng và gửi yêu cầu tạo phiếu nhập từ nhà cung cấp
   */
  const submit = async () => {
    const form = { centralLocation, supplierId, assignedStaffId, note, lines, forTransferId: prefill?.forTransferId };
    const message = lines.length ? validateCreate(form) : 'Hãy thêm ít nhất một mặt hàng vào phiếu.';
    if (!message && lines.some((line) => line.minQuantity && Number(line.quantityExpected) < line.minQuantity)) {
      setError('Dòng của yêu cầu bổ sung không được ít hơn số đã điều phối.');
      return;
    }
    if (message) {
      setError(message);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onCreate(buildCreatePayload(form));
      onClose();
    } catch (createError) {
      setError(createError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlipCreateModal
      show={show}
      title="Tạo phiếu nhập từ nhà cung cấp"
      description="Chọn nhà cung cấp, sản phẩm, số lượng và giá nhập."
      branchLabel="Kho nhận hàng"
      branchName={centralLocation ? codeAndName(centralLocation) : ''}
      missingText="chưa xác định duy nhất kho tổng"
      error={error}
      summary={<>Tổng cộng: <strong>{validLines.length}</strong> mặt hàng, <strong>{totalQuantity}</strong> món · Dự kiến <strong>{money(totalMoney)}</strong></>}
      submitText="Tạo phiếu nhập"
      canSubmit={lines.length > 0}
      busy={busy}
      onSubmit={submit}
      onHide={onClose}
      requiredNote
    >
      {prefill?.forTransferId && <div className="slip-create-branch">
        {prefill.orderCode
          ? <span>Nhập cho đơn <strong>{prefill.orderCode}</strong>
            <small className="d-block">Hàng về sẽ chuyển tiếp cho chi nhánh {prefill.locationName || 'giao'} và giữ cho đơn.
              Số tăng thêm hoặc mẫu thêm vào chỉ thành tồn kho tổng.</small></span>
          : <span>Nhập cho yêu cầu <strong>{prefill.transferCode || prefill.forTransferId}</strong>
            <small className="d-block">Hàng về sẽ chuyển tiếp cho chi nhánh xin theo số đã điều phối.
              Số tăng thêm hoặc mẫu thêm vào chỉ thành tồn kho tổng.</small></span>}
      </div>}
      <Row className="g-3 mb-3">
        <Col md={6}>
          <Form.Label className="small fw-semibold wm-required">Nhà cung cấp</Form.Label>
          <Form.Select value={supplierId} disabled={busy} onChange={(event) => setSupplierId(event.target.value)}>
            <option value="">Chọn nhà cung cấp</option>
            {suppliers.map((supplier) => (
              <option key={supplier._id} value={supplier._id}>{supplier.supplierCode} — {supplier.name}</option>
            ))}
          </Form.Select>
        </Col>
        <Col md={6}>
          <Form.Label className="small fw-semibold wm-required">Nhân viên kho được giao</Form.Label>
          <Form.Select value={assignedStaffId} disabled={busy} onChange={(event) => setAssignedStaffId(event.target.value)}>
            <option value="">Chọn nhân viên</option>
            {staff.map((person) => (
              <option key={person._id} value={person._id}>{person.FullName} — {person.Email}</option>
            ))}
          </Form.Select>
        </Col>
      </Row>
      <Row className="g-3">
        <Col lg={7}>
          <div className="slip-create-card">
            <h6>1. Chọn sản phẩm</h6>
            <VariantQuantityPicker
              onAdd={addPicked}
              existingLines={lines.map((line) => ({ variantId: line.variantId, quantity: line.quantityExpected }))}
              disabled={busy}
              stockResolver={centralId ? centralStock : undefined}
              stockLabel="Tồn kho tổng"
            />
          </div>
        </Col>
        <Col lg={5}>
          <div className="slip-create-card">
            <h6>2. Hàng nhập <Badge bg="dark" pill>{lines.length}</Badge></h6>
            {!lines.length && <SlipCreateEmpty icon={PackagePlus} title="Chưa có mặt hàng"
              hint="Chọn sản phẩm, nhập số lượng từng biến thể rồi bấm “Thêm vào phiếu”." />}
            {lines.map((line) => (
              <InboundLine key={line.variantId} line={line} busy={busy}
                onChange={(changes) => updateLine(line.variantId, changes)}
                onRemove={() => removeLine(line.variantId)} />
            ))}
          </div>
          <Form.Group className="mt-3">
            <Form.Label className="small fw-semibold">Ghi chú</Form.Label>
            <Form.Control as="textarea" rows={2} maxLength={1000} value={note} disabled={busy}
              onChange={(event) => setNote(event.target.value)} />
          </Form.Group>
        </Col>
      </Row>
    </SlipCreateModal>
  );
}
