import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import WarehouseCrudModal from '../../../components/warehouse/WarehouseCrudModal';
import WarehouseSidebar from '../../../components/warehouse/WarehouseSidebar';
import BranchSidebar from '../../../components/BranchSidebar';
import OwnerSidebar from '../../../components/OwnerSidebar';
import OwnerTopHeader from '../../../components/OwnerTopHeader';
import { useAuth } from '../../../context/AuthContext';
import categoryService from '../../../services/masterdata/categoryService';
import productService from '../../../services/masterdata/productService';
import productVariantService from '../../../services/masterdata/productVariantService';
import supplierService from '../../../services/masterdata/supplierService';
import StorageLocationPage from '../storageLocations/StorageLocationPage';
import ProductVariantsModal from '../../../components/warehouse/ProductVariantsModal';
import '../../../styles/WarehouseManager.css';
import '../../../styles/ShopDashboard.css';
import '../../../styles/WarehouseShared.css';
import useWarehouseScope from '../shared/useWarehouseScope';
import { ConfirmModal, PageHeader, Pagination, StatusBadge, TableLoadingRows } from '../../../components/warehouse';

const services = { categories: categoryService, products: productService, variants: productVariantService, suppliers: supplierService };
const configs = {
  products: {
    service: 'products', title: 'Sản phẩm', multipleFields: ['categoryId'], listFields: [['productCode', 'Mã sản phẩm'], ['name', 'Tên sản phẩm'], ['categoryId', 'Loại sản phẩm'], ['tag', 'Hình thức'], ['status', 'Trạng thái'], ['isSetPrice', 'Định giá']], fields: [
      ['categoryId', 'Loại sản phẩm', 'relation', true, 'categories', 'name'], ['productCode', 'Mã sản phẩm', 'text', true], ['name', 'Tên sản phẩm', 'text', true], ['description', 'Mô tả', 'text'], ['tag', 'Hình thức', 'select', false, ['sale:Bán', 'rental:Cho thuê', 'both:Bán và cho thuê']], ['brand', 'Thương hiệu', 'text'], ['material', 'Chất liệu', 'text'], ['gender', 'Giới tính', 'text'], ['aiTryOn', 'Thử đồ AI', 'select', false, ['true:Có', 'false:Không']], ['status', 'Trạng thái', 'select', true, ['active:Hoạt động', 'inactive:Ngừng hoạt động', 'discontinued:Ngừng kinh doanh']],
    ]
  },
  suppliers: {
    service: 'suppliers', title: 'Nhà cung cấp', searchFields: ['supplierCode', 'name', 'contactName', 'phone', 'email', 'taxCode'], filters: [
      ['status', 'Trạng thái', ['active:Hoạt động', 'inactive:Ngừng hoạt động']],
    ], fields: [
      ['supplierCode', 'Mã nhà cung cấp', 'text', true], ['name', 'Tên nhà cung cấp', 'text', true], ['contactName', 'Người liên hệ', 'text'], ['phone', 'Số điện thoại', 'text'], ['email', 'Email', 'email'], ['taxCode', 'Mã số thuế', 'text'], ['address', 'Địa chỉ', 'text'], ['status', 'Trạng thái', 'select', true, ['active:Hoạt động', 'inactive:Ngừng hoạt động']],
    ]
  },
};

// TASK-008: giá do Shop Owner đặt; Quản lý kho chỉ xem trạng thái.
const PricingStatusBadge = ({ isSetPrice }) => (isSetPrice === true
  ? <span className="badge bg-success">Đã mở bán</span>
  : <span className="badge bg-warning text-dark">Chờ Shop Owner định giá</span>);

/**
 * Chuyển đổi giá trị trường dữ liệu hoặc đối tượng liên kết thành chuỗi hiển thị
 */
const display = (value) => value == null || value === '' ? '—' : typeof value === 'object' ? value.FullName || value.name || value.code || value._id : String(value);
/**
 * Tách mảng chuỗi tùy chọn dạng giá trị nhãn thành danh sách đối tượng lựa chọn
 */
const optionItems = (options) => options.map((option) => { const [value, label] = option.split(':'); return { value, label }; });

// Trường kiểu select thì hiện nhãn tiếng Việt, không có nhãn thì hiện giá trị gốc
const selectLabels = (config, key) => {
  const field = config.fields.find((item) => item[0] === key && item[2] === 'select');
  return field ? Object.fromEntries(optionItems(field[4]).map((option) => [option.value, option.label])) : null;
};
/**
 * Định dạng nội dung văn bản hiển thị cho ô dữ liệu theo cấu hình trường
 */
