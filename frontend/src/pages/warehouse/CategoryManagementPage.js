import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Pencil, Trash2 } from 'lucide-react';
import WarehouseSidebar from '../../components/WarehouseSidebar';
import WarehouseCrudModal from '../../components/WarehouseCrudModal';
import categoryService from '../../services/masterdata/categoryService';
import '../../styles/ShopDashboard.css';
import '../../styles/WarehouseManager.css';
import '../../styles/WarehouseShared.css';

// Danh mục phẳng: mỗi loại một dòng, sản phẩm gắn được nhiều loại bất kỳ
const config = { service: 'categories', title: 'Loại sản phẩm', defaults: { status: 'active' }, fields: [
  ['name', 'Tên loại', 'text', true],
  ['description', 'Mô tả', 'text'],
  ['status', 'Trạng thái', 'select', true, ['active:Hoạt động', 'inactive:Ngừng hoạt động']],
] };

export default function CategoryManagementPage() {
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  // Tải danh sách loại từ server
  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await categoryService.list());
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Lọc theo tên rồi sắp theo tên
  const visibleRows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return rows
      .filter((row) => !keyword || String(row.name || '').toLowerCase().includes(keyword))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
  }, [rows, query]);

  const save = async (payload) => {
    if (modal.mode === 'edit') await categoryService.update(modal.record._id, payload);
    else await categoryService.create(payload);
    setModal(null);
    await load();
  };
  const remove = async (row) => {
    if (!window.confirm(`Xóa loại “${row.name}”?`)) return;
    try { await categoryService.remove(row._id); await load(); }
    catch (removeError) { setError(removeError.message); }
  };

  return <div className="shop-dashboard-layout wh-layout"><WarehouseSidebar /><main className="shop-main-content wh-main">
    <header className="wm-header">
      <div>
        <span>KHO TỔNG / DANH MỤC DÙNG CHUNG</span>
        <h1>Loại sản phẩm</h1>
        <p>Danh sách loại sản phẩm. Một sản phẩm có thể gắn nhiều loại.</p>
      </div>
      <button type="button" className="wm-primary-button"
        onClick={() => setModal({ mode: 'create', record: { status: 'active' } })}>+ Thêm loại</button>
    </header>
    {error && <div className="wm-error">{error}</div>}
    <section className="wm-panel wm-list-panel">
      <div className="wm-list-toolbar">
        <label className="wm-search-field">Tìm kiếm
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm tên loại sản phẩm..." />
        </label>
        <span className="wm-category-total">{rows.length} loại</span>
      </div>
      <div className="wm-table-wrap"><table>
        <thead><tr><th>Tên loại</th><th>Mô tả</th><th>Trạng thái</th><th /></tr></thead>
        <tbody>
          {loading && <tr className="wm-loading-row"><td colSpan="4">Đang tải danh mục...</td></tr>}
          {!loading && !visibleRows.length && <tr><td colSpan="4">Chưa có loại phù hợp.</td></tr>}
          {!loading && visibleRows.map((row) => <tr key={row._id}>
            <td><strong>{row.name}</strong></td>
            <td>{row.description || '—'}</td>
            <td>{row.status === 'active' ? 'Hoạt động' : 'Ngừng hoạt động'}</td>
            <td><div className="wm-actions">
              <button type="button" className="secondary" onClick={() => setModal({ mode: 'view', record: row })}>
                <Eye size={14} />Xem</button>
              <button type="button" className="secondary" onClick={() => setModal({ mode: 'edit', record: row })}>
                <Pencil size={14} />Sửa</button>
              <button type="button" className="danger" onClick={() => remove(row)}><Trash2 size={14} />Xóa</button>
            </div></td>
          </tr>)}
        </tbody>
      </table></div>
    </section>
    {modal && <WarehouseCrudModal key={`${modal.mode}-${modal.record?._id || 'new'}`} config={config} mode={modal.mode}
      record={modal.record} choices={{ categories: rows }} onClose={() => setModal(null)} onSave={save} />}
  </main></div>;
}
