import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, Loader2, ShieldCheck } from 'lucide-react';
import Navbar from '../../Navbar';
import Footer from '../../Footer';
import { ORDER_TYPES } from '../../../services/cart/cartTypes';
import { formatCurrencyVND } from '../../../services/cart/cartCalculations';
import '../../../styles/Cart.css';
import './checkout.css';

function CheckoutHeader({ title, orderCodes }) {
  return (
    <header className="checkout__header">
      {orderCodes.length > 0 && (
        <p className="cart-checkout-progress" role="status">
          Đã tạo thành công: {orderCodes.join(', ')}. Các sản phẩm tương ứng đã được bỏ khỏi giỏ.
        </p>
      )}
      <Link to="/cart" className="checkout__back"><ArrowLeft size={16} />Quay lại giỏ hàng</Link>
      <h1 className="checkout__title">{title}</h1>
    </header>
  );
}

export default function CheckoutLayout({ title, orderCodes, onSubmit, noValidate, children, summary, modals }) {
  // Đơn mua gửi qua form. Đơn thuê tách nút kiểm tra và xác nhận để phím Enter không tự gửi yêu cầu.
  const Grid = onSubmit ? 'form' : 'div';
  return (
    <div className="checkout">
      <Navbar />
      <main className="checkout__main">
        <CheckoutHeader title={title} orderCodes={orderCodes} />
        {summary ? (
          <Grid className="checkout__layout" onSubmit={onSubmit} noValidate={noValidate}>
            <div className="checkout__details">{children}</div>
            {summary}
          </Grid>
        ) : children}
      </main>
      {modals}
      <Footer />
    </div>
  );
}

export function CheckoutSwitchBanner({ targetType, count }) {
  // Banner chỉ chuyển trang; các món thuộc loại đơn còn lại vẫn nằm trong cùng giỏ.
  if (!count) return null;
  const sale = targetType === ORDER_TYPES.SALE;
  return (
    <div className="checkout__switch">
      <span><AlertTriangle size={18} />Giỏ hàng của bạn có <strong>{count} sản phẩm {sale ? 'mua đứt' : 'thuê'}</strong>.</span>
      <Link className="checkout__switch-link" to={sale ? '/checkout/sale' : '/checkout'}>
        <span>Chuyển sang thanh toán đơn {sale ? 'mua' : 'thuê'}</span><ArrowRight size={14} />
      </Link>
    </div>
  );
}

export function CheckoutSection({ icon: Icon, title, children }) {
  return (
    <section className="checkout__card">
      <h2 className="checkout__heading">{Icon && <Icon size={18} />}{title}</h2>
      {children}
    </section>
  );
}

export function CheckoutError({ message }) {
  return message ? <div className="checkout__error" role="alert"><AlertTriangle size={16} /><span>{message}</span></div> : null;
}

export function CheckoutSummary({ title, label, intro, rows, totalLabel, total, children, policy }) {
  return (
    <aside className="checkout__summary" aria-label={label}>
      <CheckoutSection title={title}>
        {intro && <p className="checkout__muted">{intro}</p>}
        {rows.map(({ name, value }) => (
          <div className="checkout__row" key={name}><span>{name}</span><strong>{value}</strong></div>
        ))}
        <div className="checkout__total"><span>{totalLabel}</span><strong>{formatCurrencyVND(total)}</strong></div>
        {children}
        <div className="checkout__trust"><ShieldCheck size={18} /><p>{policy}</p></div>
      </CheckoutSection>
    </aside>
  );
}

export function CheckoutAction({ type = 'button', label, disabled, loading, onClick, children }) {
  return (
    <button type={type} className="checkout__button" aria-label={label}
      disabled={disabled} onClick={onClick} aria-busy={loading}>
      {loading ? <><Loader2 size={18} className="checkout__spinner" />Đang xử lý...</> : children}
    </button>
  );
}
