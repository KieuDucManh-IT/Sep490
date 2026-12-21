import React from 'react';
import WarehouseResourcePage from './WarehouseResourcePage';

/**
 * Trang quản lý danh mục sản phẩm sử dụng bố cục danh mục kho dùng chung
 */
export default function ProductManagementPage() {
  return <WarehouseResourcePage resourceOverride="products" />;
}
