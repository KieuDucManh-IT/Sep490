import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from 'react-bootstrap';
import InventorySerialsModal from '../../../components/warehouse/InventorySerialsModal';
import { KpiCards, PageHeader, Pagination } from '../../../components/warehouse';
import inventoryReportService from '../../../services/warehouse/inventoryReportService';
import { useAuth } from '../../../context/AuthContext';
import WarehousePageLayout from '../shared/WarehousePageLayout';
import CentralCapacityPanel from './CentralCapacityPanel';
import ItemHistoryOffcanvas from './ItemHistoryOffcanvas';
import {
  StockLegend, StorageProductTable, groupByProductAtStorage, rowMatches, summaryCards, totalsOf,
} from './InventoryReportTable';

// Báo cáo luôn lấy mọi kho, theo kệ và biến thể; lọc và gom nhóm làm ngay trên trình duyệt
const REPORT_QUERY = { locationId: '', storageLevel: 'shelf', itemLevel: 'variant' };
const LEVELS = [
  { key: 'zone', label: 'Khu', depth: 1 },
  { key: 'row', label: 'Dãy', depth: 2 },
  { key: 'shelf', label: 'Kệ', depth: 3 },
];
const EMPTY_STORAGE_FILTER = { zone: '', row: '', shelf: '' };

// Giá trị lọc vị trí: "mã kho|đường dẫn", ví dụ "id|A / A-01"
const pathKey = (row, depth) => `${row.locationId}|${String(row.storagePath).split(' / ').slice(0, depth).join(' / ')}`;
/**
 * Kiểm tra một dòng tồn kho có thuộc vị trí khu, dãy hoặc kệ đang lọc hay không
 */
const inStorage = (row, value) => {
  if (!value) return true;
  if (!row.storageId) return false;
  const key = `${row.locationId}|${row.storagePath}`;
  return key === value || key.startsWith(`${value} / `);
};

/**
 * Báo cáo tồn kho: mỗi dòng là một sản phẩm tại một kho / vị trí, lọc theo kho rồi Khu, Dãy, Kệ.
 * Bấm dòng để mở biến thể, "Xem món" để thấy các mã hàng trên vị trí đó.
 */
