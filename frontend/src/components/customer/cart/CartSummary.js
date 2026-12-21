/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-012
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-016
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-017
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-018
 * Haute Couture Cart Summary Component
 */

import React, { useContext } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowRight, ShieldCheck, ShoppingBag } from 'lucide-react';
import { useCartStore } from '../../../stores/useCartStore';
import { ORDER_TYPES, MAX_SALE_UNITS, SALE_LIMIT_MESSAGE, saleUnitCount } from '../../../services/cart/cartTypes';
import { pendingCheckout } from '../../../services/cart/checkoutFlow';
import { formatCurrencyVND } from '../../../services/cart/cartCalculations';
import { AuthContext } from '../../../context/AuthContext';
import './CartDrawer.css';

/**
 * Component tóm tắt chi phí giỏ hàng gồm phí thuê, tiền cọc, tiền mua và nút chuyển đến thanh toán.
 */
export default function CartSummary({ showViewCartLink = true, onAfterCheckoutClick }) {
  const navigate = useNavigate();
  const {
    items,
    rentalFeeSubtotal,
    depositSubtotal,
    saleSubtotal,
    grandTotal,
    hasInvalidCalculation,
    hasCorruptStorage,
    cartError,
    storageError,
    closeCart,
  } = useCartStore();

  // Kiểm tra trạng thái đăng nhập
  const authState = useContext(AuthContext);
  const isAuthenticated = Boolean(authState?.user);

  const isCartEmpty = !items || items.length === 0;
  const checkoutBlocked = isCartEmpty || hasInvalidCalculation || hasCorruptStorage
    || !Number.isSafeInteger(grandTotal) || grandTotal < 0;

  const hasRentalItems = (items || []).some((it) => it.orderType === ORDER_TYPES.RENTAL);
  const saleItems = (items || []).filter(it => it.orderType === ORDER_TYPES.SALE);
  const hasSaleItems = saleItems.length > 0;
  const saleOverLimit = saleUnitCount(saleItems) > MAX_SALE_UNITS && !pendingCheckout(saleItems);

  /**
   * Đóng giỏ hàng và chuyển sang trang thanh toán nếu hợp lệ, hoặc lưu đường dẫn chờ rồi chuyển trang đăng nhập.
   */
  const navigateToCheckout = (targetUrl) => {
    if (checkoutBlocked) return;

    if (onAfterCheckoutClick) {
      onAfterCheckoutClick();
    }
    closeCart();

    if (isAuthenticated) {
      navigate(targetUrl);
    } else {
      try {
        sessionStorage.setItem('vestora_return_url', targetUrl);
      } catch (e) {
        console.warn('SessionStorage unavailable:', e);
      }
      navigate('/login', { state: { from: targetUrl } });
    }
  };

  /**
   * Điều hướng người dùng sang trang thanh toán cho đơn thuê trang phục.
   */
  const handleRentalCheckout = () => navigateToCheckout('/checkout');
  /**
   * Điều hướng người dùng sang trang thanh toán cho đơn mua thanh lý.
   */
  const handleSaleCheckout = () => navigateToCheckout('/checkout/sale');

  return (
    <div className="vestora-cart-summary">
      {(cartError || storageError) && <p role="alert">{cartError || storageError}</p>}
      {hasRentalItems && <p>Phí thuê và cọc là dự tính. Kiểm tra đơn rồi xác nhận thanh toán qua ví; cửa hàng duyệt mới giữ hàng.</p>}
      {saleOverLimit && <p className="vestora-cart-action-error" role="alert">{SALE_LIMIT_MESSAGE} Vui lòng sửa số lượng mua.</p>}
      {/* 4 financial lines */}
      <div className="vestora-cart-summary-line">
        <span>Phí thuê trang phục</span>
        <strong>{formatCurrencyVND(rentalFeeSubtotal)}</strong>
      </div>

      <div className="vestora-cart-summary-line">
        <div>
          <span>Tiền cọc bảo đảm</span>
          <span className="vestora-cart-summary-label-sub">
            (Được hoàn lại 100% khi hoàn trả nguyên vẹn)
          </span>
        </div>
        <strong style={{ color: '#96723D' }}>{formatCurrencyVND(depositSubtotal)}</strong>
      </div>

      <div className="vestora-cart-summary-line">
        <span>Tiền mua thanh lý</span>
        <strong>{formatCurrencyVND(saleSubtotal)}</strong>
      </div>

      <div className="vestora-cart-summary-line is-total">
        <span>Tổng thanh toán tạm tính</span>
        <strong style={{ fontSize: '18px' }}>{formatCurrencyVND(grandTotal)}</strong>
      </div>

      <div className="vestora-cart-summary-actions">
        {hasRentalItems && hasSaleItems ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
            <button
              type="button"
              className="vestora-cart-btn-checkout"
              onClick={handleRentalCheckout}
              disabled={checkoutBlocked}
              aria-label="Thanh toán đơn thuê"
            >
              <span>Thanh toán đơn thuê</span>
              <ArrowRight size={18} />
            </button>
            <button
              type="button"
              className="vestora-cart-btn-checkout"
              style={{
                backgroundColor: '#FAF5EE',
                color: '#96723D',
                border: '1px solid #C5A880',
              }}
              onClick={handleSaleCheckout}
              disabled={checkoutBlocked || saleOverLimit}
              aria-label="Thanh toán đơn mua"
            >
              <span>Thanh toán đơn mua</span>
              <ShoppingBag size={18} />
            </button>
          </div>
        ) : hasSaleItems ? (
          <button
            type="button"
            className="vestora-cart-btn-checkout"
            onClick={handleSaleCheckout}
            disabled={checkoutBlocked || saleOverLimit}
            aria-label="Tiến hành đặt mua"
          >
            <span>Tiến hành đặt mua</span>
            <ShoppingBag size={18} />
          </button>
        ) : (
          <button
            type="button"
            className="vestora-cart-btn-checkout"
            onClick={handleRentalCheckout}
            disabled={checkoutBlocked}
            aria-label="Tiến hành đặt thuê"
          >
            <span>Tiến hành đặt thuê</span>
            <ArrowRight size={18} />
          </button>
        )}

        {showViewCartLink && (
          <Link
            to="/cart"
            className="vestora-cart-btn-view-page"
            onClick={closeCart}
          >
            Xem giỏ hàng chi tiết
          </Link>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          marginTop: 8,
          fontSize: '11px',
          color: '#9CA3AF',
        }}
      >
        <ShieldCheck size={14} color="#96723D" />
        <span>Giao dịch bảo mật & Miễn phí đổi trả tại cửa hàng</span>
      </div>
    </div>
  );
}
