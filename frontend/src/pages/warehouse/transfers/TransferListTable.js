import React from 'react';
import {
  EmptyState, Pagination, StatusBadge, TableLoadingRows, clickableRow, stopRowClick,
} from '../../../components/warehouse';
import { TRANSFER_STATUS_LABELS } from '../../../constants/warehouseLabels';
import { locationName, progressText, transferStatusLabel } from './transferHelpers';

const LIMIT_OPTIONS = [10, 20, 50];

// Bộ lọc riêng của tab Hàng về, tính theo phiếu cha (backend nhận tham số state)
const INCOMING_STATES = [
  ['waiting_dispatch', 'Chờ kho điều phối'],
  ['processing', 'Đang xử lý'],
  ['incoming_goods', 'Có hàng đang về'],
  ['completed', 'Hoàn tất'],
  ['closed', 'Bị từ chối / Đã hủy'],
];

/**
 * Danh sách phiếu điều chuyển (một trang lấy từ server) kèm ô tìm, lọc trạng thái và phân trang.
 * Mọi thay đổi bộ lọc / trang đều báo lên để trang gọi lại API.
 */
// Cột nơi bên kia: kho tổng xem chi nhánh nhận, tab hàng về xem nơi gửi, tab gửi đi xem nơi nhận
const counterpartOf = (isCentral, scope) => {
  if (isCentral) return { header: 'Chi nhánh yêu cầu', /* Lấy thông tin chi nhánh nhận yêu cầu từ phiếu khi ở góc nhìn kho tổng */ location: (row) => row.toLocationId };
  if (scope === 'outgoing') return { header: 'Gửi đến', /* Lấy thông tin kho hoặc chi nhánh nhận từ phiếu ở danh sách hàng gửi đi */ location: (row) => row.toLocationId };
  return { header: 'Gửi từ', /* Lấy thông tin kho hoặc chi nhánh gửi từ phiếu ở danh sách hàng về */ location: (row) => row.fromLocationId };
};

/**
 * Component hiển thị bảng danh sách phiếu điều chuyển kèm thanh tìm kiếm, lọc và phân trang
 */
export default function TransferListTable({ rows, total, query, searchInput, loading, isCentral, scope = '', onSearch, onStatus, onState, onPage, onLimit, onOpen }) {
  const counterpart = counterpartOf(isCentral, scope);
  const incoming = !isCentral && scope === 'incoming';
  const filtered = query.status || query.state || query.search;
  return <section className="wm-panel wm-list-panel">
    <div className="wm-list-toolbar">
      <label className="wm-search-field">Tìm mã phiếu, chi nhánh hoặc người phụ trách
        <input value={searchInput} onChange={(event) => onSearch(event.target.value)} placeholder="Nhập từ khóa..." />
      </label>
      {incoming ? <label>Trạng thái
        <select value={query.state || ''} onChange={(event) => onState(event.target.value)}>
          <option value="">Tất cả</option>
          {INCOMING_STATES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label> : <label>Trạng thái
        <select value={query.status} onChange={(event) => onStatus(event.target.value)}>
          <option value="">Tất cả</option>
          {Object.entries(TRANSFER_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
    </div>
    <div className="wm-table-wrap"><table>
      <thead><tr><th>Mã phiếu</th><th>{counterpart.header}</th><th>Mặt hàng</th><th>Trạng thái</th><th>Ngày tạo</th><th /></tr></thead>
      <tbody>
        {loading && <TableLoadingRows colSpan={6} />}
        {!loading && !rows.length && <tr><td colSpan="6">
          <EmptyState title="Chưa có phiếu điều chuyển" description={filtered ? 'Không có phiếu khớp bộ lọc.' : undefined} />
        </td></tr>}
        {!loading && rows.map((row) => <tr key={row._id} {...clickableRow(() => onOpen(row._id))}>
          <td><strong>{row.transferCode}</strong><small className="wm-row-summary">{row.createdBy?.FullName || 'Người tạo chưa rõ'}</small></td>
          <td>{locationName(counterpart.location(row))}
            {row.sourceOrderId && <small className="wm-row-summary">Gom cho đơn {row.sourceOrderId.orderCode || ''}</small>}
            {row.parentTransferId && <small className="wm-row-summary">Thuộc yêu cầu {row.parentTransferId.transferCode || ''}</small>}</td>
          <td>{row.lineCount || 0} dòng<small className="wm-row-summary">Tổng {row.totalQuantity || 0} sản phẩm</small>
            {row.progress && <small className="wm-row-summary">{progressText(row, row.progress)}
              {row.progress.incoming > 0 && <strong> · {row.progress.incoming} phiếu đang về</strong>}</small>}</td>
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
