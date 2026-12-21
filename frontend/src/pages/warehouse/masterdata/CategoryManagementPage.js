import React, { useCallback, useEffect, useMemo, useState } from 'react';
import BranchSidebar from '../../../components/BranchSidebar';
import OwnerSidebar from '../../../components/OwnerSidebar';
import OwnerTopHeader from '../../../components/OwnerTopHeader';
import { useAuth } from '../../../context/AuthContext';
import categoryService from '../../../services/masterdata/categoryService';
import { ConfirmModal, PageHeader, Pagination, StatusBadge, TableLoadingRows } from '../../../components/warehouse';
import WarehousePageLayout from '../shared/WarehousePageLayout';
import useWarehouseScope from '../shared/useWarehouseScope';
import CategoryFormModal from './CategoryFormModal';

const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động' };
// Hoạt động xanh, ngừng hoạt động đỏ
const STATUS_CLASS = { active: 'status-completed', inactive: 'status-cancelled' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

// Danh mục phẳng: mỗi loại một dòng, sản phẩm gắn được nhiều loại bất kỳ
export default function CategoryManagementPage() {
  useWarehouseScope();
  const { user } = useAuth();
  const role = String(user?.roleName || user?.Role || user?.role || '');
  // Chỉ quản lý kho và admin được thêm / sửa / xóa (giống canWrite ở masterdataRoutes)
  const canEdit = /^(warehouse_?manager|admin)$/i.test(role);
  const isBranchManager = /branch_manager/i.test(role);
  const isShopOwner = /shop_owner|owner/i.test(role);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modal, setModal] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  // Backend đã sắp theo tên tiếng Việt, giữ nguyên thứ tự
  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await categoryService.list());
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [query, status, pageSize]);

  // Tìm theo tên và mô tả, lọc theo trạng thái
  const filteredRows = useMemo(() => {
    const keyword = query.toLowerCase();
    return rows.filter((row) => {
      const matchesSearch = !keyword || [row.name, row.description].some((value) => textOrDash(value).toLowerCase().includes(keyword));
      return matchesSearch && (!status || String(row.status) === status);
    });
  }, [rows, query, status]);
  const pages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pageRows = filteredRows.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  const save = async (payload) => {
    if (modal.mode === 'edit') await categoryService.update(modal.record._id, payload);
    else await categoryService.create(payload);
    await load();
  };
  // Lỗi ném ra để ConfirmModal giữ mở và hiện lỗi
  const remove = async () => {
    await categoryService.remove(confirmRemove._id);
    setConfirmRemove(null);
    await load();
  };

  const content = <>
    <PageHeader
      eyebrow={canEdit ? 'KHO TỔNG / DANH MỤC' : isBranchManager ? 'CHI NHÁNH / DANH MỤC (CHỈ XEM)' : 'DANH MỤC (CHỈ XEM)'}
      title="Loại sản phẩm"
      actions={canEdit && <button type="button" className="wm-primary-button" onClick={() => setModal({ mode: 'create', record: null })}>+ Thêm mới</button>}
    />
    {error && <div className="wm-error">{error}</div>}
    <section className="wm-panel wm-list-panel">
      <div className="wm-list-toolbar">
        <label className="wm-search-field">Tìm kiếm
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm loại sản phẩm..." />
        </label>
        <label>Trạng thái
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Tất cả</option>
            <option value="active">Hoạt động</option>
            <option value="inactive">Ngừng hoạt động</option>
          </select>
        </label>
      </div>
      <div className="wm-table-wrap">
        <table>
          <thead>
            <tr><th>Tên loại</th><th>Mô tả</th><th>Trạng thái</th><th>Thao tác</th></tr>
          </thead>
          <tbody>
            {loading ? <TableLoadingRows colSpan={4} /> : pageRows.length ? pageRows.map((row) => (
              <tr key={row._id}>
                <td>{textOrDash(row.name)}</td>
                <td>{textOrDash(row.description)}</td>
                <td>{row.status ? <StatusBadge status={row.status} labels={STATUS_LABELS} classMap={STATUS_CLASS} fallback={row.status} /> : '—'}</td>
                <td className="wm-actions">
                  <button type="button" className="secondary" onClick={() => setModal({ mode: 'view', record: row })}>Xem</button>
                  {canEdit && <button type="button" className="secondary" onClick={() => setModal({ mode: 'edit', record: row })}>Sửa</button>}
                  {canEdit && <button type="button" className="danger" onClick={() => setConfirmRemove(row)}>Xóa</button>}
                </td>
              </tr>
            )) : <tr><td colSpan={4}>Không có dữ liệu phù hợp.</td></tr>}
          </tbody>
        </table>
      </div>
      <Pagination page={page} limit={pageSize} total={filteredRows.length} limitOptions={[10, 20, 50]}
        disabled={loading} onChange={setPage} onLimitChange={setPageSize} />
    </section>
    {modal && <CategoryFormModal key={modal.mode + '-' + (modal.record?._id || 'new')} mode={modal.mode} record={modal.record}
      onClose={() => setModal(null)} onSave={save} />}
    {confirmRemove && <ConfirmModal
      title="Xóa dữ liệu"
      body={`Xóa “${confirmRemove.name || 'dữ liệu này'}”?`}
      confirmText="Xóa"
      variant="danger"
      onHide={() => setConfirmRemove(null)}
      onConfirm={remove}
    />}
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
        <OwnerTopHeader isSidebarCollapsed={isSidebarCollapsed} onToggleSidebar={toggleSidebar} breadcrumb="Loại sản phẩm" />
        <main className="shop-main-content wh-scope">
          <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-3 pb-3 mb-4 border-bottom">
            <div>
              <h1 className="admin-page-title" style={{ fontSize: '26px', margin: 0 }}>Loại sản phẩm</h1>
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
