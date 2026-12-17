import React from 'react';
import {
  EmptyState, Pagination, StatusBadge, TableLoadingRows, clickableRow, stopRowClick,
} from '../../../components/warehouse';
import { TRANSFER_STATUS_LABELS } from '../../../constants/warehouseLabels';
import { locationName, transferStatusLabel } from './transferHelpers';

const LIMIT_OPTIONS = [10, 20, 50];

/**
 * Danh sách phiếu điều chuyển (một trang lấy từ server) kèm ô tìm, lọc trạng thái và phân trang.
 * Mọi thay đổi bộ lọc / trang đều báo lên để trang gọi lại API.
 */
// Cột nơi bên kia: kho tổng xem chi nhánh nhận, tab hàng về xem nơi gửi, tab gửi đi xem nơi nhận
const counterpartOf = (isCentral, scope) => {
  if (isCentral) return { header: 'Chi nhánh yêu cầu', location: (row) => row.toLocationId };
  if (scope === 'outgoing') return { header: 'Gửi đến', location: (row) => row.toLocationId };
  return { header: 'Gửi từ', location: (row) => row.fromLocationId };
};

export default function TransferListTable({ rows, total, query, searchInput, loading, isCentral, scope = '', onSearch, onStatus, onPage, onLimit, onOpen }) {
  const counterpart = counterpartOf(isCentral, scope);
  return <section className="wm-panel wm-list-panel">
    <div className="wm-list-toolbar">
      <label className="wm-search-field">Tìm mã phiếu, chi nhánh hoặc người phụ trách
        <input value={searchInput} onChange={(event) => onSearch(event.target.value)} placeholder="Nhập từ khóa..." />
      </label>
      <label>Trạng thái
        <select value={query.status} onChange={(event) => onStatus(event.target.value)}>
          <option value="">Tất cả</option>
          {Object.entries(TRANSFER_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
    <div className="wm-table-wrap"><table>
      <thead><tr><th>Mã phiếu</th><th>{counterpart.header}</th><th>Mặt hàng</th><th>Trạng thái</th><th>Ngày tạo</th><th /></tr></thead>
      <tbody>
        {loading && <TableLoadingRows colSpan={6} />}
        {!loading && !rows.length && <tr><td colSpan="6">
          <EmptyState title="Chưa có phiếu điều chuyển" description={query.status || query.search ? 'Không có phiếu khớp bộ lọc.' : undefined} />
        </td></tr>}
        {!loading && rows.map((row) => <tr key={row._id} {...clickableRow(() => onOpen(row._id))}>
          <td><strong>{row.transferCode}</strong><small className="wm-row-summary">{row.createdBy?.FullName || 'Người tạo chưa rõ'}</small></td>
          <td>{locationName(counterpart.location(row))}
            {row.sourceOrderId && <small className="wm-row-summary">Gom cho đơn {row.sourceOrderId.orderCode || ''}</small>}
            {row.parentTransferId && <small className="wm-row-summary">Thuộc yêu cầu {row.parentTransferId.transferCode || ''}</small>}</td>
          <td>{row.lineCount || 0} dòng<small className="wm-row-summary">Tổng {row.totalQuantity || 0} sản phẩm</small></td>
          <td><StatusBadge status={row.status} labels={{ ...TRANSFER_STATUS_LABELS, [row.status]: transferStatusLabel(row) }} fallback={row.status} />
            {row.hasDiscrepancy && <small className="wm-row-summary text-danger">Có chênh lệch</small>}</td>
          <td className="wm-nowrap">{new Date(row.createdAt).toLocaleString('vi-VN')}</td>
          <td><button type="button" className="secondary wm-button-sm" onClick={stopRowClick(() => onOpen(row._id))}>Mở phiếu</button></td>
        </tr>)}
      </tbody>
    </table></div>
    <Pagination page={query.page} limit={query.limit} total={total} limitOptions={LIMIT_OPTIONS} disabled={loading} onChange={onPage} onLimitChange={onLimit} />
  </section>;
}
