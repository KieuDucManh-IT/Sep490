import React, { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import BranchSidebar from '../../../components/BranchSidebar';
import branchReturnService from '../../../services/warehouse/branchReturnService';
import {
  ConfirmModal, EmptyState, PageHeader, Pagination, StatusBadge, TableLoadingRows, clickableRow, stopRowClick,
} from '../../../components/warehouse';
import { BRANCH_RETURN_STATUS_LABELS } from '../../../constants/warehouseLabels';
import WarehousePageLayout from '../shared/WarehousePageLayout';
import WarehouseCancelSlipModal from '../../../components/warehouse/WarehouseCancelSlipModal';
import SlipListToolbar, { statusOptionsFrom } from '../shared/SlipListToolbar';
import { codeAndName, formatDateTime } from '../shared/slipHelpers';
import BranchReturnCreateForm from './BranchReturnCreateForm';
import BranchReturnDetailModal from './BranchReturnDetailModal';
import useBranchReturns from './useBranchReturns';
import {
  buildCreatePayload, buildPutawayItems, buildReceiptItems, validateCreateLines,
} from './branchReturnHelpers';
import '../../../styles/ShopDashboard.css';
import '../../../styles/WarehouseManager.css';
import '../../../styles/WarehouseShared.css';
import '../../../styles/WarehouseUx.css';
import useWarehouseScope from '../shared/useWarehouseScope';

const STATUS_OPTIONS = statusOptionsFrom(BRANCH_RETURN_STATUS_LABELS);

const PAGE_TITLES = {
  branch: 'Trả hàng về kho tổng',
  warehouse: 'Duyệt hàng trả từ chi nhánh',
  staff: 'Nhận hàng trả từ chi nhánh',
};

/** Chi nhánh dùng layout + sidebar chi nhánh; kho tổng dùng layout kho. */
function PageFrame({ isBranch, mode, children }) {
  if (isBranch) {
    return (
      <div className="shop-dashboard-layout">
        <BranchSidebar />
        <main className="shop-main-content wm-stock-control-page wh-scope">{children}</main>
      </div>
    );
  }
  return (
    <WarehousePageLayout mode={mode === 'warehouse' ? 'manager' : 'staff'} className="wm-stock-control-page">
      {children}
    </WarehousePageLayout>
  );
}

/**
 * Component hiển thị bảng danh sách các phiếu trả hàng từ chi nhánh về kho tổng
 */
function ReturnListTable({ rows, loading, emptyTitle, onOpen }) {
  return (
    <>
      <div className="wm-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Mã phiếu</th>
              <th>Chi nhánh</th>
              <th>Mặt hàng</th>
              <th>Trạng thái</th>
              <th>Ngày tạo</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading && <TableLoadingRows colSpan={6} />}
            {!loading && rows.map((row) => (
              <tr key={row._id} {...clickableRow(() => onOpen(row._id))}>
                <td><strong>{row.transferCode}</strong></td>
                <td>{codeAndName(row.fromLocationId)}</td>
                <td>{row.lineCount ?? row.items?.length ?? 0} dòng</td>
                <td><StatusBadge status={row.status} labels={BRANCH_RETURN_STATUS_LABELS} fallback={row.status} /></td>
                <td>{formatDateTime(row.createdAt)}</td>
                <td><Button size="sm" variant="outline-secondary" onClick={stopRowClick(() => onOpen(row._id))}>Mở phiếu</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!loading && !rows.length && <EmptyState title={emptyTitle} />}
    </>
  );
}

/**
 * Màn trả hàng chi nhánh → kho tổng, dùng chung cho 3 vai trò:
 * `branch` (quản lý chi nhánh tạo / gửi / hủy phiếu), `warehouse` (chủ kho duyệt),
 * `staff` (nhân viên kho nhận hàng và xếp kệ).
 */
export default function WarehouseBranchReturnsPage({ mode = 'branch' }) {
  useWarehouseScope();
  const returns = useBranchReturns(mode);
  const { role, list, selected, form, act } = returns;
  const [showCreate, setShowCreate] = useState(false);
  const [lines, setLines] = useState([]);
  const [confirm, setConfirm] = useState('');

  // Quản lý chi nhánh đổi chi nhánh trên thanh điều hướng: đóng form / phiếu đang mở và tải lại
  // (danh sách đọc chi nhánh đang chọn mỗi lần tải).
  const { setSelected } = returns;
  const reloadList = list.reload;
  useEffect(() => {
    if (!role.isBranch) return undefined;
    /**
     * Đóng form tạo và chi tiết phiếu đang mở rồi tải lại danh sách khi chi nhánh thay đổi
     */
    const onBranchChanged = () => {
      setShowCreate(false);
      setSelected(null);
      setLines([]);
      reloadList();
    };
    window.addEventListener('vestora_branch_changed', onBranchChanged);
    return () => window.removeEventListener('vestora_branch_changed', onBranchChanged);
  }, [role.isBranch, setSelected, reloadList]);

  /**
   * Kiểm tra dữ liệu các dòng trả hàng và gửi yêu cầu tạo phiếu trả hàng chi nhánh về kho tổng
   */
  const create = async () => {
    const message = validateCreateLines(returns.branchId, lines);
    if (message) {
      returns.setError(message);
      return;
    }
    const payload = buildCreatePayload(returns.branchId, lines);
    const ok = await act(() => branchReturnService.create(payload), 'Đã gửi yêu cầu trả hàng về kho tổng.');
    if (!ok) return;
    setShowCreate(false);
    setLines([]);
  };

  /**
   * Kiểm tra nhân viên được phân công và gửi quyết định duyệt hoặc từ chối phiếu trả hàng
   */
  const decideRequest = (decision) => {
    if (decision === 'approve' && !form.assignedStaffId) {
      returns.setError('Chọn nhân viên kho phụ trách nhận hàng.');
      return Promise.resolve(false);
    }
    const payload = { decision, assignedStaffId: decision === 'approve' ? form.assignedStaffId : undefined };
    const message = decision === 'approve'
      ? 'Đã duyệt phiếu trả hàng.'
      : 'Đã từ chối yêu cầu trả hàng; món đang giữ tại chi nhánh đã được mở lại.';
    return act(() => branchReturnService.decide(selected._id, payload), message);
  };

  /**
   * Gửi quyết định duyệt hoặc yêu cầu kiểm nhận lại kết quả nhận hàng trả từ chi nhánh
   */
  const decideReceipt = (decision, message) => act(
    () => branchReturnService.decideReceipt(selected._id, { decision }),
    message,
  );

  const actions = {
    /**
     * Kích hoạt thao tác duyệt phiếu yêu cầu trả hàng từ chi nhánh về kho tổng
     */
    approveRequest: () => decideRequest('approve'),
    /**
     * Mở hộp thoại xác nhận từ chối phiếu yêu cầu trả hàng của chi nhánh
     */
    rejectRequest: () => setConfirm('rejectRequest'),
    /**
     * Gửi xác nhận chi nhánh đã xuất gửi hàng trả về kho tổng cho phiếu đang chọn
     */
    dispatch: () => act(() => branchReturnService.dispatch(selected._id), 'Đã xác nhận gửi hàng về kho tổng.'),
    /**
     * Mở hộp thoại xác nhận hủy phiếu trả hàng chi nhánh
     */
    cancel: () => setConfirm('cancel'),
    /**
     * Gửi kết quả kiểm nhận số lượng hàng thực nhận, hư hỏng hoặc mất lên quản lý kho duyệt
     */
    submitReceipt: () => act(
      () => branchReturnService.receive(selected._id, { items: buildReceiptItems(selected, form.receipt) }),
      'Đã gửi kết quả nhận hàng để quản lý kho duyệt.',
    ),
    /**
     * Gửi quyết định từ chối kết quả kiểm nhận và yêu cầu kiểm nhận lại phiếu trả hàng
     */
    rejectReceipt: () => decideReceipt('reject', 'Đã yêu cầu kiểm nhận lại.'),
    /**
     * Gửi quyết định phê duyệt kết quả kiểm nhận hàng trả về tại kho tổng
     */
    approveReceipt: () => decideReceipt('approve', 'Đã duyệt kết quả nhận hàng.'),
    /**
     * Gửi yêu cầu xếp các món hàng trả đã duyệt vào các kệ tại kho tổng
     */
    submitPutaway: () => act(
      () => branchReturnService.putaway(selected._id, { items: buildPutawayItems(selected, form.allocations) }),
      'Đã xếp hàng trả vào kho tổng.',
    ),
  };

  /**
   * Thực thi thao tác đã xác nhận và đóng hộp thoại xác nhận hiện tại
   */
  const runConfirmed = async (action) => {
    await action();
    setConfirm('');
  };

  /**
   * Xóa thông báo lỗi, bỏ chọn phiếu hiện tại và mở modal tạo phiếu trả hàng
   */
  const openCreate = () => {
    returns.setError('');
    setSelected(null);
    setShowCreate(true);
  };
  /**
   * Xóa thông báo lỗi và đóng modal tạo phiếu trả hàng về kho tổng
   */
  const closeCreate = () => {
    returns.setError('');
    setShowCreate(false);
  };

  const emptyTitle = role.isBranch && !returns.branchId
    ? 'Chưa chọn chi nhánh hiện tại trên thanh điều hướng.'
    : 'Chưa có phiếu trả hàng phù hợp.';
  const pageError = returns.error || list.error || returns.contextError;

  return (
    <PageFrame isBranch={role.isBranch} mode={mode}>
      <PageHeader
        eyebrow={role.isBranch ? 'CHI NHÁNH / ĐIỀU CHUYỂN' : 'KHO TỔNG / HÀNG TRẢ VỀ'}
        title={PAGE_TITLES[mode] || PAGE_TITLES.branch}
        actions={role.isBranch && <Button variant="dark" onClick={openCreate}>+ Tạo phiếu trả</Button>}
      />
      {pageError && !selected && !showCreate && <div className="wm-error">{pageError}</div>}
      {returns.notice && <div className="wm-success">{returns.notice}</div>}

      {role.isBranch && (
        <BranchReturnCreateForm
          show={showCreate}
          activeBranch={returns.activeBranch}
          branchId={returns.branchId}
          lines={lines}
          setLines={setLines}
          busy={returns.busy}
          error={returns.error}
          onSubmit={create}
          onCancel={closeCreate}
        />
      )}

      <section className="wm-panel wm-list-panel">
        {!role.isBranch && (
          <SlipListToolbar
            searchLabel="Tìm mã phiếu, chi nhánh hoặc nhân viên"
            searchValue={list.searchInput}
            onSearchChange={list.setSearchInput}
            status={list.status}
            onStatusChange={list.setStatus}
            statusOptions={STATUS_OPTIONS}
          />
        )}
        <ReturnListTable rows={list.items} loading={list.loading} emptyTitle={emptyTitle} onOpen={returns.openDetail} />
        {!role.isBranch && (
          <Pagination page={list.page} limit={list.limit} total={list.total} onChange={list.setPage}
            onLimitChange={list.setLimit} disabled={list.loading} />
        )}
      </section>

      {selected && !confirm && !showCreate && (
        <BranchReturnDetailModal
          transfer={selected}
          role={role}
          form={form}
          staff={returns.staff}
          busy={returns.busy}
          error={returns.error}
          actions={actions}
          onClose={() => setSelected(null)}
        />
      )}
      <ConfirmModal
        show={confirm === 'rejectRequest'}
        title={`Từ chối yêu cầu trả ${selected?.transferCode || ''}`}
        body="Chi nhánh sẽ không gửi hàng về kho tổng theo phiếu này; món đang giữ được mở lại."
        confirmText="Từ chối"
        variant="danger"
        onHide={() => setConfirm('')}
        onConfirm={() => runConfirmed(() => decideRequest('reject'))}
      />
      <WarehouseCancelSlipModal
        show={confirm === 'cancel' && Boolean(selected)}
        slipLabel="phiếu trả"
        slipCode={selected?.transferCode}
        onHide={() => setConfirm('')}
        onConfirm={(reason) => runConfirmed(() => act(
          () => branchReturnService.cancel(selected._id, reason),
          'Đã hủy phiếu; món đang giữ tại chi nhánh (nếu có) đã được mở lại.',
        ))}
      />
    </PageFrame>
  );
}