const cellText = (config, key, value) => {
  const labels = selectLabels(config, key);
  if (labels && value != null && value !== '') return labels[String(value)] || String(value);
  return Array.isArray(value) ? value.map(display).join(', ') : display(value);
};
// Màu trạng thái danh mục: hoạt động xanh, còn lại đỏ
const STATUS_CLASS = { active: 'status-completed', inactive: 'status-cancelled', discontinued: 'status-rejected' };
/**
 * Hiển thị ô bảng kèm huy hiệu trạng thái định giá hoặc trạng thái hoạt động
 */
const renderCell = (config, row, key) => {
  if (key === 'isSetPrice') return <PricingStatusBadge isSetPrice={row.isSetPrice} />;
  if (key === 'status' && row.status) {
    return <StatusBadge status={row.status} labels={selectLabels(config, 'status') || {}} classMap={STATUS_CLASS} fallback={row.status} />;
  }
  return cellText(config, key, row[key]);
};

/**
 * Component điều hướng hiển thị trang quản lý danh mục kho theo loại tài nguyên
 */
export default function WarehouseResourcePage({ resourceOverride }) {
  const { resource = 'inventory-locations' } = useParams();
  const selectedResource = resourceOverride || resource;
  if (selectedResource === 'storage-locations') return <StorageLocationPage />;
  if (!configs[selectedResource]) return <Navigate to="/warehousemanager/inventory-locations" replace />;
  return <WarehouseResourceList key={selectedResource} config={configs[selectedResource]} />;
}

/**
 * Component hiển thị bảng danh mục dùng chung với tìm kiếm, lọc và thao tác CRUD
 */
