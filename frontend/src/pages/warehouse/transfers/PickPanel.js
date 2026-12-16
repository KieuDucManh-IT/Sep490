import React, { useState } from 'react';
import { Alert } from 'react-bootstrap';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { ItemCodeGroup, fillItemIds } from '../../../components/warehouse';
import TransferLinesTable from './TransferLinesTable';
import PickItemsModal from './PickItemsModal';
import { idOf, itemCodeOf } from './transferHelpers';
import usePickSuggestion from './usePickSuggestion';
import PickSuggestionList from './PickSuggestionList';
import PickChecklist from './PickChecklist';

// Cửa hàng không có kệ nên mỗi dòng có sẵn một ô lấy đủ số được duyệt
const initialAllocations = (transfer, fromStore) => Object.fromEntries((transfer.items || []).map((line) => {
  const saved = (line.pickAllocations || []).map((allocation) => ({
    storageId: allocation.storageId ? idOf(allocation.storageId) : '',
    quantity: String(allocation.quantity),
    itemIds: (allocation.itemIds || []).map(idOf),
  }));
  if (saved.length || !fromStore || !(Number(line.quantityApproved) > 0)) return [line._id, saved];
  return [line._id, [{ storageId: '', quantity: String(line.quantityApproved), itemIds: [] }]];
}));

/** Ghi nhớ mã hàng theo id để hiển thị gọn danh sách món đã chọn. */
const codesFromItems = (items = []) => Object.fromEntries(items.map((item) => [idOf(item), itemCodeOf(item)]));

// Mã các món đã gán sẵn (backend populate pickAllocations.itemIds)
const assignedCodes = (transfer) => codesFromItems((transfer.items || [])
  .flatMap((line) => (line.pickAllocations || []).flatMap((allocation) => allocation.itemIds || []))
  .filter((item) => item && typeof item === 'object'));

// Mọi dòng đã duyệt đều đủ món gán sẵn thì chỉ cần lấy theo danh sách
const fullyAssigned = (transfer) => {
  const lines = (transfer.items || []).filter((line) => Number(line.quantityApproved) > 0);
  return lines.length > 0 && lines.every((line) => (line.pickAllocations || [])
    .reduce((sum, allocation) => sum + Number(allocation.quantity || 0), 0) === Number(line.quantityApproved));
};

const candidateKey = (lineId, storageId) => `${lineId}:${storageId}`;

/**
 * Nhân viên kho soạn hàng theo món. Không bắt tích từng món:
 * - "Lấy theo gợi ý" điền sẵn kệ + món cho mọi dòng;
 * - tự sửa kệ / số lượng thì khi lưu hệ thống tự chọn món sớm nhất tại kệ cho đủ số;
 * - muốn chọn món cụ thể thì bấm "Đổi món".
 */
// fromStore: phiếu chi nhánh sang chi nhánh, quản lý chi nhánh lấy hàng tại cửa hàng, không chọn kệ
// Phiếu gom hàng của đơn được xuất phần đang có kèm lý do
export default function PickPanel(props) {
  const [manual, setManual] = useState(false);
  // Phiếu đã gán đủ món khi duyệt thì lấy theo danh sách, muốn sửa tay mới mở màn soạn cũ
  if (!manual && fullyAssigned(props.transfer)) {
    return <PickChecklist {...props} onManual={() => setManual(true)} />;
  }
  return <PickEditor {...props} />;
}

