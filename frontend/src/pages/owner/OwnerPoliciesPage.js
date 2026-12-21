import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Row, Col, Spinner } from 'react-bootstrap';
import { RefreshCw, Sparkles, Plus } from 'lucide-react';
import OwnerSidebar from '../../components/OwnerSidebar';
import OwnerTopHeader from '../../components/OwnerTopHeader';
import PolicyNavList from './policies/components/PolicyNavList';
import PolicyEditorCard from './policies/components/PolicyEditorCard';
import CreatePolicyModal from './policies/components/CreatePolicyModal';
import PolicyActionBar from './policies/components/PolicyActionBar';
import {
  getMyPolicies,
  updateMyPolicies,
  createPolicy,
  deletePolicy,
} from '../../services/businessPolicyService';
import '../../styles/ShopDashboard.css';
import '../../styles/ShopBranches.css';
import '../../styles/AdminDashboard.css';
import '../../styles/OwnerPolicies.css';

/**
 * [UC-15] Chuẩn hóa dữ liệu chính sách trả về từ Backend (hỗ trợ cả dạng mảng hoặc object key-value cũ)
 * thành danh sách đồng nhất phục vụ trình biên tập, giữ nguyên trường slug key.
 */
export const normalizePoliciesArray = (raw) => {
  if (Array.isArray(raw)) {
    return raw.map((item, idx) => ({
      _id: item._id || item.id || `policy-${idx}`,
      key: item.key || '',
      title: item.title || '',
      summary: item.summary || '',
      content: item.content || '',
      isActive: item.isActive !== false,
    }));
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([key, val], idx) => ({
      _id: val?._id || val?.id || key || `policy-${idx}`,
      key: val?.key || key || '',
      title: val?.title || '',
      summary: val?.summary || '',
      content: val?.content || '',
      isActive: val?.isActive !== false,
    }));
  }
  return [];
};

/**
 * Tạo bản sao nông mảng các chính sách để phục vụ so sánh và chỉnh sửa độc lập.
 */
const clonePolicies = (list) => (Array.isArray(list) ? list.map((item) => ({ ...item })) : []);

/**
 * [UC-15] Trang Cấu hình Chính sách Kinh doanh toàn chuỗi dành cho Shop Owner.
 * - Kết nối API thông qua businessPolicyService:
 *   + GET /api/shops/policies/my-policy (tải toàn bộ danh sách chính sách)
 *   + POST /api/shops/policies (tạo chính sách mới qua CreatePolicyModal)
 *   + PUT /api/shops/policies/my-policy (lưu hàng loạt thay đổi trên các tab)
 *   + DELETE /api/shops/policies/:id (xóa chính sách)
 */