function WarehouseResourceList({ config }) {
  useWarehouseScope();
  const { user } = useAuth();
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const isBranchManager = /branch_manager/i.test(user?.roleName || user?.Role || user?.role || '');
  const isShopOwner = /shop_owner|owner/i.test(user?.roleName || user?.Role || user?.role || '');
  const isAtelierStaff = isBranchManager || isShopOwner;
  // Chi nhánh chỉ xem danh mục (backend cũng chỉ cho quản lý kho ghi).
  const readOnly = isBranchManager;

  const service = services[config.service];
  const [rows, setRows] = useState([]);
  const [choices, setChoices] = useState({});
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [variantProduct, setVariantProduct] = useState(null);

  /**
   * Tải danh sách bản ghi chính và dữ liệu danh mục liên quan từ máy chủ
   */
  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await service.list());
      const related = [...new Set(config.fields.filter((field) => field[2] === 'relation').map((field) => field[4]))];
      if (config.service === 'products') related.push('variants');
      const entries = await Promise.all(related.map(async (name) => [name, await services[name].list()]));
      setChoices(Object.fromEntries(entries));
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }, [service, config]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [query, filters, pageSize]);

  const filteredRows = useMemo(() => {
    /**
     * Kiểm tra bản ghi danh mục có khớp từ khóa tìm kiếm và bộ lọc hiện tại
     */
    const matchesQuery = (row) => {
      const searchFields =
        config.searchFields ||
        config.fields.map((field) => field[0]);

      const matchesSearch =
        !query ||
        searchFields.some((field) =>
          String(cellText(config, field, row[field]))
            .toLowerCase()
            .includes(query.toLowerCase())
        );

      const matchesFilters = Object.entries(filters).every(
        ([field, value]) =>
          !value || String(row[field]) === value
      );

      return matchesSearch && matchesFilters;
    };

    return rows.filter(matchesQuery);
  }, [rows, query, config, filters]);
  const pages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pageRows = filteredRows.slice((page - 1) * pageSize, page * pageSize);
  const visibleFields = config.listFields || config.fields;
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  /**
   * Lưu tạo mới hoặc cập nhật bản ghi danh mục rồi tải lại danh sách
   */
  const save = async (payload) => {
    if (modal.mode === 'edit') await service.update(modal.record._id, payload);
    else await service.create(payload);
    await load();
  };
  const [confirmRemove, setConfirmRemove] = useState(null);
  /**
   * Lấy tên hoặc mã định danh đại diện của bản ghi để hiển thị xác nhận xóa
   */
  const labelOfRow = (row) => row.name || row.code || row.supplierCode || row.productCode || row.sku || 'dữ liệu này';
  // Lỗi ném ra để ConfirmModal giữ mở và hiện lỗi
  const remove = async () => {
    await service.remove(confirmRemove._id);
    setConfirmRemove(null);
    await load();
  };

  const resourceContent = (
    <>
      <PageHeader
        eyebrow={readOnly ? 'CHI NHÁNH / DANH MỤC (CHỈ XEM)' : 'KHO TỔNG / DANH MỤC'}
        title={config.title}
        actions={!readOnly && <button type="button" className="wm-primary-button" onClick={() => setModal({ mode: 'create', record: null })}>+ Thêm mới</button>}
      />
      {error && <div className="wm-error">{error}</div>}
      <section className="wm-panel wm-list-panel">
        <div className="wm-list-toolbar">
          <label className="wm-search-field">Tìm kiếm<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={'Tìm ' + config.title.toLowerCase() + '...'} /></label>
          {(config.filters || []).map(([field, label, options]) => <label key={field}>{label}<select value={filters[field] || ''} onChange={(event) => setFilters({ ...filters, [field]: event.target.value })}><option value="">Tất cả</option>{optionItems(options).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>)}
        </div>
        <div className="wm-table-wrap">
          <table>
            <thead>
              <tr>{visibleFields.map(([key, label]) => <th key={key}>{label}</th>)}<th>Thao tác</th></tr>
            </thead>
            <tbody>
              {loading ? <TableLoadingRows colSpan={visibleFields.length + 1} /> : pageRows.length ? pageRows.map((row) => (
                <tr key={row._id}>
                  {visibleFields.map(([key]) => <td key={key}>{renderCell(config, row, key)}</td>)}
                  <td className="wm-actions">
                    {config.service === 'products' && <button type="button" className="secondary" onClick={() => setVariantProduct(row)}>Biến thể ({row.variants?.length || 0})</button>}
                    <button type="button" className="secondary" onClick={() => setModal({ mode: 'view', record: row })}>Xem</button>
                    {!readOnly && <button type="button" className="secondary" onClick={() => setModal({ mode: 'edit', record: row })}>Sửa</button>}
                    {!readOnly && <button type="button" className="danger" onClick={() => setConfirmRemove(row)}>Xóa</button>}
                  </td>
                </tr>
              )) : <tr><td colSpan={visibleFields.length + 1}>Không có dữ liệu phù hợp.</td></tr>}
            </tbody>
          </table>
        </div>
        <Pagination page={page} limit={pageSize} total={filteredRows.length} limitOptions={[10, 20, 50]}
          disabled={loading} onChange={setPage} onLimitChange={setPageSize} />
      </section>
      {modal && <WarehouseCrudModal key={modal.mode + '-' + (modal.record?._id || 'new')} config={config} mode={modal.mode} record={modal.record} choices={choices} onClose={() => setModal(null)} onSave={save} />}
      {confirmRemove && <ConfirmModal
        title="Xóa dữ liệu"
        body={`Xóa “${labelOfRow(confirmRemove)}”?`}
        confirmText="Xóa"
        variant="danger"
        onHide={() => setConfirmRemove(null)}
        onConfirm={remove}
      />}
      {variantProduct && <ProductVariantsModal product={variantProduct} readOnly={readOnly} onClose={() => setVariantProduct(null)} onChanged={load} />}
    </>
  );

  if (isAtelierStaff) {
    return (
      <div className="shop-dashboard-layout">
        {isBranchManager ? (
          <BranchSidebar
            isCollapsed={isSidebarCollapsed}
            onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
          />
        ) : (
          <OwnerSidebar
            isCollapsed={isSidebarCollapsed}
            onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
          />
        )}
        <div className="admin-main-viewport">
          <OwnerTopHeader
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={() => setIsSidebarCollapsed((prev) => !prev)}
            breadcrumb={config.title}
          />
          <main className="shop-main-content wh-scope">
            <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-3 pb-3 mb-4 border-bottom">
              <div>
                <h1 className="admin-page-title" style={{ fontSize: '26px', margin: 0 }}>
                  {config.title}
                </h1>
                <p className="admin-page-desc" style={{ color: '#64748B', fontSize: '13px', marginTop: '4px', margin: 0 }}>
                  {readOnly ? 'Xem danh mục dùng chung; kho tổng quản lý nội dung' : 'Quản lý danh mục & kho lưu trữ chi nhánh Vestora'}
                </p>
              </div>
              <span className="badge bg-light text-dark border p-2" style={{ fontSize: '0.85rem' }}>
                Sức chứa tính theo cái
              </span>
            </div>
            {resourceContent}
          </main>
        </div>
      </div>
    );
  }

  return (
    <div className="shop-dashboard-layout wh-layout">
      <WarehouseSidebar />
      <main className="shop-main-content wh-main wh-scope">
        {resourceContent}
      </main>
    </div>
  );
}
