import { quoteCheckout, groupCheckoutItems, rentalAssessmentGroups, submitCheckoutGroups, checkoutFingerprint, buildRequestPayload, pendingCheckout, retryPendingGroup, recoverPendingCheckout } from '../../services/cart/checkoutFlow';
import CheckoutBranchPicker from '../../components/customer/cart/CheckoutBranchPicker';
/**
 * Đơn thuê: chọn các dòng, kiểm tra theo kỳ và chi nhánh rồi mới xác nhận thanh toán qua ví.
 * Mỗi kỳ thuê có thể trả về một mã yêu cầu riêng.
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Package } from 'lucide-react';
import CheckoutLayout, { CheckoutAction, CheckoutError, CheckoutSummary, CheckoutSwitchBanner } from '../../components/customer/checkout/CheckoutLayout';
import CheckoutProductList from '../../components/customer/checkout/CheckoutProductList';
import CheckoutShippingAddress, { CheckoutBranchSection } from '../../components/customer/checkout/CheckoutShippingAddress';
import { useAuth } from '../../context/AuthContext';
import { useCartStore } from '../../stores/useCartStore';
import { ORDER_TYPES } from '../../services/cart/cartTypes';
import { calculateCartSubtotals, formatCurrencyVND, validateRentalDates } from '../../services/cart/cartCalculations';
import { createRentalRequestApi, checkRentalRequestApi, getRentalRequestByKeyApi } from '../../services/rentalRequestApi';
import { getUserLocation } from '../../utils/userLocation';
import '../../styles/rental-checkout.css';

const formatSuccessAmount = (amount) => new Intl.NumberFormat('vi-VN').format(Number(amount) || 0);

export default function CheckoutPage() {
  const navigate = useNavigate();
  const { user = null, loading: authLoading = false, authError = '' } = useAuth() || {};
  const submissionLock = useRef(false);
  const profileOwnerId = user?._id || user?.id || null;
  const activeOwnerIdRef = useRef(profileOwnerId);
  activeOwnerIdRef.current = profileOwnerId;
  const lastOwnerIdRef = useRef(profileOwnerId);
  const touchedFieldsRef = useRef({ receiverName: false, phone: false });
  const seededFieldsRef = useRef({ receiverName: false, phone: false });
  const [createdOrders, setCreatedOrders] = useState([]);
  const {
    items,
    hasInvalidCalculation,
    hasCorruptStorage,
    cartError,
  } = useCartStore();
  const [selectedBranch, setSelectedBranch] = useState(null);
  const selectedBranchRef = useRef(null);
  const quoteRequestSequence = useRef(0);

  // All rental items from cart (memoized)
  const rentalItems = useMemo(
    () => (items || []).filter((it) => it.orderType === ORDER_TYPES.RENTAL),
    [items]
  );
  const saleItems = useMemo(
    () => (items || []).filter((it) => it.orderType === ORDER_TYPES.SALE),
    [items]
  );

  // Nếu vừa gửi xong phần thuê, giữ màn kết quả dù giỏ chỉ còn hàng mua.
  useEffect(() => {
    if (!submissionLock.current && createdOrders.length === 0 && rentalItems.length === 0 && saleItems.length > 0) {
      navigate('/checkout/sale', { replace: true });
    }
  }, [rentalItems.length, saleItems.length, navigate, createdOrders.length]);

  // Chỉ lưu các dòng bị bỏ chọn để không xóa chúng khỏi giỏ khi gửi những dòng khác.
  const [unselectedIds, setUnselectedIds] = useState(() => new Set());

  const toggleItem = useCallback((cartItemId) => {
    setUnselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cartItemId)) {
        next.delete(cartItemId);
      } else {
        next.add(cartItemId);
      }
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setUnselectedIds((prev) => {
      if (prev.size === 0) {
        // Unselect all
        return new Set(rentalItems.map((it) => it.cartItemId));
      }
      // Select all
      return new Set();
    });
  }, [rentalItems]);

  // Items that will actually be ordered
  const selectedItems = useMemo(
    () => rentalItems.filter((it) => !unselectedIds.has(it.cartItemId)),
    [rentalItems, unselectedIds]
  );

  const selectedCount = selectedItems.length;
  const hasSelectedItems = selectedCount > 0;
  const allSelected = rentalItems.length > 0 && unselectedIds.size === 0;
  const someSelected = unselectedIds.size > 0 && selectedCount > 0;

  const resolvingBranches = false;

  // ── Summary totals for selected items only (explicit safe-integer result gate) ──
  const subtotalCheck = useMemo(() => calculateCartSubtotals(selectedItems), [selectedItems]);
  const hasTotalsError = Boolean(hasInvalidCalculation || hasCorruptStorage || !subtotalCheck.ok);
  const rentalFeeSubtotal = hasTotalsError ? null : subtotalCheck.rentalFeeSubtotal;
  const depositSubtotal = hasTotalsError ? null : subtotalCheck.depositSubtotal;
  const rentalTotal = hasTotalsError
    ? null
    : subtotalCheck.rentalFeeSubtotal + subtotalCheck.depositSubtotal;
  const totalsErrorMessage = hasCorruptStorage
    ? (cartError || 'Dữ liệu giỏ hàng bị lỗi. Vui lòng quay lại giỏ hàng để xử lý.')
    : !subtotalCheck.ok
      ? (subtotalCheck.errorMessage || 'Tổng tiền không hợp lệ hoặc vượt giới hạn an toàn.')
      : (hasInvalidCalculation ? (cartError || 'Tổng tiền không hợp lệ.') : '');

  // Form state
  const [note, setNote] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const activeSubmitSeqRef = useRef(0);
  const [submitError, setSubmitError] = useState('');
  const [validationError, setValidationError] = useState('');
  const [successModal, setSuccessModal] = useState(false);
  const [confirmedOrderId, setConfirmedOrderId] = useState(null);
  const [, setRecoveryVersion] = useState(0);
  const [review, setReview] = useState(null);
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [deliveryRiskAccepted, setDeliveryRiskAccepted] = useState(false);
  const pendingAttempt = useMemo(() => pendingCheckout(rentalItems), [rentalItems]);
  const sendRequestGroup = group => {
    if (!profileOwnerId || activeOwnerIdRef.current !== profileOwnerId) throw new Error('Tài khoản đã thay đổi. Vui lòng đăng nhập lại tài khoản đã xác nhận yêu cầu.');
    return createRentalRequestApi(buildRequestPayload(group, group.requestKey));
  };
  const acceptRequest = (group, request) => {
    const applied = useCartStore.getState().decrementSubmittedItems(group.items, group.requestKey);
    if (!applied.success) throw new Error(applied.errorMessage || 'Chưa thể cập nhật giỏ. Vui lòng tra lại kết quả.');
    setCreatedOrders(previous => [...previous, request]);
    setRecoveryVersion(value => value + 1);
  };
  const retryRequest = async () => {
    if (submissionLock.current || authLoading || authError) return;
    submissionLock.current = true;
    setSubmitting(true);
    setSubmitError('');
    try {
      const requests = await retryPendingGroup(rentalItems, sendRequestGroup, acceptRequest, { ownerId: profileOwnerId });
      setConfirmedOrderId(requests[requests.length - 1]?._id);
      setSubmitError('Đã xác định kết quả nhóm yêu cầu trước. Kiểm tra các sản phẩm còn lại trước khi gửi tiếp.');
    } catch (error) {
      setSubmitError(error.message);
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
      setRecoveryVersion(value => value + 1);
    }
  };
  const recoverRequest = async () => {
    if (submissionLock.current || authLoading || authError) return;
    submissionLock.current = true;
    setSubmitting(true);
    try {
      await recoverPendingCheckout(rentalItems, getRentalRequestByKeyApi, acceptRequest);
      setSubmitError('Đã khôi phục kết quả yêu cầu. Các sản phẩm chưa gửi vẫn được giữ trong giỏ.');
    } catch (error) {
      setSubmitError(error.status === 404 ? 'Chưa tìm thấy yêu cầu đã hoàn tất. Giữ nguyên mã và thử lại yêu cầu cũ; chưa gửi nhu cầu mới.' : error.message);
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
      setRecoveryVersion(value => value + 1);
    }
  };

  // Shipping Address state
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

  const handleAddressChange = (field, value) => {
    if (field === 'receiverName' || field === 'phone') {
      touchedFieldsRef.current[field] = true;
    }
    setShippingAddress((prev) => ({ ...prev, [field]: value }));
  };

  /** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032 */
  useEffect(() => {
    if (submissionLock.current || submitting) return;

    if (lastOwnerIdRef.current !== profileOwnerId) {
      lastOwnerIdRef.current = profileOwnerId;
      touchedFieldsRef.current = { receiverName: false, phone: false };
      seededFieldsRef.current = { receiverName: false, phone: false };
      setShippingAddress((prev) => ({
        ...prev,
        receiverName: '',
        phone: '',
      }));
    }

    if (authLoading || authError || !user) return;

    const rawName = typeof user.fullName === 'string' && user.fullName.trim() !== ''
      ? user.fullName.trim()
      : '';
    const rawPhoneValue = user?.information?.[0]?.Phone;
    const rawPhone = typeof rawPhoneValue === 'string' && rawPhoneValue.trim() !== ''
      ? rawPhoneValue
      : '';

    const shouldSeedName = Boolean(
      rawName && !touchedFieldsRef.current.receiverName && !seededFieldsRef.current.receiverName
    );
    const shouldSeedPhone = Boolean(
      rawPhone && !touchedFieldsRef.current.phone && !seededFieldsRef.current.phone
    );

    if (!shouldSeedName && !shouldSeedPhone) return;

    if (shouldSeedName) seededFieldsRef.current.receiverName = true;
    if (shouldSeedPhone) seededFieldsRef.current.phone = true;

    setShippingAddress((prev) => ({
      ...prev,
      ...(shouldSeedName ? { receiverName: rawName } : {}),
      ...(shouldSeedPhone ? { phone: rawPhone } : {}),
    }));
  }, [user, authLoading, authError, profileOwnerId, submitting]);

  const handleDivisionsChange = useCallback((divisionData) => {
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

  const handleBranchChange = useCallback((branch) => {
    selectedBranchRef.current = branch;
    setSelectedBranch(branch);
    quoteRequestSequence.current += 1;
    if (!submitting) {
      submissionLock.current = false;
      setQuoting(false);
    }
    setValidationError('');
    setSubmitError('');
  }, [submitting]);

  const itemsQuoteKey = useMemo(
    () => checkoutFingerprint(selectedItems, { locationId: selectedBranch?.locationId || '' }),
    [selectedItems, selectedBranch?.locationId]
  );
  // Xác nhận chỉ có giá trị cho đúng người đặt, danh sách món, chi nhánh và thông tin giao hàng đã xem.
  const reviewKey = JSON.stringify([
    selectedItems.map(item => [item.cartItemId, item.variantId, item.quantity, item.orderType, item.startDate, item.dueDate]),
    selectedBranch?.locationId || null, shippingAddress, note, profileOwnerId,
  ]);

  useEffect(() => {
    setReview(null);
    setPaymentConfirmed(false);
    setDeliveryRiskAccepted(false);
    quoteRequestSequence.current += 1;
  }, [reviewKey]);

  useEffect(() => {
    quoteRequestSequence.current += 1;
  }, [itemsQuoteKey, shippingAddress.phone]);

  // Kiểm tra lại lịch của các dòng đã chọn, kể cả khi giỏ được lưu từ ngày trước.
  const validateDates = useCallback(() => {
    for (const item of selectedItems) {
      if (!item.startDate || !item.dueDate) {
        return 'Vui lòng quay lại giỏ hàng để chọn ngày thuê cho tất cả sản phẩm đã chọn.';
      }
      const validation = validateRentalDates(item.startDate, item.dueDate);
      if (!validation.isValid) return validation.errorMessage;
    }
    return '';
  }, [selectedItems]);

  // Validate common rental branch and item variants
  const validateItems = useCallback(() => {
    const commonLocId = selectedBranch?.locationId;
    if (!commonLocId || !/^[0-9a-fA-F]{24}$/.test(String(commonLocId))) {
      return 'Vui lòng chọn chi nhánh tiếp nhận cho đơn thuê.';
    }
    for (const item of selectedItems) {
      if (!item.variantId || !/^[0-9a-fA-F]{24}$/.test(String(item.variantId))) {
        return `Biến thể của sản phẩm "${item.name}" chưa hợp lệ. Vui lòng thêm lại sản phẩm vào giỏ hàng.`;
      }
    }
    return '';
  }, [selectedItems, selectedBranch]);

  // Submit handler
  const handleSubmit = async (stage = 'check') => {
    if (submissionLock.current) return;
    setSubmitError('');
    setValidationError('');

    if (!hasSelectedItems) return;

    if (authLoading) {
      setValidationError('Đang tải thông tin tài khoản, vui lòng thử lại sau giây lát.');
      return;
    }
    if (authError) {
      setValidationError(authError);
      return;
    }

    if (hasTotalsError) {
      setValidationError(totalsErrorMessage || 'Tổng tiền giỏ hàng không hợp lệ.');
      return;
    }

    const dateError = validateDates();
    if (dateError) {
      setValidationError(dateError);
      return;
    }

    const itemError = validateItems();
    if (itemError) {
      setValidationError(itemError);
      return;
    }

    if (!shippingAddress.receiverName.trim()) {
      setValidationError('Vui lòng nhập họ và tên người nhận trang phục.');
      return;
    }
    // Kiểm đúng 10 chữ số sau khi bỏ khoảng trắng ở hai đầu; không lọc theo đầu số.
    if (!/^[0-9]{10}$/.test(shippingAddress.phone.trim())) {
      setValidationError('Số điện thoại người nhận phải gồm đúng 10 chữ số.');
      return;
    }
    if (!shippingAddress.provinceId) {
      setValidationError('Vui lòng chọn Tỉnh/Thành phố nhận trang phục.');
      return;
    }
    if (!shippingAddress.wardCode) {
      setValidationError('Vui lòng chọn Phường/Xã nhận trang phục.');
      return;
    }
    if (!shippingAddress.street.trim()) {
      setValidationError('Vui lòng nhập số nhà, tên đường chi tiết nhận trang phục.');
      return;
    }

    const seq = ++quoteRequestSequence.current;
    activeSubmitSeqRef.current = seq;
    submissionLock.current = true;
    setQuoting(true);
    let paymentStarted = false;

    try {
      const branchId = String(selectedBranch.locationId);
      const snapshot = selectedItems;
      // Báo giá trả về có thể thuộc giỏ hoặc chi nhánh cũ. So lại trước khi áp giá vào giỏ.
      const fingerprint = checkoutFingerprint(snapshot, { locationId: branchId });
      const quote = await quoteCheckout(snapshot, { locationId: branchId });
      if (seq !== quoteRequestSequence.current) return;
      const ids = new Set(snapshot.map(it => it.cartItemId));
      const current = useCartStore.getState().items.filter(it => ids.has(it.cartItemId));
      const latestBranchId = String(selectedBranchRef.current?.locationId || '');
      if (latestBranchId !== branchId || checkoutFingerprint(current, { locationId: latestBranchId }) !== fingerprint) {
        throw new Error('Giỏ hàng hoặc chi nhánh đã thay đổi. Vui lòng kiểm tra và xác nhận lại.');
      }
      const applied = useCartStore.getState().applyQuote(quote.rows);
      if (applied && !applied.success) {
        setValidationError(applied.errorMessage || 'Giá báo không hợp lệ.');
        return;
      }
      if (!quote.valid) { setValidationError(quote.errors.join(' ')); return; }
      if (quote.summary && (!Number.isSafeInteger(quote.summary.grandTotal) || quote.summary.grandTotal < 0)) {
        setValidationError('Tổng tiền báo giá không hợp lệ hoặc vượt giới hạn an toàn.');
        return;
      }
      if (quote.changed) { setValidationError('Giá đã cập nhật. Vui lòng kiểm tra tổng tiền mới và bấm đặt hàng lần nữa để xác nhận.'); return; }
      const groupedItems = groupCheckoutItems(snapshot, true, { locationId: branchId });
      const position = getUserLocation();
      const customerPosition = position?.isExactGps && Number.isFinite(position.latitude) && Number.isFinite(position.longitude)
        ? { latitude: position.latitude, longitude: position.longitude } : undefined;
      const assessment = await checkRentalRequestApi({ locationId: branchId, ...(customerPosition ? { customerPosition } : {}), groups: rentalAssessmentGroups(groupedItems) });
      if (seq !== quoteRequestSequence.current) return;
      if (!assessment?.success || !Array.isArray(assessment.data?.groups) || assessment.data.groups.length !== groupedItems.length ||
          assessment.data.groups.some(group => typeof group.branchEnough !== 'boolean' || typeof group.systemEnough !== 'boolean' || typeof group.deliveryRisk !== 'boolean')) {
        throw new Error('Chưa thể kiểm tra khả năng đáp ứng. Vui lòng thử lại.');
      }
      const deliveryRisk = assessment.data.groups.some(group => group.deliveryRisk);
      // Ngay cả khi khách bấm thanh toán, cảnh báo giao trễ thay đổi thì phải quay lại bước xác nhận.
      if (stage !== 'pay' || !review || review.key !== reviewKey || review.deliveryRisk !== deliveryRisk) {
        setReview({ key: reviewKey, ...assessment.data, deliveryRisk });
        setPaymentConfirmed(false);
        setDeliveryRiskAccepted(false);
        return;
      }
      if (!paymentConfirmed || (deliveryRisk && !deliveryRiskAccepted)) {
        setValidationError('Vui lòng xác nhận số tiền và cảnh báo giao trễ trước khi gửi.');
        return;
      }
      setQuoting(false);
      setSubmitting(true);
      paymentStarted = true;
      // Mỗi yêu cầu chỉ mang tổng phí và cọc của kỳ đó, không gửi tổng cả giỏ cho từng kỳ.
      const groups = groupCheckoutItems(snapshot, true, { locationId: branchId }).map(group => {
        const expectedTotalAmount = group.items.reduce((sum, item) => {
          const price = quote.rows.find(row => row.cartItemId === item.cartItemId)?.authoritative;
          if (!price || !Number.isSafeInteger(price.lineTotal) || !Number.isSafeInteger(price.lineDeposit)) return NaN;
          const next = sum + price.lineTotal + price.lineDeposit;
          return Number.isSafeInteger(next) ? next : NaN;
        }, 0);
        if (!Number.isSafeInteger(expectedTotalAmount) || expectedTotalAmount < 0) {
          throw new Error('Tổng tiền báo giá vượt giới hạn an toàn.');
        }
        return { ...group, expectedTotalAmount, paymentConfirmed: true, deliveryRiskAccepted,
          shippingAddress: { ...shippingAddress }, note: note.trim() };
      });
      const orders = await submitCheckoutGroups(groups, sendRequestGroup, acceptRequest, { ownerId: profileOwnerId });
      setConfirmedOrderId(orders[orders.length - 1]?._id);
      setSuccessModal(true);
    } catch (err) {
      if (!paymentStarted && seq !== quoteRequestSequence.current) return;
      const partial = err.orders?.length ? `Đã gửi và xử lý tiền cho ${err.orders.map(order => order.requestCode || order._id).join(', ')}. Nhóm còn lại chưa hoàn tất. ` : '';
      setSubmitError(partial + (err.message || 'Không thể gửi yêu cầu thuê. Vui lòng thử lại sau.'));
      setReview(null);
      setRecoveryVersion(value => value + 1);
    } finally {
      if (activeSubmitSeqRef.current === seq) {
        submissionLock.current = false;
        setQuoting(false);
        setSubmitting(false);
      }
    }
  };

  const isSubmitDisabled = Boolean(pendingAttempt) || !hasSelectedItems || submitting || quoting || resolvingBranches || authLoading || Boolean(authError) || hasTotalsError;
  const successOrderCodes = createdOrders.map(order => order.requestCode || order._id).filter(Boolean).join(', ');
  const successTotalAmount = createdOrders.reduce(
    (total, order) => total + (Number(order.rentalFee) || 0) + (Number(order.depositAmount) || 0),
    0
  );

  const summary = (
    <CheckoutSummary
      title="Thông tin đặt thuê"
      label="Thông tin thanh toán đơn thuê"
      intro="Kiểm tra khả năng đáp ứng trước khi xác nhận thanh toán qua ví."
      rows={[
        { name: selectedCount < rentalItems.length ? `Phí thuê trang phục (${selectedCount} sản phẩm)` : 'Phí thuê trang phục', value: formatCurrencyVND(rentalFeeSubtotal) },
        { name: 'Tiền cọc bảo đảm', value: <span className="checkout__accent">{formatCurrencyVND(depositSubtotal)}</span> },
      ]}
      totalLabel="Tổng dự tính"
      total={rentalTotal}
      policy="Chỉ giữ hàng sau khi cửa hàng duyệt. Nếu không đáp ứng, hoàn 100% tiền thuê và cọc về ví."
    >
      <CheckoutError message={hasTotalsError && totalsErrorMessage} />
      <CheckoutError message={validationError} />
      <CheckoutError message={submitError} />
      {pendingAttempt && <div className="cart-checkout-progress" role="status">
        <p>Chưa xác định được kết quả lần gửi trước. Không gửi yêu cầu mới cho các sản phẩm này.</p>
        <button type="button" onClick={retryRequest} disabled={submitting || authLoading || Boolean(authError)}>Thử lại yêu cầu cũ</button>
        <button type="button" onClick={recoverRequest} disabled={submitting || authLoading || Boolean(authError)}>Tra kết quả theo mã yêu cầu</button>
        <Link to="/rental-orders?status=pending">Kiểm tra lịch sử yêu cầu</Link>
        <p>Sau khi tải lại trang, dùng tra kết quả để khôi phục. Địa chỉ không được lưu trong trình duyệt.</p>
      </div>}
      {review && <section className="rental-checkout__review" aria-label="Kết quả kiểm tra yêu cầu">
        <div className="rental-checkout__assessment" role="status">
          {review.groups.every(group => group.branchEnough) ? <CheckCircle2 size={18} /> : <Package size={18} />}
          <div><strong>{review.groups.every(group => group.branchEnough) ? 'Chi nhánh có thể đáp ứng' :
            `Chi nhánh ${selectedBranch?.name || 'đã chọn'} hiện chưa đủ số lượng`}</strong>
            <p>{review.groups.every(group => group.branchEnough) ? 'Đủ theo kỳ thuê tại thời điểm kiểm tra. Chưa giữ hàng.' : review.groups.every(group => group.systemEnough)
              ? 'Một số mẫu cần được chuyển từ Kho tổng hoặc chi nhánh khác. Chưa giữ hàng.'
              : 'Nguồn hàng toàn hệ thống hiện chưa đủ cho kỳ thuê này. Bạn có thể chỉnh sửa đơn hoặc gửi yêu cầu để cửa hàng kiểm tra thêm; chưa bảo đảm đáp ứng và chưa giữ hàng.'}</p>
          </div>
        </div>
        {review.suggestions?.length > 0 && <div className="rental-checkout__suggestions"><strong>Đổi sang chi nhánh đủ hàng</strong><p>{review.suggestions[0].distanceKm != null ? 'Chi nhánh đủ hàng gần bạn nhất được xếp đầu tiên.' : 'Các chi nhánh sau đủ theo kỳ thuê; chưa có GPS để xác định nơi gần nhất.'} Chọn để kiểm tra lại trước khi thanh toán.</p>
          {review.suggestions.map(branch => <button key={branch.locationId} type="button" disabled={submitting || Boolean(pendingAttempt)} onClick={() => {
            handleBranchChange({ locationId: branch.locationId, name: branch.name, distanceKm: branch.distanceKm }); setReview(null); setPaymentConfirmed(false); setDeliveryRiskAccepted(false);
          }}><span>Chuyển sang {branch.name}</span><small>{branch.distanceKm != null ? `Khoảng ${branch.distanceKm} km đường chim bay${branch.estimatedMinutes != null ? ` · ${branch.estimatedMinutes} phút di chuyển (ước tính)` : ''}` : 'Chưa xác định khoảng cách'}</small></button>)}
        </div>}
        {review.deliveryRisk && <div className="rental-checkout__risk">
          <p className="rental-checkout__risk-title"><AlertTriangle size={16} />Nếu giữ chi nhánh hiện tại</p>
          <p>Ngày nhận hàng đã gần, đơn có thể giao trễ 1–2 ngày để chờ gom. Nếu cửa hàng không thể đáp ứng, bạn được hoàn 100% tiền thuê và cọc về Ví.</p>
          <label className="rental-checkout__consent"><input type="checkbox" checked={deliveryRiskAccepted} disabled={submitting} onChange={event => setDeliveryRiskAccepted(event.target.checked)} /><span>Tôi chấp nhận rủi ro giao trễ 1–2 ngày</span></label>
        </div>}
        <button className="rental-checkout__text-button" type="button" disabled={submitting || Boolean(pendingAttempt)} onClick={() => navigate('/cart')}>Chỉnh sửa lại đơn hàng</button>
        <label className="rental-checkout__consent rental-checkout__consent--payment"><input type="checkbox" checked={paymentConfirmed} disabled={submitting} onChange={event => setPaymentConfirmed(event.target.checked)} /><span>Tôi xác nhận thanh toán <strong>{formatCurrencyVND(subtotalCheck.grandTotal)}</strong> gồm tiền thuê và cọc qua ví</span></label>
        <CheckoutAction loading={submitting} onClick={() => handleSubmit('pay')}
          disabled={isSubmitDisabled || !paymentConfirmed || (review.deliveryRisk && !deliveryRiskAccepted)}>
          Xác nhận thanh toán và gửi yêu cầu
        </CheckoutAction>
      </section>}
      {!review && (
        <CheckoutAction label="Kiểm tra yêu cầu" disabled={isSubmitDisabled} loading={submitting} onClick={() => handleSubmit('check')}>
          <CheckCircle2 size={18} />
          <span>Kiểm tra yêu cầu{hasSelectedItems && selectedCount < rentalItems.length ? ` (${selectedCount})` : ''}</span>
        </CheckoutAction>
      )}
    </CheckoutSummary>
  );

  const success = successModal && (
    <div className="checkout__overlay" role="dialog" aria-modal="true" aria-labelledby="rental-success-title">
      <div className="checkout__success checkout__card">
        <CheckCircle2 size={20} className="checkout__accent" />
        <h2 id="rental-success-title">Gửi Yêu Cầu Thành Công</h2>
        <p>Yêu cầu thuê đã được gửi thành công. Chúng tôi sẽ liên hệ lại để xác nhận khả năng đáp ứng trong tối đa 24 giờ. Mã yêu cầu: {successOrderCodes || confirmedOrderId || '—'}. Tổng tiền thuê và cọc: {formatSuccessAmount(successTotalAmount)} đồng. Chưa giữ hàng.</p>
        <button type="button" className="checkout__button" onClick={() => navigate('/rental-orders?status=pending')}>Xem Lịch Sử Đơn Thuê</button>
        <button type="button" className="checkout__button checkout__button--secondary" onClick={() => navigate('/catalog')}>Tiếp Tục Khám Phá Bộ Sưu Tập</button>
      </div>
    </div>
  );

  return (
    <CheckoutLayout title="Xác nhận đơn thuê" orderCodes={createdOrders.map(order => order.requestCode || order._id)}
      summary={summary} modals={success}>
      <CheckoutSwitchBanner targetType={ORDER_TYPES.SALE} count={saleItems.length} />
      <CheckoutProductList items={rentalItems}
        selection={{ unselectedIds, toggleItem, toggleAll, selectedCount, allSelected, someSelected }} />
      <CheckoutShippingAddress rental address={shippingAddress} onChange={handleAddressChange}
        onDivisionsChange={handleDivisionsChange} loading={authLoading} error={authError} />
      <CheckoutBranchSection rental note={note} onNoteChange={setNote}>
        {hasSelectedItems ? (
          <CheckoutBranchPicker key={itemsQuoteKey} items={selectedItems} selectedBranch={selectedBranch}
            onBranchChange={handleBranchChange} disabled={submitting} />
        ) : <p className="checkout__muted">Chọn sản phẩm để chọn chi nhánh nhận đơn.</p>}
      </CheckoutBranchSection>
    </CheckoutLayout>
  );
}
