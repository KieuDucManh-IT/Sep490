import { useAuth } from '../../context/AuthContext';
import { quoteCheckout, submitCheckoutGroups, checkoutFingerprint, pendingCheckout, recoverPendingCheckout,
  retryPendingGroup, buildSalePayload } from '../../services/cart/checkoutFlow';
import ConsolidationConfirmModal from '../../components/order/ConsolidationConfirmModal';
import CheckoutBranchPicker from '../../components/customer/cart/CheckoutBranchPicker';
/**
 * Đơn mua: kiểm giá và mức chờ tại chi nhánh khách chọn trước khi mở hộp xác nhận.
 * Khách chọn COD hoặc ví; cửa hàng duyệt sau khi tiếp nhận đơn.
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Wallet, Banknote, ShieldCheck, CheckCircle2, Package, ShoppingBag, Truck } from 'lucide-react';
import CheckoutLayout, { CheckoutAction, CheckoutError, CheckoutSection, CheckoutSummary, CheckoutSwitchBanner } from '../../components/customer/checkout/CheckoutLayout';
import CheckoutProductList from '../../components/customer/checkout/CheckoutProductList';
import CheckoutShippingAddress, { CheckoutBranchSection } from '../../components/customer/checkout/CheckoutShippingAddress';
import HauteCoutureModal from '../../components/HauteCoutureModal';
import { useCartStore } from '../../stores/useCartStore';
import { ORDER_TYPES, MAX_SALE_UNITS, SALE_LIMIT_MESSAGE, saleUnitCount } from '../../services/cart/cartTypes';
import { calculateCartSubtotals, formatCurrencyVND } from '../../services/cart/cartCalculations';
import { createSalesOrder, getSalesOrderByRequestKey, previewSaleCheckout } from '../../services/salesOrderApi';
import { walletRequest } from '../../services/walletApi';

export default function SaleCheckoutPage() {
  const navigate = useNavigate();
  const submissionLock = useRef(false);
  const { user } = useAuth() || {};
  const ownerId = user?._id || user?.id;
  const activeOwner = useRef(ownerId);
  activeOwner.current = ownerId;
  const [selectedBranch, setSelectedBranch] = useState(null);
  const locationId = selectedBranch?.locationId;
  const [createdOrders, setCreatedOrders] = useState([]);
  const [confirmation, setConfirmation] = useState(null);
  const { items } = useCartStore();

  // Danh sách các sản phẩm mua đứt
  const saleItems = useMemo(
    () => (items || []).filter((it) => it.orderType === ORDER_TYPES.SALE),
    [items]
  );
  const rentalItems = useMemo(
    () => (items || []).filter((it) => it.orderType === ORDER_TYPES.RENTAL),
    [items]
  );
  const hasSaleItems = saleItems.length > 0;

  const recovery = pendingCheckout(saleItems);

  // Thông tin ví người dùng
  const [walletBalance, setWalletBalance] = useState(null);
  const [loadingWallet, setLoadingWallet] = useState(true);

  // Biểu mẫu giao hàng
  const touchedFieldsRef = useRef({ receiverName: false, phone: false });
  const seededFieldsRef = useRef({ receiverName: false, phone: false });
  const lastOwnerIdRef = useRef(ownerId);
  const [shippingAddress, setShippingAddress] = useState({
    receiverName: '',
    phone: '',
    street: '',
    ward: '',
    district: '',
    city: '',
    provinceId: null,
    districtId: null,
    wardCode: '',
    isNewAddress: true,
  });

  const handleDivisionsChange = useCallback((divisionData) => {
    setConfirmation(null);
    setShippingAddress((prev) => ({
      ...prev,
      provinceId: divisionData.provinceId,
      city: divisionData.city,
      districtId: divisionData.districtId,
      district: divisionData.district,
      wardCode: divisionData.wardCode,
      ward: divisionData.ward,
      isNewAddress: true,
    }));
  }, []);

  const [note, setNote] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cod'); // 'wallet' | 'cod'

  // Trạng thái submit
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [successOrder, setSuccessOrder] = useState(null);
  const formVersion = JSON.stringify([shippingAddress, paymentMethod, note, locationId]);
  const { provinceId, city, wardCode, ward } = shippingAddress;
  const saleArea = { provinceId: Number(provinceId) || null, city, wardCode: String(wardCode || ''), ward };
  const currentForm = useRef(formVersion);
  currentForm.current = formVersion;

  // Tính tổng tiền mua
  const saleSubtotal = useMemo(() => calculateCartSubtotals(saleItems).saleSubtotal, [saleItems]);
  const grandTotal = saleSubtotal; // Không thu cước giao hàng của khách.

  // Tải số dư ví
  useEffect(() => {
    let isMounted = true;
    async function loadWallet() {
      try {
        setLoadingWallet(true);
        const data = await walletRequest('');
        if (isMounted && data?.wallet) {
          setWalletBalance(Number(data.wallet.availableBalance ?? data.wallet.available) || 0);
        }
      } catch (err) {
        console.warn('Không thể tải số dư ví:', err.message);
      } finally {
        if (isMounted) setLoadingWallet(false);
      }
    }
    loadWallet();
    return () => {
      isMounted = false;
    };
  }, []);

  const handleInputChange = (field, value) => {
    if (field === 'receiverName' || field === 'phone') touchedFieldsRef.current[field] = true;
    setShippingAddress((prev) => ({ ...prev, [field]: value }));
  };

  useEffect(() => {
    if (submissionLock.current || submitting) return;
    if (lastOwnerIdRef.current !== ownerId) {
      lastOwnerIdRef.current = ownerId;
      setSelectedBranch(null);
      setConfirmation(null);
      touchedFieldsRef.current = { receiverName: false, phone: false };
      seededFieldsRef.current = { receiverName: false, phone: false };
      setShippingAddress((prev) => ({ ...prev, receiverName: '', phone: '' }));
    }
    if (!ownerId || !user) return;
    const fullName = typeof user.fullName === 'string' ? user.fullName.trim() : '';
    const phoneValue = user?.information?.[0]?.Phone;
    const phone = typeof phoneValue === 'string' ? phoneValue.trim() : '';
    const seedName = Boolean(fullName && !touchedFieldsRef.current.receiverName && !seededFieldsRef.current.receiverName);
    const seedPhone = Boolean(phone && !touchedFieldsRef.current.phone && !seededFieldsRef.current.phone);
    if (!seedName && !seedPhone) return;
    if (seedName) seededFieldsRef.current.receiverName = true;
    if (seedPhone) seededFieldsRef.current.phone = true;
    setShippingAddress((prev) => ({ ...prev,
      ...(seedName ? { receiverName: fullName } : {}),
      ...(seedPhone ? { phone } : {}),
    }));
  }, [ownerId, user, submitting]);

  const isWalletInsufficient =
    paymentMethod === 'wallet' &&
    walletBalance !== null &&
    walletBalance < grandTotal;

  // Kiểm tra phần mua trước khi gửi.
  const validateItems = useCallback(() => {
    if (saleUnitCount(saleItems) > MAX_SALE_UNITS) return SALE_LIMIT_MESSAGE;
    if (!Number.isSafeInteger(grandTotal) || grandTotal <= 0) return 'Tổng tiền mua không hợp lệ.';
    for (const item of saleItems) {
      if (!item.variantId || !/^[0-9a-fA-F]{24}$/.test(String(item.variantId))) {
        return `Biến thể của sản phẩm "${item.name}" chưa hợp lệ. Vui lòng chọn lại sản phẩm vào giỏ hàng.`;
      }
      const qty = item.quantity;
      if (!Number.isSafeInteger(qty) || qty < 1) {
        return `Số lượng mua của sản phẩm "${item.name}" không hợp lệ.`;
      }
    }
    return '';
  }, [saleItems, grandTotal]);

  const acceptOrder = (group, order) => {
    if (!ownerId || activeOwner.current !== ownerId) throw new Error('Tài khoản đã thay đổi.');
    const result = useCartStore.getState().decrementSubmittedItems(group.items, group.requestKey);
    if (!result.success) throw new Error(result.errorMessage);
    setCreatedOrders(previous => [...previous, order]);
    setSuccessOrder(order);
  };
  const send = group => {
    if (!ownerId || activeOwner.current !== ownerId) throw new Error('Tài khoản đã thay đổi.');
    return createSalesOrder(buildSalePayload(group));
  };
  const snapshotId = () => checkoutFingerprint(useCartStore.getState().refreshSaleSnapshot());
  const handleSubmitOrder = async (e, confirmed = null) => {
    e?.preventDefault();
    if (submissionLock.current || !hasSaleItems) return;
    setValidationError('');
    setSubmitError('');
    if (!ownerId) { setValidationError('Vui lòng đăng nhập trước khi đặt đơn.'); return; }
    // Ưu tiên tra đơn đã gửi trước khi kiểm tra biểu mẫu mới. Chỉ thử lại mã cũ nếu máy chủ báo không có đơn.
    if (recovery) {
      submissionLock.current = true;
      setSubmitting(true);
      try {
        await recoverPendingCheckout(saleItems, getSalesOrderByRequestKey, acceptOrder);
      } catch (error) {
        if (error.status === 404 && error.code === 'ORDER_NOT_FOUND' && activeOwner.current === ownerId) {
          try { await retryPendingGroup(saleItems, send, acceptOrder, { ownerId }); }
          catch (retryError) { setSubmitError(retryError.message); }
        } else setSubmitError(error.message);
      } finally { submissionLock.current = false; setSubmitting(false); }
      return;
    }
    const itemError = validateItems();
    if (itemError) { setValidationError(itemError); return; }

    if (!shippingAddress.receiverName.trim()) {
      setValidationError('Vui lòng nhập họ và tên người nhận hàng');
      return;
    }
    if (!/^[0-9]{10}$/.test(shippingAddress.phone.trim())) {
      setValidationError('Số điện thoại người nhận phải gồm đúng 10 chữ số.');
      return;
    }
    if (!shippingAddress.provinceId) {
      setValidationError('Vui lòng chọn Tỉnh / Thành phố nhận hàng');
      return;
    }
    if (!shippingAddress.wardCode) {
      setValidationError('Vui lòng chọn Phường / Xã nhận hàng');
      return;
    }
    if (!shippingAddress.street.trim()) {
      setValidationError('Vui lòng nhập số nhà, tên đường chi tiết');
      return;
    }

    if (!locationId) {
      setValidationError('Vui lòng chọn chi nhánh tiếp nhận cho đơn mua.');
      return;
    }

    submissionLock.current = true;
    setSubmitting(true);

    try {
      if (confirmed) {
        setConfirmation(null);
        const submit = () => {
          // Không dùng xác nhận cũ nếu khách đổi tài khoản, sửa địa chỉ hoặc thay giỏ ở tab khác.
          if (confirmed.fingerprint !== snapshotId() || confirmed.ownerId !== activeOwner.current || confirmed.formVersion !== currentForm.current) {
            throw new Error('Giỏ hàng hoặc tài khoản đã thay đổi. Vui lòng kiểm tra lại.');
          }
          return submitCheckoutGroups([confirmed.group], send, acceptOrder, { ownerId });
        };
        // Khóa giữa các tab khi trình duyệt hỗ trợ; dấu đang gửi vẫn được kiểm tra trong luồng tạo đơn.
        if (navigator.locks?.request) await navigator.locks.request('vestora-sale-checkout', submit);
        else await submit();
        return;
      }
      const fingerprint = checkoutFingerprint(saleItems);
      const quote = await quoteCheckout(saleItems, { locationId, allowConsolidation: true });
      if (quote.rows.some(row => row.errors?.some(error => error.code === 'ERR_BRANCH_UNAVAILABLE'))) {
        setSelectedBranch(null);
        throw new Error('Chi nhánh không còn hoạt động. Vui lòng chọn lại.');
      }
      if (snapshotId() !== fingerprint) throw new Error('Giỏ hàng đã thay đổi. Vui lòng kiểm tra lại.');
      const applied = useCartStore.getState().applyQuote(quote.rows);
      if (applied && !applied.success) throw new Error(applied.errorMessage);
      if (!quote.valid) throw new Error(quote.errors.join(' '));
      if (quote.changed) throw new Error('Giá đã cập nhật. Vui lòng kiểm tra tổng tiền mới.');
      const group = { orderType: ORDER_TYPES.SALE, items: saleItems, paymentMethod, note: note.trim(),
        locationId, shippingAddress: { ...shippingAddress,
          provinceId: Number(shippingAddress.provinceId), districtId: Number(shippingAddress.districtId) || null,
          wardCode: String(shippingAddress.wardCode) }, expectedTotalAmount: grandTotal };
      const { success, data } = await previewSaleCheckout(buildSalePayload(group));
      if (!success || !/^[0-9a-f]{24}$/i.test(data?.locationId) || !data?.name ||
          !['none', 'consolidation', 'replenishment'].includes(data.waitLevel)) {
        throw new Error('Chưa kiểm tra được khả năng đáp ứng. Vui lòng thử lại.');
      }
      if (snapshotId() !== fingerprint || activeOwner.current !== ownerId || currentForm.current !== formVersion) throw new Error('Thông tin đặt hàng đã thay đổi. Vui lòng kiểm tra lại.');
      if (data.locationId !== locationId) throw new Error('Chi nhánh không khớp với lựa chọn. Vui lòng kiểm tra lại.');
      // Lưu mức chờ khách sắp xác nhận để máy chủ phát hiện nếu tình trạng hàng xấu đi khi gửi.
      setConfirmation({ ownerId, formVersion, fingerprint, branchName: data.name,
        group: { ...group, waitConsent: data.waitLevel } });
    } catch (err) {
      if (err.code === 'ERR_BRANCH_UNAVAILABLE') setSelectedBranch(null);
      setSubmitError(err.message || 'Đặt mua thất bại. Vui lòng thử lại.');
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
    }
  };

  const actionLabel = recovery ? 'Kiểm tra đơn đã gửi' : 'Kiểm tra đơn mua';
  const unitCount = saleUnitCount(saleItems);
  const summary = hasSaleItems && (
    <CheckoutSummary
      title="Thông tin đơn mua"
      label="Thông tin thanh toán đơn mua"
      intro={<><Truck size={16} /> Giao hàng tiêu chuẩn</>}
      rows={[
        { name: `Tiền hàng (${unitCount} sản phẩm)`, value: formatCurrencyVND(saleSubtotal) },
        { name: 'Phí vận chuyển', value: <span className="checkout__free">Miễn phí</span> },
      ]}
      totalLabel="Tổng thanh toán"
      total={grandTotal}
      policy="Thanh toán an toàn & bảo mật tuyệt đối. Kiểm tra hàng trước khi thanh toán (COD)."
    >
      <CheckoutError message={validationError} />
      <CheckoutError message={submitError} />
      <CheckoutAction type="submit" label={actionLabel} disabled={submitting} loading={submitting}>
        <ShieldCheck size={18} />{actionLabel}
      </CheckoutAction>
    </CheckoutSummary>
  );

  const modals = (
    <>
      <ConsolidationConfirmModal
        isOpen={Boolean(confirmation)}
        isRental={false}
        branchName={confirmation?.branchName}
        waitLevel={confirmation?.group.waitConsent}
        amount={formatCurrencyVND(confirmation?.group.expectedTotalAmount || 0)}
        busy={submitting}
        onClose={() => setConfirmation(null)}
        onConfirm={() => handleSubmitOrder(null, confirmation)}
      />

      {/* MODAL XÁC NHẬN ĐƠN MUA THÀNH CÔNG (HAUTE COUTURE) */}
      <HauteCoutureModal
        isOpen={Boolean(successOrder)}
        onClose={() => navigate('/catalog')}
        title={successOrder?.orderStatus === 'requested' ? 'Đã tiếp nhận đơn mua' : 'Thông tin đơn đã gửi'}
        subtitle={`Mã đơn hàng: ${successOrder?.orderCode || ''}`}
      >
        <div className="checkout__success">
          <CheckCircle2 size={20} className="checkout__free" />
          <p>
            {successOrder?.orderStatus === 'requested' ? <>
              Đơn mua đang chờ cửa hàng xác nhận, chưa giữ hàng.
              <span>{successOrder.paymentMethod === 'wallet' ? ' Đã thanh toán qua ví Vestora.' : ' Đơn COD chưa thu tiền.'}</span>
            </> : 'Đã tìm thấy đơn đã gửi. Xem lịch sử đơn mua để kiểm tra trạng thái hiện tại.'}
          </p>
          <div className="checkout__row">
            <span>Tổng số tiền thanh toán:</span>
            <strong>{formatCurrencyVND(successOrder?.totalAmount ?? grandTotal)}</strong>
          </div>
          <button type="button" className="checkout__button" onClick={() => navigate('/rental-orders?tab=sale')}>Xem đơn mua của tôi</button>
          <button type="button" className="checkout__button checkout__button--secondary" onClick={() => navigate('/catalog')}>Tiếp tục mua sắm</button>
        </div>
      </HauteCoutureModal>
    </>
  );

  return (
    <CheckoutLayout title="Xác nhận đơn mua hàng" orderCodes={createdOrders.map(order => order.orderCode || order._id)}
      onSubmit={handleSubmitOrder} noValidate={Boolean(recovery)} summary={summary} modals={modals}>
      <CheckoutSwitchBanner targetType={ORDER_TYPES.RENTAL} count={rentalItems.length} />
      {!hasSaleItems ? (
        <div className="checkout__card checkout__empty">
          <CheckoutError message={submitError} />
          <ShoppingBag size={20} />
          <h2>Không có sản phẩm mua đứt nào trong giỏ hàng</h2>
          <p>Quý khách hiện chưa chọn sản phẩm mua hoặc giỏ hàng đang trống.</p>
          <Link to="/catalog" className="checkout__button"><Package size={16} />Khám phá bộ sưu tập mua</Link>
        </div>
      ) : (
        <>
          <CheckoutProductList items={saleItems} />
          <CheckoutShippingAddress address={shippingAddress} onChange={handleInputChange} onDivisionsChange={handleDivisionsChange} />
          <CheckoutBranchSection note={note} onNoteChange={setNote}>
            {recovery ? <p role="status">Đang chờ kiểm tra đơn đã gửi. Không thể đổi chi nhánh.</p> : (
              <CheckoutBranchPicker
                key={JSON.stringify([ownerId, saleArea, checkoutFingerprint(saleItems)])}
                items={saleItems}
                saleArea={saleArea}
                selectedBranch={selectedBranch}
                disabled={submitting || Boolean(confirmation)}
                onBranchChange={branch => {
                  setSelectedBranch(branch);
                  setConfirmation(null);
                  setValidationError('');
                  setSubmitError('');
                }}
              />
            )}
          </CheckoutBranchSection>
          <CheckoutSection icon={Wallet} title="Phương thức thanh toán">
            <label className="checkout__payment">
              <input type="radio" name="paymentMethod" value="cod" checked={paymentMethod === 'cod'} onChange={() => setPaymentMethod('cod')} />
              <span>
                <strong><Banknote size={18} /> Thanh toán khi nhận hàng (COD)</strong>
                Quý khách thanh toán tiền mặt trực tiếp cho nhân viên giao hàng khi nhận và kiểm tra kiện hàng.
              </span>
            </label>
            <label className="checkout__payment">
              <input type="radio" name="paymentMethod" value="wallet" checked={paymentMethod === 'wallet'} onChange={() => setPaymentMethod('wallet')} />
              <span>
                <strong><Wallet size={18} /> Ví nội bộ Vestora
                  <span className="checkout__accent">{loadingWallet ? 'Đang kiểm tra ví...' : `Số dư: ${formatCurrencyVND(walletBalance || 0)}`}</span>
                </strong>
                Khấu trừ trực tiếp từ số dư khả dụng trong ví Vestora. Giao dịch tức thì, bảo mật tuyệt đối.
              </span>
            </label>
            {isWalletInsufficient && (
              <CheckoutError message={<>Số dư ví không đủ. Quý khách vui lòng <Link to="/wallet" target="_blank" rel="noopener noreferrer">nạp thêm tiền</Link> hoặc chuyển sang thanh toán COD.</>} />
            )}
          </CheckoutSection>
        </>
      )}
    </CheckoutLayout>
  );
}
