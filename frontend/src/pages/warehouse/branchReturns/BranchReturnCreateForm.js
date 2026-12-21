import React, { useState } from 'react';
import { Badge, Button, Spinner } from 'react-bootstrap';
import { PackageOpen } from 'lucide-react';
import WarehouseItemChecklist from '../../../components/warehouse/WarehouseItemChecklist';
import { ProductVariantPicker } from '../../../components/warehouse';
import inventoryReportService from '../../../services/warehouse/inventoryReportService';
import SlipCreateModal, { SlipCreateEmpty, VariantTitle } from '../shared/SlipCreateModal';
import { idOf } from '../shared/slipHelpers';
import { emptyReturnLine, toggleReturnItem } from './branchReturnHelpers';

/** Món trả được: đang sẵn sàng hoặc cần xử lý (backend kiểm lại khi tạo phiếu). */
const RETURNABLE_STATUSES = 'available,unavailable';

/** Một biến thể của phiếu: danh sách món tại chi nhánh để tick; số lượng = số món đã tick. */
function ReturnLine({ line, busy, onToggle, onSelect, onReload, onRemove }) {
  const allSelected = line.items.length > 0 && line.itemIds.length === line.items.length;
  const ready = !line.loading && !line.error;
  return (
    <div className="slip-create-card mt-3">
      <div className="slip-create-head">
        <VariantTitle variant={line.variant} fallback={line.variantId} />
        <Badge bg={line.itemIds.length ? 'dark' : 'secondary'} pill>{line.itemIds.length} món</Badge>
        {ready && line.items.length > 0 && (
          <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => onSelect(allSelected ? [] : line.items.map(idOf))}>
            {allSelected ? 'Bỏ chọn' : 'Chọn tất cả'}
          </Button>
        )}
        <Button size="sm" variant="outline-secondary" disabled={busy || line.loading} title="Tải lại món" aria-label="Tải lại món" onClick={onReload}>Tải lại</Button>
        <button type="button" className="slip-create-remove" disabled={busy} title="Xóa dòng" aria-label="Xóa dòng" onClick={onRemove}>Xóa</button>
      </div>
      {line.loading && <div className="text-muted small"><Spinner size="sm" className="me-2" />Đang tải các món của chi nhánh...</div>}
      {line.error && <div className="wm-error">{line.error}</div>}
      {ready && (
        <WarehouseItemChecklist
          items={line.items}
          selectedIds={line.itemIds}
          onToggle={onToggle}
          emptyMessage="Chi nhánh không có món nào của biến thể này. Hãy xóa dòng này."
        />
      )}
    </div>
  );
}

/**
 * Modal chi nhánh tạo yêu cầu trả hàng về kho tổng (TASK-019): chọn biến thể rồi tick đích danh món,
 * gồm cả món "Cần xử lý". Món được giữ ngay khi gửi yêu cầu.
 * Chi nhánh gửi lấy theo chi nhánh đang chọn trên thanh điều hướng.
 */
export default function BranchReturnCreateForm({ show, activeBranch, branchId, lines, setLines, busy, error, onSubmit, onCancel }) {
  const [pickedId, setPickedId] = useState('');
  /**
   * Cập nhật dữ liệu một dòng biến thể trong danh sách tạo phiếu trả hàng chi nhánh
   */
  const updateLine = (variantId, patch) => setLines((old) => old.map((line) => (
    line.variantId === variantId ? { ...line, ...(typeof patch === 'function' ? patch(line) : patch) } : line
  )));

  /**
   * Tải danh sách hiện vật đủ điều kiện trả của biến thể tại chi nhánh và giữ các món đã chọn
   */
  const loadItems = async (variantId) => {
    updateLine(variantId, { loading: true, error: '' });
    try {
      const items = await inventoryReportService.getBranchItemDetails({
        branchId, variantId, itemLevel: 'variant', statuses: RETURNABLE_STATUSES,
      });
      const ids = new Set(items.map(idOf));
      // Giữ các món đã tick còn trả được; món vừa đổi trạng thái thì bỏ tick.
      updateLine(variantId, (line) => ({ items, itemIds: line.itemIds.filter((id) => ids.has(id)), loading: false }));
    } catch (loadError) {
      updateLine(variantId, { loading: false, error: loadError.message });
    }
  };

  /**
   * Thêm một dòng biến thể mới chưa trùng vào phiếu trả hàng chi nhánh và tải hiện vật của nó
   */
  const addVariant = (variantId, variant) => {
    setPickedId('');
    if (!variantId || lines.some((line) => line.variantId === variantId)) return;
    setLines((old) => [emptyReturnLine(variantId, variant), ...old]);
    loadItems(variantId);
  };

  const total = lines.reduce((sum, line) => sum + line.itemIds.length, 0);
  const canSubmit = Boolean(branchId) && lines.length > 0
    && lines.every((line) => line.itemIds.length > 0 && !line.loading && !line.error);

  return (
    <SlipCreateModal
      show={show}
      title="Tạo phiếu trả hàng về kho tổng"
      description="Chọn biến thể rồi tick từng món cần trả. Món được giữ lại ngay khi gửi yêu cầu."
      branchLabel="Chi nhánh gửi hàng"
      branchName={branchId ? activeBranch?.name : ''}
      error={error}
      summary={<>Tổng cộng: <strong>{lines.length}</strong> mặt hàng, <strong>{total}</strong> món</>}
      submitText={total ? `Gửi yêu cầu (${total} món)` : 'Gửi yêu cầu'}
      canSubmit={canSubmit}
      busy={busy}
      onSubmit={onSubmit}
      onHide={onCancel}
    >
      <div className="slip-create-card">
        <h6>Thêm sản phẩm cần trả</h6>
        <ProductVariantPicker
          value={pickedId}
          onChange={addVariant}
          excludeIds={lines.map((line) => line.variantId)}
          placeholder="Tìm theo tên sản phẩm hoặc SKU..."
          disabled={!branchId || busy}
        />
        {!lines.length && <SlipCreateEmpty icon={PackageOpen} title="Chưa có mặt hàng" hint="Tìm sản phẩm ở ô trên để xem các món đang có tại chi nhánh." />}
      </div>
      {lines.map((line) => (
        <ReturnLine
          key={line.variantId}
          line={line}
          busy={busy}
          onToggle={(itemId, checked) => updateLine(line.variantId, (current) => toggleReturnItem(current, itemId, checked))}
          onSelect={(itemIds) => updateLine(line.variantId, { itemIds })}
          onReload={() => loadItems(line.variantId)}
          onRemove={() => setLines((old) => old.filter((row) => row.variantId !== line.variantId))}
        />
      ))}
    </SlipCreateModal>
  );
}