export default function InventoryReportPage({ mode = 'manager' }) {
  const { user } = useAuth();
  const isStaff = mode === 'staff' || /warehouse_staff/i.test(user?.Role || user?.role || '');
  const [report, setReport] = useState({ items: [], locations: [], summary: {} });
  const [locationId, setLocationId] = useState('');
  const [storageFilter, setStorageFilter] = useState(EMPTY_STORAGE_FILTER);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [serialDetail, setSerialDetail] = useState(null);
  const [historyItemId, setHistoryItemId] = useState(null);

  /**
   * Tải dữ liệu báo cáo tồn kho chi tiết theo kệ và biến thể từ API
   */
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setReport(await inventoryReportService.get(REPORT_QUERY));
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [query, pageSize, locationId, storageFilter]);

  const byLocation = useMemo(
    () => (locationId ? report.items.filter((row) => String(row.locationId) === locationId) : report.items),
    [report.items, locationId],
  );
  // Kệ chỉ có ở kho tổng; xem "Tất cả" mà có nhiều kho chia kệ thì ghi thêm mã kho
  const multiStorageLocations = useMemo(
    () => new Set(byLocation.filter((row) => row.storageId).map((row) => String(row.locationId))).size > 1,
    [byLocation],
  );
  // Lựa chọn của từng cấp lấy từ các dòng đang có hàng, cấp sau phụ thuộc cấp trước
  const options = useMemo(() => {
    const result = {};
    let pool = byLocation.filter((row) => row.storageId);
    for (const level of LEVELS) {
      const seen = new Map();
      for (const row of pool) {
        const segments = String(row.storagePath).split(' / ');
        if (segments.length < level.depth) continue;
        const value = pathKey(row, level.depth);
        if (!seen.has(value)) {
          const code = segments[level.depth - 1];
          seen.set(value, multiStorageLocations ? `${row.locationCode} · ${code}` : code);
        }
      }
      result[level.key] = [...seen.entries()]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
      const selected = storageFilter[level.key];
      pool = selected ? pool.filter((row) => inStorage(row, selected)) : [];
    }
    return result;
  }, [byLocation, multiStorageLocations, storageFilter]);

  const storageValue = storageFilter.shelf || storageFilter.row || storageFilter.zone;
  const rows = useMemo(
    () => byLocation.filter((row) => inStorage(row, storageValue) && rowMatches(row, query)),
    [byLocation, storageValue, query],
  );
  // Thẻ đầu trang là tổng mọi kho; dòng tổng dưới tiêu đề bảng tính theo bộ lọc
  const totals = useMemo(() => totalsOf(rows), [rows]);
  const tableRows = useMemo(() => groupByProductAtStorage(rows), [rows]);
  const visible = tableRows.slice((page - 1) * pageSize, page * pageSize);

  /**
   * Cập nhật kho được chọn và đặt lại bộ lọc khu, dãy, kệ về mặc định
   */
  const changeLocation = (value) => {
    setLocationId(value);
    setStorageFilter(EMPTY_STORAGE_FILTER);
  };
  // Đổi một cấp thì xóa các cấp bên dưới
  const changeLevel = (key, value) => {
    const index = LEVELS.findIndex((level) => level.key === key);
    const next = { ...storageFilter, [key]: value };
    for (const level of LEVELS.slice(index + 1)) next[level.key] = '';
    setStorageFilter(next);
  };

  return (
    <WarehousePageLayout mode={isStaff ? 'staff' : 'manager'}>
      <PageHeader
        eyebrow="KHO TỔNG / BÁO CÁO"
        title="Báo cáo tồn kho"
        description="Tồn theo từng kho và vị trí; lọc theo khu, dãy, kệ và bấm Xem món để thấy các mã hàng."
        actions={(
          <Button variant="dark" onClick={load} disabled={loading}>Làm mới</Button>
        )}
      />
      {error && <div className="wm-error">{error}</div>}
      <KpiCards items={summaryCards(report.summary)} loading={loading} />
      <CentralCapacityPanel />
      <section className="wm-panel wm-list-panel">
        <div className="wm-list-toolbar">
          <label>
            Kho / cửa hàng
            <select value={locationId} onChange={(event) => changeLocation(event.target.value)}>
              <option value="">Tất cả</option>
              {(report.locations || []).map((location) => (
                <option key={location._id} value={String(location._id)}>{location.code} · {location.name}</option>
              ))}
            </select>
          </label>
          {LEVELS.map((level, index) => {
            const parentKey = index > 0 ? LEVELS[index - 1].key : null;
            const disabled = loading || (parentKey && !storageFilter[parentKey]) || !options[level.key].length;
            return <label key={level.key}>
              {level.label}
              <select value={storageFilter[level.key]} disabled={disabled}
                onChange={(event) => changeLevel(level.key, event.target.value)}>
                <option value="">Tất cả</option>
                {options[level.key].map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>;
          })}
          <label className="wm-search-field">
            Tìm sản phẩm
            <input value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder="Tên, mã sản phẩm, SKU, kho hoặc mã kệ..." />
          </label>
        </div>
        <StockLegend />
        <StorageProductTable rows={visible} loading={loading} totals={totals} onShowItems={setSerialDetail} />
        <Pagination page={page} limit={pageSize} total={tableRows.length} onChange={setPage}
          onLimitChange={setPageSize} limitOptions={[10, 20, 50]} disabled={loading} />
      </section>
      {/* Mở lịch sử mã hàng thì tạm ẩn danh sách món */}
      {serialDetail && !historyItemId && (
        <InventorySerialsModal
          item={serialDetail}
          onClose={() => setSerialDetail(null)}
          onItemClick={(serial) => setHistoryItemId(serial._id)}
        />
      )}
      <ItemHistoryOffcanvas itemId={historyItemId} onHide={() => setHistoryItemId(null)} canViewPerformance={!isStaff} />
    </WarehousePageLayout>
  );
}
