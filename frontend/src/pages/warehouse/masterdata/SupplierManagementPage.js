import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../context/AuthContext';
import supplierService from '../../../services/masterdata/supplierService';
import { ConfirmModal, PageHeader, Pagination, StatusBadge, TableLoadingRows } from '../../../components/warehouse';
import WarehousePageLayout from '../shared/WarehousePageLayout';
import SupplierFormModal from './SupplierFormModal';

const STATUS_LABELS = { active: 'Hoạt động', inactive: 'Ngừng hoạt động' };
// Hoạt động xanh, ngừng hoạt động đỏ
const STATUS_CLASS = { active: 'status-completed', inactive: 'status-cancelled' };
const textOrDash = (value) => (value == null || value === '' ? '—' : String(value));

// Route chỉ mở cho quản lý kho, nhân viên kho và admin nên luôn dùng khung kho
export default function SupplierManagementPage() {
  const { user } = useAuth();
  // Chỉ quản lý kho và admin được thêm / sửa / xóa (giống canWrite ở masterdataRoutes)
  const canEdit = /^(warehouse_?manager|admin)$/i.test(String(user?.roleName || user?.Role || user?.role || ''));
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modal, setModal] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await supplierService.list());
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [query, status, pageSize]);

  // Tìm theo mã, tên, người liên hệ, SĐT, email, mã số thuế; lọc theo trạng thái
  const filteredRows = useMemo(() => {
    const keyword = query.toLowerCase();
    return rows.filter((row) => {
      const searchValues = [row.supplierCode, row.name, row.contactName, row.phone, row.email, row.taxCode];
      const matchesSearch = !keyword || searchValues.some((value) => textOrDash(value).toLowerCase().includes(keyword));
      return matchesSearch && (!status || String(row.status) === status);
    });
  }, [rows, query, status]);
  const pages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pageRows = filteredRows.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  const save = async (payload) => {
    if (modal.mode === 'edit') await supplierService.update(modal.record._id, payload);
    else await supplierService.create(payload);
    await load();
  };
  // Lỗi ném ra để ConfirmModal giữ mở và hiện lỗi
  const remove = async () => {
    await supplierService.remove(confirmRemove._id);
    setConfirmRemove(null);
    await load();
  };

  return <WarehousePageLayout>
    <PageHeader
      eyebrow={canEdit ? 'KHO TỔNG / DANH MỤC' : 'DANH MỤC (CHỈ XEM)'}
      title="Nhà cung cấp"
      actions={canEdit && <button type="button" className="wm-primary-button" onClick={() => setModal({ mode: 'create', record: null })}>+ Thêm mới</button>}
    />
    {error && <div className="wm-error">{error}</div>}
    <section className="wm-panel wm-list-panel">
      <div className="wm-list-toolbar">
        <label className="wm-search-field">Tìm kiếm
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm nhà cung cấp..." />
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
            <tr>
              <th>Mã nhà cung cấp</th><th>Tên nhà cung cấp</th><th>Người liên hệ</th><th>Số điện thoại</th>
              <th>Email</th><th>Mã số thuế</th><th>Địa chỉ</th><th>Trạng thái</th><th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {loading ? <TableLoadingRows colSpan={9} /> : pageRows.length ? pageRows.map((row) => (
              <tr key={row._id}>
                <td>{textOrDash(row.supplierCode)}</td>
                <td>{textOrDash(row.name)}</td>
                <td>{textOrDash(row.contactName)}</td>
                <td>{textOrDash(row.phone)}</td>
                <td>{textOrDash(row.email)}</td>
                <td>{textOrDash(row.taxCode)}</td>
                <td>{textOrDash(row.address)}</td>
                <td>{row.status ? <StatusBadge status={row.status} labels={STATUS_LABELS} classMap={STATUS_CLASS} fallback={row.status} /> : '—'}</td>
                <td className="wm-actions">
                  <button type="button" className="secondary" onClick={() => setModal({ mode: 'view', record: row })}>Xem</button>
                  {canEdit && <button type="button" className="secondary" onClick={() => setModal({ mode: 'edit', record: row })}>Sửa</button>}
                  {canEdit && <button type="button" className="danger" onClick={() => setConfirmRemove(row)}>Xóa</button>}
                </td>
              </tr>
            )) : <tr><td colSpan={9}>Không có dữ liệu phù hợp.</td></tr>}
          </tbody>
        </table>
      </div>
      <Pagination page={page} limit={pageSize} total={filteredRows.length} limitOptions={[10, 20, 50]}
        disabled={loading} onChange={setPage} onLimitChange={setPageSize} />
    </section>
    {modal && <SupplierFormModal key={modal.mode + '-' + (modal.record?._id || 'new')} mode={modal.mode} record={modal.record}
      onClose={() => setModal(null)} onSave={save} />}
    {confirmRemove && <ConfirmModal
      title="Xóa dữ liệu"
      body={`Xóa “${confirmRemove.name || confirmRemove.supplierCode || 'dữ liệu này'}”?`}
      confirmText="Xóa"
      variant="danger"
      onHide={() => setConfirmRemove(null)}
      onConfirm={remove}
    />}
  </WarehousePageLayout>;
}
