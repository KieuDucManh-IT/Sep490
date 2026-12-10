import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  getBranchesListApi,
  getBranchManagersApi,
  assignBranchManagerApi,
  toggleSuspendShopApi,
  deleteBranchApi,
} from '../../../../services/shopApi';
import { cleanName } from '../utils/branchHelpers';

/**
 * [UC-13] Hook quản lý dữ liệu mạng lưới chi nhánh, lọc/thống kê và bổ nhiệm Quản lý cho chi nhánh mới tạo.
 */
export function useBranchesData() {
  const [branches, setBranches] = useState([]);
  const [managers, setManagers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCity, setSelectedCity] = useState('ALL');
  const [selectedStatus, setSelectedStatus] = useState('ALL');

  /**
   * [UC-13] Hiển thị thông báo Toast và tự động ẩn sau 3,5 giây (hủy timer cũ nếu có).
   */
  const showToast = useCallback((message, type = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ message, type });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  /**
   * [UC-13] Gọi song song API lấy danh sách chi nhánh và danh sách Quản lý chi nhánh đủ điều kiện bổ nhiệm.
   * - Gọi API: GET /api/shops (getBranchesListApi) và GET /api/shops/managers (getBranchManagersApi).
   * - Bước tiếp theo: Lọc chặt chỉ giữ role branchmanager, sắp xếp chi nhánh và lưu vào state.
   */
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [branchesResponse, managersResponse] = await Promise.all([
        getBranchesListApi({ limit: 100 }),
        getBranchManagersApi().catch(() => ({ success: true, data: [] })),
      ]);

      const branchList = (branchesResponse?.success && Array.isArray(branchesResponse.data))
        ? branchesResponse.data
        : [];
      setBranches(branchList);

      // Lọc nghiêm ngặt: Chỉ những tài khoản có vai trò Branch Manager mới hiển thị để bổ nhiệm
      if (managersResponse?.success && Array.isArray(managersResponse.data)) {
        const branchManagersOnly = managersResponse.data.filter((manager) => {
          const roleNormalized = String(manager?.Role || manager?.role || '')
            .trim()
            .toLowerCase()
            .replace(/[\s_-]/g, '');

          const isManagerRole = roleNormalized === 'branchmanager';
          const isNotCustomer = roleNormalized !== 'customer';

          return isManagerRole && isNotCustomer;
        });

        setManagers(branchManagersOnly);
      }
    } catch (err) {
      showToast(err.message || 'Không thể tải dữ liệu chi nhánh.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  /**
   * [UC-13] Lọc danh sách chi nhánh theo từ khóa (tên, địa chỉ, SĐT, quản lý), Tỉnh/Thành và trạng thái;
   * sắp xếp theo thứ tự thành lập từ cũ đến mới.
   */
  const filteredBranches = useMemo(() => {
    const matched = branches.filter((branch) => {
      if (selectedStatus !== 'ALL' && branch.status !== selectedStatus) {
        return false;
      }

      if (selectedCity !== 'ALL') {
        const branchCity = (branch.city || '').toLowerCase();
        const filterCity = selectedCity.toLowerCase();
        const rawMatched = branchCity.includes(filterCity) || filterCity.includes(branchCity);
        const normalizedBranchCity = cleanName(branch.city || '');
        const normalizedFilterCity = cleanName(selectedCity);
        const cleanMatched =
          Boolean(normalizedBranchCity && normalizedFilterCity) &&
          (normalizedBranchCity.includes(normalizedFilterCity) ||
            normalizedFilterCity.includes(normalizedBranchCity));
        if (!rawMatched && !cleanMatched) {
          return false;
        }
      }

      const cleanTerm = searchTerm.trim().toLowerCase();
      if (cleanTerm.length > 0) {
        const nameMatched = (branch.name || '').toLowerCase().includes(cleanTerm);
        const addressMatched = (branch.address || '').toLowerCase().includes(cleanTerm);
        const phoneMatched = (branch.phone || '').toLowerCase().includes(cleanTerm);

        const managerName = (branch.managerId?.FullName || '').toLowerCase();
        const managerEmail = (branch.managerId?.Email || '').toLowerCase();
        const managerMatched = managerName.includes(cleanTerm) || managerEmail.includes(cleanTerm);

        if (!nameMatched && !addressMatched && !phoneMatched && !managerMatched) {
          return false;
        }
      }

      return true;
    });

    // Các chi nhánh được hiển thị theo thứ tự từ cũ đến mới (ngày thành lập tăng dần).
    return matched.sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime();
      const timeB = new Date(b.createdAt || 0).getTime();

      if (timeA === timeB) {
        return String(a._id || '').localeCompare(String(b._id || ''));
      }

      return timeA - timeB;
    });
  }, [branches, selectedStatus, selectedCity, searchTerm]);

  /**
   * [UC-13] Tính toán thống kê nhanh toàn mạng lưới chi nhánh: tổng số, đang hoạt động, tạm ngưng và số cơ sở đã có quản lý.
   */
  const branchStats = useMemo(() => {
    const total = branches.length;
    const active = branches.filter((b) => b.status === 'ACTIVE').length;
    const mapped = branches.filter((b) => b.latitude != null && b.longitude != null).length;
    const staffed = branches.filter((b) => Boolean(b.managerId)).length;

    return { total, active, mapped, staffed };
  }, [branches]);

  /**
   * [UC-13] Bổ nhiệm Quản lý cho chi nhánh chưa có người phụ trách.
   * - Gọi API: PATCH /api/shops/:id/manager (assignBranchManagerApi).
   */
  const handleAssignManager = useCallback(async (branchId, managerId) => {
    if (!branchId || !managerId) return false;

    try {
      const response = await assignBranchManagerApi(branchId, managerId);
      if (response?.success) {
        showToast(response.message || 'Bổ nhiệm Quản lý chi nhánh thành công!', 'success');
        await loadData();
        return true;
      }
      throw new Error(response?.message || 'Không thể bổ nhiệm Quản lý chi nhánh.');
    } catch (err) {
      showToast(err.message || 'Lỗi khi bổ nhiệm Quản lý chi nhánh.', 'warning');
      return false;
    }
  }, [loadData, showToast]);

  /**
   * [UC-13] Tạm ngưng hoặc kích hoạt lại hoạt động của chi nhánh (ACTIVE <-> SUSPENDED).
   * - Gọi API: PUT /api/shops/:id/toggle-suspend (toggleSuspendShopApi).
   */
  const handleToggleSuspend = useCallback(async (branch) => {
    if (!branch?._id) return false;

    try {
      const response = await toggleSuspendShopApi(branch._id);
      if (response?.success) {
        showToast(response.message || 'Cập nhật trạng thái chi nhánh thành công!', 'success');
        await loadData();
        return true;
      }
      throw new Error(response?.message || 'Không thể thay đổi trạng thái chi nhánh.');
    } catch (err) {
      showToast(err.message || 'Lỗi khi thay đổi trạng thái chi nhánh.', 'warning');
      return false;
    }
  }, [loadData, showToast]);

  /**
   * [UC-13] Xóa mềm chi nhánh (bảo vệ tối thiểu 1 cơ sở trên toàn chuỗi).
   * - Gọi API: DELETE /api/shops/:id (deleteBranchApi).
   */
  const handleDeleteBranch = useCallback(async (branchId) => {
    if (!branchId) return false;

    try {
      const response = await deleteBranchApi(branchId);
      if (response?.success) {
        showToast(response.message || 'Đã xóa chi nhánh thành công!', 'success');
        await loadData();
        return true;
      }
      throw new Error(response?.message || 'Không thể xóa chi nhánh.');
    } catch (err) {
      showToast(err.message || 'Lỗi khi xóa chi nhánh.', 'warning');
      return false;
    }
  }, [loadData, showToast]);

  return {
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
  };
}
