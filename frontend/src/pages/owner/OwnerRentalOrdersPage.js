import React from 'react';
import { OrdersMonitoringView } from '../orders';

/**
 * Trang quản lý đơn thuê toàn chuỗi cho chủ cửa hàng.
 */
export default function OwnerRentalOrdersPage() {
  return <OrdersMonitoringView type="rental" isBranch={false} />;
}
