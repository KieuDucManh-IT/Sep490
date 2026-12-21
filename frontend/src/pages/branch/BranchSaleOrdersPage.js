import React from 'react';
import { OrdersMonitoringView } from '../orders';

/**
 * Trang hiển thị danh sách giám sát đơn mua của chi nhánh
 */
export default function BranchSaleOrdersPage() {
  return <OrdersMonitoringView type="sale" isBranch={true} />;
}