export default function OwnerPoliciesPage() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [activeId, setActiveId] = useState('');

  const [policies, setPolicies] = useState([]);
  const [initialPolicies, setInitialPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createError, setCreateError] = useState('');
  const [toast, setToast] = useState(null);

  const toastTimerRef = useRef(null);
  const isBusy = loading || saving || creating || deleting;

  /**
   * Hiển thị thông báo toast trạng thái trên trang chính sách và tự động ẩn theo thời gian đặt.
   */
  const showToast = useCallback((type, message, duration = 4000) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast({ type, message });
    if (duration > 0) {
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, duration);
    }
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
  }, []);

  /**
   * [UC-15] Tải toàn bộ chính sách chuỗi từ máy chủ và thiết lập tab đang chọn mặc định.
   */
  const fetchPoliciesData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMyPolicies();
      const rawList = res?.data ?? res;
      const normalized = normalizePoliciesArray(rawList);

      setPolicies(normalized);
      setInitialPolicies(clonePolicies(normalized));
      setToast(null);

      if (normalized.length > 0) {
        setActiveId((prev) => {
          const exists = normalized.some((p) => p._id === prev);
          return exists ? prev : normalized[0]._id;
        });
      } else {
        setActiveId('');
      }
    } catch (error) {
      showToast('danger', error.message || 'Không thể tải chính sách kinh doanh của chuỗi.', 5000);
      setPolicies([]);
      setInitialPolicies([]);
      setActiveId('');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchPoliciesData();
  }, [fetchPoliciesData]);

  // So sánh dữ liệu đang chỉnh sửa với bản gốc để xác định có thay đổi chưa lưu hay không.
  const isDirty = useMemo(() => {
    if (!policies || !initialPolicies) return false;
    return JSON.stringify(policies) !== JSON.stringify(initialPolicies);
  }, [policies, initialPolicies]);

  // Cảnh báo trình duyệt nếu Shop Owner đóng/tải lại trang khi vẫn còn chỉnh sửa chưa lưu.
  useEffect(() => {
    /**
     * Cảnh báo người dùng khi rời trang lúc vẫn còn thay đổi chính sách chưa lưu.
     */
    const handleBeforeUnload = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isDirty]);

  /**
   * Xóa thông báo lỗi cũ và mở modal tạo chính sách mới nếu không có thao tác đang chạy.
   */
  const handleOpenCreateModal = useCallback(() => {
    if (isBusy) return;
    setCreateError('');
    setShowCreateModal(true);
  }, [isBusy]);

  /**
   * Đóng modal tạo chính sách mới và xóa thông báo lỗi nếu quá trình tạo đã xong.
   */
  const handleCloseCreateModal = useCallback(() => {
    if (creating) return;
    setCreateError('');
    setShowCreateModal(false);
  }, [creating]);

  /**
   * Làm mới dữ liệu chính sách sau khi xác nhận hủy bỏ các thay đổi chưa lưu nếu có.
   */
  const handleRefresh = useCallback(() => {
    if (isBusy) return;
    if (
      isDirty &&
      !window.confirm('Bạn có thay đổi chưa lưu. Tải lại dữ liệu sẽ hủy các thay đổi này. Bạn có muốn tiếp tục không?')
    ) {
      return;
    }
    fetchPoliciesData();
  }, [isBusy, isDirty, fetchPoliciesData]);

  /**
   * [UC-15] Cập nhật một trường (title, summary, content, isActive) của chính sách theo ID trong state cục bộ.
   */
  const handleFieldChange = useCallback((id, field, value) => {
    setPolicies((prev) =>
      prev.map((item) => (item._id === id ? { ...item, [field]: value } : item))
    );
  }, []);

  /**
   * [UC-15] Hoàn tác toàn bộ chỉnh sửa chưa lưu về lại trạng thái initialPolicies ban đầu.
   */
  const handleReset = useCallback(() => {
    if (isBusy || !initialPolicies) return;
    const restored = clonePolicies(initialPolicies);
    setPolicies(restored);
    if (restored.length > 0 && !restored.some((p) => p._id === activeId)) {
      setActiveId(restored[0]._id);
    }
    showToast('info', 'Đã hoàn tác các thay đổi chưa lưu.', 3000);
  }, [isBusy, initialPolicies, activeId, showToast]);

  /**
   * [UC-15] Kiểm tra hợp lệ toàn bộ danh sách chính sách (không rỗng, không trùng tên) và gửi lưu hàng loạt lên máy chủ.
   */
  const handleSave = async (e) => {
    if (e) e.preventDefault();
    if (!isDirty || isBusy) return;

    const emptyIndex = policies.findIndex((p) => !p.title || !String(p.title).trim());
    if (emptyIndex !== -1) {
      const invalidPolicy = policies[emptyIndex];
      showToast(
        'danger',
        `Tên chính sách (mục số ${emptyIndex + 1}) không được để trống. Vui lòng nhập tên chính sách trước khi lưu.`,
        5000
      );
      setActiveId(invalidPolicy._id);
      return;
    }

    const seenTitles = new Map();
    for (let i = 0; i < policies.length; i++) {
      const p = policies[i];
      const clean = String(p.title || '').trim().toLowerCase();
      if (seenTitles.has(clean)) {
        showToast(
          'danger',
          `Tên chính sách "${p.title.trim()}" bị trùng lặp. Vui lòng đặt tên phân biệt trước khi lưu.`,
          5000
        );
        setActiveId(p._id);
        return;
      }
      seenTitles.set(clean, i);
    }

    setSaving(true);
    try {
      const res = await updateMyPolicies(policies);
      const rawList = Array.isArray(res) ? res : (res?.data || policies);
      const normalized = normalizePoliciesArray(rawList);

      setPolicies(normalized);
      setInitialPolicies(clonePolicies(normalized));
      showToast('success', 'Lưu cấu hình chính sách kinh doanh toàn chuỗi thành công!', 4000);
    } catch (error) {
      showToast('danger', error.message || 'Không thể lưu chính sách, vui lòng thử lại.', 5000);
    } finally {
      setSaving(false);
    }
  };

  /**
   * [UC-15] Tạo mới chính sách kinh doanh từ dữ liệu của CreatePolicyModal.
   * Cập nhật độc lập policies & initialPolicies để không làm mất trạng thái isDirty của tab khác.
   */
  const handleCreatePolicy = async (newPolicyData) => {
    if (isBusy) return;
    setCreating(true);
    setCreateError('');
    try {
      const res = await createPolicy(newPolicyData);
      const createdItem = (res && (res._id || res.id)) ? res : (res?.data || newPolicyData);
      const normalizedCreated = {
        _id: createdItem._id || createdItem.id || `policy-${Date.now()}`,
        key: createdItem.key || '',
        title: createdItem.title || '',
        summary: createdItem.summary || '',
        content: createdItem.content || '',
        isActive: createdItem.isActive !== false,
      };

      setPolicies((prev) => [...prev, normalizedCreated]);
      setInitialPolicies((prev) => [...prev, { ...normalizedCreated }]);

      setActiveId(normalizedCreated._id);
      setShowCreateModal(false);
      setCreateError('');
      showToast('success', `Đã tạo chính sách "${normalizedCreated.title}" thành công!`, 4000);
    } catch (error) {
      const errMsg = error.message || 'Không thể tạo chính sách mới.';
      setCreateError(errMsg);
    } finally {
      setCreating(false);
    }
  };

  /**
   * [UC-15] Xóa một chính sách khỏi hệ thống chuỗi theo ID, bảo toàn chỉnh sửa chưa lưu ở các mục còn lại.
   */
  const handleDeletePolicy = async (idToDelete) => {
    if (!idToDelete || isBusy) return;

    setDeleting(true);
    try {
      const res = await deletePolicy(idToDelete);
      const rawList = Array.isArray(res) ? res : (res?.data || null);
      const normalizedRemaining = Array.isArray(rawList) ? normalizePoliciesArray(rawList) : null;

      setPolicies((prev) =>
        prev
          .filter((p) => String(p._id) !== String(idToDelete))
          .map((p) => {
            const serverMatch = normalizedRemaining?.find((r) => String(r._id) === String(p._id));
            return serverMatch ? { ...p, key: serverMatch.key || p.key } : p;
          })
      );

      setInitialPolicies((prev) =>
        normalizedRemaining
          ? clonePolicies(normalizedRemaining)
          : prev.filter((p) => String(p._id) !== String(idToDelete))
      );

      setActiveId((prevActive) => {
        if (String(prevActive) === String(idToDelete)) {
          return normalizedRemaining?.[0]?._id || '';
        }
        return prevActive;
      });

      showToast('success', 'Đã xóa chính sách thành công khỏi chuỗi.', 3000);
    } catch (error) {
      showToast('danger', error.message || 'Không thể xóa chính sách.', 5000);
    } finally {
      setDeleting(false);
    }
  };

  // Bản ghi chính sách đang được chọn và ID đồng bộ giữa cột trái & thẻ biên tập.
  const activePolicyData = useMemo(() => {
    return policies.find((p) => p._id === activeId) || policies[0] || null;
  }, [policies, activeId]);
  const effectiveActiveId = activePolicyData?._id || '';

  return (
    <div className="shop-dashboard-layout">
      {/* 1. Sidebar Quản Trị Shop Owner */}
      <OwnerSidebar
        isCollapsed={isSidebarCollapsed}
        onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
      />

      {/* 2. Khung nhìn chính của trang */}
      <div className="admin-main-viewport owner-branches-viewport">
        <OwnerTopHeader
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={() => setIsSidebarCollapsed((prev) => !prev)}
          breadcrumb="Chính Sách Vận Hành Chuỗi"
        />

        <main className="shop-main-content owner-branches-main-content">
          <div className="store-mgmt-container owner-policies-container">
            {/* Tiêu đề trang & Tác vụ nhanh */}
            <div className="admin-page-hero d-flex align-items-center justify-content-between flex-wrap gap-3 pb-3 mb-4 border-bottom">
              <div>
                <h1 className="admin-page-title">
                  Cấu Hình Chính Sách Kinh Doanh Chuỗi
                </h1>
                <p className="admin-page-desc">
                  Toàn quyền tạo mới, chỉnh sửa, xem và xóa các chính sách hoạt động áp dụng thống nhất cho toàn chuỗi showroom VESTORA.
                </p>
              </div>

              <div className="d-flex align-items-center gap-2">
                <button
                  type="button"
                  className="taskbar-add-btn"
                  onClick={handleOpenCreateModal}
                  disabled={isBusy}
                  title="Tạo thêm chính sách mới cho chuỗi"
                >
                  <Plus size={15} />
                  <span>Tạo Chính Sách Mới</span>
                </button>

                <button
                  type="button"
                  className="taskbar-refresh-btn"
                  onClick={handleRefresh}
                  disabled={isBusy}
                  title="Tải lại dữ liệu từ máy chủ"
                >
                  <RefreshCw size={14} className={loading ? 'fa-spin' : ''} />
                </button>
              </div>
            </div>

            {/* Trạng thái tải dữ liệu */}
            {loading ? (
              <div className="text-center py-5 my-5">
                <Spinner animation="border" variant="dark" role="status" className="mb-2" />
                <div className="text-muted small">Đang tải chính sách hoạt động của chuỗi...</div>
              </div>
            ) : policies.length === 0 ? (
              /* Trạng thái chưa có chính sách nào */
              <div className="owner-policies-empty-card">
                <div className="owner-policies-empty-icon-wrapper" aria-hidden="true">
                  <Sparkles size={36} />
                </div>
                <h2 className="owner-policies-empty-title">
                  Chưa Có Chính Sách Kinh Doanh Nào
                </h2>
                <p className="owner-policies-empty-desc">
                  Chuỗi hiện chưa thiết lập chính sách hoạt động nào. Hãy tạo chính sách đầu tiên (ví dụ: Chính sách thuê đồ, đặt cọc, đổi trả) để hiển thị tới khách hàng.
                </p>
                <div className="owner-policies-empty-actions">
                  <button
                    type="button"
                    className="taskbar-add-btn"
                    onClick={handleOpenCreateModal}
                    disabled={isBusy}
                  >
                    <Plus size={15} />
                    <span>Tạo Chính Sách Đầu Tiên</span>
                  </button>
                </div>
              </div>
            ) : (
              /* Danh sách và Trình soạn thảo chính sách */
              <form onSubmit={handleSave}>
                <Row className="g-4">
                  {/* Cột trái: Danh mục các chính sách */}
                  <Col lg={4} md={5}>
                    <PolicyNavList
                      policies={policies}
                      activeId={effectiveActiveId}
                      onSelectId={setActiveId}
                      onOpenCreateModal={handleOpenCreateModal}
                      disabled={isBusy}
                    />
                  </Col>

                  {/* Cột phải: Form biên tập nội dung chính sách đang chọn */}
                  <Col lg={8} md={7}>
                    {activePolicyData ? (
                      <PolicyEditorCard
                        activeId={effectiveActiveId}
                        policyData={activePolicyData}
                        policies={policies}
                        onChangeField={handleFieldChange}
                        onDeletePolicy={handleDeletePolicy}
                        isDeleting={deleting}
                        disabled={isBusy}
                      />
                    ) : null}
                  </Col>
                </Row>

                {/* Thanh tác vụ nổi cuối trang (hiển thị trạng thái thay đổi, Hoàn tác & Lưu) */}
                <PolicyActionBar
                  isDirty={isDirty}
                  saving={saving}
                  disabled={isBusy}
                  onReset={handleReset}
                />
              </form>
            )}
          </div>
        </main>
      </div>

      {/* Modal Tạo Chính Sách Mới */}
      <CreatePolicyModal
        show={showCreateModal}
        onHide={handleCloseCreateModal}
        onCreate={handleCreatePolicy}
        isCreating={creating}
        existingPolicies={policies}
        submitError={createError}
        onClearSubmitError={() => setCreateError('')}
      />

      {/* Thông báo dạng Toast nổi */}
      {toast ? (
        <div className={`owner-policies-toast ${toast.type}`} role="status" aria-live="polite">
          <span>{toast.type === 'success' ? '✓' : toast.type === 'danger' ? '⚠️' : 'ℹ️'}</span>
          <span>{toast.message}</span>
        </div>
      ) : null}
    </div>
  );
}
