import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Col, Form, InputGroup, Row } from 'react-bootstrap';
import { PackagePlus } from 'lucide-react';
import { VariantQuantityPicker, mergeQuantityLines } from '../../../components/warehouse';
import inventoryReportService from '../../../services/warehouse/inventoryReportService';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import SlipCreateModal, { SlipCreateEmpty, VariantTitle } from '../shared/SlipCreateModal';

/**
 * Kiểm tra số lượng yêu cầu bổ sung có phải số nguyên dương hợp lệ hay không
 */
const isValidQuantity = (value) => Number.isInteger(Number(value)) && Number(value) > 0;

/** Một dòng trong yêu cầu: sản phẩm, ô tăng / giảm số lượng, nút xóa. */
function RequestLine({ line, busy, onQuantity, onRemove }) {
  const quantity = Number(line.quantityRequested) || 0;
  const name = line.variant?.sku || 'mặt hàng';
  return (
    <div className="slip-create-line">
      <VariantTitle variant={line.variant} fallback={line.variantId} />
      <InputGroup size="sm">
        <Button variant="outline-secondary" disabled={busy || quantity <= 1} aria-label={`Giảm số lượng ${name}`} onClick={() => onQuantity(quantity - 1)}>−</Button>
        <Form.Control inputMode="numeric" value={line.quantityRequested} disabled={busy} aria-label={`Số lượng cần bổ sung ${name}`}
          isInvalid={!isValidQuantity(line.quantityRequested)} onChange={(event) => onQuantity(event.target.value.trim())} />
        <Button variant="outline-secondary" disabled={busy} aria-label={`Tăng số lượng ${name}`} onClick={() => onQuantity(quantity + 1)}>+</Button>
      </InputGroup>
      <button type="button" className="slip-create-remove" disabled={busy} title="Xóa dòng" aria-label={`Xóa ${name}`} onClick={onRemove}>Xóa</button>
    </div>
  );
}

/**
 * Modal chi nhánh gửi yêu cầu bổ sung hàng lên kho tổng: bên trái chọn sản phẩm và số lượng từng biến thể,
 * bên phải là yêu cầu đang soạn. Cột "Tồn chi nhánh" chỉ để tham khảo, không chặn.
 * Payload gửi lên giữ nguyên: `{ branchId, items: [{ variantId, quantityRequested }] }`.
 * Đóng modal vẫn giữ các dòng đang soạn; gửi thành công hoặc đổi chi nhánh thì xóa.
 */
export default function CreateRequestForm({ show, branchId, branchName, busy, error, onAction, onClose }) {
  const nextKey = useRef(1);
  const [lines, setLines] = useState([]);
  useEffect(() => { setLines([]); }, [branchId]);

  /**
   * Cập nhật số lượng hoặc thuộc tính của một dòng hàng trong yêu cầu bổ sung
   */
  const updateLine = (key, changes) => setLines((old) => old.map((line) => (line.key === key ? { ...line, ...changes } : line)));
  /**
   * Xóa một dòng mặt hàng khỏi yêu cầu bổ sung theo khóa định danh
   */
  const removeLine = (key) => setLines((old) => old.filter((line) => line.key !== key));
  /**
   * Gộp các biến thể và số lượng vừa chọn vào danh sách dòng yêu cầu bổ sung
   */
  const addPicked = (picked) => setLines((old) => mergeQuantityLines(old, picked, {
    quantityKey: 'quantityRequested',
    /**
     * Tạo đối tượng dòng yêu cầu bổ sung mới kèm khóa tạm từ lựa chọn của người dùng
     */
    createLine: (pick) => ({ key: nextKey.current++, variantId: pick.variantId, variant: pick.variant, quantityRequested: pick.quantity }),
  }));
  /**
   * Truy vấn tồn kho khả dụng tại chi nhánh cho các biến thể đang chọn
   */
  const branchStock = useCallback(
    (variantIds) => inventoryReportService.getBranchAvailability({ branchId, variantIds }),
    [branchId],
  );

  const total = lines.reduce((sum, line) => sum + (isValidQuantity(line.quantityRequested) ? Number(line.quantityRequested) : 0), 0);
  const canSubmit = Boolean(branchId) && lines.length > 0 && lines.every((line) => isValidQuantity(line.quantityRequested));

  /**
   * Gửi yêu cầu bổ sung hàng lên kho tổng rồi xóa danh sách và đóng modal
   */
  const submit = async () => {
    if (!canSubmit) return;
    const items = lines.map(({ variantId, quantityRequested }) => ({ variantId, quantityRequested: Number(quantityRequested) }));
    const ok = await onAction(() => stockTransferService.createRequest({ branchId, items }), 'Đã gửi yêu cầu bổ sung đến kho tổng.');
    if (ok) { setLines([]); onClose(); }
  };

  return (
    <SlipCreateModal
      show={show}
      title="Tạo yêu cầu bổ sung hàng"
      description="Chọn sản phẩm và số lượng cần kho tổng gửi về chi nhánh."
      branchLabel="Chi nhánh nhận hàng"
      branchName={branchId ? branchName : ''}
      error={error}
      summary={<>Tổng cộng: <strong>{lines.length}</strong> mặt hàng, <strong>{total}</strong> món</>}
      submitText="Gửi yêu cầu"
      canSubmit={canSubmit}
      busy={busy}
      onSubmit={submit}
      onHide={onClose}
    >
      <Row className="g-3">
        <Col lg={7}>
          <div className="slip-create-card">
            <h6>1. Chọn sản phẩm</h6>
            <VariantQuantityPicker
              onAdd={addPicked}
              existingLines={lines.map((line) => ({ variantId: line.variantId, quantity: line.quantityRequested }))}
              stockResolver={branchId ? branchStock : undefined}
              stockLabel="Tồn chi nhánh"
              addText="Thêm vào yêu cầu"
              disabled={!branchId || busy}
            />
          </div>
        </Col>
        <Col lg={5}>
          <div className="slip-create-card">
            <h6>2. Yêu cầu của bạn <Badge bg="dark" pill>{lines.length}</Badge></h6>
            {!lines.length && <SlipCreateEmpty icon={PackagePlus} title="Chưa có mặt hàng" hint="Chọn sản phẩm, nhập số lượng từng biến thể rồi bấm “Thêm vào yêu cầu”." />}
            {lines.map((line) => (
              <RequestLine key={line.key} line={line} busy={busy}
                onQuantity={(quantityRequested) => updateLine(line.key, { quantityRequested })}
                onRemove={() => removeLine(line.key)} />
            ))}
          </div>
        </Col>
      </Row>
    </SlipCreateModal>
  );
}
