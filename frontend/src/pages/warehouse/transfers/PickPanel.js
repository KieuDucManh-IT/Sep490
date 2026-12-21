import React, { useState } from 'react';
import { Alert } from 'react-bootstrap';
import { CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { idOf, itemCodeOf } from './transferHelpers';
import { VariantCell } from '../../../components/warehouse';

const STORE_KEY = 'store';
/**
 * Trả về khóa định danh của kệ hoặc khóa mặc định khi lấy hàng tại cửa hàng
 */
const keyOfStorage = (storageId) => (storageId ? idOf(storageId) : STORE_KEY);

// Lựa chọn ban đầu là các món đang giữ cho phiếu (gán lúc điều phối hoặc đã chọn trước đó)
// selected[lineId][itemId] = { storageKey, code }
const initialSelection = (transfer) => Object.fromEntries((transfer.items || [])
  .filter((line) => Number(line.quantityApproved) > 0)
  .map((line) => {
    const picked = {};
    for (const allocation of line.pickAllocations || []) {
      for (const item of allocation.itemIds || []) {
        picked[idOf(item)] = { storageKey: keyOfStorage(allocation.storageId), code: itemCodeOf(item) };
      }
    }
    return [line._id, picked];
  }));

// Mã món trong câu báo 409 của backend: "...trạng thái: IT-001, IT-002."
const conflictCodesOf = (message = '') => {
  const index = message.lastIndexOf(':');
  if (index < 0) return [];
  return message.slice(index + 1).replace(/\.$/, '').split(',').map((code) => code.trim()).filter(Boolean);
};

// Gom lựa chọn của một dòng theo kệ thành pickAllocations gửi lên
const allocationsOf = (picked, fromStore) => {
  const groups = new Map();
  for (const [itemId, row] of Object.entries(picked)) {
    if (!groups.has(row.storageKey)) groups.set(row.storageKey, []);
    groups.get(row.storageKey).push(itemId);
  }
  return [...groups].map(([storageKey, itemIds]) => ({
    storageId: fromStore || storageKey === STORE_KEY ? null : storageKey,
    quantity: itemIds.length,
    itemIds,
  }));
};

/**
 * Màn soạn hàng: bảng sản phẩm, bấm "Lấy hàng" để xem các kệ có món của mẫu đó, mở kệ để tích món.
 * Món giữ sẵn cho phiếu được tích sẵn, bỏ tích thì khi xác nhận món về sẵn sàng.
 * Đủ số mọi dòng thì "Xác nhận đã lấy đủ" gửi một lần.
 * fromStore: phiếu chi nhánh sang chi nhánh, không chia kệ, chỉ có một nhóm "Tại cửa hàng".
 * Phiếu gom của đơn được xuất phần đang có kèm lý do.
 */
export default function PickPanel({ transfer, fromStore = false, busy, onAction, onError, cancelButton, onDone, onBack }) {
  const [selected, setSelected] = useState(() => initialSelection(transfer));
  const [shelves, setShelves] = useState({});
  const [openLine, setOpenLine] = useState('');
  const [openShelf, setOpenShelf] = useState('');
  const [hint, setHint] = useState('');
  const [partial, setPartial] = useState(false);
  const [reason, setReason] = useState('');
  const canShipPartial = Boolean(transfer.sourceOrderId);
  const lines = (transfer.items || []).filter((line) => Number(line.quantityApproved) > 0);

  /**
   * Đếm số món hàng đã được tích chọn cho một dòng trong phiếu soạn hàng
   */
  const countOf = (lineId) => Object.keys(selected[lineId] || {}).length;
  const allFull = lines.length > 0 && lines.every((line) => countOf(line._id) === Number(line.quantityApproved));
  const anySelected = lines.some((line) => countOf(line._id) > 0);
  const canConfirm = partial ? anySelected && reason.trim().length > 0 : allFull;

  /**
   * Gọi API lấy danh sách các kệ có hàng khả dụng cho một dòng điều chuyển
   */
  const loadShelves = async (lineId) => {
    setShelves((old) => ({ ...old, [lineId]: { loading: true, rows: old[lineId]?.rows || [] } }));
    try {
      const result = await stockTransferService.pickShelves(transfer._id, lineId);
      const rows = result?.shelves || [];
      setShelves((old) => ({ ...old, [lineId]: { loading: false, rows } }));
      return rows;
    } catch (loadError) {
      setShelves((old) => ({ ...old, [lineId]: { loading: false, rows: [] } }));
      onError(loadError.message);
      return [];
    }
  };

  /**
   * Mở rộng hoặc thu gọn danh sách kệ lấy hàng của một dòng và tự tải nếu chưa có
   */
  const toggleLine = async (lineId) => {
    setHint('');
    if (openLine === lineId) { setOpenLine(''); return; }
    setOpenLine(lineId);
    setOpenShelf('');
    const rows = shelves[lineId]?.rows?.length ? shelves[lineId].rows : await loadShelves(lineId);
    // Cửa hàng chỉ có một nhóm nên mở luôn
    if (fromStore && rows.length) setOpenShelf(keyOfStorage(rows[0].storageId));
  };

  /**
   * Tích hoặc bỏ tích chọn từng mã món hàng cụ thể theo giới hạn số lượng duyệt
   */
  const toggleItem = (line, shelf, item, checked) => {
    setHint('');
    const lineId = line._id;
    const picked = selected[lineId] || {};
    if (checked && Object.keys(picked).length >= Number(line.quantityApproved)) {
      setHint(`Dòng này chỉ cần ${line.quantityApproved} món, bỏ tích món khác trước.`);
      return;
    }
    const next = { ...picked };
    if (checked) next[idOf(item)] = { storageKey: keyOfStorage(shelf.storageId), code: item.itemCode };
    else delete next[idOf(item)];
    setSelected((old) => ({ ...old, [lineId]: next }));
  };

  // 409: món vừa bị nơi khác giữ, bỏ tích các món đó và tải lại kệ đang mở, giữ các lựa chọn khác
  const handleConflict = async (message) => {
    const codes = new Set(conflictCodesOf(message));
    if (codes.size) {
      setSelected((old) => Object.fromEntries(Object.entries(old).map(([lineId, picked]) => [
        lineId,
        Object.fromEntries(Object.entries(picked).filter(([, row]) => !codes.has(row.code))),
      ])));
    }
    setShelves({});
    if (openLine) await loadShelves(openLine);
  };

  /**
   * Gửi danh sách món đã soạn hoặc xuất thiếu kèm lý do và xử lý xung đột 409
   */
  const confirm = async () => {
    setHint('');
    const items = lines
      .filter((line) => countOf(line._id) > 0)
      .map((line) => ({ detailId: line._id, allocations: allocationsOf(selected[line._id], fromStore) }));
    const ok = await onAction(async () => {
      if (!items.length) throw new Error('Chưa chọn món nào để xuất.');
      if (partial && !reason.trim()) throw new Error('Nhập lý do xuất thiếu hàng.');
      try {
        return await stockTransferService.savePick(transfer._id, {
          items,
          ...(partial ? { partial: true, reason: reason.trim() } : {}),
        });
      } catch (saveError) {
        if (saveError.status === 409) await handleConflict(saveError.message);
        throw saveError;
      }
    }, partial ? 'Đã lưu phần hàng đang có để xuất.' : 'Đã xác nhận lấy đủ hàng.');
    if (ok) onDone?.();
  };

  /**
   * Hiển thị danh sách kệ hoặc nhóm cửa hàng cùng các mã món để nhân viên tích chọn
   */
  const renderShelves = (line) => {
    const state = shelves[line._id];
    if (!state || state.loading) return <small>Đang tải kệ có hàng...</small>;
    if (!state.rows.length) {
      return <small className="text-danger">{fromStore ? 'Cửa hàng' : 'Kho tổng'} không còn món nào của mẫu này để lấy.</small>;
    }
    const picked = selected[line._id] || {};
    return <div className="wm-pick-shelf-list">
      {state.rows.map((shelf) => {
        const key = keyOfStorage(shelf.storageId);
        const chosen = shelf.items.filter((item) => picked[idOf(item)]).length;
        const isOpen = openShelf === key;
        return <div key={key} className="wm-pick-shelf">
          <button type="button" className="wm-pick-shelf-head" onClick={() => setOpenShelf(isOpen ? '' : key)}>
            {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <strong>{fromStore ? 'Tại cửa hàng' : shelf.code}</strong>
            <span>· {shelf.items.length} món{chosen > 0 ? ` (${chosen} đã chọn)` : ''}</span>
          </button>
          {isOpen && <div className="wm-pick-items">
            {shelf.items.map((item) => <label key={item._id} className={picked[idOf(item)] ? 'checked' : ''}>
              <input type="checkbox" checked={Boolean(picked[idOf(item)])}
                onChange={(event) => toggleItem(line, shelf, item, event.target.checked)} />
              {item.itemCode}
            </label>)}
          </div>}
        </div>;
      })}
    </div>;
  };

  return <>
    {canShipPartial && <div className="wm-panel p-3 mb-2">
      <label className="d-flex align-items-center gap-2 mb-0">
        <input type="checkbox" checked={partial} onChange={(event) => setPartial(event.target.checked)} />
        Không đủ hàng, xuất phần đang có
      </label>
      {partial && <>
        <small className="d-block my-2">
          Chỉ tích các món thực có, dòng không có món nào thì để trống. Phần thiếu sẽ được báo cho chi nhánh giao đơn xử lý.
        </small>
        <textarea aria-label="Lý do xuất thiếu" rows={2} maxLength={500} className="w-100" value={reason}
          placeholder="Lý do xuất thiếu, ví dụ: hàng lỗi, không tìm thấy món" onChange={(event) => setReason(event.target.value)} />
      </>}
    </div>}
    {hint && <Alert variant="warning" className="py-2">{hint}</Alert>}
    <div className="wm-table-wrap"><table className="wm-transfer-picking-table">
      <thead><tr><th>Sản phẩm / SKU</th><th>Được duyệt</th><th>Đã chọn</th><th /></tr></thead>
      <tbody>{lines.map((line) => {
        const count = countOf(line._id);
        const approved = Number(line.quantityApproved);
        const full = count === approved;
        const isOpen = openLine === line._id;
        return <React.Fragment key={line._id}>
          <tr className={partial && !full ? 'wm-transfer-row-partial' : undefined}>
            <td><VariantCell variant={line.variantId} /></td>
            <td>{approved}</td>
            <td className="wm-nowrap">
              <strong className={full ? 'text-success' : ''}>{count}/{approved}</strong>
              {full && <CheckCircle2 size={15} className="text-success ms-1" />}
            </td>
            <td className="text-end">
              <button type="button" className="secondary wm-button-sm" onClick={() => toggleLine(line._id)}>
                {isOpen ? 'Thu gọn' : 'Lấy hàng'}
              </button>
            </td>
          </tr>
          {isOpen && <tr className="wm-pick-expand"><td colSpan={4}>{renderShelves(line)}</td></tr>}
        </React.Fragment>;
      })}</tbody>
    </table></div>
    <div className="wm-stock-actions">
      {cancelButton}
      {onBack && <button type="button" className="secondary" disabled={busy} onClick={onBack}>Thôi chọn lại</button>}
      <button type="button" disabled={busy || !canConfirm} onClick={confirm}>
        {partial ? 'Xác nhận xuất phần đang có' : 'Xác nhận đã lấy đủ'}
      </button>
    </div>
  </>;
}
