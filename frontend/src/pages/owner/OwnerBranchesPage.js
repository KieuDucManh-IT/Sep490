import React, { useState } from 'react';
import { Row, Col, Spinner, Button, Modal } from 'react-bootstrap';
import { Store, CheckCircle2, Navigation, Users, Plus, AlertCircle, X, UserCheck } from 'lucide-react';
import OwnerSidebar from '../../components/OwnerSidebar';
import OwnerTopHeader from '../../components/OwnerTopHeader';
import ImageLightboxModal from '../../components/ImageLightboxModal';
import SearchableSelect from '../../components/SearchableSelect';

import { useProvincesWards } from './branches/hooks/useProvincesWards';
import { useBranchesData } from './branches/hooks/useBranchesData';
import { useBranchForm } from './branches/hooks/useBranchForm';
import { buildManagerSelectOptions } from './branches/utils/branchHelpers';

import BranchTaskbar from './branches/components/BranchTaskbar';
import BranchCard from './branches/components/BranchCard';
import BranchFormModal from './branches/components/BranchFormModal';
import BranchMapModal from './branches/components/BranchMapModal';
import DeleteBranchModal from './branches/components/DeleteBranchModal';

import '../../styles/OpsShops.css';
import '../../styles/ShopDashboard.css';
import '../../styles/ShopBranches.css';

/**
 * [UC-13] Trang Quản lý mạng lưới chi nhánh của Shop Owner (Tạo, Sửa, Tạm ngưng, Xóa chi nhánh và Bổ nhiệm Quản lý).
 */
