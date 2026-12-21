import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import stockTransferService from '../../../services/warehouse/stockTransferService';
import { idOf } from './transferHelpers';

const SEARCH_DELAY_MS = 350;

// Tab của chi nhánh đọc từ ?tab=, mặc định là hàng về
const scopeFromTab = (tab) => (tab === 'outgoing' ? 'outgoing' : 'incoming');

/**
 * Trạng thái và thao tác của trang điều chuyển kho tổng → chi nhánh.
 * - Danh sách phân trang phía server: đổi trang / trạng thái / từ khóa đều gọi lại API.
 * - `runAction(callback, message)`: chạy một thao tác trên phiếu, rồi tải lại danh sách và phiếu đang mở.
 *   Lỗi 409 (phiếu vừa đổi trạng thái ở nơi khác) cũng tải lại để hiện trạng thái mới.
 * @param {'branch'|'warehouse'|'staff'} mode
 */
export default function useTransfers(mode) {
  const isWarehouse = mode === 'warehouse';
  const isStaff = mode === 'staff';
  const [list, setList] = useState({ items: [], total: 0 });
  const [searchParams] = useSearchParams();
  const scope = mode === 'branch' ? scopeFromTab(searchParams.get('tab')) : '';
  const [query, setQuery] = useState({ page: 1, limit: 10, status: '', state: '', search: '', scope });
  const [searchInput, setSearchInput] = useState('');
  const [selected, setSelected] = useState(null);
  const [context, setContext] = useState({ staff: [], branchId: '', branchName: '' });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  /**
   * Tải danh sách phiếu điều chuyển phân trang từ máy chủ và tự lùi trang nếu trang hiện tại trống
   */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await stockTransferService.listPage(query);
      const lastPage = Math.max(1, Math.ceil(result.total / query.limit));
      // Trang hiện tại không còn phiếu (vd vừa hủy phiếu cuối trang): lùi về trang cuối.
      if (query.page > lastPage) { setQuery((old) => ({ ...old, page: lastPage })); return; }
      setList({ items: result.items, total: result.total });
    } catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, [query]);

  useEffect(() => { load(); }, [load]);

  // Dữ liệu phụ theo vai trò: nhân viên kho (chủ kho giao việc), chi nhánh đang thao tác (BM).
  useEffect(() => {
    let active = true;
    /**
     * Tải dữ liệu ngữ cảnh theo vai trò gồm danh sách nhân viên kho tổng hoặc chi nhánh đang chọn
     */
    const loadContext = async () => {
      if (isStaff) return {};
      if (isWarehouse) return { staff: await stockTransferService.listStaff() };
      const branch = await stockTransferService.getBranchContext();
      return { branchId: branch.selectedBranch?.inventoryLocation ? idOf(branch.selectedBranch._id) : '', branchName: branch.selectedBranch?.name || '' };
    };
    loadContext()
      .then((value) => { if (active) setContext((old) => ({ ...old, ...value })); })
      .catch((loadError) => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, [isWarehouse, isStaff]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery((old) => (old.search === searchInput ? old : { ...old, search: searchInput, page: 1 }));
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Đổi tab thì về trang 1, giữ từ khóa; bộ lọc trạng thái mỗi tab khác nhau nên xóa
  useEffect(() => {
    setQuery((old) => (old.scope === scope ? old : { ...old, scope, status: '', state: '', page: 1 }));
  }, [scope]);

  /**
   * Cập nhật số trang hiện tại trong bộ lọc truy vấn danh sách phiếu điều chuyển
   */
  const setPage = (page) => setQuery((old) => ({ ...old, page }));
  /**
   * Cập nhật số lượng phiếu mỗi trang và đặt lại trang truy vấn về trang đầu tiên
   */
  const setLimit = (limit) => setQuery((old) => ({ ...old, limit, page: 1 }));
  /**
   * Cập nhật bộ lọc trạng thái phiếu điều chuyển và đưa trang hiện tại về trang đầu tiên
   */
  const setStatus = (status) => setQuery((old) => ({ ...old, status, page: 1 }));
  /**
   * Cập nhật bộ lọc trạng thái xử lý con và đưa trang hiện tại về trang đầu tiên
   */
  const setState = (state) => setQuery((old) => ({ ...old, state, page: 1 }));

  /**
   * Tải chi tiết phiếu điều chuyển theo mã định danh và đặt làm phiếu đang mở
   */
  const openTransfer = async (id) => {
    if (!id) return;
    setSelected(await stockTransferService.get(id));
  };
  /**
   * Đóng chi tiết phiếu điều chuyển đang mở bằng cách đặt giá trị được chọn về null
   */
  const closeTransfer = () => setSelected(null);
  /**
   * Xóa cả thông báo lỗi và thông báo thành công đang hiển thị trên trang điều chuyển
   */
  const clearMessages = () => { setError(''); setNotice(''); };

  /**
   * Tải lại danh sách phiếu điều chuyển và làm mới dữ liệu của phiếu đang xem chi tiết
   */
  const reloadAll = async (id) => {
    await load();
    await openTransfer(id).catch((refreshError) => setError(refreshError.message));
  };

  /** Chạy một thao tác; trả về true nếu thành công. */
  const runAction = async (callback, message) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await callback();
      await reloadAll(result?._id || selected?._id);
      setNotice(message);
      return true;
    } catch (actionError) {
      setError(actionError.message);
      if (actionError.status === 409) await reloadAll(selected?._id);
      return false;
    } finally { setBusy(false); }
  };

  /** Dùng cho WarehouseCancelSlipModal: lỗi ném ra để modal hiện, 409 thì tải lại trước. */
  const cancelTransfer = async (reason) => {
    const id = selected._id;
    try {
      await stockTransferService.cancel(id, reason);
    } catch (cancelError) {
      if (cancelError.status === 409) await reloadAll(id);
      throw cancelError;
    }
    setError('');
    await reloadAll(id);
    setNotice('Đã hủy phiếu điều chuyển.');
  };

  return {
    isWarehouse, isStaff, scope, list, query, searchInput, setSearchInput, setPage, setLimit, setStatus, setState,
    selected, openTransfer, closeTransfer, clearMessages, context, loading, busy, error, setError, notice,
    runAction, cancelTransfer,
  };
}
