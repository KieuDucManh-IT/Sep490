import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { STORAGE_TYPE_LABELS, labelOf } from '../../../constants/warehouseLabels';
import { childCapacity } from './storageHelpers';

const CHILD_TYPE = { zone: 'row', row: 'shelf' };

/**
 * Component hiển thị các nút thêm con, xem, sửa và xóa cho một nút vị trí
 */
function NodeActions({ node, onCreateChild, onView, onEdit, onRemove }) {
  const childType = CHILD_TYPE[node.type];
  return (
    <div className="wm-tree-actions">
      {childType && (
        <button type="button" className="secondary wm-button-sm" onClick={() => onCreateChild(node)}>
          Thêm {labelOf(STORAGE_TYPE_LABELS, childType).toLowerCase()}
        </button>
      )}
      <button type="button" className="secondary wm-button-sm" onClick={() => onView(node)} aria-label={`Xem ${node.code}`}>Xem</button>
      <button type="button" className="secondary wm-button-sm" onClick={() => onEdit(node)} aria-label={`Sửa ${node.code}`}>Sửa</button>
      <button type="button" className="danger wm-button-sm" onClick={() => onRemove(node)} aria-label={`Xóa ${node.code}`}>
        Xóa
      </button>
    </div>
  );
}

/**
 * Component hiển thị nhãn loại, mã, tên và thông tin phụ của một nút vị trí
 */
function NodeTitle({ node, children }) {
  return (
    <span className="wm-tree-title">
      <span className="wm-node-type">{labelOf(STORAGE_TYPE_LABELS, node.type, node.type)}</span>
      <strong>{node.code}</strong>
      <span>{node.name}</span>
      {children}
    </span>
  );
}

/**
 * Component nút mũi tên đóng mở nhánh cây cho khu hoặc dãy trong kho
 */
function Toggle({ isOpen, size, onClick }) {
  return (
    <button className="wm-tree-toggle" type="button" onClick={onClick} aria-label={isOpen ? 'Thu gọn' : 'Mở rộng'}>
      {isOpen ? <ChevronDown size={size} /> : <ChevronRight size={size} />}
    </button>
  );
}

/**
 * Cây vị trí lưu trữ của một khu (hoặc một khu tạm): Khu → Dãy → Kệ, có nút thêm cấp con / xem / sửa / xóa.
 * `tree` cung cấp dữ liệu và trạng thái mở rộng; `actions` là các hàm mở modal / xóa.
 */
export default function StorageTree({ root, tree, actions }) {
  const { rows, expanded, toggle, childrenOf, visibleRowsForZone, matches, locationName } = tree;

  if (root.type === 'temporary_area') {
    return (
      <section className="wm-zone-card">
        <div className="wm-tree-node wm-zone-node">
          <NodeTitle node={root}><small>{root.maxCapacity ?? '—'} cái</small></NodeTitle>
          <NodeActions node={root} {...actions} />
        </div>
      </section>
    );
  }

  /**
   * Hiển thị một nút kệ lưu trữ kèm thông tin sức chứa tối đa và thao tác
   */
  const renderShelf = (shelf) => (
    <div className="wm-tree-node wm-shelf-node" key={shelf._id}>
      <NodeTitle node={shelf}><small>Sức chứa: {shelf.maxCapacity ?? '—'} cái</small></NodeTitle>
      <NodeActions node={shelf} {...actions} />
    </div>
  );

  /**
   * Hiển thị một nút dãy, tổng sức chứa và danh sách các kệ con đang mở
   */
  const renderRow = (row) => {
    const shelves = childrenOf(row._id, 'shelf').filter(matches);
    const isOpen = expanded[row._id] ?? true;
    return (
      <div className="wm-tree-group wm-row-group" key={row._id}>
        <div className="wm-tree-node">
          <Toggle isOpen={isOpen} size={17} onClick={() => toggle(row._id)} />
          <NodeTitle node={row}>
            <small>{shelves.length} kệ · {childCapacity(rows, row._id)} / {row.maxCapacity ?? '∞'} cái</small>
          </NodeTitle>
          <NodeActions node={row} {...actions} />
        </div>
        {isOpen && (
          <div className="wm-tree-children">
            {shelves.length ? shelves.map(renderShelf) : <div className="wm-tree-empty">Không có kệ phù hợp.</div>}
          </div>
        )}
      </div>
    );
  };

  const treeRows = visibleRowsForZone(root);
  const isOpen = expanded[root._id] ?? true;
  return (
    <section className="wm-zone-card">
      <div className="wm-tree-node wm-zone-node">
        <Toggle isOpen={isOpen} size={18} onClick={() => toggle(root._id)} />
        <NodeTitle node={root}>
          <small className="wm-tree-location">{locationName(root)}</small>
          <small>{childrenOf(root._id, 'row').length} dãy · {childCapacity(rows, root._id)} / {root.maxCapacity ?? '∞'} cái</small>
        </NodeTitle>
        <NodeActions node={root} {...actions} />
      </div>
      {isOpen && (
        <div className="wm-tree-children">
          {treeRows.length ? treeRows.map(({ row }) => renderRow(row)) : <div className="wm-tree-empty">Không có dãy phù hợp.</div>}
        </div>
      )}
    </section>
  );
}
