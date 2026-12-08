import React, { useState, useEffect, useRef } from 'react';
import {
  Truck,
  Package,
  DollarSign,
  AlertCircle,
  CheckCircle,
  Loader2,
  Store,
  ExternalLink,
  Lock,
  Unlock,
} from 'lucide-react';
import {
  calculateShippingFeeApi,
  createOutboundShipmentApi,
} from '../../services/shippingApi';
import {
  formatCurrency,
  formatDate,
  cleanText,
  autoMatchProvince,
  extractOrderAddressInfo,
  formatShippingError,
  validateVnShippingPhone,
  validateShippingPackageMeasures,
} from './shippingUtils';
import { useAdministrativeDivisions } from './hooks/useAdministrativeDivisions';
import SearchableSelect from '../../components/SearchableSelect';
import '../../styles/ShippingModal.css';

/**
 * [UC-53] Hộp thoại Tạo Vận Đơn Chiều Giao Đi qua GHN (dành cho Branch Manager ở chi tiết đơn bán/đơn thuê).
 * - Gọi API:
 *   + GET /api/shipping/master-data/provinces-new & wards-new/:id (qua useAdministrativeDivisions)
 *   + POST /api/shipping/calculate-fee (tính trước cước phí & ngày giao dự kiến)
 *   + POST /api/shipping/create-outbound (tạo đơn GHN, sinh trackingCode và cập nhật trạng thái giao hàng)
 * - Bước tiếp theo: Khi tạo đơn thành công gọi onSuccess(res.data) rồi đóng modal; nếu GHN quá tải/timeout thì kích hoạt khóa 5 giây.
 */
