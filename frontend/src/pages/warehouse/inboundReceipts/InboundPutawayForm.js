import React, { useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { idOf } from '../shared/slipHelpers';
import useShelfRemaining, { shelfIsFull, shelfOptionText } from '../shared/useShelfRemaining';
import {
  buildPutawayPayload, initialPutawayLines, sumAllocated, validatePutaway,
} from './inboundHelpers';
import { VariantCell } from '../../../components/warehouse';

// Chỗ trống hiện trên ô chọn kệ: số còn lại của kho trừ phần các dòng khác trong form đã xếp vào kệ đó
const remainingFor = (remaining, formUsed, ownShelfId, ownQuantity) => {
  if (!remaining) return null;
  const next = new Map(remaining.left);
  for (const [shelfId, quantity] of formUsed) {
    const left = next.get(shelfId);
    if (left == null) continue;
    const own = shelfId === ownShelfId ? ownQuantity : 0;
    next.set(shelfId, Math.max(0, left - (quantity - own)));
  }
  return next;
};

/**
 * Component hiển thị một dòng chọn kệ và số lượng món cần xếp lên kệ
 */
function AllocationRow({ allocation, shelves, usedIds, remaining, formUsed, canRemove, onChange, onRemove }) {
  const choices = shelves.filter((shelf) => !usedIds.includes(shelf._id) || shelf._id === allocation.storageId);
  const left = remainingFor(remaining, formUsed, allocation.storageId, Number(allocation.quantity) || 0);
  return (
    <div className="wm-allocation-row">
      <label>
        Kệ
        <select required value={allocation.storageId} onChange={(event) => onChange('storageId', event.target.value)}>
          <option value="">Chọn kệ</option>
          {choices.map((shelf) => (
            <option key={shelf._id} value={shelf._id}
              disabled={shelf._id !== allocation.storageId && shelfIsFull(shelf, left)}>
              {shelfOptionText(shelf, left, remaining?.used)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Số món
        <input required type="number" min="1" step="1" value={allocation.quantity}
          onChange={(event) => onChange('quantity', event.target.value)} />
      </label>
      {canRemove && (
        <button type="button" className="wm-icon-button danger" aria-label="Xóa vị trí" onClick={onRemove}>
          Xóa
        </button>
      )}
    </div>
  );
}

// Nhãn số đã xếp: đủ xanh, thiếu cam, vượt đỏ
function AllocatedBadge({ allocated, total }) {
  if (allocated === total) return <span className="wm-allocated is-full">✓ Đã xếp đủ {allocated}/{total} món</span>;
  if (allocated < total) {
    return <span className="wm-allocated is-short">Còn {total - allocated} món chưa xếp ({allocated}/{total})</span>;
  }
  return <span className="wm-allocated is-over">Xếp vượt {allocated - total} món ({allocated}/{total})</span>;
}

/**
 * Danh sách kệ của một phần hàng (tốt hoặc hỏng) trong một dòng phiếu.
 * @param {{ title: string, total: number, allocations: object[], shelves: object[], onChange: (next: object[]) => void }} props
 */
function AllocationList({ title, total, allocations, shelves, remaining, formUsed, onChange }) {
  const allocated = sumAllocated(allocations);
  const usedIds = allocations.map((allocation) => allocation.storageId).filter(Boolean);
  /**
   * Cập nhật mã kệ hoặc số lượng tại một dòng phân bổ xếp hàng
   */
  const update = (index, key, value) => onChange(allocations
    .map((allocation, j) => (j === index ? { ...allocation, [key]: value } : allocation)));
  /**
   * Thêm một dòng phân bổ kệ mới với số lượng mặc định bằng phần còn thiếu
   */
  const add = () => onChange([...allocations, { storageId: '', quantity: Math.max(1, total - allocated) }]);
  /**
   * Xóa một dòng phân bổ kệ khỏi danh sách phân bổ của dòng hàng
   */
  const remove = (index) => onChange(allocations.filter((_, j) => j !== index));
  return (
    <div className="wm-allocation-list">
      <small><strong>{title}</strong></small>
      {allocations.map((allocation, index) => (
        <AllocationRow
          key={index}
          allocation={allocation}
          shelves={shelves}
          usedIds={usedIds}
          remaining={remaining}
          formUsed={formUsed}
          canRemove={allocations.length > 1}
          onChange={(key, value) => update(index, key, value)}
          onRemove={() => remove(index)}
        />
      ))}
      <button type="button" className="wm-add-allocation" disabled={allocated >= total} onClick={add}>
        Thêm vị trí
      </button>
      <AllocatedBadge allocated={allocated} total={total} />
    </div>
  );
}

/**
 * Nhân viên kho xếp hàng của phiếu nhập lên kệ. Mỗi đơn vị thực nhận thành một món có mã:
 * phần tốt sẵn sàng bán / thuê; phần hỏng vẫn xếp lên kệ (không khả dụng) để xử lý tiếp.
 * Một dòng hàng có thể chia ra nhiều kệ; backend kiểm sức chứa còn lại của kệ, dãy, khu và kho.
 */
export default function InboundPutawayForm({ receipt, shelves, onPutaway, onBack, onDone }) {
  const [lines, setLines] = useState(() => initialPutawayLines(receipt));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const receiptShelves = shelves.filter((shelf) => idOf(shelf.locationId) === idOf(receipt.locationId));
  const remaining = useShelfRemaining();
  // Số món đã chọn xếp vào từng kệ trong form, để chỗ trống trừ dần khi chia nhiều dòng
  const formUsed = new Map();
  for (const line of lines) {
    for (const allocation of [...(line.allocations || []), ...(line.damagedAllocations || [])]) {
      if (!allocation.storageId) continue;
      formUsed.set(allocation.storageId, (formUsed.get(allocation.storageId) || 0) + (Number(allocation.quantity) || 0));
    }
  }

  /**
   * Cập nhật mảng phân bổ hàng tốt hoặc hàng hỏng cho một dòng phiếu nhập
   */
  const setLineField = (lineIndex, key, value) => setLines((old) => old
    .map((line, i) => (i === lineIndex ? { ...line, [key]: value } : line)));

  /**
   * Kiểm tra phân bổ kệ hợp lệ và gửi yêu cầu xếp hàng lên kệ cho phiếu nhập
   */
  const submit = async (event) => {
    event.preventDefault();
    const message = validatePutaway(lines);
    if (message) {
      setError(message);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onPutaway(buildPutawayPayload(lines));
      onDone();
    } catch (putawayError) {
      setError(putawayError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <Modal.Body className="wm-receive-list">
        {error && <div className="wm-error">{error}</div>}
        <p>
          Chọn kệ cho từng dòng hàng. Mỗi món nhận được sẽ có mã hàng riêng; món hỏng cũng xếp lên kệ (không bán / cho thuê)
          để xử lý tiếp. Số "đang có" là số món đang nằm trên kệ; "còn trống" đã tính cả dãy và khu chứa kệ, trừ phần bạn đã chọn ở các dòng khác.
        </p>
        {receipt.items.map((item, index) => {
          const line = lines[index] || { accepted: 0, damaged: 0, allocations: [], damagedAllocations: [] };
          const nothing = line.accepted <= 0 && line.damaged <= 0;
          return (
            <div className="wm-putaway-row" key={item._id}>
              <strong>
                <VariantCell variant={item.variantId} />
                <small>{line.accepted} món tốt{line.damaged > 0 ? ` · ${line.damaged} món hỏng` : ''} cần xếp</small>
              </strong>
              {nothing && <span>Không có hàng cần xếp.</span>}
              <div>
                {line.accepted > 0 && (
                  <AllocationList title="Hàng tốt" total={line.accepted} allocations={line.allocations}
                    shelves={receiptShelves} remaining={remaining} formUsed={formUsed} onChange={(next) => setLineField(index, 'allocations', next)} />
                )}
                {line.damaged > 0 && (
                  <AllocationList title="Hàng hỏng" total={line.damaged} allocations={line.damagedAllocations}
                    shelves={receiptShelves} remaining={remaining} formUsed={formUsed} onChange={(next) => setLineField(index, 'damagedAllocations', next)} />
                )}
              </div>
            </div>
          );
        })}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" type="button" onClick={onBack}>Quay lại</Button>
        <Button variant="dark" type="submit" disabled={saving}>{saving ? 'Đang cập nhật kho...' : 'Hoàn tất xếp hàng'}</Button>
      </Modal.Footer>
    </form>
  );
}
