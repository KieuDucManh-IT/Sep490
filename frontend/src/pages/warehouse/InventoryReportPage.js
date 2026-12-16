import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from 'react-bootstrap';
import { RefreshCw } from 'lucide-react';
import InventorySerialsModal from '../../components/InventorySerialsModal';
import { EmptyState, KpiCards, PageHeader, Pagination } from '../../components/warehouse';
import inventoryReportService from '../../services/warehouse/inventoryReportService';
import { useAuth } from '../../context/AuthContext';
import WarehousePageLayout from './shared/WarehousePageLayout';
import CentralCapacityPanel from './inventory/CentralCapacityPanel';
import ItemHistoryOffcanvas from './inventory/ItemHistoryOffcanvas';
import InventoryReportTable, {
  ProductStockModal, StockLegend, groupByProduct, itemsOfVariant, productMatches, summaryCards,
} from './inventory/InventoryReportTable';

// Báo cáo luôn lấy mọi kho, theo kệ và biến thể; trang tự gom thành danh sách sản phẩm
const REPORT_QUERY = { locationId: '', storageLevel: 'shelf', itemLevel: 'variant' };

/**
 * Báo cáo tồn kho: danh sách sản phẩm kèm số tồn; xem chi tiết để thấy từng biến thể theo kho,
 * rồi xem món để thấy các mã hàng. Báo cáo trả toàn bộ dòng một lần nên tìm / phân trang ngay trên trình duyệt.
 */
export default function InventoryReportPage({ mode = 'manager' }) {
  const { user } = useAuth();
  const isStaff = mode === 'staff' || /warehouse_staff/i.test(user?.Role || user?.role || '');
  const [report, setReport] = useState({ items: [], locations: [], summary: {} });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [productDetail, setProductDetail] = useState(null);
  const [serialDetail, setSerialDetail] = useState(null);
  const [historyItemId, setHistoryItemId] = useState(null);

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
  }, [query, pageSize]);

  const products = useMemo(() => groupByProduct(report.items), [report.items]);
  const filtered = useMemo(() => products.filter((product) => productMatches(product, query)), [products, query]);
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);

  return (
    <WarehousePageLayout mode={isStaff ? 'staff' : 'manager'}>
      <PageHeader
        eyebrow="KHO TỔNG / BÁO CÁO"
        title="Báo cáo tồn kho"
        description="Danh sách sản phẩm kèm số tồn; xem chi tiết để thấy từng biến thể và các mã hàng."
        actions={(
          <Button variant="dark" onClick={load} disabled={loading}><RefreshCw size={15} /> Làm mới</Button>
        )}
      />
      {error && <div className="wm-error">{error}</div>}
      <KpiCards items={summaryCards(report.summary)} loading={loading} />
      <CentralCapacityPanel />
      <section className="wm-panel wm-list-panel">
        <div className="wm-list-toolbar">
          <label className="wm-search-field">
            Tìm sản phẩm
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tên, mã sản phẩm, SKU hoặc kho..." />
          </label>
        </div>
        <StockLegend />
        <InventoryReportTable products={visible} loading={loading} onShowDetail={setProductDetail} />
        {!loading && !visible.length && <EmptyState title="Không có tồn kho phù hợp." />}
        <Pagination page={page} limit={pageSize} total={filtered.length} onChange={setPage}
          onLimitChange={setPageSize} limitOptions={[10, 20, 50]} disabled={loading} />
      </section>
      {/* Mở danh sách món thì tạm ẩn cửa sổ biến thể, mở lịch sử mã hàng thì tạm ẩn danh sách món */}
      {productDetail && !serialDetail && (
        <ProductStockModal
          product={productDetail}
          onShowItems={(variant) => setSerialDetail(itemsOfVariant(variant))}
          onClose={() => setProductDetail(null)}
        />
      )}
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
