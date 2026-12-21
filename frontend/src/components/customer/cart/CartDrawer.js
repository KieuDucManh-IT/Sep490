/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-013
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-015
 * @ears .sdd/features/shopping-cart/SPEC.md#NFR-UX-01
 * Haute Couture Offcanvas Cart Drawer (Zero-Emoji, Zero-Native Dialogs)
 */

import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShoppingBag, X, Trash2, Sparkles } from 'lucide-react';
import { useCartStore } from '../../../stores/useCartStore';
import CartItemCard from './CartItemCard';
import CartSummary from './CartSummary';
import ConfirmRemoveModal from './ConfirmRemoveModal';
import './CartDrawer.css';

/**
 * Component ngăn kéo giỏ hàng trượt ngang hiển thị danh sách sản phẩm, tổng tiền và thao tác làm trống giỏ.
 */
export default function CartDrawer() {
  const navigate = useNavigate();
  const { items, isOpen, totalItemCount, closeCart, clearCart, cartError, storageError, hasCorruptStorage, confirmResetCorruptStorage } = useCartStore();
  const [isConfirmClearOpen, setIsConfirmClearOpen] = useState(false);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  const hasItems = items && items.length > 0;

  /**
   * Đóng ngăn kéo giỏ hàng và điều hướng người dùng đến trang danh mục sản phẩm.
   */
  const handleExploreCatalog = () => {
    closeCart();
    navigate('/catalog');
  };

  /**
   * Xóa toàn bộ sản phẩm khỏi giỏ hàng, cập nhật thông báo lỗi nếu thất bại và đóng hộp thoại xác nhận.
   */
  const handleConfirmClear = () => {
    const result = clearCart();
    if (result?.success === false) {
      setActionError(result.errorMessage || 'Không thể làm trống giỏ hàng.');
      return;
    }
    setActionError('');
    setIsConfirmClearOpen(false);
  };

  /**
   * Khôi phục lại dữ liệu giỏ hàng bị lỗi trong bộ nhớ cục bộ và đóng modal xác nhận.
   */
  const handleConfirmReset = () => {
    const result = confirmResetCorruptStorage();
    if (result?.success === false) {
      setActionError(result.errorMessage || 'Không thể xóa dữ liệu giỏ hàng bị lỗi.');
      return;
    }
    setActionError('');
    setIsResetModalOpen(false);
  };

  return (
    <>
      {/* Backdrop Overlay */}
      <div
        className={`vestora-cart-drawer-overlay ${isOpen ? 'is-visible' : ''}`}
        onClick={closeCart}
        aria-hidden="true"
      />

      {/* Offcanvas Drawer */}
      <aside
        className={`vestora-cart-drawer ${isOpen ? 'is-open' : ''}`}
        role="dialog"
        aria-label="Giỏ hàng thời trang Vestora"
        aria-modal="true"
      >
        {/* Drawer Header */}
        <div className="vestora-cart-drawer-header">
          <div className="vestora-cart-drawer-title-group">
            <h3 className="vestora-cart-drawer-title">Giỏ hàng</h3>
            <span className="vestora-cart-item-count-badge" data-testid="cart-badge-count">
              {totalItemCount} món
            </span>
          </div>

          <div className="vestora-cart-drawer-header-actions">
            {hasItems && !hasCorruptStorage && (
              <button
                type="button"
                className="vestora-cart-btn-clear"
                onClick={() => setIsConfirmClearOpen(true)}
                title="Xóa tất cả sản phẩm"
                aria-label="Làm trống giỏ hàng"
              >
                <Trash2 size={13} />
                <span>Làm trống</span>
              </button>
            )}

            <button
              type="button"
              className="vestora-cart-drawer-close-btn"
              onClick={closeCart}
              aria-label="Đóng giỏ hàng"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="vestora-cart-drawer-body">
          {(cartError || storageError || actionError) && <p role="alert">{actionError || storageError || cartError}</p>}
          {hasCorruptStorage && (
            <button type="button" className="vestora-cart-btn-danger" onClick={() => setIsResetModalOpen(true)}>
              Xóa dữ liệu giỏ bị lỗi
            </button>
          )}
          {!hasItems && !hasCorruptStorage ? (
            <div className="vestora-cart-empty-state" data-testid="cart-empty-state">
              <div className="vestora-cart-empty-icon-wrap">
                <ShoppingBag size={34} strokeWidth={1.5} />
              </div>
              <h4 className="vestora-cart-empty-title">Giỏ hàng đang trống</h4>
              <p className="vestora-cart-empty-text">
                Quý khách chưa chọn món đồ nào cho dịp đặc biệt sắp tới của mình.
              </p>
              <button
                type="button"
                className="vestora-cart-empty-cta"
                onClick={handleExploreCatalog}
              >
                <Sparkles size={16} />
                <span>Khám phá bộ sưu tập</span>
              </button>
            </div>
          ) : (
            <div className="vestora-cart-items-list" data-testid="cart-items-list">
              {items.map((item) => (
                <CartItemCard key={item.cartItemId} item={item} />
              ))}
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        {hasItems && (
          <div className="vestora-cart-drawer-footer">
            <CartSummary />
          </div>
        )}
      </aside>

      <ConfirmRemoveModal
        isOpen={isResetModalOpen}
        title="Xóa dữ liệu giỏ bị lỗi"
        message="Dữ liệu giỏ hiện có sẽ bị xóa và không thể khôi phục. Quý khách có muốn tiếp tục?"
        onConfirm={handleConfirmReset}
        onCancel={() => setIsResetModalOpen(false)}
      />
      {/* Modal xác nhận làm trống toàn bộ giỏ */}
      <ConfirmRemoveModal
        isOpen={isConfirmClearOpen}
        title="Làm trống giỏ hàng"
        message="Quý khách có chắc chắn muốn xóa toàn bộ sản phẩm đang có trong giỏ hàng?"
        onConfirm={handleConfirmClear}
        onCancel={() => setIsConfirmClearOpen(false)}
      />
    </>
  );
}
