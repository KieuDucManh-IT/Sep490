import React from 'react';
import { OrdersMonitoringView } from '../orders';

/**
 * Trang hiển thị danh sách giám sát đơn thuê của chi nhánh
 */
export default function BranchRentalOrdersPage() {
  return <OrdersMonitoringView type="rental" isBranch={true} />;
}
