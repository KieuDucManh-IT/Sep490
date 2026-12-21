import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import CentralWarehouseSettingsPage from './CentralWarehouseSettingsPage';

/**
 * Trích xuất chuỗi tên vai trò chuẩn hóa từ đối tượng người dùng hiện tại
 */
const roleOf = (user) => String(user?.roleName || user?.Role || user?.role || '');

// Màn thiết lập kho tổng: quản lý kho được sửa, nhân viên kho chỉ xem
// Vai trò khác không có màn ở đây nên quay về trang chủ
export default function InventoryLocationManagementPage() {
  const { user } = useAuth();
  const role = roleOf(user);
  if (/warehouse[\s_-]?manager/i.test(role)) return <CentralWarehouseSettingsPage />;
  if (/warehouse[\s_-]?staff/i.test(role)) return <CentralWarehouseSettingsPage readOnly />;
  return <Navigate to="/" replace />;
}