export default function ShipmentCreateModal({
  show,
  onClose,
  order,
  initialShipment = null,
  orderType = 'rental',
  onSuccess,
}) {
  const shipAddr = order?.shippingAddress || {};
  const prevReceiver = initialShipment?.receiverInfo || {};
  const savedProvId = prevReceiver.provinceId || shipAddr.provinceId || null;
  const savedDistId = prevReceiver.districtId || shipAddr.districtId || null;
  const savedWardCode = String(prevReceiver.wardCode || shipAddr.wardCode || '').trim();
  const savedProvName = String(
    prevReceiver.provinceName || shipAddr.city || shipAddr.province || shipAddr.provinceName || ''
  ).trim();
  const savedWardName = String(
    prevReceiver.wardName || shipAddr.ward || shipAddr.wardName || ''
  ).trim();
  const savedStreet = String(
    prevReceiver.address || shipAddr.street || shipAddr.address || ''
  ).trim();
  const isSavedHanoi = Boolean(
    Number(savedProvId) === 1000000 ||
    Number(savedProvId) === 201 ||
    cleanText(savedProvName).includes('hanoi')
  );
  const isLegacyProv = Boolean(savedProvId && Number(savedProvId) < 1000000);
  const hasLockedSourceAddress = Boolean(
    order &&
    savedProvId &&
    Number(savedProvId) > 0 &&
    savedWardCode &&
    savedWardCode !== 'undefined' &&
    savedWardName &&
    savedStreet &&
    isSavedHanoi &&
    (!isLegacyProv || Number(savedDistId) > 0)
  );
  const [isAddressUnlocked, setIsAddressUnlocked] = useState(false);
  const isAddressLocked = hasLockedSourceAddress && !isAddressUnlocked;

  const {
    provinces,
    wards,
    loadingWards,
    divisionsError,
    provinceId: toProvinceId,
    districtId: toDistrictId,
    wardCode: toWardCode,
    handleProvinceChange,
    handleWardChange,
    resetDivisions,
    reloadDivisions,
  } = useAdministrativeDivisions(Boolean(show && !isAddressLocked));

  // State thông tin người nhận & thông số kiện hàng/COD
  const [toName, setToName] = useState('');
  const [toPhone, setToPhone] = useState('');
  const [toAddress, setToAddress] = useState('');

  const [weight, setWeight] = useState(500);
  const [length, setLength] = useState(30);
  const [width, setWidth] = useState(20);
  const [height, setHeight] = useState(10);
  const [note, setNote] = useState('Cho khách xem hàng không cho thử');
  const [customCod, setCustomCod] = useState('');

  // State tính cước, trạng thái gửi đơn, khóa chống gửi dồn và cảnh báo địa bàn
  const [calculatingFee, setCalculatingFee] = useState(false);
  const [feeResult, setFeeResult] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [outOfScopeWarning, setOutOfScopeWarning] = useState('');
  const autoMatchedRef = useRef(false);
  const submittingRef = useRef(false);
  // Biến đếm tuần tự request tính phí nhằm bỏ qua kết quả phản hồi cũ nếu người dùng bấm tính lại liên tiếp.
  const feeReqSeqRef = useRef(0);
  const addressInputRef = useRef(null);

  // Tự động mở khóa và focus vào ô Số nhà/Tên đường khi GHN báo xung đột địa chỉ nhận hàng.
  const unlockAddressOnConflict = (errLike) => {
    const errCode = String(
      errLike?.code || errLike?.data?.code || errLike?.response?.data?.code || ''
    ).toUpperCase();
    const errMsg = String(errLike?.message || '').toLowerCase();
    const isAddressConflict =
      errCode === 'TO_ADDRESS_CONFLICT' ||
      errCode === 'SEND_WARD_IS_INVALID' ||
      errMsg.includes('to address conflict') ||
      errMsg.includes('địa chỉ nhận hàng bị xung đột trên ghn') ||
      errMsg.includes('không tra cứu được cước phí cho phường/xã nhận hàng');
    if (!isAddressConflict) return;
    setIsAddressUnlocked(true);
    setTimeout(() => addressInputRef.current?.focus(), 0);
  };

  // Xóa kết quả cước tạm và vô hiệu hóa request tính phí đang chờ trước đó.
  const clearFeeResult = () => {
    feeReqSeqRef.current += 1;
    setCalculatingFee(false);
    setFeeResult(null);
  };

  // Xóa thông báo lỗi biểu mẫu khi người dùng sửa lại trường nhập.
  const clearError = () => {
    if (errorMsg) setErrorMsg('');
  };

  // Bộ đếm ngược khóa nút gửi đơn (tránh gửi dồn hoặc kích hoạt giới hạn tốc độ GHN)
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  // 1. Khởi tạo/reset dữ liệu form khi mở modal hoặc đổi đơn (không phụ thuộc provinces để tránh ghi đè input người dùng)
  useEffect(() => {
    if (!show || !order) {
      autoMatchedRef.current = false;
      submittingRef.current = false;
      setIsAddressUnlocked(false);
      clearFeeResult();
      setOutOfScopeWarning('');
      resetDivisions();
      return;
    }

    resetDivisions();
    setIsAddressUnlocked(false);
    setOutOfScopeWarning('');
    submittingRef.current = false;

    const {
      receiverName,
      receiverPhone,
      detailedAddress,
    } = extractOrderAddressInfo(order);

    const prevReceiver = initialShipment?.receiverInfo || {};
    setToName(prevReceiver.name || receiverName);
    setToPhone(prevReceiver.phone || receiverPhone);
    setToAddress(prevReceiver.address || detailedAddress);

    setWeight(initialShipment?.weight ? Number(initialShipment.weight) : 500);
    setLength(initialShipment?.length ? Number(initialShipment.length) : 30);
    setWidth(initialShipment?.width ? Number(initialShipment.width) : 20);
    setHeight(initialShipment?.height ? Number(initialShipment.height) : 10);
    setNote(initialShipment?.note || 'Cho khách xem hàng không cho thử');

    // Tính COD mặc định theo số dư chưa thanh toán (đơn đã thanh toán đủ luôn ép về 0 kể cả khi retry)
    let defaultCod = 0;
    if (order.paymentStatus === 'paid') {
      defaultCod = 0;
    } else if (initialShipment?.codAmount !== undefined) {
      defaultCod = initialShipment.codAmount;
    } else {
      if (orderType === 'sale') {
        defaultCod = Math.max(0, (order.totalAmount || 0) - (order.paidAmount || 0));
      } else {
        const total = (order.rentalFee || 0) + (order.depositAmount || 0);
        defaultCod = Math.max(0, total - (order.paidAmount || 0));
      }
    }
    setCustomCod(String(defaultCod));
    clearFeeResult();
    setErrorMsg('');
    setCooldown(0);
    autoMatchedRef.current = false;
  }, [show, order, initialShipment, orderType, resetDivisions]);

  // 2. Tự động khớp Tỉnh/Thành (Hà Nội) và Phường/Xã 1 lần khi danh mục provinces sẵn sàng (bỏ qua nếu đang khóa chỉ xem 0-fetch)
  useEffect(() => {
    if (!show || !order || isAddressLocked || provinces.length === 0 || autoMatchedRef.current) return;
    autoMatchedRef.current = true;

    const {
      provHint,
      wardHint,
      wardCodeHint,
      provinceIdHint,
      fullAddr,
    } = extractOrderAddressInfo(order);

    const prevReceiver = initialShipment?.receiverInfo || {};
    const finalProvId = prevReceiver.provinceId || provinceIdHint;
    const finalWardCode = prevReceiver.wardCode || wardCodeHint;
    const finalWardHint = prevReceiver.wardName || wardHint;

    let targetProvId = finalProvId ? String(finalProvId) : '';
    let isOutOfScope = false;
    const exists = targetProvId && provinces.some((p) => String(p._id ?? p.ProvinceID) === targetProvId);
    if (!exists) {
      const matchedProv = autoMatchProvince(targetProvId || provHint, fullAddr, provinces);
      if (matchedProv) {
        targetProvId = String(matchedProv._id ?? matchedProv.ProvinceID);
      } else {
        // Cố định Hà Nội để luôn nạp danh sách Phường/Xã Hà Nội cho BM chỉnh lại nếu đơn gốc ngoài phạm vi
        targetProvId = String(provinces[0]._id ?? provinces[0].ProvinceID);
        if (provHint || finalProvId) {
          isOutOfScope = true;
          setOutOfScopeWarning(
            'Địa chỉ đơn hàng nằm ngoài khu vực Hà Nội hoặc chưa xác định được Tỉnh/Thành. Hệ thống hiện chỉ hỗ trợ tạo vận đơn GHN tại Hà Nội.'
          );
        }
      }
    }

    if (targetProvId) {
      if (!isOutOfScope) setOutOfScopeWarning('');
      handleProvinceChange(
        targetProvId,
        isOutOfScope ? '' : finalWardHint,
        isOutOfScope ? '' : finalWardCode,
        isOutOfScope ? '' : fullAddr
      );
    }
  }, [show, order, initialShipment, orderType, isAddressLocked, provinces, handleProvinceChange]);

  // Xóa kết quả cước tạm và cập nhật mã Phường/Xã vừa chọn.
  const onWardSelect = (val) => {
    clearFeeResult();
    clearError();
    handleWardChange(val);
  };

  // Kiểm tra khối lượng và kích thước 3 chiều kiện hàng nằm trong ngưỡng hợp lệ của GHN (gram <= 50.000, cm <= 200).
  const validateMeasureFields = () =>
    validateShippingPackageMeasures({ weight, length, width, height });

  const effectiveProvinceId = isAddressLocked ? String(savedProvId) : toProvinceId;
  const effectiveDistrictId = isAddressLocked ? (savedDistId ? String(savedDistId) : '') : toDistrictId;
  const effectiveWardCode = isAddressLocked ? savedWardCode : toWardCode;

  // Trích xuất tên Tỉnh, tên Phường và cờ địa chỉ 2 cấp GHN v3 (>= 1.000.000) từ lựa chọn hiện tại.
  const getSelectedLocationMeta = () => {
    if (isAddressLocked) {
      return {
        provName: savedProvName || 'Thành phố Hà Nội',
        wardName: savedWardName,
        isNewAddress: !isLegacyProv,
      };
    }
    const selectedProv = provinces.find((p) => String(p._id ?? p.ProvinceID) === String(effectiveProvinceId));
    const selectedWard = wards.find((w) => String(w.WardCode || w._id) === String(effectiveWardCode));
    return {
      provName: selectedProv?.name || selectedProv?.ProvinceName || '',
      wardName: selectedWard?.WardName || selectedWard?.name || selectedWard?.label || '',
      isNewAddress: Number(effectiveProvinceId) >= 1000000,
    };
  };

  /**
   * [UC-53] Tính trước cước phí và thời gian giao dự kiến cho kiện hàng.
   * - Gọi API: POST /api/shipping/calculate-fee (calculateShippingFeeApi).
   * - Cơ chế phức tạp: Dùng feeReqSeqRef kiểm tra phản hồi mới nhất để tránh ghi đè nếu bấm tính phí nhiều lần.
   * - Bước tiếp theo: Lưu { total_fee, expected_delivery_time } vào feeResult để hiển thị trên form.
   */
  const handleCalculateFee = async () => {
    if (!effectiveProvinceId || !effectiveWardCode) {
      setErrorMsg('Vui lòng chọn Tỉnh/Thành và Phường/Xã để tính phí giao hàng.');
      return;
    }
    const measureErr = validateMeasureFields();
    if (measureErr) {
      setErrorMsg(measureErr);
      return;
    }
    setErrorMsg('');
    const reqSeq = ++feeReqSeqRef.current;
    setFeeResult(null);
    setCalculatingFee(true);
    try {
      const { provName, wardName, isNewAddress } = getSelectedLocationMeta();

      const res = await calculateShippingFeeApi({
        orderType,
        orderId: order?._id,
        toProvinceId: Number(effectiveProvinceId),
        toDistrictId: effectiveDistrictId ? Number(effectiveDistrictId) : undefined,
        toWardCode: String(effectiveWardCode || ''),
        toAddress: String(toAddress || '').trim(),
        toProvinceName: provName,
        toWardName: wardName,
        isNewToAddress: isNewAddress,
        weight: Number(weight),
        length: Number(length),
        width: Number(width),
        height: Number(height),
      });

      if (reqSeq !== feeReqSeqRef.current) return;
      if (res?.success && res.data) {
        setFeeResult(res.data);
      } else {
        setFeeResult(null);
        const errPayload = { message: res?.message, status: res?.status, code: res?.code };
        const { msg } = formatShippingError(
          errPayload,
          { defaultMessage: 'Không thể tính phí vận chuyển.' }
        );
        setErrorMsg(msg);
        unlockAddressOnConflict(errPayload);
      }
    } catch (err) {
      if (reqSeq !== feeReqSeqRef.current) return;
      setFeeResult(null);
      const { msg } = formatShippingError(err, { defaultMessage: 'Lỗi khi tính cước phí GHN.' });
      setErrorMsg(msg);
      unlockAddressOnConflict(err);
    } finally {
      if (reqSeq === feeReqSeqRef.current) {
        setCalculatingFee(false);
      }
    }
  };

  /**
   * [UC-53] Kiểm tra hợp lệ địa chỉ/SĐT/kích thước và gửi yêu cầu tạo vận đơn chiều giao đi sang GHN.
   * - Gọi API: POST /api/shipping/create-outbound (createOutboundShipmentApi).
   * - Bước tiếp theo: Nếu thành công gọi onSuccess(res.data) cập nhật UI đơn hàng và đóng modal;
   *   nếu GHN quá tải/timeout thì kích hoạt khóa chống gửi dồn 5 giây qua setCooldown(5).
   */
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || submitting || cooldown > 0) return;
    if (!effectiveProvinceId) {
      setErrorMsg('Vui lòng chọn Tỉnh/Thành phố giao hàng.');
      return;
    }
    if (!effectiveWardCode) {
      setErrorMsg('Vui lòng chọn Phường/Xã giao hàng.');
      return;
    }
    if (!toName.trim()) {
      setErrorMsg('Vui lòng nhập họ tên người nhận.');
      return;
    }
    if (!toPhone.trim()) {
      setErrorMsg('Vui lòng nhập số điện thoại người nhận.');
      return;
    }

    const { valid: phoneValid, cleanPhone, error: phoneError } = validateVnShippingPhone(
      toPhone,
      'Vui lòng nhập số điện thoại nhận hàng.'
    );
    if (!phoneValid) {
      setErrorMsg(phoneError);
      return;
    }

    if (!toAddress.trim()) {
      setErrorMsg('Vui lòng nhập địa chỉ cụ thể.');
      return;
    }
    const measureErr = validateMeasureFields();
    if (measureErr) {
      setErrorMsg(measureErr);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const { provName, wardName, isNewAddress } = getSelectedLocationMeta();

      const payload = {
        orderType,
        orderId: order._id,
        toName: toName.trim(),
        toPhone: cleanPhone,
        toAddress: toAddress.trim(),
        toProvinceId: Number(effectiveProvinceId),
        toDistrictId: effectiveDistrictId ? Number(effectiveDistrictId) : undefined,
        toWardCode: String(effectiveWardCode),
        toProvinceName: provName,
        toWardName: wardName,
        isNewToAddress: isNewAddress,
        weight: Number(weight),
        length: Number(length),
        width: Number(width),
        height: Number(height),
        note: note.trim(),
        customCodAmount: customCod === '' ? undefined : Number(customCod),
      };

      const res = await createOutboundShipmentApi(payload);
      if (res?.success) {
        if (onSuccess) onSuccess(res.data);
        onClose();
      } else {
        const errPayload = { message: res?.message, status: res?.status, code: res?.code };
        const { msg, needCooldown } = formatShippingError(
          errPayload,
          { defaultMessage: 'Tạo vận đơn thất bại.' }
        );
        setErrorMsg(msg);
        unlockAddressOnConflict(errPayload);
        if (needCooldown) setCooldown(5);
      }
    } catch (err) {
      const { msg, needCooldown } = formatShippingError(err, { defaultMessage: 'Tạo vận đơn thất bại.' });
      setErrorMsg(msg);
      unlockAddressOnConflict(err);
      if (needCooldown) setCooldown(5);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!show || !order) return null;

  const shop = order.locationId?.shopId || {};
  const storeName = shop.name || order.locationId?.name || 'Cửa hàng Vestora';
  const storeAddress = shop.address || order.locationId?.address || 'Địa chỉ Cửa hàng';
  const storePhone = shop.phone || order.locationId?.phone || '';
  const storeLat = shop.latitude ?? null;
  const storeLng = shop.longitude ?? null;

  return (
    <div
      className="modal fade show d-block shipping-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shipment-create-modal-title"
      tabIndex="-1"
    >
      <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content border-0 shadow">
          {/* Phần đầu modal: tiêu đề tạo vận đơn GHN và nút đóng */}
          <div className="modal-header bg-light border-bottom">
            <div className="d-flex align-items-center gap-2">
              <div className="p-2 rounded bg-primary text-white">
                <Truck size={18} />
              </div>
              <div>
                <h6 id="shipment-create-modal-title" className="modal-title fw-bold text-dark mb-0">
                  Tạo Vận Đơn Giao Hàng (GHN)
                </h6>
                <small className="text-muted">
                  Đơn hàng: <strong>{order.orderCode}</strong> • {orderType === 'rental' ? 'Đơn thuê đồ' : 'Đơn bán hàng'}
                </small>
              </div>
            </div>
            <button
              type="button"
              className="btn-close"
              aria-label="Đóng"
              onClick={onClose}
              disabled={submitting}
            />
          </div>

          {/* Phần thân modal: cảnh báo đơn hàng, nhập người nhận/địa chỉ, kích thước kiện, tính phí và lưu ý */}
          <div className="modal-body p-4">
            {divisionsError && (
              <div role="alert" className="alert alert-warning py-2 px-3 small d-flex align-items-center justify-content-between gap-2 mb-3">
                <div className="d-flex align-items-center gap-2">
                  <AlertCircle size={16} className="text-warning flex-shrink-0" />
                  <span>{divisionsError}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-warning py-0 px-2 flex-shrink-0"
                  onClick={reloadDivisions}
                >
                  Thử tải lại
                </button>
              </div>
            )}

            {outOfScopeWarning && (
              <div role="alert" className="alert alert-warning py-2 px-3 small d-flex align-items-center gap-2 mb-3">
                <AlertCircle size={16} className="text-warning flex-shrink-0" />
                <span>{outOfScopeWarning}</span>
              </div>
            )}

            {errorMsg && (
              <div role="alert" className="alert alert-danger py-2 px-3 small d-flex align-items-center gap-2 mb-3">
                <AlertCircle size={16} className="text-danger flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} id="shipment-create-form" aria-label="Tạo vận đơn GHN">
              {/* Cửa hàng gửi đồ (Điểm lấy hàng của Shipper) */}
              <div className="mb-3 p-3 bg-light rounded-3 border">
                <div className="d-flex align-items-center justify-content-between mb-2">
                  <div className="small fw-bold text-uppercase text-primary d-flex align-items-center gap-1">
                    <Store size={15} /> 1. Cửa hàng gửi đồ (Shipper tới lấy hàng)
                  </div>
                  {storeLat != null && storeLng != null ? (
                    <a
                      href={`https://www.google.com/maps?q=${storeLat},${storeLng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-outline-primary py-0 px-2 small d-inline-flex align-items-center gap-1"
                      title="Mở Google Maps theo tọa độ GPS"
                    >
                      <ExternalLink size={12} /> Xem vị trí trên bản đồ
                    </a>
                  ) : null}
                </div>
                <div className="row g-2">
                  <div className="col-12 col-md-6">
                    <span className="small text-muted d-block">Cửa hàng phụ trách:</span>
                    <strong className="text-dark small me-1">{storeName}</strong>
                    {storePhone && <span className="d-block small text-muted">Hotline cửa hàng: {storePhone}</span>}
                  </div>
                  <div className="col-12 col-md-6">
                    <span className="small text-muted d-block">Địa chỉ cửa hàng:</span>
                    <span className="text-dark small d-block">{storeAddress}</span>
                    {storeLat != null && storeLng != null && (
                      <span className="small text-muted shipping-fee-sub">
                        📍 Tọa độ GPS: {Number(storeLat).toFixed(4)}, {Number(storeLng).toFixed(4)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Thông tin người nhận */}
              <div className="mb-3">
                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                  <div className="small fw-bold text-uppercase text-muted">
                    2. Thông tin người nhận (Khách hàng)
                  </div>
                  {hasLockedSourceAddress && (
                    isAddressLocked ? (
                      <div className="d-flex align-items-center gap-2">
                        <span className="small text-muted d-inline-flex align-items-center gap-1">
                          <Lock size={12} /> Địa chỉ cố định từ đơn hàng
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-primary py-0 px-2 small d-inline-flex align-items-center gap-1"
                          onClick={() => setIsAddressUnlocked(true)}
                        >
                          <Unlock size={12} /> Mở khóa sửa khẩn cấp
                        </button>
                      </div>
                    ) : (
                      <span className="small text-primary d-inline-flex align-items-center gap-1">
                        <Unlock size={12} /> Đã mở khóa sửa địa chỉ
                      </span>
                    )
                  )}
                </div>
                <div className="row g-2">
                  <div className="col-12 col-md-6">
                    <label htmlFor="shipToName" className="form-label small text-muted mb-1">Họ tên người nhận *</label>
                    <input
                      id="shipToName"
                      type="text"
                      className="form-control form-control-sm"
                      value={toName}
                      onChange={(e) => { setToName(e.target.value); clearError(); }}
                      required
                    />
                  </div>
                  <div className="col-12 col-md-6">
                    <label htmlFor="shipToPhone" className="form-label small text-muted mb-1">Số điện thoại nhận hàng *</label>
                    <input
                      id="shipToPhone"
                      type="text"
                      className="form-control form-control-sm"
                      value={toPhone}
                      onChange={(e) => { setToPhone(e.target.value); clearError(); }}
                      required
                    />
                  </div>

                  {/* Địa giới hành chính: Cấp Tỉnh/Thành cố định Hà Nội và Phường/Xã (Mô hình 2 cấp GHN v3) */}
                  <div className="col-12 col-md-6">
                    <label htmlFor="shipToProvince" className="form-label small text-muted mb-1">Tỉnh / Thành phố *</label>
                    <SearchableSelect
                      id="shipToProvince"
                      options={
                        isAddressLocked
                          ? [{ value: String(savedProvId), label: savedProvName || 'Thành phố Hà Nội', name: savedProvName || 'Thành phố Hà Nội' }]
                          : (provinces.length > 0
                              ? provinces.map((p) => ({
                                  value: String(p._id ?? p.ProvinceID),
                                  label: p.name || p.ProvinceName,
                                  name: p.name || p.ProvinceName,
                                }))
                              : [{ value: '1000000', label: 'Thành phố Hà Nội', name: 'Thành phố Hà Nội' }])
                      }
                      value={String(effectiveProvinceId || '')}
                      onChange={() => {}}
                      placeholder="Thành phố Hà Nội"
                      searchPlaceholder="Thành phố Hà Nội"
                      disabled
                    />
                  </div>
                  <div className="col-12 col-md-6">
                    <label htmlFor="shipToWard" className="form-label small text-muted mb-1">Phường / Xã *</label>
                    <SearchableSelect
                      id="shipToWard"
                      options={
                        isAddressLocked
                          ? [{ value: savedWardCode, label: savedWardName, name: savedWardName }]
                          : wards.map((w) => ({
                              value: String(w.WardCode || w._id),
                              label: w.label || w.WardName || w.name,
                              name: w.WardName || w.name,
                            }))
                      }
                      value={String(effectiveWardCode || '')}
                      onChange={(val) => onWardSelect(val)}
                      placeholder={!effectiveProvinceId ? 'Ngoài phạm vi Hà Nội' : loadingWards ? 'Đang tải danh sách...' : '-- Chọn hoặc gõ tìm Phường / Xã --'}
                      searchPlaceholder="Gõ tên Phường / Xã..."
                      disabled={isAddressLocked || !effectiveProvinceId || loadingWards || wards.length === 0}
                    />
                  </div>

                  <div className="col-12">
                    <label htmlFor="shipToAddress" className="form-label small text-muted mb-1">
                      Số nhà, tên đường chi tiết (chỉ nhập số nhà, ngõ, tên đường — không nhập lại Phường/Quận/Tỉnh) *
                    </label>
                    <input
                      ref={addressInputRef}
                      id="shipToAddress"
                      type="text"
                      className={`form-control form-control-sm${isAddressLocked ? ' bg-light text-muted' : ''}`}
                      value={toAddress}
                      onChange={(e) => {
                        if (isAddressLocked) return;
                        setToAddress(e.target.value);
                        clearFeeResult();
                        clearError();
                      }}
                      placeholder="Chỉ nhập số nhà, ngõ, tên đường — không nhập lại Phường/Quận/Tỉnh"
                      readOnly={isAddressLocked}
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Thông số kiện hàng & Tiền thu hộ COD */}
              <div className="mb-3">
                <div className="small fw-bold text-uppercase text-muted mb-2">
                  <Package size={14} className="me-1 inline" /> 3. Thông số kiện hàng & Tiền thu hộ
                </div>
                <div className="row g-2">
                  <div className="col-6 col-md-3">
                    <label htmlFor="shipWeight" className="form-label small text-muted mb-1">Khối lượng (gram) *</label>
                    <input
                      id="shipWeight"
                      type="number"
                      min="100"
                      max="50000"
                      step="50"
                      className="form-control form-control-sm"
                      value={weight}
                      onChange={(e) => {
                        setWeight(e.target.value);
                        clearFeeResult();
                        clearError();
                      }}
                      required
                    />
                  </div>
                  <div className="col-6 col-md-3">
                    <label htmlFor="shipLength" className="form-label small text-muted mb-1">Dài x Rộng x Cao (cm)</label>
                    <div className="input-group input-group-sm">
                      <input
                        id="shipLength"
                        type="number"
                        min="1"
                        max="200"
                        aria-label="Chiều dài (cm)"
                        className="form-control text-center p-1"
                        value={length}
                        onChange={(e) => { setLength(e.target.value); clearFeeResult(); clearError(); }}
                      />
                      <span className="input-group-text px-1">x</span>
                      <input
                        id="shipWidth"
                        type="number"
                        min="1"
                        max="200"
                        aria-label="Chiều rộng (cm)"
                        className="form-control text-center p-1"
                        value={width}
                        onChange={(e) => { setWidth(e.target.value); clearFeeResult(); clearError(); }}
                      />
                      <span className="input-group-text px-1">x</span>
                      <input
                        id="shipHeight"
                        type="number"
                        min="1"
                        max="200"
                        aria-label="Chiều cao (cm)"
                        className="form-control text-center p-1"
                        value={height}
                        onChange={(e) => { setHeight(e.target.value); clearFeeResult(); clearError(); }}
                      />
                    </div>
                  </div>

                  <div className="col-12 col-md-6">
                    <label htmlFor="shipCustomCod" className="form-label small text-muted mb-1">
                      Tiền thu hộ COD (VND)
                    </label>
                    <div className="input-group input-group-sm">
                      <input
                        id="shipCustomCod"
                        type="number"
                        min="0"
                        className={`form-control${order.paymentStatus === 'paid' ? ' bg-light text-muted' : ''}`}
                        value={customCod}
                        onChange={(e) => {
                          if (order.paymentStatus === 'paid') return;
                          setCustomCod(e.target.value);
                          clearError();
                        }}
                        readOnly={order.paymentStatus === 'paid'}
                        placeholder="0"
                      />
                      <span className="input-group-text">VND</span>
                    </div>
                    <small className="text-muted shipping-fee-sub">
                      {order.paymentStatus === 'paid'
                        ? 'Đơn đã thanh toán đủ — tiền thu hộ COD cố định 0 VND.'
                        : 'Cước ship do Shop thanh toán. COD chỉ thu tiền hàng/cọc còn thiếu.'}
                    </small>
                  </div>

                  <div className="col-12">
                    <label htmlFor="shipNote" className="form-label small text-muted mb-1">Ghi chú cho shipper</label>
                    <input
                      id="shipNote"
                      type="text"
                      className="form-control form-control-sm"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {/* Tra cứu cước phí Preview */}
              <div className="p-3 border rounded-3 bg-light d-flex flex-wrap justify-content-between align-items-center gap-2">
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary d-flex align-items-center gap-1"
                    onClick={handleCalculateFee}
                    disabled={calculatingFee || !effectiveWardCode}
                  >
                    {calculatingFee ? <Loader2 size={14} className="spin" /> : <DollarSign size={14} />}
                    <span>{calculatingFee ? 'Đang tính...' : 'Kiểm tra cước phí'}</span>
                  </button>
                  <span className="small text-muted ms-2">
                    (Dịch vụ chuyển phát Chuẩn của GHN)
                  </span>
                </div>

                {feeResult && (
                  <div className="text-end">
                    <span className="small text-muted d-block">Cước ước tính:</span>
                    <strong className="text-primary fs-6">
                      {formatCurrency(feeResult.total_fee)}
                    </strong>
                    {feeResult.expected_delivery_time && (
                      <div className="text-muted shipping-fee-sub">
                        Giao dự kiến: {formatDate(feeResult.expected_delivery_time)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </form>
          </div>

          {/* Phần chân modal: hiển thị tóm tắt cước phí và nút Hủy / Xác nhận tạo vận đơn */}
          <div className="modal-footer bg-light border-top">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Hủy bỏ
            </button>
            <button
              type="submit"
              form="shipment-create-form"
              className="btn btn-sm btn-primary d-flex align-items-center gap-1"
              disabled={submitting || cooldown > 0}
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="spin" />
                  <span>Đang gửi GHN...</span>
                </>
              ) : cooldown > 0 ? (
                <>
                  <Loader2 size={14} className="spin" />
                  <span>Vui lòng đợi ({cooldown}s)...</span>
                </>
              ) : (
                <>
                  <CheckCircle size={14} />
                  <span>Xác nhận tạo đơn GHN</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
