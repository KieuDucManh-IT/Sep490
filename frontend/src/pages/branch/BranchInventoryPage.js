import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import BranchSidebar from '../../components/BranchSidebar';
import InventorySerialsModal from '../../components/InventorySerialsModal';
import { ConfirmModal, EmptyState, KpiCards, PageHeader, Pagination } from '../../components/warehouse';
import branchReturnService from '../../services/warehouse/branchReturnService';
import inventoryReportService from '../../services/warehouse/inventoryReportService';
import '../../styles/WarehouseManager.css';
import '../../styles/WarehouseShared.css';
import useWarehouseScope from '../warehouse/shared/useWarehouseScope';
import InventoryReportTable, {
  ProductStockModal, StockLegend, groupByProduct, itemsOfVariant, productMatches, summaryCards,
} from '../warehouse/inventory/InventoryReportTable';

const pageSizes = [10, 20, 50];

export default function BranchInventoryPage() {
  useWarehouseScope();
  const [branchId, setBranchId] = useState(() => localStorage.getItem('vestora_active_branch_id') || '');
  const [report, setReport] = useState({ items: [], summary: {}, branch: null, location: null });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [productDetail, setProductDetail] = useState(null);
  const [serialDetail, setSerialDetail] = useState(null);
  // Món đang báo "cần xử lý" (TASK-019); tạm ẩn danh sách món khi mở hộp nhập lý do.
  const [serviceItem, setServiceItem] = useState(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setReport(await inventoryReportService.getBranchInventory({ branchId })); }
    catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, [branchId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onBranchChanged = (event) => {
      const nextId = event.detail?.branchId || event.detail?.branch?._id || '';
      setBranchId(nextId);
    };
    window.addEventListener('vestora_branch_changed', onBranchChanged);
    return () => window.removeEventListener('vestora_branch_changed', onBranchChanged);
  }, []);
  useEffect(() => { setPage(1); }, [branchId, query, pageSize]);

  const products = useMemo(() => groupByProduct(report.items), [report.items]);
  const filtered = useMemo(() => products.filter((product) => productMatches(product, query)), [products, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  const confirmNeedsService = async (reason) => {
    await branchReturnService.markNeedsService(serviceItem._id, reason);
    setNotice(`Đã báo món ${serviceItem.itemCode} cần xử lý. Hãy tạo phiếu trả để gửi về kho tổng.`);
    setServiceItem(null);
    await load();
  };

  return <div className="shop-dashboard-layout">
    <BranchSidebar />
    <main className="shop-main-content wm-branch-inventory-page wh-scope">
      <PageHeader
        eyebrow="CHI NHÁNH / KHO"
        title="Tồn kho chi nhánh"
        description={report.branch?.name || report.location?.name || 'Số lượng mặt hàng hiện có tại chi nhánh này'}
        actions={<button type="button" className="wm-primary-button" onClick={load} disabled={loading}>
          <RefreshCw size={15} />Làm mới</button>}
      />
      {error && <div className="wm-error">{error}</div>}
      {notice && <div className="wm-success">{notice}</div>}
      <KpiCards items={summaryCards(report.summary, { firstLabel: 'Tồn tại chi nhánh' })} loading={loading} />
      <section className="wm-panel wm-list-panel">
        <div className="wm-list-toolbar">
          <label className="wm-search-field">Tìm sản phẩm
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tên, mã sản phẩm hoặc SKU..." />
          </label>
        </div>
        <StockLegend />
        <InventoryReportTable products={visible} loading={loading} onShowDetail={setProductDetail} />
        {!loading && !visible.length && <EmptyState title="Chi nhánh hiện chưa có tồn kho phù hợp." />}
        <Pagination page={page} limit={pageSize} total={filtered.length} onChange={setPage}
          onLimitChange={setPageSize} limitOptions={pageSizes} disabled={loading} />
      </section>
      {/* Mở danh sách món thì tạm ẩn cửa sổ biến thể */}
      {productDetail && !serialDetail && <ProductStockModal product={productDetail} showLocation={false}
        onShowItems={(variant) => setSerialDetail(itemsOfVariant(variant, { branchId }))}
        onClose={() => setProductDetail(null)} />}
      {serialDetail && !serviceItem && <InventorySerialsModal item={serialDetail} onClose={() => setSerialDetail(null)}
        onNeedsService={(serial) => { setNotice(''); setServiceItem(serial); }} />}
      {serviceItem && <ConfirmModal
        title={`Báo món ${serviceItem.itemCode} cần xử lý`}
        body="Món sẽ không cho thuê / bán được và chờ trả về kho tổng. Không bỏ đánh dấu được tại chi nhánh."
        confirmText="Báo cần xử lý"
        variant="danger"
        reasonMode="required"
        reasonLabel="Lý do (tối đa 500 ký tự)"
        onHide={() => setServiceItem(null)}
        onConfirm={confirmNeedsService}
      />}
    </main>
  </div>;
}
