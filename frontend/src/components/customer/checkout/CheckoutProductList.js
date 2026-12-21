import React from 'react';
import { AlertTriangle, Calendar, Package } from 'lucide-react';
import { calculateRentalLineTotals, formatCurrencyVND, parseDateOnly } from '../../../services/cart/cartCalculations';
import { saleUnitCount } from '../../../services/cart/cartTypes';
import { CheckoutSection } from './CheckoutLayout';

function RentalPrice({ item }) {
  const row = calculateRentalLineTotals(item.rentalPricePerDay ?? 0, item.depositAmount ?? 0, item.rentalDays || 1, item.quantity);
  const fee = row.ok ? (item.lineRentalFee ?? row.lineRentalFee) : null;
  const deposit = row.ok ? (item.lineDeposit ?? item.depositAmount ?? row.lineDeposit) : null;
  return (
    <>
      <strong>{formatCurrencyVND(fee)}</strong>
      <span>{formatCurrencyVND(item.rentalPricePerDay ?? 0)}/ngày</span>
      {(!row.ok || deposit > 0) && <span className="checkout__accent">Cọc: {formatCurrencyVND(deposit)}</span>}
    </>
  );
}

const rentalDate = value => parseDateOnly(value)?.toLocaleDateString('vi-VN') || '—';

function CheckoutProduct({ item, selection }) {
  // Chỉ đơn thuê cho chọn từng dòng. Đơn mua hiển thị toàn bộ phần mua để khớp với tổng gửi đi.
  const Row = selection ? 'label' : 'div';
  const selected = selection && !selection.unselectedIds.has(item.cartItemId);
  return (
    <Row className="checkout__item">
      {selection && <input type="checkbox" checked={selected} aria-label={`Chọn ${item.name}`}
        onChange={() => selection.toggleItem(item.cartItemId)} />}
      {item.thumbnailImage ? <img className="checkout__image" src={item.thumbnailImage} alt={item.name} />
        : <span className="checkout__image"><Package size={20} /></span>}
      <span className="checkout__item-details">
        <strong>{item.name}</strong>
        <span>{[item.size, item.color].filter(Boolean).join(' / ')}</span>
        <span>Số lượng: {item.quantity}</span>
        {selection && (
          <span className="checkout__dates">
            <Calendar size={14} /> {rentalDate(item.startDate)} → {rentalDate(item.dueDate)}
            {item.rentalDays ? ` (${item.rentalDays} ngày)` : ''}
          </span>
        )}
      </span>
      <span className="checkout__item-price">
        {selection ? <RentalPrice item={item} /> : (
          <>
            <strong>{formatCurrencyVND(item.salePrice * item.quantity)}</strong>
            {item.quantity > 1 && <span>{formatCurrencyVND(item.salePrice)} / cái</span>}
          </>
        )}
      </span>
    </Row>
  );
}

export default function CheckoutProductList({ items, selection }) {
  const title = selection ? `Trang phục thuê (${items.length} sản phẩm)` : `Danh sách sản phẩm mua (${saleUnitCount(items)} sản phẩm)`;
  return (
    <CheckoutSection icon={Package} title={title}>
      {!items.length && <p className="checkout__muted">Giỏ hàng hiện không có sản phẩm thuê nào.</p>}
      {selection && items.length > 0 && (
        <label className="checkout__select-all">
          <input type="checkbox" checked={selection.allSelected} onChange={selection.toggleAll}
            ref={input => { if (input) input.indeterminate = selection.someSelected; }} />
          <span>Chọn tất cả</span>
          <span>Đã chọn {selection.selectedCount}/{items.length}</span>
        </label>
      )}
      {items.map((item, index) => <CheckoutProduct key={item.cartItemId || index} item={item} selection={selection} />)}
      {selection && items.length > 0 && !selection.selectedCount && (
        <div className="checkout__warning"><AlertTriangle size={16} /><span>Vui lòng chọn ít nhất một sản phẩm để tiến hành đặt thuê.</span></div>
      )}
    </CheckoutSection>
  );
}
