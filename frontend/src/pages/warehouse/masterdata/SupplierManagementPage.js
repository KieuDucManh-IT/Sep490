import React from 'react';
import WarehouseResourcePage from './WarehouseResourcePage';

/**
 * Trang quản lý danh mục nhà cung cấp sử dụng bố cục danh mục kho dùng chung
 */
export default function SupplierManagementPage() {
  return <WarehouseResourcePage resourceOverride="suppliers" />;
}
