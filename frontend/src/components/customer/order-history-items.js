import React from 'react';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import './order-history-items.css';

/**
 * Component hiển thị danh sách sản phẩm trong đơn gồm size, màu sắc, số lượng và tổng tiền thuê.
 */
export default function OrderHistoryItems({ items = [], showRentalTotals = false }) {
  if (!items.length) return <p className="order-history-items__empty">Chưa có thông tin sản phẩm.</p>;
  return <ul className="order-history-items" aria-label="Sản phẩm trong đơn">
    {items.map((item, index) => <li key={item._id || `${item.variantId?._id || item.variantId || 'item'}-${index}`}>
      <strong>{item.productName || item.name || item.variantId?.productId?.name || item.variantName || 'Trang phục'}</strong>
      <div className="order-history-items__attributes">
        <span>Size: {item.size || item.variantId?.size || 'Chưa cập nhật'}</span>
        <span>Màu: {item.color || item.variantId?.color || 'Chưa cập nhật'}</span>
        <span>Số lượng: <b>{item.quantity ?? 'Chưa cập nhật'}</b></span>
        {showRentalTotals && item.lineTotal != null && <span>Tiền thuê: {formatCurrencyVND(item.lineTotal)}</span>}
      </div>
    </li>)}
  </ul>;
}
