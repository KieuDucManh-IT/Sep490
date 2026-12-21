import { quoteCheckout, groupCheckoutItems, rentalAssessmentGroups, submitCheckoutGroups, checkoutFingerprint, buildRequestPayload, pendingCheckout, retryPendingGroup, recoverPendingCheckout } from '../../services/cart/checkoutFlow';
import CheckoutBranchPicker from '../../components/customer/cart/CheckoutBranchPicker';
/**
 * Checkout Page — Rental-only checkout flow
 * Haute Couture design tokens, zero native dialogs, zero emoji, zero axios.
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  MapPin,
  FileText,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Package,
  Calendar,
  Loader2,
  Square,
  CheckSquare,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import { useAuth } from '../../context/AuthContext';
import { useCartStore } from '../../stores/useCartStore';
import { ORDER_TYPES } from '../../services/cart/cartTypes';
import { calculateCartSubtotals, calculateRentalLineTotals, formatCurrencyVND, validateRentalDates } from '../../services/cart/cartCalculations';
import { createRentalRequestApi, checkRentalRequestApi, getRentalRequestByKeyApi } from '../../services/rentalRequestApi';
import GhnAddressSelector from '../../components/common/GhnAddressSelector';
import { getUserLocation } from '../../utils/userLocation';
import '../../styles/Cart.css';
import '../../styles/rental-checkout.css';

/**
 * Định dạng số tiền hiển thị theo chuẩn phân cách hàng nghìn của Việt Nam
 */
const formatSuccessAmount = (amount) => new Intl.NumberFormat('vi-VN').format(Number(amount) || 0);

