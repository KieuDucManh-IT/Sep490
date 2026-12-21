/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-007
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-008
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-009
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-010
 * @ears .sdd/features/shopping-cart/SPEC.md#NFR-UX-01
 * Haute Couture Cart Item Card Component (Zero-Emoji, Zero-Native Dialogs)
 */

import React, { useEffect, useState } from 'react';
import { Clock, ShoppingBag, Calendar, Plus, Minus, Trash2 } from 'lucide-react';
import { useCartStore } from '../../../stores/useCartStore';
import { calculateCartSubtotals, formatCurrencyVND } from '../../../services/cart/cartCalculations';
import ConfirmRemoveModal from './ConfirmRemoveModal';
import RentalDatePickerModal from './RentalDatePickerModal';
import './CartComponents.css';

// Format YYYY-MM-DD sang DD/MM/YYYY
function formatDateDisplay(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('T')[0].split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateStr;
}

/**
 * Component thẻ hiển thị từng sản phẩm trong giỏ hàng kèm nút chỉnh số lượng, ngày thuê và xóa món.
 */
export default function CartItemCard({ item }) {
  const { updateQuantity, updateRentalDates, removeItem, hasCorruptStorage } = useCartStore();

  const [isRemoveModalOpen, setIsRemoveModalOpen] = useState(false);
  const [isDatePickerModalOpen, setIsDatePickerModalOpen] = useState(false);
  const [quantityDraft, setQuantityDraft] = useState(String(item?.quantity ?? ''));
  const [actionError, setActionError] = useState('');
  useEffect(() => { setQuantityDraft(String(item?.quantity ?? '')); }, [item?.quantity]);

  if (!item) return null;

  const isRental = item.orderType === 'rental';
  const totals = calculateCartSubtotals([item]);
  /**
   * Cập nhật số lượng sản phẩm vào store giỏ hàng và đồng bộ lại giá trị nháp nếu có lỗi.
   */
  const applyQuantity = (quantity) => {
    const result = updateQuantity(item.cartItemId, quantity);
    if (!isRental && result?.success === false) {
      const saved = useCartStore.getState().items.find(row => row.cartItemId === item.cartItemId);
      setQuantityDraft(String(saved?.quantity ?? item.quantity));
    }
    setActionError(result?.success === false ? result.errorMessage : '');
    return result;
  };
  /**
   * Kiểm tra số lượng nhập tay, mở modal xóa nếu bằng 0 hoặc áp dụng số lượng nguyên dương hợp lệ.
   */
  const saveQuantityDraft = () => {
    const quantity = Number(quantityDraft);
    if (quantityDraft.trim() !== '' && quantity === 0) {
      setIsRemoveModalOpen(true);
      return;
    }
    if (quantityDraft.trim() === '' || !Number.isSafeInteger(quantity) || quantity < 1) {
      setActionError('Số lượng phải là số nguyên dương trong giới hạn an toàn.');
      return;
    }
    applyQuantity(quantity);
  };

  /**
   * Giảm số lượng sản phẩm đi một hoặc mở modal xác nhận xóa nếu số lượng đang là một.
   */
  const handleDecrement = () => {
    if (item.quantity <= 1) {
      // REQ-CART-008: Chặn giảm về 0, mở modal xác nhận xóa
      setIsRemoveModalOpen(true);
    } else {
      applyQuantity(item.quantity - 1);
    }
  };

  /**
   * Tăng số lượng của sản phẩm hiện tại trong giỏ hàng lên một đơn vị.
   */
  const handleIncrement = () => {
    applyQuantity(item.quantity + 1);
  };

  /**
   * Xóa sản phẩm khỏi giỏ hàng qua store và đóng hộp thoại xác nhận khi thao tác thành công.
   */
  const handleConfirmRemove = () => {
    const result = removeItem(item.cartItemId);
    if (result?.success === false) {
      setActionError(result.errorMessage || 'Không thể xóa sản phẩm khỏi giỏ.');
      return;
    }
    setActionError('');
    setIsRemoveModalOpen(false);
  };

  /**
   * Cập nhật ngày bắt đầu và ngày trả thuê mới vào giỏ hàng rồi đóng modal chọn ngày.
   */
  const handleSaveDates = (startDate, dueDate) => {
    const result = updateRentalDates(item.cartItemId, startDate, dueDate);
    if (result?.success === false) {
      setActionError(result.errorMessage || 'Không thể cập nhật ngày thuê.');
      return;
    }
    setActionError('');
    setIsDatePickerModalOpen(false);
  };

  return (
    <>
      <div className="vestora-cart-item-card" data-testid={`cart-item-${item.cartItemId}`}>
        <img
          src={
            item.thumbnailImage ||
            'https://images.unsplash.com/photo-1539109136881-3be0616acf4b?auto=format&fit=crop&q=80&w=200'
          }
          alt={item.name}
          className="vestora-cart-item-thumbnail"
        />

        <div className="vestora-cart-item-info">
          <div>
            <div className="vestora-cart-item-top">
              <div className="vestora-cart-item-badges">
                {isRental ? (
                  <span className="vestora-cart-badge-rental">
                    <Clock size={11} />
                    Thuê trang phục
                  </span>
                ) : (
                  <span className="vestora-cart-badge-sale">
                    <ShoppingBag size={11} />
                    Mua thanh lý
                  </span>
                )}
              </div>

              <button
                type="button"
                className="vestora-cart-remove-icon-btn"
                title="Xóa sản phẩm"
                aria-label={`Xóa ${item.name} khỏi giỏ`}
                onClick={() => setIsRemoveModalOpen(true)}
                disabled={hasCorruptStorage}
              >
                <Trash2 size={16} />
              </button>
            </div>

            <h4 className="vestora-cart-item-name" title={item.name}>
              {item.name}
            </h4>

            <div className="vestora-cart-item-variant">
              {item.size && <span>Size: <strong>{item.size}</strong></span>}
              {item.color && <span>• Màu: <strong>{item.color}</strong></span>}
              {item.sku && <span>• SKU: {item.sku}</span>}
            </div>

            {isRental && (
              <div className="vestora-cart-item-rental-dates">
                <div className="vestora-cart-item-date-text">
                  <Calendar size={13} color="#96723D" />
                  <span>
                    {formatDateDisplay(item.startDate)} - {formatDateDisplay(item.dueDate)} (
                    <strong>{item.rentalDays} ngày</strong>)
                  </span>
                </div>
                <button
                  type="button"
                  className="vestora-cart-btn-edit-date"
                  onClick={() => setIsDatePickerModalOpen(true)}
                  disabled={hasCorruptStorage}
                >
                  Đổi ngày
                </button>
              </div>
            )}
          </div>

          <div className="vestora-cart-item-bottom">
            <div className="vestora-cart-item-pricing">
              <div className="vestora-cart-item-line-total">
                {totals.ok ? formatCurrencyVND(isRental ? totals.rentalFeeSubtotal : totals.saleSubtotal) : 'Không hợp lệ'}
              </div>
              {isRental && (!totals.ok || totals.depositSubtotal > 0) && (
                <div className="vestora-cart-item-deposit-note">
                  + Cọc: {totals.ok ? formatCurrencyVND(totals.depositSubtotal) : 'Không hợp lệ'} (Hoàn lại)
                </div>
              )}
              {actionError && <p className="vestora-cart-action-error" role="alert">{actionError}</p>}
              {hasCorruptStorage && <p role="alert">Dữ liệu giỏ bị lỗi; các thay đổi đang tạm khóa.</p>}
            </div>

            <div className="vestora-cart-item-controls">
              <div className="vestora-cart-stepper">
                <button
                  type="button"
                  className="vestora-cart-stepper-btn"
                  onClick={handleDecrement}
                  disabled={hasCorruptStorage}
                  aria-label="Giảm số lượng"
                >
                  <Minus size={13} />
                </button>
                <input
                  className="vestora-cart-stepper-value"
                  data-testid="item-quantity"
                  type="text"
                  inputMode="numeric"
                  aria-label={isRental ? 'Số lượng thuê' : 'Số lượng mua'}
                  value={quantityDraft}
                  disabled={hasCorruptStorage}
                  onChange={(event) => setQuantityDraft(event.target.value)}
                  onBlur={saveQuantityDraft}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); saveQuantityDraft(); }
                  }}
                />
                <button
                  type="button"
                  className="vestora-cart-stepper-btn"
                  onClick={handleIncrement}
                  disabled={hasCorruptStorage}
                  aria-label="Tăng số lượng"
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Haute Couture Custom Modals (Zero-Native Dialogs) */}
      <ConfirmRemoveModal
        isOpen={isRemoveModalOpen}
        item={item}
        onConfirm={handleConfirmRemove}
        onCancel={() => setIsRemoveModalOpen(false)}
      />

      {isRental && (
        <RentalDatePickerModal
          isOpen={isDatePickerModalOpen}
          item={item}
          onSave={handleSaveDates}
          onCancel={() => setIsDatePickerModalOpen(false)}
        />
      )}
    </>
  );
}
