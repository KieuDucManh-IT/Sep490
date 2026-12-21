import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import BranchSidebar from '../../../components/BranchSidebar';
import WarehouseSidebar from '../../../components/warehouse/WarehouseSidebar';
import WarehouseCancelSlipModal from '../../../components/warehouse/WarehouseCancelSlipModal';
import { PageHeader } from '../../../components/warehouse';
import useTransfers from './useTransfers';
import TransferListTable from './TransferListTable';
import TransferDetailModal from './TransferDetailModal';
import CreateRequestForm from './CreateRequestForm';
import '../../../styles/ShopDashboard.css';
import '../../../styles/WarehouseManager.css';
import '../../../styles/WarehouseShared.css';
import '../../../styles/WarehouseUx.css';
import './transfers.css';
import useWarehouseScope from '../shared/useWarehouseScope';

const PAGE_TEXT = {
  warehouse: { eyebrow: 'KHO TỔNG / XUẤT KHO', title: 'Yêu cầu và phiếu xuất kho', tab: 'Phiếu xuất kho', path: '/warehousemanager/outbound' },
  staff: { eyebrow: 'KHO TỔNG / XUẤT KHO', title: 'Soạn và xuất hàng được giao', tab: 'Việc xuất kho được giao', path: '/warehousestaff/outbound' },
  branch: { eyebrow: 'CHI NHÁNH / ĐIỀU CHUYỂN HÀNG', title: 'Điều chuyển hàng', path: '/branch/stock-requests' },
};

const BRANCH_TABS = [
  { scope: 'incoming', label: 'Hàng về chi nhánh' },
  { scope: 'outgoing', label: 'Gửi cho chi nhánh khác' },
];

/**
 * Điều chuyển kho tổng → chi nhánh, dùng chung cho 3 vai trò:
 * - `branch`: chi nhánh tạo yêu cầu bổ sung hàng, nhận hàng (nhiều đợt).
 * - `warehouse`: chủ kho mở yêu cầu để điều phối, giao nhân viên cho phiếu con kho tổng.
 * - `staff`: nhân viên kho chọn vị trí lấy hàng, soạn và xuất hàng.
 */
export default function WarehouseTransfersPage({ mode = 'branch' }) {
  useWarehouseScope();
  const transfers = useTransfers(mode);
  const { isWarehouse, isStaff, scope, selected, context, busy, error, notice, list, query } = transfers;
  const isBranch = !isWarehouse && !isStaff;
  const text = PAGE_TEXT[mode] || PAGE_TEXT.branch;
  const [showCreate, setShowCreate] = useState(false);
  const [showCancel, setShowCancel] = useState(false);

  /**
   * Xóa thông báo cũ, đóng chi tiết phiếu hiện tại và mở modal tạo yêu cầu bổ sung
   */
  const openCreate = () => { transfers.clearMessages(); transfers.closeTransfer(); setShowCreate(true); };
  /**
   * Đóng modal tạo yêu cầu bổ sung hàng và xóa thông báo lỗi hiện tại
   */
  const closeCreate = () => { setShowCreate(false); transfers.setError(''); };
  /**
   * Đóng modal tạo mới, xóa thông báo cũ và mở chi tiết phiếu điều chuyển được chọn
   */
  const openRow = (id) => {
    setShowCreate(false);
    transfers.clearMessages();
    transfers.openTransfer(id).catch((openError) => transfers.setError(openError.message));
  };
  /**
   * Thực hiện hủy phiếu điều chuyển kèm lý do và đóng modal xác nhận
   */
  const confirmCancel = async (reason) => {
    await transfers.cancelTransfer(reason);
    setShowCancel(false);
  };

  const createButton = isBranch && scope === 'incoming' && <button className="wm-primary-button" type="button" onClick={openCreate}>+ Tạo yêu cầu</button>;

  return <div className="shop-dashboard-layout">
    {isBranch ? <BranchSidebar /> : <WarehouseSidebar mode={isStaff ? 'staff' : 'manager'} />}
    <main className={`shop-main-content wh-scope ${isBranch ? 'wm-branch-transfer-page' : 'wm-stock-control-page'}`}>
      <PageHeader eyebrow={text.eyebrow} title={text.title} actions={createButton} />
      {isBranch && <div className="wm-stock-tabs">
        {BRANCH_TABS.map((tab) => <Link key={tab.scope} className={scope === tab.scope ? 'active' : ''}
          to={`${text.path}?tab=${tab.scope}`}>{tab.label}</Link>)}
      </div>}
      {!selected && !showCreate && error && <div className="wm-error">{error}</div>}
      {!selected && notice && <div className="wm-success">{notice}</div>}

      {isBranch && <CreateRequestForm
        show={showCreate}
        branchId={context.branchId}
        branchName={context.branchName}
        busy={busy}
        error={error}
        onAction={transfers.runAction}
        onClose={closeCreate}
      />}

      <TransferListTable
        rows={list.items}
        total={list.total}
        query={query}
        searchInput={transfers.searchInput}
        loading={transfers.loading}
        isCentral={!isBranch}
        scope={scope}
        onSearch={transfers.setSearchInput}
        onStatus={transfers.setStatus}
        onState={transfers.setState}
        onPage={transfers.setPage}
        onLimit={transfers.setLimit}
        onOpen={openRow}
      />

      {selected && !showCreate && <TransferDetailModal
        mode={mode}
        transfer={selected}
        branchId={context.branchId}
        staff={context.staff}
        busy={busy}
        error={error}
        notice={notice}
        onAction={transfers.runAction}
        onError={transfers.setError}
        onCancel={() => setShowCancel(true)}
        onOpenTransfer={openRow}
        onHide={transfers.closeTransfer}
      />}
      <WarehouseCancelSlipModal
        show={showCancel && Boolean(selected)}
        slipLabel="phiếu điều chuyển"
        slipCode={selected?.transferCode}
        onHide={() => setShowCancel(false)}
        onConfirm={confirmCancel}
      />
    </main>
  </div>;
}
