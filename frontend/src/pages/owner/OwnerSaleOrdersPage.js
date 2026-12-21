import React from 'react';
import { OrdersMonitoringView } from '../orders';

/**
 * Trang giám sát danh sách đơn bán hàng toàn hệ thống của chủ cửa hàng
 */
export default function OwnerSaleOrdersPage() {
  return <OrdersMonitoringView type="sale" isBranch={false} />;
}