export default function OwnerBranchesPage() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [lightboxImage, setLightboxImage] = useState(null);

  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [branchToAssign, setBranchToAssign] = useState(null);
  const [selectedManagerId, setSelectedManagerId] = useState('');
  const [assignError, setAssignError] = useState('');
  const [assigningManager, setAssigningManager] = useState(false);

  const [branchToDelete, setBranchToDelete] = useState(null);
  const [deletingBranch, setDeletingBranch] = useState(false);

  const [isMapModalOpen, setIsMapModalOpen] = useState(false);
  const [branchToViewMap, setBranchToViewMap] = useState(null);

  const {
    provinces,
    wards,
    setWards,
    loadingProvinces,
    loadingWards,
    fetchWardsByProvince,
  } = useProvincesWards();

  const {
    branches,
    filteredBranches,
    managers,
    loading,
    toast,
    setToast,
    showToast,
    searchTerm,
    setSearchTerm,
    selectedCity,
    setSelectedCity,
    selectedStatus,
    setSelectedStatus,
    branchStats,
    loadData,
    handleAssignManager,
    handleToggleSuspend,
    handleDeleteBranch,
  } = useBranchesData();

  const {
    editingBranch,
    formData,
    formErrors,
    submitting,
    isLocating,
    isSyncingAddress,
    uploadingAvatar,
    uploadingBanner,
    isDraggingBanner,
    setIsDraggingBanner,
    resetForm,
    handleFieldChange,
    handleProvinceChange,
    handleWardChange,
    handleMapLocationChange,
    handleSyncAddressFromPin,
    handleGetDeviceLocation,
    handleProcessUploadFile,
    handleSubmitForm,
  } = useBranchForm({
    provinces,
    wards,
    fetchWardsByProvince,
    setWards,
    showToast,
    onSuccess: loadData,
  });

  /**
   * [UC-13] Mở modal ở chế độ Tạo chi nhánh mới.
   */
  const handleOpenCreateModal = () => {
    resetForm(null);
    setIsFormModalOpen(true);
  };

  /**
   * [UC-13] Mở modal ở chế độ Chỉnh sửa thông tin chi nhánh.
   */
  const handleOpenEditModal = (branch) => {
    resetForm(branch);
    setIsFormModalOpen(true);
  };

  /**
   * Xác nhận xóa chi nhánh theo ID, quản lý trạng thái đang xóa và đóng modal khi thành công.
   */
  const handleConfirmDeleteBranch = async (branchId) => {
    if (!branchId) return;
    setDeletingBranch(true);
    const ok = await handleDeleteBranch(branchId);
    setDeletingBranch(false);
    if (ok) {
      setBranchToDelete(null);
    }
  };

  /**
   * [UC-13] Xử lý gửi biểu mẫu Tạo chi nhánh: gọi handleSubmitForm() (POST /api/shops) và đóng modal khi lưu thành công.
   */
  const handleFormSubmit = async (e) => {
    e.preventDefault();
    const success = await handleSubmitForm();
    if (success) {
      setIsFormModalOpen(false);
    }
  };

  /**
   * [UC-13] Mở modal bổ nhiệm Quản lý cho chi nhánh mới tạo chưa có Quản lý phụ trách.
   */
  const handleOpenAssignModal = (branch) => {
    setBranchToAssign(branch);
    setSelectedManagerId('');
    setAssignError('');
  };

  /**
   * Kiểm tra lựa chọn quản lý, thực hiện bổ nhiệm cho chi nhánh và đóng modal khi hoàn tất.
   */
  const handleConfirmAssignManager = async () => {
    if (!branchToAssign?._id) return;
    if (!selectedManagerId) {
      setAssignError('Vui lòng chọn Quản lý chi nhánh để bổ nhiệm.');
      return;
    }
    setAssigningManager(true);
    const ok = await handleAssignManager(branchToAssign._id, selectedManagerId);
    setAssigningManager(false);
    if (ok) {
      setBranchToAssign(null);
      setSelectedManagerId('');
      setAssignError('');
    }
  };

  /**
   * [UC-13] Mở modal xem vị trí GPS chi nhánh trên bản đồ Leaflet.
   */
  const handleOpenMapModal = (branch) => {
    setBranchToViewMap(branch);
    setIsMapModalOpen(true);
  };

  const assignableManagerOptions = buildManagerSelectOptions(managers, {
    includeUnassignedOption: false,
  });
  const selectedAssignManager =
    assignableManagerOptions.find((opt) => String(opt.value) === String(selectedManagerId)) || null;
  const assignBranchAddress = branchToAssign
    ? [branchToAssign.address, branchToAssign.ward, branchToAssign.city].filter(Boolean).join(', ')
    : '';

  return (
    <div className="shop-dashboard-layout">
      <OwnerSidebar
        isCollapsed={isSidebarCollapsed}
        onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
      />

      <div className="owner-branches-viewport">
        <OwnerTopHeader
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={() => setIsSidebarCollapsed((prev) => !prev)}
          breadcrumb="Quản Lý Chi Nhánh"
        />

        <main className="owner-branches-main-content">
          <div className="store-mgmt-container">
            <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-2 mb-4">
              <div>
                <h1 className="admin-page-title">
                  Quản Lý Chi Nhánh
                </h1>
                <p className="admin-page-desc">
                  Khởi tạo, chỉnh sửa thông tin chi nhánh cửa hàng, định vị bản đồ và phân công Quản lý phụ trách từng cơ sở.
                </p>
              </div>
              <div className="d-flex align-items-center gap-2">
                <span className="badge bg-light text-dark border px-3 py-2">
                  Hiển thị <strong>{filteredBranches.length}</strong> / {branches.length} chi nhánh
                </span>
              </div>
            </div>

            <div className="clean-kpi-grid mb-3">
              <div className="clean-kpi-card">
                <div className="clean-kpi-icon">
                  <Store size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Tổng Cơ Sở Cửa Hàng</span>
                  <span className="clean-kpi-value">{branchStats.total}</span>
                  <span className="clean-kpi-desc">Mạng lưới toàn quốc</span>
                </div>
              </div>

              <div className="clean-kpi-card">
                <div className="clean-kpi-icon success">
                  <CheckCircle2 size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Đang Hoạt Động</span>
                  <span className="clean-kpi-value">{branchStats.active}</span>
                  <span className="clean-kpi-desc">
                    {branchStats.total > 0
                      ? `${Math.round((branchStats.active / branchStats.total) * 100)}% sẵn sàng đón khách`
                      : 'Chưa có cơ sở'}
                  </span>
                </div>
              </div>

              <div className="clean-kpi-card">
                <div className="clean-kpi-icon primary">
                  <Navigation size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Đã Có Vị Trí Bản Đồ</span>
                  <span className="clean-kpi-value">
                    {branchStats.mapped} <span className="kpi-subtext">/ {branchStats.total}</span>
                  </span>
                  <span className="clean-kpi-desc">Hiển thị trên bản đồ số</span>
                </div>
              </div>

              <div className="clean-kpi-card">
                <div className="clean-kpi-icon warning">
                  <Users size={18} />
                </div>
                <div className="clean-kpi-info">
                  <span className="clean-kpi-label">Bổ Nhiệm Quản Lý</span>
                  <span className="clean-kpi-value">
                    {branchStats.staffed} <span className="kpi-subtext">/ {branchStats.total}</span>
                  </span>
                  <span className="clean-kpi-desc">
                    {branchStats.total - branchStats.staffed > 0
                      ? `${branchStats.total - branchStats.staffed} cơ sở chưa có nhân sự`
                      : '100% đã có nhân sự phụ trách'}
                  </span>
                </div>
              </div>
            </div>

            <div className="mb-3">
              <BranchTaskbar
                searchTerm={searchTerm}
                onSearchChange={setSearchTerm}
                selectedCity={selectedCity}
                onCityChange={setSelectedCity}
                selectedStatus={selectedStatus}
                onStatusChange={setSelectedStatus}
                onRefresh={loadData}
                onOpenCreateModal={handleOpenCreateModal}
                provinces={provinces}
                loadingProvinces={loadingProvinces}
              />
            </div>

            {loading ? (
              <div className="text-center py-5 my-5">
                <Spinner animation="border" variant="dark" role="status" className="mb-2" />
                <div className="text-muted small">Đang đồng bộ mạng lưới chi nhánh từ cơ sở dữ liệu...</div>
              </div>
            ) : filteredBranches.length === 0 ? (
              <div className="branch-empty-box">
                <div className="branch-empty-icon-wrap">
                  <Store size={24} />
                </div>
                <h5 className="branch-empty-title">Không Tìm Thấy Chi Nhánh Phù Hợp</h5>
                <p className="branch-empty-desc">
                  Không có chi nhánh nào khớp với bộ lọc tìm kiếm hiện tại. Hãy thử chọn điều kiện lọc khác hoặc khởi tạo thêm chi nhánh mới.
                </p>
                <Button variant="dark" size="sm" onClick={handleOpenCreateModal} className="btn-modal-primary">
                  <Plus size={14} className="me-1" />
                  <span>Khởi Tạo Chi Nhánh Ngay</span>
                </Button>
              </div>
            ) : (
              <Row className="g-4">
                {filteredBranches.map((branch) => (
                  <Col key={branch._id} md={6} lg={6} xl={6} className="d-flex">
                    <BranchCard
                      branch={branch}
                      onEdit={handleOpenEditModal}
                      onToggleSuspend={handleToggleSuspend}
                      onDelete={(b) => setBranchToDelete(b)}
                      onAssignManager={handleOpenAssignModal}
                      onViewMap={handleOpenMapModal}
                      onOpenLightbox={setLightboxImage}
                    />
                  </Col>
                ))}
              </Row>
            )}
          </div>
        </main>
      </div>

      <BranchFormModal
        show={isFormModalOpen}
        onHide={() => setIsFormModalOpen(false)}
        editingBranch={editingBranch}
        formData={formData}
        formErrors={formErrors}
        onFieldChange={handleFieldChange}
        onProvinceChange={handleProvinceChange}
        onWardChange={handleWardChange}
        onMapLocationChange={handleMapLocationChange}
        onSyncAddressFromPin={handleSyncAddressFromPin}
        onGetDeviceLocation={handleGetDeviceLocation}
        onUploadImage={handleProcessUploadFile}
        onSubmit={handleFormSubmit}
        submitting={submitting}
        isLocating={isLocating}
        isSyncingAddress={isSyncingAddress}
        uploadingAvatar={uploadingAvatar}
        uploadingBanner={uploadingBanner}
        isDraggingBanner={isDraggingBanner}
        setIsDraggingBanner={setIsDraggingBanner}
        provinces={provinces}
        wards={wards}
        loadingWards={loadingWards}
        managers={managers}
      />

      <Modal
        show={Boolean(branchToAssign)}
        onHide={() => !assigningManager && setBranchToAssign(null)}
        dialogClassName="vestora-modal-dialog assign-manager-modal-dialog"
        backdrop="static"
        centered
      >
        <div className="vestora-modal-header">
          <div className="modal-header-brand-wrap">
            <div className="modal-header-icon-badge create">
              <UserCheck size={20} />
            </div>
            <div>
              <h5 className="modal-title-main">Bổ Nhiệm Quản Lý Chi Nhánh</h5>
              <p className="modal-subtitle-text">
                {branchToAssign?.name
                  ? `Phân công nhân sự trực tiếp vận hành tại ${branchToAssign.name}`
                  : 'Chọn Quản lý chi nhánh phụ trách cơ sở'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-close"
            onClick={() => setBranchToAssign(null)}
            disabled={assigningManager}
            aria-label="Đóng"
          />
        </div>
        <div className="vestora-modal-body">
          {branchToAssign && (
            <div className="assign-branch-summary-card mb-3">
              <div className="assign-branch-summary-icon">
                <Store size={18} />
              </div>
              <div className="assign-branch-summary-info">
                <div className="assign-branch-summary-name">{branchToAssign.name}</div>
                <div className="assign-branch-summary-meta">
                  {assignBranchAddress || 'Chưa cập nhật địa chỉ'}
                  {branchToAssign.phone ? ` • Hotline: ${branchToAssign.phone}` : ''}
                </div>
              </div>
              <span className="badge bg-light text-dark border">Đang chờ phân công</span>
            </div>
          )}

          <div className="modal-section-card">
            <div className="modal-section-header">
              <span className="modal-section-title">
                <Users size={14} />
                <span>Phân Công Nhân Sự Phụ Trách</span>
              </span>
              <span className="modal-section-badge">
                {assignableManagerOptions.length} quản lý sẵn sàng
              </span>
            </div>

            <div className="modal-field-label">
              <span>Chọn người quản lý chi nhánh</span>
              <span className="req">*</span>
            </div>
            <SearchableSelect
              options={assignableManagerOptions}
              value={selectedManagerId}
              onChange={(val) => {
                setSelectedManagerId(val);
                setAssignError('');
              }}
              placeholder="Tìm theo tên, email, số điện thoại..."
              searchPlaceholder="Nhập họ tên, email hoặc SĐT quản lý..."
              isInvalid={Boolean(assignError)}
              allowClear
            />
            <div className="form-text text-muted small mt-2">
              Mỗi người quản lý chỉ phụ trách một chi nhánh tại một thời điểm.
            </div>
            {assignError && (
              <div className="vestora-invalid-feedback mt-2">
                <AlertCircle size={12} />
                <span>{assignError}</span>
              </div>
            )}

            {selectedAssignManager && (
              <div className="assign-manager-preview-card mt-3">
                {selectedAssignManager.avatar ? (
                  <img
                    src={selectedAssignManager.avatar}
                    alt={selectedAssignManager.label}
                    className="branch-card-manager-avatar"
                  />
                ) : (
                  <div className="branch-card-manager-avatar-placeholder">
                    {(selectedAssignManager.label || 'Q').charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="assign-manager-preview-info">
                  <div className="assign-manager-preview-name">{selectedAssignManager.label}</div>
                  <div className="assign-manager-preview-contact">
                    {[selectedAssignManager.email, selectedAssignManager.phone]
                      .filter(Boolean)
                      .join(' • ') || 'Tài khoản Quản lý chi nhánh'}
                  </div>
                </div>
                <span className="assign-manager-ready-badge">
                  <CheckCircle2 size={13} />
                  <span>Sẵn sàng nhận chi nhánh</span>
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="vestora-modal-footer">
          <button
            type="button"
            className="btn-modal-secondary"
            onClick={() => setBranchToAssign(null)}
            disabled={assigningManager}
          >
            Hủy Bỏ
          </button>
          <button
            type="button"
            className="btn-modal-primary"
            onClick={handleConfirmAssignManager}
            disabled={assigningManager}
          >
            {assigningManager ? 'Đang bổ nhiệm...' : 'Xác Nhận Bổ Nhiệm'}
          </button>
        </div>
      </Modal>

      <BranchMapModal
        show={isMapModalOpen}
        onHide={() => setIsMapModalOpen(false)}
        branch={branchToViewMap}
      />

      <DeleteBranchModal
        show={Boolean(branchToDelete)}
        onHide={() => setBranchToDelete(null)}
        branch={branchToDelete}
        onConfirm={handleConfirmDeleteBranch}
        deleting={deletingBranch}
      />

      <ImageLightboxModal
        show={Boolean(lightboxImage)}
        onHide={() => setLightboxImage(null)}
        imageUrl={lightboxImage?.url}
        title={lightboxImage?.title}
      />

      {toast && (
        <div
          className={`branch-floating-toast store-floating-toast ${toast.type}`}
          role="status"
          aria-live="polite"
        >
          <div className="branch-toast-icon">
            {toast.type === 'success' ? (
              <CheckCircle2 size={18} color="#10B981" />
            ) : (
              <AlertCircle size={18} color="#F59E0B" />
            )}
          </div>
          <span className="branch-toast-message">{toast.message}</span>
          <button
            type="button"
            className="branch-toast-close-btn"
            onClick={() => setToast && setToast(null)}
            aria-label="Đóng thông báo"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