/**
 * Trang thanh toán và gửi yêu cầu thuê trang phục theo chi nhánh và địa chỉ giao hàng
 */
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
  const hasSaleItems = saleItems.length > 0;

  // Khi giỏ hàng chỉ có sản phẩm mua đứt -> tự động chuyển sang trang thanh toán mua hàng
  useEffect(() => {
    if (!submissionLock.current && createdOrders.length === 0 && rentalItems.length === 0 && saleItems.length > 0) {
      navigate('/checkout/sale', { replace: true });
    }
  }, [rentalItems.length, saleItems.length, navigate, createdOrders.length]);

  // ── Selection state (using unselectedIds to prevent infinite render loops) ──
  const [unselectedIds, setUnselectedIds] = useState(() => new Set());

  /**
   * Chọn hoặc bỏ chọn một sản phẩm thuê trong danh sách thanh toán
   */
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

  /**
   * Chuyển đổi trạng thái chọn tất cả hoặc bỏ chọn tất cả sản phẩm thuê
   */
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
  /**
   * Kiểm tra tài khoản hiện tại và gửi yêu cầu tạo đơn thuê lên máy chủ theo từng nhóm
   */
  const sendRequestGroup = group => {
    if (!profileOwnerId || activeOwnerIdRef.current !== profileOwnerId) throw new Error('Tài khoản đã thay đổi. Vui lòng đăng nhập lại tài khoản đã xác nhận yêu cầu.');
    return createRentalRequestApi(buildRequestPayload(group, group.requestKey));
  };
  /**
   * Cập nhật giảm số lượng sản phẩm đã gửi trong giỏ hàng và lưu đơn thuê vừa tạo
   */
  const acceptRequest = (group, request) => {
    const applied = useCartStore.getState().decrementSubmittedItems(group.items, group.requestKey);
    if (!applied.success) throw new Error(applied.errorMessage || 'Chưa thể cập nhật giỏ. Vui lòng tra lại kết quả.');
    setCreatedOrders(previous => [...previous, request]);
    setRecoveryVersion(value => value + 1);
  };
  /**
   * Thử gửi lại nhóm yêu cầu thuê đang chờ xử lý để xác định kết quả đơn hàng trước đó
   */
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
  /**
   * Truy vấn máy chủ theo mã định danh để khôi phục kết quả yêu cầu thuê đang chờ
   */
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

  /**
   * Cập nhật giá trị trường địa chỉ giao hàng và đánh dấu trường thông tin người nhận đã chỉnh sửa
   */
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

  /**
   * Cập nhật tỉnh thành, quận huyện và phường xã mới vào biểu mẫu địa chỉ giao hàng
   */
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

  /**
   * Cập nhật chi nhánh được chọn, hủy luồng báo giá cũ và xóa thông báo lỗi hiện tại
   */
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

  // Validate dates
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
    // /bắt đầu regex js/ ^start (03|05|07|09)[0-9]{8}$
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

  // ── Styles ─────────────────────────────────────────────────────────────────
  const styles = {
    pageContainer: {
      backgroundColor: '#faf9f6',
      minHeight: '100vh',
      fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      color: '#27272a',
      paddingBottom: 80,
    },
    headerHero: {
      maxWidth: 1320,
      margin: '0 auto',
      padding: '32px 32px 16px 32px',
    },
    backLink: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      color: '#71717A',
      fontSize: '13px',
      textDecoration: 'none',
      fontWeight: 500,
    },
    titleRow: {
      display: 'flex',
      alignItems: 'baseline',
      gap: 12,
      marginTop: 12,
    },
    mainTitle: {
      fontFamily: "'Newsreader', 'Playfair Display', Georgia, serif",
      fontSize: 38,
      fontWeight: 600,
      color: '#18181b',
      margin: 0,
      letterSpacing: '-0.4px',
    },
    mainGrid: {
      maxWidth: 1320,
      margin: '16px auto 0 auto',
      padding: '0 32px',
      display: 'grid',
      gridTemplateColumns: '1.45fr 0.85fr',
      gap: 36,
      alignItems: 'start',
    },
    card: {
      background: '#FFFFFF',
      borderRadius: 16,
      border: '1px solid #E5E0D8',
      padding: 24,
    },
    stickyCard: {
      background: '#FFFFFF',
      borderRadius: 12,
      border: '1px solid #E5E0D8',
      padding: 24,
      position: 'sticky',
      top: 100,
    },
    sectionTitle: {
      fontFamily: "'Newsreader', 'Playfair Display', Georgia, serif",
      fontSize: 20,
      fontWeight: 600,
      color: '#171717',
      margin: '0 0 18px 0',
      paddingBottom: 14,
      borderBottom: '1px solid #E5E0D8',
      display: 'flex',
      alignItems: 'center',
      gap: 10,
    },
    selectAllBar: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '10px 0 14px 0',
      borderBottom: '1px solid #F4F4F5',
      marginBottom: 4,
      cursor: 'pointer',
      userSelect: 'none',
    },
    selectAllLabel: {
      fontSize: 13,
      fontWeight: 600,
      color: '#3F3F46',
      flex: 1,
    },
    selectCountBadge: {
      fontSize: 12,
      color: '#71717A',
    },
    itemRow: {
      display: 'flex',
      gap: 14,
      padding: '14px 0',
      borderBottom: '1px solid #F4F4F5',
      alignItems: 'center',
      cursor: 'pointer',
      transition: 'background 0.15s ease',
    },
    itemImage: {
      width: 64,
      height: 76,
      borderRadius: 10,
      objectFit: 'cover',
      background: '#F4F4F5',
      flexShrink: 0,
    },
    itemDetails: {
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      gap: 3,
    },
    itemName: {
      fontSize: 14,
      fontWeight: 600,
      color: '#18181b',
      margin: 0,
    },
    itemMeta: {
      fontSize: 12,
      color: '#71717A',
    },
    itemPrice: {
      textAlign: 'right',
      flexShrink: 0,
    },
    warningBanner: {
      background: '#FFFBEB',
      border: '1px solid #FDE68A',
      borderRadius: 10,
      padding: '14px 18px',
      fontSize: 13,
      color: '#92400E',
      lineHeight: 1.6,
      display: 'flex',
      alignItems: 'flex-start',
      gap: 10,
      marginBottom: 18,
    },
    noSelectionBanner: {
      background: '#FFF7ED',
      border: '1px solid #FDBA74',
      borderRadius: 10,
      padding: '12px 16px',
      fontSize: 13,
      color: '#9A3412',
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      marginTop: 14,
    },
    errorBox: {
      background: '#FEF2F2',
      border: '1px solid #FECACA',
      borderRadius: 10,
      padding: '14px 18px',
      fontSize: 13,
      color: '#991B1B',
      lineHeight: 1.6,
      display: 'flex',
      alignItems: 'flex-start',
      gap: 10,
      marginTop: 14,
    },
    label: {
      fontSize: 13,
      fontWeight: 600,
      color: '#3F3F46',
      marginBottom: 8,
      display: 'flex',
      alignItems: 'center',
      gap: 6,
    },
    input: {
      width: '100%',
      padding: '10px 14px',
      borderRadius: '8px',
      border: '1px solid #D4D4D8',
      fontSize: '13.5px',
      color: '#18181b',
      outline: 'none',
      background: '#FFFFFF',
      boxSizing: 'border-box',
    },
    textarea: {
      width: '100%',
      minHeight: 80,
      border: '1px solid #E5E0D8',
      borderRadius: 10,
      padding: '10px 12px',
      fontSize: 13,
      fontFamily: 'inherit',
      color: '#27272a',
      outline: 'none',
      resize: 'vertical',
      background: '#FFFFFF',
      boxSizing: 'border-box',
    },
    paymentBadge: {
      background: '#F0FDF4',
      border: '1px solid #BBF7D0',
      borderRadius: 8,
      padding: '10px 14px',
      fontSize: 13,
      fontWeight: 600,
      color: '#15803D',
      display: 'inline-flex',
      alignItems: 'center',
      gap: 8,
    },
    summaryRow: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      fontSize: 13.5,
      color: '#3F3F46',
      padding: '6px 0',
    },
    summaryTotal: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      borderTop: '1.5px dashed #E5E0D8',
      paddingTop: 14,
      marginTop: 10,
    },
    totalLabel: {
      fontSize: 14,
      fontWeight: 600,
      color: '#171717',
    },
    totalAmount: {
      fontFamily: "'Newsreader', 'Playfair Display', Georgia, serif",
      fontSize: 24,
      fontWeight: 700,
      color: '#171717',
      letterSpacing: '-0.5px',
    },
    submitButton: {
      width: '100%',
      height: 50,
      background: '#171717',
      color: '#F8F7F4',
      border: 'none',
      borderRadius: 12,
      fontSize: 14.5,
      fontWeight: 700,
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      marginTop: 18,
      transition: 'all 0.2s ease',
      boxShadow: '0 4px 14px rgba(23, 23, 23, 0.18)',
    },
    submitButtonDisabled: {
      opacity: 0.5,
      cursor: 'not-allowed',
    },
    trustLine: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      marginTop: 12,
      fontSize: 11,
      color: '#9CA3AF',
    },
  };

  return (
    <div className="rental-checkout" style={styles.pageContainer}>
      <Navbar />
      {createdOrders.length > 0 && <p className="cart-checkout-progress" role="status">Đã tạo thành công: {createdOrders.map(order => order.requestCode || order._id).join(', ')}. Các sản phẩm tương ứng đã được bỏ khỏi giỏ.</p>}

      {/* Page Header */}
      <div className="rental-checkout__header">
        <div style={{ marginBottom: 12 }}>
          <Link to="/cart" className="rental-checkout__back" style={styles.backLink}>
            <ArrowLeft size={16} />
            <span>Quay lại giỏ hàng</span>
          </Link>
        </div>
        <div style={styles.titleRow}>
          <h1 className="rental-checkout__title">Xác nhận đơn thuê</h1>
        </div>
      </div>

      {/* Main Grid */}
      <div className="rental-checkout__layout">
        {/* LEFT COLUMN */}
        <div className="rental-checkout__details">
          {/* Sale items banner */}
          {hasSaleItems && (
            <div style={styles.warningBanner}>
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1, color: '#D97706' }} />
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span>
                  Giỏ hàng của bạn có <strong>{saleItems.length} sản phẩm mua đứt</strong>.
                </span>
                <Link
                  to="/checkout/sale"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 12px',
                    backgroundColor: '#FAF5EE',
                    color: '#96723D',
                    border: '1px solid #C5A880',
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 12.5,
                    textDecoration: 'none',
                  }}
                >
                  <span>Chuyển sang thanh toán đơn mua</span>
                  <ArrowLeft size={14} style={{ transform: 'rotate(180deg)' }} />
                </Link>
              </div>
            </div>
          )}

          {/* Rental Items List */}
          <div style={styles.card}>
            <h3 style={styles.sectionTitle}>
              <Package size={18} style={{ color: '#C5A880' }} />
              Trang phục thuê ({rentalItems.length} sản phẩm)
            </h3>

            {rentalItems.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '32px 16px' }}>
                <Package size={36} color="#A1A1AA" style={{ margin: '0 auto 12px auto' }} />
                <p style={{ fontSize: 14, color: '#71717A', margin: '0 0 16px 0' }}>
                  Giỏ hàng hiện không có sản phẩm thuê nào.
                </p>
                {hasSaleItems && (
                  <Link
                    to="/checkout/sale"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '10px 20px',
                      background: '#171717',
                      color: '#F8F7F4',
                      borderRadius: 8,
                      fontWeight: 600,
                      fontSize: 13.5,
                      textDecoration: 'none',
                    }}
                  >
                    <span>Thanh toán {saleItems.length} sản phẩm mua ngay</span>
                  </Link>
                )}
              </div>
            ) : (
              <>
                {/* Select-all bar */}
                <div style={styles.selectAllBar} onClick={toggleAll}>
                  {allSelected ? (
                    <CheckSquare size={18} color="#C5A880" />
                  ) : someSelected ? (
                    <CheckSquare size={18} color="#D4B896" />
                  ) : (
                    <Square size={18} color="#A1A1AA" />
                  )}
                  <span style={styles.selectAllLabel}>Chọn tất cả</span>
                  <span style={styles.selectCountBadge}>
                    Đã chọn {selectedCount}/{rentalItems.length}
                  </span>
                </div>

                {/* Item rows */}
                {rentalItems.map((item, idx) => {
                  const isSelected = !unselectedIds.has(item.cartItemId);
                  return (
                    <div
                      key={item.cartItemId || idx}
                      className="rental-checkout__item"
                      style={{
                        ...styles.itemRow,
                        ...(idx === rentalItems.length - 1 ? { borderBottom: 'none' } : {}),
                        background: isSelected ? '#FDFCFB' : 'transparent',
                        opacity: isSelected ? 1 : 0.45,
                      }}
                      onClick={() => toggleItem(item.cartItemId)}
                    >
                      {/* Checkbox */}
                      <div style={{ flexShrink: 0 }}>
                        {isSelected ? (
                          <CheckSquare size={18} color="#C5A880" />
                        ) : (
                          <Square size={18} color="#A1A1AA" />
                        )}
                      </div>

                      {/* Thumbnail */}
                      {item.thumbnailImage ? (
                        <img src={item.thumbnailImage} alt={item.name} style={styles.itemImage} />
                      ) : (
                        <div
                          style={{
                            ...styles.itemImage,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Package size={24} color="#D4D4D8" />
                        </div>
                      )}

                      {/* Details */}
                      <div className="rental-checkout__item-details" style={styles.itemDetails}>
                        <p style={styles.itemName}>{item.name}</p>
                        <span style={styles.itemMeta}>
                          {[item.size, item.color].filter(Boolean).join(' / ')}
                          {item.quantity > 1 ? ` — SL: ${item.quantity}` : ''}
                        </span>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: '#52525B',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            marginTop: 2,
                          }}
                        >
                          <Calendar size={12} />
                          {item.startDate
                            ? new Date(item.startDate).toLocaleDateString('vi-VN')
                            : '—'}{' '}
                          →{' '}
                          {item.dueDate
                            ? new Date(item.dueDate).toLocaleDateString('vi-VN')
                            : '—'}
                          {item.rentalDays ? ` (${item.rentalDays} ngày)` : ''}
                        </span>
                      </div>

                      {/* Price */}
                      <div className="rental-checkout__item-price" style={styles.itemPrice}>
                        {(() => {
                          const rowCalc = calculateRentalLineTotals(
                            item.rentalPricePerDay ?? 0,
                            item.depositAmount ?? 0,
                            item.rentalDays || 1,
                            item.quantity
                          );
                          const displayFee = rowCalc.ok ? (item.lineRentalFee ?? rowCalc.lineRentalFee) : null;
                          const displayDeposit = rowCalc.ok ? (item.lineDeposit ?? item.depositAmount ?? rowCalc.lineDeposit) : null;
                          return (
                            <>
                              <div style={{ fontSize: 14, fontWeight: 700, color: '#18181b' }}>
                                {formatCurrencyVND(displayFee)}
                              </div>
                              <div style={{ fontSize: 11, color: '#71717A' }}>
                                {formatCurrencyVND(item.rentalPricePerDay ?? 0)}/ngày
                              </div>
                              {(!rowCalc.ok || (displayDeposit !== null && displayDeposit > 0)) ? (
                                <div style={{ fontSize: 11, color: 'var(--checkout-accent)', fontWeight: 600, marginTop: 2 }}>
                                  Cọc: {formatCurrencyVND(displayDeposit)}
                                </div>
                              ) : null}
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })}

                {/* No item selected warning */}
                {!hasSelectedItems && (
                  <div style={styles.noSelectionBanner}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, color: '#EA580C' }} />
                    <span>Vui lòng chọn ít nhất một sản phẩm để tiến hành đặt thuê.</span>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Shipping Address Form */}
          <div style={styles.card}>
            <h3 style={styles.sectionTitle}>
              <MapPin size={18} style={{ color: '#C5A880' }} />
              Địa chỉ nhận trang phục
            </h3>
            <p style={{ fontSize: 13, color: '#71717A', margin: '-8px 0 16px 0' }}>
              Vestora sẽ giao trang phục đến tận nơi theo địa chỉ này trước ngày bắt đầu thuê.
            </p>

            {authLoading && (
              <div role="status" style={{ fontSize: 13, color: '#71717A', marginBottom: 12 }}>
                Đang tải thông tin người nhận từ hồ sơ...
              </div>
            )}

            {authError && (
              <div role="alert" style={styles.errorBox}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1, color: '#DC2626' }} />
                <span>{authError}</span>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="rental-checkout__contact-fields">
                <div>
                  <label style={styles.label} htmlFor="rental-checkout-name">Họ và tên người nhận *</label>
                  <input
                    id="rental-checkout-name"
                    type="text"
                    required
                    value={shippingAddress.receiverName}
                    onChange={(e) => handleAddressChange('receiverName', e.target.value)}
                    placeholder="Ví dụ: Nguyễn Văn A"
                    style={styles.input}
                  />
                </div>
                <div>
                  <label style={styles.label} htmlFor="rental-checkout-phone">Số điện thoại liên hệ *</label>
                  <input
                    id="rental-checkout-phone"
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    required
                    value={shippingAddress.phone}
                    onChange={(e) => handleAddressChange('phone', e.target.value)}
                    placeholder="Ví dụ: 0912 345 678"
                    style={styles.input}
                  />
                </div>
              </div>

              <GhnAddressSelector
                provinceId={shippingAddress.provinceId}
                districtId={shippingAddress.districtId}
                wardCode={shippingAddress.wardCode}
                onChange={handleDivisionsChange}
                required
              />

              <div>
                <label className="rental-checkout__street-label" htmlFor="rental-checkout-street">
                  Số nhà, tên đường chi tiết <span style={{ fontWeight: 400, color: '#6b7280' }}>(không nhập lại Phường/Quận/Tỉnh)</span> *
                </label>
                <input
                  id="rental-checkout-street"
                  type="text"
                  required
                  value={shippingAddress.street}
                  onChange={(e) => handleAddressChange('street', e.target.value)}
                  placeholder="Chỉ nhập số nhà, ngõ, tên đường — không nhập lại Phường/Quận/Tỉnh"
                  style={styles.input}
                />
              </div>
            </div>
          </div>
          <div style={styles.card}>
            <h3 style={styles.sectionTitle}>
              <MapPin size={18} className="rental-checkout__accent" />
              Chi nhánh tiếp nhận đơn thuê
            </h3>
            {hasSelectedItems ? (
              <CheckoutBranchPicker
                key={itemsQuoteKey}
                items={selectedItems}
                selectedBranch={selectedBranch}
                onBranchChange={handleBranchChange}
                disabled={submitting}
              />
            ) : <p className="rental-checkout__muted">Chọn sản phẩm để chọn chi nhánh nhận đơn.</p>}

            {/* Note */}
            <div className="rental-checkout__note">
              <label style={styles.label} htmlFor="rental-checkout-note">
                <FileText size={14} className="rental-checkout__accent" />
                Ghi chú (tuỳ chọn)
              </label>
              <textarea
                id="rental-checkout-note"
                style={styles.textarea}
                placeholder="Ghi chú thêm cho đơn thuê..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={500}
              />
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN */}
        <aside className="rental-checkout__summary" aria-label="Thông tin thanh toán đơn thuê">
          <div className="rental-checkout__summary-card">
            <h3 style={styles.sectionTitle}>Thông tin đặt thuê</h3>
            <p className="rental-checkout__intro">Kiểm tra khả năng đáp ứng trước khi xác nhận thanh toán qua ví.</p>

            {/* Price Summary */}
            <div style={styles.summaryRow}>
              <span>
                Phí thuê trang phục
                {selectedCount < rentalItems.length && rentalItems.length > 0 && (
                  <span style={{ fontSize: 11, color: '#A1A1AA', marginLeft: 4 }}>
                    ({selectedCount} sản phẩm)
                  </span>
                )}
              </span>
              <strong style={{ color: '#18181b' }}>{formatCurrencyVND(rentalFeeSubtotal)}</strong>
            </div>
            <div style={styles.summaryRow}>
              <span>Tiền cọc bảo đảm</span>
              <strong style={{ color: 'var(--checkout-accent)' }}>{formatCurrencyVND(depositSubtotal)}</strong>
            </div>
            <div style={styles.summaryTotal}>
              <span style={styles.totalLabel}>Tổng dự tính</span>
              <span style={styles.totalAmount}>{formatCurrencyVND(rentalTotal)}</span>
            </div>

            {hasTotalsError && totalsErrorMessage && (
              <div role="alert" style={styles.errorBox}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1, color: '#DC2626' }} />
                <span>{totalsErrorMessage}</span>
              </div>
            )}

            {/* Validation Error */}
            {validationError && (
              <div style={styles.errorBox}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1, color: '#DC2626' }} />
                <span>{validationError}</span>
              </div>
            )}

            {/* Submit Error */}
            {submitError && (
              <div style={styles.errorBox}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1, color: '#DC2626' }} />
                <span>{submitError}</span>
              </div>
            )}

            {pendingAttempt && <div className="cart-checkout-progress" role="status">
              <p>Chưa xác định được kết quả lần gửi trước. Không gửi yêu cầu mới cho các sản phẩm này.</p>
              <button type="button" onClick={retryRequest} disabled={submitting || authLoading || Boolean(authError)}>Thử lại yêu cầu cũ</button>
              <button type="button" onClick={recoverRequest} disabled={submitting || authLoading || Boolean(authError)}>Tra kết quả theo mã yêu cầu</button>
              <Link to="/rental-orders?status=pending">Kiểm tra lịch sử yêu cầu</Link>
              <p>Sau khi tải lại trang, dùng tra kết quả để khôi phục. Địa chỉ không được lưu trong trình duyệt.</p>
            </div>}
            {review && <section className="cart-checkout-review" aria-label="Kết quả kiểm tra yêu cầu">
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
              <button type="button" className="rental-checkout__button cart-checkout-review__pay" disabled={isSubmitDisabled || !paymentConfirmed || (review.deliveryRisk && !deliveryRiskAccepted)} onClick={() => handleSubmit('pay')}>
                {submitting ? <><Loader2 size={18} className="rental-checkout__spinner" />Đang xử lý...</> : 'Xác nhận thanh toán và gửi yêu cầu'}
              </button>
            </section>}
            {/* Submit Button */}
            {!review && <button
              type="button"
              className="rental-checkout__button"
              disabled={isSubmitDisabled}
              onClick={() => handleSubmit('check')}
              aria-label="Kiểm tra yêu cầu"
            >
              {submitting ? (
                <>
                  <Loader2 size={18} className="rental-checkout__spinner" />
                  <span>Đang xử lý...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={18} />
                  <span>
                    Kiểm tra yêu cầu
                    {hasSelectedItems && selectedCount < rentalItems.length
                      ? ` (${selectedCount})`
                      : ''}
                  </span>
                </>
              )}
            </button>}

            {/* Trust line */}
            <div className="rental-checkout__trust">
              <ShieldCheck size={18} />
              <p>Chỉ giữ hàng sau khi cửa hàng duyệt. Nếu không đáp ứng, hoàn 100% tiền thuê và cọc về ví.</p>
            </div>
          </div>
        </aside>
      </div>

      {/* Success Modal */}
      {successModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(23, 23, 23, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: 16,
              border: '1px solid #E5E0D8',
              padding: '36px 32px',
              maxWidth: 480,
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 20px 60px rgba(0, 0, 0, 0.18)',
            }}
          >
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                background: '#FDF8F0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 20px auto',
              }}
            >
              <CheckCircle2 size={36} color="#C5A880" />
            </div>

            <h3
              style={{
                fontFamily: "'Newsreader', 'Playfair Display', Georgia, serif",
                fontSize: 24,
                fontWeight: 600,
                color: '#171717',
                margin: '0 0 10px 0',
              }}
            >
              Gửi Yêu Cầu Thành Công
            </h3>

            <p
              style={{
                fontSize: 14,
                color: '#57534E',
                lineHeight: 1.6,
                margin: '0 0 24px 0',
              }}
            >
              Yêu cầu thuê đã được gửi thành công. Chúng tôi sẽ liên hệ lại để xác nhận khả năng đáp ứng trong tối đa 24 giờ. Mã yêu cầu: {successOrderCodes || confirmedOrderId || '—'}. Tổng tiền thuê và cọc: {formatSuccessAmount(successTotalAmount)} đồng. Chưa giữ hàng.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                onClick={() => navigate('/rental-orders?status=pending')}
                style={{
                  width: '100%',
                  padding: '12px 20px',
                  background: '#171717',
                  color: '#F8F7F4',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'background 0.15s ease',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = '#C5A880'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#171717'; }}
              >
                Xem Lịch Sử Đơn Thuê
              </button>

              <button
                type="button"
                onClick={() => navigate('/catalog')}
                style={{
                  width: '100%',
                  padding: '12px 20px',
                  background: 'transparent',
                  color: '#57534E',
                  border: '1px solid #E5E0D8',
                  borderRadius: 10,
                  fontSize: 14,
                  fontWeight: 500,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = '#171717';
                  e.currentTarget.style.color = '#171717';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = '#E5E0D8';
                  e.currentTarget.style.color = '#57534E';
                }}
              >
                Tiếp Tục Khám Phá Bộ Sưu Tập
              </button>
            </div>
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}
