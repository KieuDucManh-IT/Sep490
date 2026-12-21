import React, { useCallback, useEffect, useMemo, useState } from 'react';
import BranchSidebar from '../../../components/BranchSidebar';
import OwnerSidebar from '../../../components/OwnerSidebar';
import OwnerTopHeader from '../../../components/OwnerTopHeader';
import { useAuth } from '../../../context/AuthContext';
import categoryService from '../../../services/masterdata/categoryService';
import productService from '../../../services/masterdata/productService';
import productVariantService from '../../../services/masterdata/productVariantService';
import ProductVariantsModal from '../../../components/warehouse/ProductVariantsModal';
import { ConfirmModal, PageHeader, Pagination, StatusBadge, TableLoadingRows } from '../../../components/warehouse';
import WarehousePageLayout from '../shared/WarehousePageLayout';
import useWarehouseScope from '../shared/useWarehouseScope';
import ProductFormModal, { categoryNames } from './ProductFormModal';

const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động', discontinued: 'Ngừng kinh doanh' };
const TAG_LABELS = { sale: 'Bán', rental: 'Cho thuê', both: 'Bán và cho thuê' };
// Hoạt động xanh, còn lại đỏ
const STATUS_CLASS = { active: 'status-completed', inactive: 'status-cancelled', discontinued: 'status-rejected' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

// Giá do Shop Owner đặt; kho chỉ xem trạng thái
const PricingStatusBadge = ({ isSetPrice }) => (isSetPrice === true
  ? <span className="badge bg-success">Đã mở bán</span>
  : <span className="badge bg-warning text-dark">Chờ Shop Owner định giá</span>);

// Chữ dùng để tìm: so theo chữ hiển thị (nhãn tiếng Việt), không theo giá trị gốc
const labelOr = (labels, value) => (value == null || value === '' ? '—' : labels[String(value)] || String(value));
const searchText = (row) => [
  textOrDash(categoryNames(row.categoryId)), textOrDash(row.productCode), textOrDash(row.name), textOrDash(row.description),
  labelOr(TAG_LABELS, row.tag), textOrDash(row.brand), textOrDash(row.material), textOrDash(row.gender),
  labelOr({ true: 'Có', false: 'Không' }, row.aiTryOn), labelOr(STATUS_LABELS, row.status),
].join('\n').toLowerCase();

export default function ProductManagementPage() {
  useWarehouseScope();
  const { user } = useAuth();
  const role = String(user?.roleName || user?.Role || user?.role || '');
  // Chỉ quản lý kho và admin được thêm / sửa / xóa (giống canWrite ở masterdataRoutes)
  const canEdit = /^(warehouse_?manager|admin)$/i.test(role);
  const isBranchManager = /branch_manager/i.test(role);
  const isShopOwner = /shop_owner|owner/i.test(role);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [rows, setRows] = useState([]);
  const [categories, setCategories] = useState([]);
  const [variants, setVariants] = useState([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modal, setModal] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [variantProduct, setVariantProduct] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  // Tải sản phẩm, rồi loại (cho ô chọn loại) và biến thể (lấy màu cho ảnh)
  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await productService.list());
      const [categoryList, variantList] = await Promise.all([categoryService.list(), productVariantService.list()]);
      setCategories(categoryList);
      setVariants(variantList);
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [query, status, pageSize]);

  const filteredRows = useMemo(() => {
    const keyword = query.toLowerCase();
    return rows.filter((row) => (!keyword || searchText(row).includes(keyword)) && (!status || String(row.status) === status));
  }, [rows, query, status]);
  const pages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pageRows = filteredRows.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  const save = async (payload) => {
    if (modal.mode === 'edit') await productService.update(modal.record._id, payload);
    else await productService.create(payload);
    await load();
  };
  // Lỗi ném ra để ConfirmModal giữ mở và hiện lỗi
  const remove = async () => {
    await productService.remove(confirmRemove._id);
    setConfirmRemove(null);
    await load();
  };

  const content = <>
    <PageHeader
      eyebrow={canEdit ? 'KHO TỔNG / DANH MỤC' : isBranchManager ? 'CHI NHÁNH / DANH MỤC (CHỈ XEM)' : 'DANH MỤC (CHỈ XEM)'}
      title="Sản phẩm"
      actions={canEdit && <button type="button" className="wm-primary-button" onClick={() => setModal({ mode: 'create', record: null })}>+ Thêm mới</button>}
    />
    {error && <div className="wm-error">{error}</div>}
    <section className="wm-panel wm-list-panel">
      <div className="wm-list-toolbar">
        <label className="wm-search-field">Tìm kiếm
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm sản phẩm..." />
        </label>
        <label>Trạng thái
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Tất cả</option>
            <option value="active">Hoạt động</option>
            <option value="inactive">Ngừng hoạt động</option>
            <option value="discontinued">Ngừng kinh doanh</option>
          </select>
        </label>
      </div>
      <div className="wm-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mã sản phẩm</th><th>Tên sản phẩm</th><th>Loại sản phẩm</th><th>Hình thức</th>
              <th>Trạng thái</th><th>Định giá</th><th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {loading ? <TableLoadingRows colSpan={7} /> : pageRows.length ? pageRows.map((row) => (
              <tr key={row._id}>
                <td>{textOrDash(row.productCode)}</td>
                <td>{textOrDash(row.name)}</td>
                <td>{textOrDash(categoryNames(row.categoryId))}</td>
                <td>{labelOr(TAG_LABELS, row.tag)}</td>
                <td>{row.status ? <StatusBadge status={row.status} labels={STATUS_LABELS} classMap={STATUS_CLASS} fallback={row.status} /> : '—'}</td>
                <td><PricingStatusBadge isSetPrice={row.isSetPrice} /></td>
                <td className="wm-actions">
                  <button type="button" className="secondary" onClick={() => setVariantProduct(row)}>Biến thể ({row.variants?.length || 0})</button>
                  <button type="button" className="secondary" onClick={() => setModal({ mode: 'view', record: row })}>Xem</button>
                  {canEdit && <button type="button" className="secondary" onClick={() => setModal({ mode: 'edit', record: row })}>Sửa</button>}
                  {canEdit && <button type="button" className="danger" onClick={() => setConfirmRemove(row)}>Xóa</button>}
                </td>
              </tr>
            )) : <tr><td colSpan={7}>Không có dữ liệu phù hợp.</td></tr>}
          </tbody>
        </table>
      </div>
      <Pagination page={page} limit={pageSize} total={filteredRows.length} limitOptions={[10, 20, 50]}
        disabled={loading} onChange={setPage} onLimitChange={setPageSize} />
    </section>
    {modal && <ProductFormModal key={modal.mode + '-' + (modal.record?._id || 'new')} mode={modal.mode} record={modal.record}
      categories={categories} variants={variants} onClose={() => setModal(null)} onSave={save} />}
    {confirmRemove && <ConfirmModal
      title="Xóa dữ liệu"
      body={`Xóa “${confirmRemove.name || confirmRemove.productCode || 'dữ liệu này'}”?`}
      confirmText="Xóa"
      variant="danger"
      onHide={() => setConfirmRemove(null)}
      onConfirm={remove}
    />}
    {variantProduct && <ProductVariantsModal product={variantProduct} readOnly={!canEdit} onClose={() => setVariantProduct(null)} onChanged={load} />}
  </>;

  if (!isBranchManager && !isShopOwner) return <WarehousePageLayout>{content}</WarehousePageLayout>;

  // Quản lý chi nhánh và chủ shop dùng sidebar của mình
  const toggleSidebar = () => setIsSidebarCollapsed((prev) => !prev);
  return (
    <div className="shop-dashboard-layout">
      {isBranchManager
        ? <BranchSidebar isCollapsed={isSidebarCollapsed} onToggle={toggleSidebar} />
        : <OwnerSidebar isCollapsed={isSidebarCollapsed} onToggle={toggleSidebar} />}
      <div className="admin-main-viewport">
        <OwnerTopHeader isSidebarCollapsed={isSidebarCollapsed} onToggleSidebar={toggleSidebar} breadcrumb="Sản phẩm" />
        <main className="shop-main-content wh-scope">
          <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-3 pb-3 mb-4 border-bottom">
            <div>
              <h1 className="admin-page-title" style={{ fontSize: '26px', margin: 0 }}>Sản phẩm</h1>
              <p className="admin-page-desc" style={{ color: '#64748B', fontSize: '13px', marginTop: '4px', margin: 0 }}>
                Xem danh mục dùng chung; kho tổng quản lý nội dung
              </p>
            </div>
            <span className="badge bg-light text-dark border p-2" style={{ fontSize: '0.85rem' }}>Sức chứa tính theo cái</span>
          </div>
          {content}
        </main>
      </div>
    </div>
  );
}