// Màn soạn tay: phiếu còn dòng chưa đủ món (thiếu hàng trên kệ, đổi món hết món thay) hoặc người dùng muốn sửa
function PickEditor({ transfer, storages = [], fromStore = false, busy, onAction, onError, cancelButton }) {
  const [allocations, setAllocations] = useState(() => initialAllocations(transfer, fromStore));
  const [partial, setPartial] = useState(false);
  const [reason, setReason] = useState('');
  const canShipPartial = Boolean(transfer.sourceOrderId);
  const [candidates, setCandidates] = useState({});
  const [codes, setCodes] = useState(() => assignedCodes(transfer));
  const [picker, setPicker] = useState(null);
  const suggestion = usePickSuggestion(transfer._id);
  const [applied, setApplied] = useState(false);
  const fromLocationId = idOf(transfer.fromLocationId);
  const shelves = storages.filter((storage) => idOf(storage.locationId) === fromLocationId && storage.type === 'shelf');
  const shelfCode = (storageId) => shelves.find((storage) => idOf(storage) === storageId)?.code || '';

  const updateRow = (lineId, index, changes) => setAllocations((old) => ({
    ...old, [lineId]: (old[lineId] || []).map((row, i) => (i === index ? { ...row, ...changes } : row)),
  }));
  const addRow = (lineId) => setAllocations((old) => ({ ...old, [lineId]: [...(old[lineId] || []), { storageId: '', quantity: '1', itemIds: [] }] }));
  const removeRow = (lineId, index) => setAllocations((old) => ({ ...old, [lineId]: old[lineId].filter((_, i) => i !== index) }));

  /** Món sẵn sàng tại một kệ (FIFO), có cache theo dòng + kệ. */
  const loadCandidates = async (lineId, storageId) => {
    const key = candidateKey(lineId, storageId);
    if (candidates[key]) return candidates[key];
    const result = await stockTransferService.pickCandidates(transfer._id, lineId, storageId);
    const items = Array.isArray(result) ? result : [];
    setCandidates((old) => ({ ...old, [key]: items }));
    setCodes((old) => ({ ...old, ...codesFromItems(items) }));
    return items;
  };

  const openPicker = async (line, row, index) => {
    if (!fromStore && !row.storageId) { onError('Chọn kệ trước khi đổi món.'); return; }
    try {
      await loadCandidates(line._id, row.storageId);
      setPicker({ lineId: line._id, index });
    } catch (loadError) { onError(loadError.message); }
  };

  /** Điền kế hoạch lấy hàng theo gợi ý (ít kệ nhất, theo mã vị trí). Nhân viên vẫn sửa được trước khi lưu. */
  const applySuggestion = async () => {
    try {
      const lines = await suggestion.load();
      const byDetail = new Map(lines.map((line) => [String(line.detailId), line]));
      const suggestedCodes = {};
      setAllocations((old) => {
        const next = { ...old };
        for (const line of transfer.items || []) {
          const suggested = byDetail.get(String(line._id));
          if (!suggested || !(Number(line.quantityApproved) > 0)) continue;
          next[line._id] = suggested.picks.map((pick) => {
            const itemIds = (pick.itemIds || []).map(idOf);
            itemIds.forEach((itemId, i) => { suggestedCodes[itemId] = pick.itemCodes?.[i] || itemId.slice(-6); });
            return { storageId: idOf(pick.storageId), quantity: String(pick.quantity), itemIds };
          });
        }
        return next;
      });
      setCodes((old) => ({ ...old, ...suggestedCodes }));
      setApplied(true);
    } catch (loadError) { onError(loadError.message); }
  };

  /** Dòng nào số món đã chọn chưa khớp số lượng thì tự chọn món tại kệ (giữ món người dùng đã chọn). */
  const completeAllocations = async () => {
    const next = {};
    for (const line of (transfer.items || []).filter((row) => Number(row.quantityApproved) > 0)) {
      next[line._id] = [];
      const rows = allocations[line._id] || [];
      for (const [index, row] of rows.entries()) {
        // Xuất phần đang có thì bỏ qua ô để 0 món
        if (partial && !(Number(row.quantity) > 0)) continue;
        if (!fromStore && !row.storageId) throw new Error(`Dòng "${line.variantId?.sku || ''}": chọn kệ lấy hàng.`);
        let itemIds = row.itemIds || [];
        if (itemIds.length !== Number(row.quantity)) {
          // Không lấy trùng món đã dùng ở các kệ khác của cùng dòng.
          const usedElsewhere = new Set([
            ...next[line._id].flatMap((done) => done.itemIds),
            ...rows.slice(index + 1).flatMap((other) => other.itemIds || []),
          ]);
          const items = (await loadCandidates(line._id, row.storageId)).filter((item) => !usedElsewhere.has(idOf(item)));
          itemIds = fillItemIds(itemIds, items, Number(row.quantity));
          if (itemIds.length < Number(row.quantity)) {
            const place = fromStore ? 'Cửa hàng' : `Kệ ${shelfCode(row.storageId) || ''}`;
            throw new Error(`${place} chỉ còn ${itemIds.length} món sẵn sàng cho dòng "${line.variantId?.sku || ''}".`);
          }
        }
        next[line._id].push({ ...row, itemIds });
      }
    }
    setAllocations((old) => ({ ...old, ...next }));
    return next;
  };

  const save = () => onAction(async () => {
    if (partial && !reason.trim()) throw new Error('Nhập lý do xuất thiếu hàng.');
    const filled = await completeAllocations();
    const items = Object.entries(filled)
      .filter(([, rows]) => rows.length)
      .map(([detailId, rows]) => ({
        detailId,
        allocations: rows.map((row) => ({
          storageId: fromStore ? null : row.storageId,
          quantity: Number(row.quantity),
          itemIds: row.itemIds,
        })),
      }));
    if (!items.length) throw new Error('Chưa có món nào để xuất.');
    return stockTransferService.savePick(transfer._id, {
      items,
      ...(partial ? { partial: true, reason: reason.trim() } : {}),
    });
  }, partial ? 'Đã lưu phần hàng đang có để xuất.' : 'Đã lưu phân bổ hàng theo vị trí.');

  const renderRowItems = (row) => {
    const shelfLabel = row.storageId ? `Kệ ${shelfCode(row.storageId) || '—'}` : 'Chưa chọn kệ';
    const label = fromStore ? 'Tại cửa hàng' : shelfLabel;
    if (row.itemIds.length === Number(row.quantity)) {
      return <ItemCodeGroup label={label} items={row.itemIds} codeOf={(itemId) => codes[itemId] || itemId.slice(-6)} />;
    }
    return <small>{label}: {row.itemIds.length}/{row.quantity || 0} món, khi lưu sẽ tự chọn món sớm nhất{fromStore ? '' : ' tại kệ'}.</small>;
  };

  const renderAllocations = (line) => {
    const rows = allocations[line._id] || [];
    const allocated = rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    const suggested = applied ? suggestion.byDetail.get(String(line._id)) : null;
    return <div className="wm-pick-allocation-list">
      {suggested && <PickSuggestionList line={suggested} />}
      {rows.map((row, index) => <div className="wm-pick-allocation" key={index}>
        {!fromStore && <select aria-label="Kệ lấy hàng" value={row.storageId} onChange={(event) => updateRow(line._id, index, { storageId: event.target.value, itemIds: [] })}>
          <option value="">Chọn kệ</option>
          {shelves.map((storage) => <option key={storage._id} value={storage._id}>{storage.code} · {storage.name}</option>)}
        </select>}
        <input aria-label="Số món lấy" type="number" min={partial ? '0' : '1'} value={row.quantity} onChange={(event) => updateRow(line._id, index, { quantity: event.target.value })} />
        <button className="secondary wm-button-sm" type="button" onClick={() => openPicker(line, row, index)}>Đổi món</button>
        {rows.length > 1 && <button className="danger wm-button-sm" type="button" onClick={() => removeRow(line._id, index)}>Xóa</button>}
        <div style={{ gridColumn: '1 / -1' }}>{renderRowItems(row)}</div>
      </div>)}
      {!fromStore && <button className="secondary wm-button-sm" type="button" onClick={() => addRow(line._id)}>+ Thêm kệ</button>}
      <small>Đã phân bổ: {allocated}/{line.quantityApproved} món</small>
    </div>;
  };

  const pickerLine = picker && (transfer.items || []).find((line) => line._id === picker.lineId);
  const pickerRow = picker && allocations[picker.lineId]?.[picker.index];
  const togglePicked = (itemId, checked) => {
    const chosen = pickerRow.itemIds;
    updateRow(picker.lineId, picker.index, { itemIds: checked ? [...chosen, itemId] : chosen.filter((id) => id !== itemId) });
  };

  const shortLines = applied ? suggestion.lines.filter((line) => line.shortage > 0 && line.needed > 0) : [];

  return <>
    <div className="wm-stock-actions justify-content-start mt-0 mb-2">
      <button type="button" className="secondary" disabled={busy || suggestion.loading} onClick={applySuggestion}>
        {suggestion.loading ? 'Đang tính gợi ý...' : 'Lấy theo gợi ý'}
      </button>
    </div>
    {applied && <Alert variant={shortLines.length ? 'warning' : 'info'} className="py-2">
      Đã điền kệ và món theo gợi ý: ít kệ nhất, đi theo thứ tự mã vị trí. Có thể sửa trước khi lưu; khi lưu, hệ thống kiểm lại tồn thực tế.
      {shortLines.length > 0 && ` ${shortLines.length} dòng không đủ hàng${fromStore ? '' : ' tại kho tổng'}, xem cảnh báo ở từng dòng.`}
    </Alert>}
    {canShipPartial && <div className="wm-panel p-3 mb-2">
      <label className="d-flex align-items-center gap-2 mb-0">
        <input type="checkbox" checked={partial} onChange={(event) => setPartial(event.target.checked)} />
        Không đủ hàng, xuất phần đang có
      </label>
      {partial && <>
        <small className="d-block my-2">
          Sửa số món từng dòng theo số thực có (để 0 nếu không có). Phần thiếu sẽ được báo cho chi nhánh giao đơn xử lý.
        </small>
        <textarea aria-label="Lý do xuất thiếu" rows={2} maxLength={500} className="w-100" value={reason}
          placeholder="Lý do xuất thiếu, ví dụ: hàng lỗi, không tìm thấy món" onChange={(event) => setReason(event.target.value)} />
      </>}
    </div>}
    <TransferLinesTable
      transfer={transfer}
      className="wm-transfer-picking-table"
      rowClassName={(line) => (applied && suggestion.byDetail.get(String(line._id))?.shortage > 0 ? 'wm-transfer-row-short' : '')}
      extraColumn={{ header: 'Kệ / món lấy hàng', render: renderAllocations }}
    />
    <div className="wm-stock-actions">
      {cancelButton}
      <button type="button" disabled={busy} onClick={save}>Lưu phân bổ</button>
    </div>
    {pickerLine && pickerRow && <PickItemsModal
      line={pickerLine}
      allocation={pickerRow}
      candidates={candidates[candidateKey(picker.lineId, pickerRow.storageId)]}
      onToggle={togglePicked}
      onHide={() => setPicker(null)}
    />}
  </>;
}
