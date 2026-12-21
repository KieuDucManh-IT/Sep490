/* global BigInt */
import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
} from 'react';

import {
  RotateCcw,
  Package,
  AlertCircle,
  CheckCircle,
  Loader2,
  Store,
  ExternalLink,
} from 'lucide-react';

import { createReturnShipmentApi } from '../../services/shippingApi';

import {
  autoMatchProvince,
  extractOrderAddressInfo,
  formatShippingError,
  validateVnShippingPhone,
  validateShippingPackageMeasures,
} from './shippingUtils';

import { useAdministrativeDivisions } from './hooks/useAdministrativeDivisions';
import SearchableSelect from '../../components/SearchableSelect';
import SalesInventoryFields from './SalesInventoryFields';
import '../../styles/ShippingModal.css';
import { Modal as ReturnFlowModal } from 'react-bootstrap';

import {
  getRentalReturnFlow,
  requestRentalReturn,
  completeRentalReturn,
  uploadRentalEvidence,
  linkRentalInventory,
} from '../../services/rentalReturnApi';

import {
  getSalesReturnFlow,
  requestSalesReturn,
  completeSalesReturn,
  uploadSalesEvidence,
} from '../../services/salesOrderApi';

const RETURN_APIS = {
  rental: {
    get: getRentalReturnFlow,
    request: requestRentalReturn,
    complete: completeRentalReturn,
    upload: uploadRentalEvidence,
  },
  sale: {
    get: getSalesReturnFlow,
    request: requestSalesReturn,
    complete: completeSalesReturn,
    upload: uploadSalesEvidence,
  },
};

/**
 * [UC-53] Modal tạo yêu cầu/vận đơn thu hồi hàng trả về cửa hàng qua GHN (dùng cho cả đơn thuê và đơn mua).
 * API gọi tới: getGHNProvincesApi, getGHNWardsApi/getGHNWardsByProvinceApi (thông qua useAdministrativeDivisions) và createReturnShipmentApi (`POST /api/shipping/create-return`).
 * Bước tiếp theo: chọn sản phẩm & số lượng hoàn -> xác thực địa chỉ/SĐT lấy hàng -> gửi createReturnShipmentApi -> gọi onSuccess và đóng modal.
 */
export default function ShipmentReturnModal({
  show,
  onClose,
  order,
  initialShipment = null,
  onSuccess,
  isCustomer = false,
  orderType = 'rental',
  orderItemsProp = null,
}) {
  const isSale = orderType === 'sale';

  /**
   * Trích xuất định danh chuỗi của một dòng sản phẩm hoàn trả từ các trường id có sẵn
   */
  const itemIdOf = (it) =>
    String(it._id || it.id || it.detailId || '');

  /**
   * [UC-53] Xác định số lượng tối đa cho phép chọn hoàn trả ở từng dòng sản phẩm (đơn mua dùng quantity, đơn thuê ưu tiên remainingQuantity).
   */
  const getItemMaxQty = useCallback(
    (it) =>
      Math.max(
        1,
        Number(
          isSale
            ? it.quantity
            : (it.remainingQuantity ?? it.quantity)
        ) || 1
      ),
    [isSale]
  );

  const defaultReturnNote = isSale
    ? 'Khách hàng gửi trả lại sản phẩm mua về cửa hàng'
    : (
      isCustomer
        ? 'Khách hàng gửi trả lại trang phục thuê về cửa hàng'
        : 'Thu hồi trang phục cho thuê hoàn trả về shop'
    );

  const allOrderItems = React.useMemo(() => {
    if (!order) return [];

    const list =
      orderItemsProp ||
      order.items ||
      order.details ||
      [];

    return Array.isArray(list) ? list : [];
  }, [order, orderItemsProp]);

  const selectableItems = React.useMemo(() => {
    if (isSale) return allOrderItems;

    return allOrderItems.filter(
      (it) =>
        Number(
          it.remainingQuantity ?? it.quantity ?? 1
        ) > 0
    );
  }, [isSale, allOrderItems]);

  const {
    provinces,
    wards,
    loadingWards,
    divisionsError,
    provinceId: fromProvinceId,
    districtId: fromDistrictId,
    wardCode: fromWardCode,
    handleProvinceChange,
    handleWardChange,
    resetDivisions,
    reloadDivisions,
  } = useAdministrativeDivisions(show);

  // Trạng thái biểu mẫu thông tin người trả, kích thước kiện hàng, chọn món trả và chống gửi dồn
  const [fromName, setFromName] = useState('');
  const [fromPhone, setFromPhone] = useState('');
  const [fromAddress, setFromAddress] = useState('');
  const [weight, setWeight] = useState(500);
  const [length, setLength] = useState(20);
  const [width, setWidth] = useState(20);
  const [height, setHeight] = useState(10);
  const [reason, setReason] = useState('');
  const [selectedMap, setSelectedMap] = useState({});
  const [note, setNote] = useState(defaultReturnNote);

  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [outOfScopeWarning, setOutOfScopeWarning] = useState('');
  const autoMatchedRef = useRef(false);
  const submittingRef = useRef(false);
  const addressInputRef = useRef(null);

  /**
   * Xóa thông báo lỗi đang hiển thị trong modal tạo vận đơn hoàn trả
   */
  const clearError = () => {
    if (errorMsg) setErrorMsg('');
  };

  // Tự động focus vào ô Số nhà/Tên đường khi GHN hoặc backend báo xung đột địa chỉ.
  const focusAddressOnConflict = (errLike) => {
    const errCode = String(
      errLike?.code || errLike?.data?.code || errLike?.response?.data?.code || ''
    ).toUpperCase();
    const errMsg = String(errLike?.message || '').toLowerCase();
    const isAddressConflict =
      errCode === 'FROM_ADDRESS_CONFLICT' ||
      errCode === 'TO_ADDRESS_CONFLICT' ||
      errCode === 'SEND_WARD_IS_INVALID' ||
      errMsg.includes('from address conflict') ||
      errMsg.includes('to address conflict') ||
      errMsg.includes('địa chỉ lấy hàng bị xung đột') ||
      errMsg.includes('địa chỉ nhận hàng bị xung đột') ||
      errMsg.includes('không tra cứu được cước phí cho phường/xã');
    if (!isAddressConflict) return;
    setTimeout(() => addressInputRef.current?.focus(), 0);
  };

  // Đếm ngược thời gian chờ (cooldown) để khóa nút gửi khi GHN báo giới hạn tốc độ 429
  useEffect(() => {
    if (cooldown <= 0) return;

    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearInterval(timer);
  }, [cooldown]);

  // 1. Khởi tạo dữ liệu text/outbound và reset khóa khi mở modal hoặc đổi đơn.
  useEffect(() => {
    if (!show || !order) {
      submittingRef.current = false;
      autoMatchedRef.current = false;
      setOutOfScopeWarning('');
      resetDivisions();
      return;
    }

    resetDivisions();
    submittingRef.current = false;
    autoMatchedRef.current = false;
    setOutOfScopeWarning('');

    const {
      receiverName,
      receiverPhone,
      detailedAddress,
    } = extractOrderAddressInfo(order);

    // Ưu tiên lấy địa chỉ nhận thực tế trên vận đơn chiều đi (khi đảo chiều thu hồi), fallback thông tin đơn hàng.
    const outbound =
      order?.shipments && Array.isArray(order.shipments)
        ? order.shipments.find(
          (s) => s.shipmentType === 'outbound'
        )
        : null;

    const prevSender =
      initialShipment?.senderInfo ||
      initialShipment?.receiverInfo ||
      outbound?.receiverInfo ||
      {};

    setFromName(prevSender.name || receiverName);
    setFromPhone(prevSender.phone || receiverPhone);
    setFromAddress(prevSender.address || detailedAddress);

    const sourceShipment = initialShipment || outbound;

    setWeight(
      sourceShipment?.weight
        ? Number(sourceShipment.weight)
        : 500
    );

    setLength(
      sourceShipment?.length
        ? Number(sourceShipment.length)
        : 20
    );

    setWidth(
      sourceShipment?.width
        ? Number(sourceShipment.width)
        : 20
    );

    setHeight(
      sourceShipment?.height
        ? Number(sourceShipment.height)
        : 10
    );

    setNote(sourceShipment?.note || defaultReturnNote);
    setReason('');

    if (selectableItems.length > 0) {
      const initMap = {};

      selectableItems.forEach((it) => {
        const dId = itemIdOf(it);

        if (dId) {
          initMap[dId] = {
            checked: true,
            quantity: getItemMaxQty(it),
          };
        }
      });

      setSelectedMap(initMap);
    } else {
      setSelectedMap({});
    }

    setErrorMsg('');
    setCooldown(0);
  }, [
    show,
    order,
    initialShipment,
    isSale,
    isCustomer,
    selectableItems,
    defaultReturnNote,
    getItemMaxQty,
    resetDivisions,
  ]);

  // 2. Tự động khớp Tỉnh / Xã (Hà Nội) một lần khi danh mục provinces sẵn sàng, không ghi đè dữ liệu đang nhập.
  useEffect(() => {
    if (!show || !order || provinces.length === 0 || autoMatchedRef.current) return;
    autoMatchedRef.current = true;

    const {
      provHint,
      wardHint,
      wardCodeHint,
      provinceIdHint,
      fullAddr,
    } = extractOrderAddressInfo(order);

    const outbound =
      order?.shipments && Array.isArray(order.shipments)
        ? order.shipments.find((s) => s.shipmentType === 'outbound')
        : null;

    const prevSender =
      initialShipment?.senderInfo ||
      initialShipment?.receiverInfo ||
      outbound?.receiverInfo ||
      {};

    const finalProvId = prevSender.provinceId || provinceIdHint;
    const finalProvHint = prevSender.provinceName || provHint;
    const finalWardCode = prevSender.wardCode || wardCodeHint;
    const finalWardHint = prevSender.wardName || prevSender.ward || wardHint;

    let targetProvId = finalProvId ? String(finalProvId) : '';
    let isOutOfScope = false;

    const exists =
      targetProvId &&
      provinces.some(
        (p) => String(p._id ?? p.ProvinceID) === targetProvId
      );

    if (!exists) {
      const matchedProv = autoMatchProvince(
        targetProvId || finalProvHint,
        fullAddr,
        provinces
      );

      if (matchedProv) {
        targetProvId = String(matchedProv._id ?? matchedProv.ProvinceID);
      } else if (provinces.length > 0) {
        // Cố định Hà Nội để luôn nạp danh sách Phường/Xã Hà Nội nếu địa chỉ gốc nằm ngoài phạm vi
        targetProvId = String(provinces[0]._id ?? provinces[0].ProvinceID);
        if (finalProvHint || finalProvId) {
          isOutOfScope = true;
          setOutOfScopeWarning(
            'Địa chỉ đơn hàng nằm ngoài khu vực Hà Nội hoặc chưa xác định được Tỉnh/Thành. Hệ thống hiện chỉ hỗ trợ thu hồi qua GHN tại Hà Nội.'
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
  }, [
    show,
    order,
    initialShipment,
    provinces,
    handleProvinceChange,
  ]);

  /**
   * [UC-53] Xử lý gửi biểu mẫu tạo yêu cầu/vận đơn thu hồi hàng qua GHN (hỗ trợ đơn thuê và đơn mua).
   * API gọi tới: createReturnShipmentApi -> POST /api/shipping/create-return.
   * Bước tiếp theo: kiểm tra tỉnh/xã, chuẩn hóa SĐT (+84/84), lọc sản phẩm được chọn -> dựng payload (kèm cờ isNewFromAddress cho GHN v3) -> gọi API, nếu thành công gọi onSuccess(res.data) và đóng modal, nếu 429 qua formatShippingError thì bật cooldown 5 giây.
   */
  const handleSubmit = async (e) => {
    e.preventDefault();

    if (submittingRef.current || submitting || cooldown > 0) return;

    if (!fromName.trim()) {
      setErrorMsg('Vui lòng nhập họ tên người trả đồ.');
      return;
    }

    if (!fromProvinceId) {
      setErrorMsg(
        'Vui lòng chọn Tỉnh/Thành phố nơi shipper tới lấy đồ trả.'
      );
      return;
    }

    if (!fromWardCode) {
      setErrorMsg(
        'Vui lòng chọn Phường/Xã nơi shipper tới lấy đồ trả.'
      );
      return;
    }

    const { valid: phoneValid, cleanPhone, error: phoneError } = validateVnShippingPhone(
      fromPhone,
      'Vui lòng nhập số điện thoại người trả.'
    );
    if (!phoneValid) {
      setErrorMsg(phoneError);
      return;
    }

    if (!fromAddress.trim()) {
      setErrorMsg(
        'Vui lòng nhập địa chỉ cụ thể nơi shipper tới lấy đồ.'
      );
      return;
    }

    const measureErr = validateShippingPackageMeasures({
      weight,
      length,
      width,
      height,
    });
    if (measureErr) {
      setErrorMsg(measureErr);
      return;
    }

    const selectedItems = selectableItems
      .map((it) => {
        const dId = itemIdOf(it);
        const sel = selectedMap[dId];

        if (!dId || !sel?.checked) return null;

        const qty = Math.max(
          1,
          Math.min(
            getItemMaxQty(it),
            Number(sel.quantity || 1)
          )
        );

        return isSale
          ? {
            salesOrderDetailId: dId,
            quantityReturned: qty,
          }
          : {
            rentalOrderDetailId: dId,
            quantityReturned: qty,
          };
      })
      .filter(Boolean);

    if (
      (isSale || selectableItems.length > 0) &&
      !selectedItems.length
    ) {
      setErrorMsg(
        'Vui lòng chọn ít nhất 1 sản phẩm cần hoàn trả.'
      );
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg('');

    try {
      const selectedProv = provinces.find(
        (p) =>
          String(p._id ?? p.ProvinceID) ===
          String(fromProvinceId)
      );

      const selectedWard = wards.find(
        (w) =>
          String(w.WardCode || w._id) ===
          String(fromWardCode)
      );

      const provName =
        selectedProv?.name ||
        selectedProv?.ProvinceName ||
        '';

      const wardName =
        selectedWard?.WardName ||
        selectedWard?.name ||
        selectedWard?.label ||
        '';

      const isNewAddress =
        Number(fromProvinceId) >= 1000000 ||
        Boolean(order?.shippingAddress?.isNewAddress);

      const payload = {
        orderId: order._id,
        orderType,
        fromName: fromName.trim(),
        fromPhone: cleanPhone,
        fromAddress: fromAddress.trim(),
        fromProvinceId: Number(fromProvinceId),
        fromDistrictId: fromDistrictId
          ? Number(fromDistrictId)
          : undefined,
        fromWardCode: String(fromWardCode || ''),
        fromProvinceName: provName,
        fromWardName: wardName,
        isNewFromAddress: isNewAddress,
        weight: Number(weight),
        length: Number(length),
        width: Number(width),
        height: Number(height),
        note: note.trim(),

        ...(isSale
          ? {
            reason: reason.trim(),
            items: selectedItems,
          }
          : (
            selectedItems.length > 0
              ? { items: selectedItems }
              : {}
          )),
      };

      const res = await createReturnShipmentApi(payload);

      if (res?.success) {
        if (onSuccess) onSuccess(res.data);
        onClose();
      } else {
        focusAddressOnConflict({
          message: res?.message,
          status: res?.status,
          code: res?.code,
        });
        const { msg, needCooldown } = formatShippingError(
          { message: res?.message, status: res?.status, code: res?.code },
          {
            isCustomer,
            defaultMessage: isCustomer
              ? 'Không thể gửi yêu cầu lúc này, quý khách vui lòng thử lại sau ít phút.'
              : 'Tạo yêu cầu thu hồi thất bại.',
          }
        );
        setErrorMsg(msg);
        if (needCooldown) setCooldown(5);
      }
    } catch (err) {
      focusAddressOnConflict(err);
      const { msg, needCooldown } = formatShippingError(err, {
        isCustomer,
        defaultMessage: isCustomer
          ? 'Không thể kết nối tới đơn vị vận chuyển lúc này, quý khách vui lòng thử lại sau ít phút.'
          : 'Lỗi khi kết nối hệ thống GHN.',
      });
      setErrorMsg(msg);
      if (needCooldown) setCooldown(5);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!show || !order) return null;

  const isFullSelection =
    selectableItems.length > 0 &&
    selectableItems.every((it) => {
      const sel = selectedMap[itemIdOf(it)];

      return (
        sel?.checked &&
        Number(sel.quantity || 1) === getItemMaxQty(it)
      );
    });

  /**
   * [UC-53] Tính số lượng sản phẩm đang được chọn hoàn trả của một dòng đơn hàng (giới hạn trong khoảng 1..maxQty nếu đã tick chọn, ngược lại trả 0).
   */
  const selectedQtyOf = (it) => {
    const sel = selectedMap[itemIdOf(it)];

    if (!sel?.checked) return 0;

    return Math.max(
      1,
      Math.min(
        getItemMaxQty(it),
        Number(sel.quantity || 1)
      )
    );
  };

  const netMerchandise =
    Math.max(
      0,
      Number(order.subtotal || 0) -
      Number(order.discountAmount || 0)
    ) ||
    Math.max(
      0,
      Number(order.totalAmount || 0) -
      Number(order.shippingFee || 0)
    );

  const rawSubtotal = selectableItems.reduce(
    (sum, d) => sum + Number(d.lineTotal || 0),
    0
  );

  const partialSaleRefundSum = selectableItems.reduce(
    (sum, it) => {
      const qty = selectedQtyOf(it);

      if (!qty) return sum;

      const proportion =
        rawSubtotal > 0
          ? Number(it.lineTotal || 0) / rawSubtotal
          : 0;

      return (
        sum +
        Math.round(
          netMerchandise *
          proportion *
          (
            qty /
            Math.max(1, Number(it.quantity || 1))
          )
        )
      );
    },
    0
  );

  const rentalRemainingLocked = Math.max(
    0,
    Number(order.depositAmount || 0) -
    Number(order.refundedDepositAmount || 0) -
    Number(order.deductedDepositAmount || 0)
  );

  const totalRentalFeeBasis = allOrderItems.reduce(
    (sum, d) =>
      sum +
      Number(
        d.lineTotal ||
        (
          Number(d.unitPrice || 0) *
          Math.max(1, Number(d.quantity || 1))
        )
      ),
    0
  );

  /**
   * [UC-53] Ước tính tiền cọc hoàn lại cho từng dòng trang phục thuê theo số lượng khách chọn trả (ưu tiên đơn giá cọc từng sản phẩm, fallback phân bổ tỷ lệ theo giá trị đơn).
   */
  const estimateRentalItemDeposit = (it, selQty) => {
    const perUnit = Number(it.depositPerUnit || 0);

    if (perUnit > 0) {
      return perUnit * selQty;
    }

    const origQty = Math.max(
      1,
      Number(it.quantity || 1)
    );

    const lineBasis = Number(
      it.lineTotal ||
      (Number(it.unitPrice || 0) * origQty)
    );

    if (totalRentalFeeBasis > 0) {
      return Math.round(
        Number(order.depositAmount || 0) *
        (lineBasis / totalRentalFeeBasis) *
        (selQty / origQty)
      );
    }

    return Math.round(
      rentalRemainingLocked *
      (selQty / Math.max(1, getItemMaxQty(it)))
    );
  };

  const partialRentalDepositSum = Math.min(
    rentalRemainingLocked,
    selectableItems.reduce((sum, it) => {
      const qty = selectedQtyOf(it);

      return qty
        ? sum + estimateRentalItemDeposit(it, qty)
        : sum;
    }, 0)
  );

  const estimatedRefundAmount = isSale
    ? (
      isFullSelection
        ? Number(order.totalAmount || 0)
        : Math.min(
          Number(
            order.paidAmount ||
            order.totalAmount ||
            0
          ),
          Math.max(0, partialSaleRefundSum)
        )
    )
    : (
      isFullSelection
        ? rentalRemainingLocked
        : partialRentalDepositSum
    );

  const shop = order.locationId?.shopId || {};

  const storeName =
    shop.name ||
    order.locationId?.name ||
    'Cửa hàng Vestora';

  const storeAddress =
    shop.address ||
    order.locationId?.address ||
    'Địa chỉ Cửa hàng';

  const storePhone =
    shop.phone ||
    order.locationId?.phone ||
    '';

  const storeLat = shop.latitude ?? null;
  const storeLng = shop.longitude ?? null;

  return (
    <div
      className="modal fade show d-block shipping-modal-backdrop"
      tabIndex="-1"
    >
      <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
        <div className="modal-content border-0 shadow">
          {/* Phần đầu modal: tiêu đề tạo/yêu cầu vận đơn thu hồi GHN, mã đơn và nút đóng */}
          <div className="modal-header bg-light border-bottom">
            <div className="d-flex align-items-center gap-2">
              <div className="p-2 rounded bg-warning text-dark">
                <RotateCcw size={18} />
              </div>

              <div>
                <h6 className="modal-title fw-bold text-dark mb-0">
                  {isSale
                    ? (
                      isCustomer
                        ? 'Yêu Cầu Trả Hàng Mua Qua GHN'
                        : 'Tạo Vận Đơn Thu Hồi Hàng Mua (GHN)'
                    )
                    : (
                      isCustomer
                        ? 'Yêu Cầu Trả Đồ Thuê Qua GHN'
                        : 'Tạo Vận Đơn Thu Hồi Đồ Thuê (GHN)'
                    )}
                </h6>

                <small className="text-muted">
                  Đơn hàng: <strong>{order.orderCode}</strong>
                </small>
              </div>
            </div>

            <button
              type="button"
              className="btn-close"
              onClick={onClose}
              disabled={submitting}
            />
          </div>

          {/* Phần thân modal: cảnh báo lỗi, địa chỉ cửa hàng nhận hàng hoàn, người trả, địa giới GHN, danh sách món trả và thông số kiện hàng */}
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
                <AlertCircle
                  size={16}
                  className="text-danger flex-shrink-0"
                />
                <span>{errorMsg}</span>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              id="shipment-return-form"
              noValidate
            >
              {/* Điểm nhận hàng hoàn trả */}
              <div className="mb-3 p-3 bg-light rounded-3 border">
                <div className="d-flex align-items-center justify-content-between mb-2">
                  <div className="small fw-bold text-uppercase text-primary d-flex align-items-center gap-1">
                    <Store size={15} />

                    {isCustomer
                      ? '1. Cửa hàng tiếp nhận đồ hoàn trả'
                      : '1. Cửa hàng tiếp nhận đồ hoàn (Shipper giao trả về)'}
                  </div>

                  {storeLat && storeLng ? (
                    <a
                      href={`https://www.google.com/maps?q=${storeLat},${storeLng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-outline-primary py-0 px-2 small d-inline-flex align-items-center gap-1"
                      title="Mở Google Maps theo tọa độ GPS"
                    >
                      <ExternalLink size={12} />
                      Xem vị trí trên bản đồ
                    </a>
                  ) : null}
                </div>

                <div className="row g-2">
                  <div className="col-12 col-md-6">
                    <span className="small text-muted d-block">
                      Cửa hàng tiếp nhận đồ:
                    </span>

                    <strong className="text-dark small me-1">
                      {storeName}
                    </strong>

                    {storePhone && (
                      <span className="d-block small text-muted">
                        Hotline cửa hàng: {storePhone}
                      </span>
                    )}
                  </div>

                  <div className="col-12 col-md-6">
                    <span className="small text-muted d-block">
                      Địa chỉ cửa hàng nhận:
                    </span>

                    <span className="text-dark small d-block">
                      {storeAddress}
                    </span>

                    {storeLat && storeLng && (
                      <span className="small text-muted shipping-fee-sub">
                        📍 Tọa độ GPS:{' '}
                        {Number(storeLat).toFixed(4)},{' '}
                        {Number(storeLng).toFixed(4)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Thông tin người trả hàng */}
              <div className="mb-3">
                <div className="small fw-bold text-uppercase text-muted mb-2">
                  {isCustomer
                    ? '2. Địa chỉ shipper tới lấy đồ từ quý khách'
                    : '2. Địa điểm shipper tới lấy đồ từ khách'}
                </div>

                <div className="row g-2">
                  <div className="col-12 col-md-6">
                    <label htmlFor="returnFromName" className="form-label small text-muted mb-1">
                      Họ tên người trả đồ *
                    </label>

                    <input
                      id="returnFromName"
                      type="text"
                      className="form-control form-control-sm"
                      value={fromName}
                      onChange={(e) => {
                        setFromName(e.target.value);
                        clearError();
                      }}
                      required
                    />
                  </div>

                  <div className="col-12 col-md-6">
                    <label htmlFor="returnFromPhone" className="form-label small text-muted mb-1">
                      Số điện thoại liên hệ *
                    </label>

                    <input
                      id="returnFromPhone"
                      type="text"
                      className="form-control form-control-sm"
                      value={fromPhone}
                      onChange={(e) => {
                        setFromPhone(e.target.value);
                        clearError();
                      }}
                      required
                    />
                  </div>

                  {/* Địa giới hành chính GHN */}
                  <div className="col-12 col-md-6">
                    <label htmlFor="returnFromProvince" className="form-label small text-muted mb-1">
                      Tỉnh / Thành phố *
                    </label>

                    <SearchableSelect
                      id="returnFromProvince"
                      options={provinces.map((p) => ({
                        value: String(p._id || p.ProvinceID),
                        label: p.name || p.ProvinceName,
                        name: p.name || p.ProvinceName,
                      }))}
                      value={String(fromProvinceId || '')}
                      onChange={(val) => {
                        handleProvinceChange(val);
                        setOutOfScopeWarning('');
                        clearError();
                      }}
                      placeholder="-- Chọn hoặc gõ tìm Tỉnh / Thành --"
                      searchPlaceholder="Gõ tên Tỉnh / Thành..."
                    />
                  </div>

                  <div className="col-12 col-md-6">
                    <label htmlFor="returnFromWard" className="form-label small text-muted mb-1">
                      Phường / Xã *
                    </label>

                    <SearchableSelect
                      id="returnFromWard"
                      options={wards.map((w) => ({
                        value: String(w.WardCode || w._id),
                        label:
                          w.label ||
                          w.WardName ||
                          w.name,
                        name: w.WardName || w.name,
                      }))}
                      value={String(fromWardCode || '')}
                      onChange={(val) => {
                        handleWardChange(val);
                        clearError();
                      }}
                      placeholder={
                        !fromProvinceId
                          ? 'Chọn Tỉnh trước'
                          : loadingWards
                            ? 'Đang tải danh sách...'
                            : '-- Chọn hoặc gõ tìm Phường / Xã --'
                      }
                      searchPlaceholder="Gõ tên Phường / Xã..."
                      disabled={
                        !fromProvinceId ||
                        loadingWards ||
                        wards.length === 0
                      }
                    />
                  </div>

                  <div className="col-12">
                    <label htmlFor="returnFromAddress" className="form-label small text-muted mb-1">
                      Số nhà, tên đường chi tiết *
                    </label>

                    <input
                      ref={addressInputRef}
                      id="returnFromAddress"
                      type="text"
                      className="form-control form-control-sm"
                      value={fromAddress}
                      onChange={(e) => {
                        setFromAddress(e.target.value);
                        clearError();
                      }}
                      placeholder="Chỉ nhập số nhà, ngõ, tên đường — không nhập lại Phường/Quận/Tỉnh"
                      required
                    />
                    <small className="text-warning d-block mt-1">
                      Lưu ý: Chỉ ghi số nhà/tên đường, không lặp lại Phường/Xã/Tỉnh.
                    </small>
                  </div>
                </div>
              </div>

              {/* Chọn sản phẩm hoàn trả */}
              {(isSale || selectableItems.length > 0) && (
                <div className="mb-3 p-3 bg-light rounded-3 border">
                  <div className="small fw-bold text-uppercase text-muted mb-2">
                    {isSale
                      ? '3. Chọn sản phẩm cần trả & Lý do'
                      : '3. Chọn trang phục trả đợt này'}
                  </div>

                  <div className="table-responsive mb-2">
                    <table className="table table-sm align-middle mb-0 bg-white rounded">
                      <thead className="table-light">
                        <tr className="small text-muted">
                          <th style={{ width: 34 }}>
                            Chọn
                          </th>

                          <th>Sản phẩm</th>

                          <th style={{ width: 110 }}>
                            Số lượng trả
                          </th>

                          <th
                            className="text-end"
                            style={{ width: 120 }}
                          >
                            {isSale
                              ? 'Giá dòng'
                              : 'Cọc dự kiến'}
                          </th>
                        </tr>
                      </thead>

                      <tbody>
                        {selectableItems.map((it) => {
                          const dId = itemIdOf(it);
                          const maxQty = getItemMaxQty(it);

                          const sel = selectedMap[dId] || {
                            checked: true,
                            quantity: maxQty,
                          };

                          const selQty = Math.max(
                            1,
                            Math.min(
                              maxQty,
                              Number(sel.quantity || 1)
                            )
                          );

                          const pName =
                            it.variantId?.productId?.name ||
                            it.productName ||
                            it.name ||
                            'Sản phẩm';

                          const sizeColor = [
                            it.variantId?.size || it.size,
                            it.variantId?.color || it.color,
                          ]
                            .filter(Boolean)
                            .join(' · ');

                          const returnedQty = Number(
                            it.returnedQuantity || 0
                          );

                          const rowAmount = isSale
                            ? Number(it.lineTotal || 0)
                            : estimateRentalItemDeposit(
                              it,
                              sel.checked ? selQty : maxQty
                            );

                          return (
                            <tr key={dId} className="small">
                              <td>
                                <input
                                  type="checkbox"
                                  className="form-check-input"
                                  checked={Boolean(sel.checked)}
                                  onChange={(e) =>
                                    setSelectedMap((prev) => ({
                                      ...prev,
                                      [dId]: {
                                        checked: e.target.checked,
                                        quantity:
                                          sel.quantity || maxQty,
                                      },
                                    }))
                                  }
                                />
                              </td>

                              <td>
                                <div className="fw-semibold text-dark">
                                  {pName}
                                </div>

                                {sizeColor && (
                                  <div
                                    className="text-muted"
                                    style={{ fontSize: '11px' }}
                                  >
                                    {sizeColor}
                                  </div>
                                )}

                                {!isSale && returnedQty > 0 && (
                                  <div
                                    className="text-info"
                                    style={{ fontSize: '11px' }}
                                  >
                                    Đã trả {returnedQty}/{it.quantity}
                                  </div>
                                )}
                              </td>

                              <td>
                                {maxQty > 1 ? (
                                  <div className="d-flex align-items-center gap-1">
                                    <input
                                      type="number"
                                      min={1}
                                      max={maxQty}
                                      disabled={!sel.checked}
                                      className="form-control form-control-sm"
                                      style={{ width: 62 }}
                                      value={sel.quantity || 1}
                                      onChange={(e) => {
                                        const val = Math.max(
                                          1,
                                          Math.min(
                                            maxQty,
                                            Number(e.target.value) || 1
                                          )
                                        );

                                        setSelectedMap((prev) => ({
                                          ...prev,
                                          [dId]: {
                                            checked: true,
                                            quantity: val,
                                          },
                                        }));
                                      }}
                                    />

                                    <span className="text-muted">
                                      / {maxQty}
                                    </span>
                                  </div>
                                ) : (
                                  <span>1 / 1</span>
                                )}
                              </td>

                              <td className="text-end fw-semibold">
                                {Number(
                                  rowAmount || 0
                                ).toLocaleString('vi-VN')}đ
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="d-flex justify-content-between align-items-center small py-2 px-2 bg-white rounded border mb-2">
                    <span className="text-muted">
                      {isSale
                        ? 'Dự kiến hoàn vào Ví Vestora sau KCS:'
                        : 'Dự kiến hoàn cọc đợt này (chưa trừ phí trễ/hư hỏng nếu có):'}
                    </span>

                    <strong className="text-success">
                      {estimatedRefundAmount.toLocaleString('vi-VN')}đ

                      {!isFullSelection && (
                        <span className="text-muted fw-normal">
                          {' '}(Trả một phần)
                        </span>
                      )}
                    </strong>
                  </div>

                  {isSale && (
                    <div>
                      <label className="form-label small text-muted mb-1">
                        Lý do trả hàng (không bắt buộc)
                      </label>

                      <input
                        type="text"
                        maxLength={1000}
                        className="form-control form-control-sm"
                        placeholder="VD: Mặc không vừa, muốn đổi trả..."
                        value={reason}
                        onChange={(e) =>
                          setReason(e.target.value)
                        }
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Thông số kiện hàng và ghi chú */}
              <div className="mb-3">
                <div className="small fw-bold text-uppercase text-muted mb-2">
                  <Package
                    size={14}
                    className="me-1 inline"
                  />

                  {(isSale || selectableItems.length > 0)
                    ? '4.'
                    : '3.'}{' '}
                  Thông số kiện hàng & Ghi chú
                </div>

                <div className="row g-2 mb-2">
                  <div className="col-6 col-md-3">
                    <label htmlFor="returnWeight" className="form-label small text-muted mb-1">
                      Cân nặng (g) *
                    </label>

                    <input
                      id="returnWeight"
                      type="number"
                      min="1"
                      max="50000"
                      step="50"
                      className="form-control form-control-sm"
                      value={weight}
                      onChange={(e) => {
                        setWeight(e.target.value);
                        clearError();
                      }}
                      required
                    />
                  </div>

                  <div className="col-6 col-md-3">
                    <label htmlFor="returnLength" className="form-label small text-muted mb-1">
                      Dài (cm)
                    </label>

                    <input
                      id="returnLength"
                      type="number"
                      min="1"
                      max="200"
                      className="form-control form-control-sm"
                      value={length}
                      onChange={(e) => {
                        setLength(e.target.value);
                        clearError();
                      }}
                    />
                  </div>

                  <div className="col-6 col-md-3">
                    <label htmlFor="returnWidth" className="form-label small text-muted mb-1">
                      Rộng (cm)
                    </label>

                    <input
                      id="returnWidth"
                      type="number"
                      min="1"
                      max="200"
                      className="form-control form-control-sm"
                      value={width}
                      onChange={(e) => {
                        setWidth(e.target.value);
                        clearError();
                      }}
                    />
                  </div>

                  <div className="col-6 col-md-3">
                    <label htmlFor="returnHeight" className="form-label small text-muted mb-1">
                      Cao (cm)
                    </label>

                    <input
                      id="returnHeight"
                      type="number"
                      min="1"
                      max="200"
                      className="form-control form-control-sm"
                      value={height}
                      onChange={(e) => {
                        setHeight(e.target.value);
                        clearError();
                      }}
                    />
                  </div>
                </div>

                <div className="row g-2">
                  <div className="col-12">
                    <label htmlFor="returnNote" className="form-label small text-muted mb-1">
                      Ghi chú cho shipper
                    </label>

                    <input
                      id="returnNote"
                      type="text"
                      className="form-control form-control-sm"
                      value={note}
                      onChange={(e) => {
                        setNote(e.target.value);
                        clearError();
                      }}
                    />
                  </div>
                </div>
              </div>
            </form>
          </div>

          {/* Phần chân modal: nút Hủy bỏ và nút Gửi yêu cầu / Xác nhận tạo đơn thu hồi GHN (hiển thị trạng thái đang gửi & đếm ngược cooldown) */}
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
              form="shipment-return-form"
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
                  <span>
                    {isCustomer
                      ? 'Gửi yêu cầu shipper tới lấy đồ'
                      : 'Xác nhận tạo đơn thu hồi GHN'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Component bọc luồng xử lý hoàn trả đơn thuê hoặc đơn bán theo key đơn hàng
 */
export function RentalReturnWorkflow({
  show,
  orderId,
  onClose,
  orderType = 'rental',
  readOnly = false,
}) {
  if (!show || !orderId) return null;

  return (
    <RentalReturnWorkflowBody
      key={orderType + ':' + orderId}
      orderId={orderId}
      onClose={onClose}
      orderType={orderType}
      readOnly={readOnly}
    />
  );
}

/**
 * Hook tải dữ liệu bằng chứng trả hàng định kỳ và hỗ trợ tải video hoặc xử lý tác vụ
 */
function useRentalEvidence(
  orderId,
  orderType = 'rental'
) {
  const api = RETURN_APIS[orderType];

  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const busyRef = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);

  /**
   * Tải thông tin trả hàng mới nhất và giữ nguyên URL video đang phát tránh giật hình
   */
  const load = useCallback(async () => {
    const current = ++generation.current;

    try {
      const response = await api.get(orderId);

      if (
        mounted.current &&
        current === generation.current
      ) {
        // Giữ URL đang phát để polling không làm video chạy lại.
        const keepVideo = (previous, next) =>
          previous?.uploadedAt === next?.uploadedAt &&
            previous?.expiresAt > Date.now() + 60000
            ? previous
            : next;

        setData(previous => ({
          ...response.data,

          ...Object.fromEntries(
            [
              'packingVideo',
              'receivingVideo',
              'returnVideo',
              'returnReceivedVideo',
            ].map(field => [
              field,
              keepVideo(
                previous?.[field],
                response.data[field]
              ),
            ])
          ),
        }));
      }
    } catch (err) {
      if (
        mounted.current &&
        current === generation.current
      ) {
        setError(err.message);
      }
    }
  }, [orderId, api]);

  useEffect(() => {
    mounted.current = true;
    load();

    const timer = setInterval(() => {
      if (!busyRef.current) load();
    }, 5000);

    return () => {
      mounted.current = false;
      generation.current += 1;
      clearInterval(timer);
    };
  }, [load]);

  /**
   * Thực thi bất đồng bộ một thao tác trả hàng kèm khóa chống trùng và tải lại dữ liệu
   */
  async function run(action) {
    if (busyRef.current) return;

    busyRef.current = true;
    generation.current += 1;

    setBusy(true);
    setError('');
    setNotice('');

    try {
      const result = await action();

      if (mounted.current && result?.message) {
        setNotice(result.message);
      }

      await load();

      return result;
    } catch (err) {
      if (mounted.current) {
        setError(err.message);
      }
    } finally {
      busyRef.current = false;

      if (mounted.current) {
        setBusy(false);
      }
    }
  }

  /**
   * Kiểm tra định dạng MP4 hoặc WebM cùng dung lượng tối đa 50 MB trước khi tải video lên
   */
  function upload(kind, file) {
    if (!file) return;

    if (
      !['video/mp4', 'video/webm'].includes(file.type) ||
      file.size > 50 * 1024 * 1024
    ) {
      setError(
        'Chọn video MP4/WebM, tối đa 50 MB và 5 phút.'
      );
      return;
    }

    run(() => api.upload(orderId, kind, file));
  }

  return {
    data,
    error,
    notice,
    busy,
    run,
    upload,
    api,
  };
}

/**
 * Component hiển thị trình phát và nút tải lên các video bằng chứng giao nhận hoặc trả hàng
 */
function EvidenceVideos({
  data,
  busy,
  upload,
  stage,
  orderType = 'rental',
  readOnly = false,
}) {
  const definitions = stage === 'delivery'
    ? [
      {
        kind: 'packing',
        field: 'packingVideo',
        label:
          'Shop: video sản phẩm trước khi giao hàng (bắt buộc)',
      },
      {
        kind: 'receiving',
        field: 'receivingVideo',
        label:
          'Khách: video nhận hàng (không bắt buộc)',
      },
    ]
    : [
      {
        kind: 'return',
        field: 'returnVideo',
        label:
          'Khách: video trước khi trả đồ (không bắt buộc)',
      },
      {
        kind: 'return-received',
        field: 'returnReceivedVideo',
        label: orderType === 'sale'
          ? 'Shop: video nhận hàng trả (bắt buộc trước khi hoàn tiền)'
          : 'Shop: video nhận đồ trả (bắt buộc trước khi hoàn cọc)',
      },
    ];

  return (
    <div className="row g-3">
      {definitions.map(item => {
        const video = data[item.field];

        const canUpload =
          !readOnly &&
          data.videoPermissions?.[item.kind] &&
          !video;

        return (
          <div className="col-md-6" key={item.field}>
            <label
              className="d-block fw-semibold"
              htmlFor={`video-${item.field}`}
            >
              {item.label}
            </label>

            {video ? (
              <>
                <video
                  aria-label={item.label}
                  src={video.url}
                  controls
                  playsInline
                  preload="none"
                  style={{ width: '100%' }}
                />

                <small>
                  Tải lên:{' '}
                  {new Date(
                    video.uploadedAt
                  ).toLocaleString('vi-VN')}
                </small>
              </>
            ) : canUpload ? (
              <>
                <input
                  id={`video-${item.field}`}
                  type="file"
                  accept="video/mp4,video/webm"
                  disabled={busy}
                  onChange={event => {
                    upload(
                      item.kind,
                      event.target.files?.[0]
                    );

                    event.target.value = '';
                  }}
                />

                <div className="small text-muted">
                  MP4/WebM · tối đa 50 MB, 5 phút
                </div>
              </>
            ) : (
              <p className="text-muted">
                Chưa có video.
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Component bọc phần quản lý video đóng gói và nhận hàng cho một đơn hàng cụ thể
 */
export function RentalDeliveryVideos({
  orderId,
  readOnly = false,
  orderType = 'rental',
  onChange,
}) {
  if (!orderId) return null;

  return (
    <RentalDeliveryVideosBody
      key={orderType + ':' + orderId}
      orderId={orderId}
      readOnly={readOnly}
      orderType={orderType}
      onChange={onChange}
    />
  );
}

const DEFAULT_INSPECTION_DRAFT = {
  damagedIds: [],
  damagedMode: 'percentage',
  damagedValue: '0',
  damagedNote: '',
  missingIds: [],
  missingMode: 'percentage',
  missingValue: '100',
  missingNote: '',
};

/**
 * Tạo danh sách các vị trí hiện vật nghiệm thu đơn thuê theo trạng thái hỏng, mất hoặc nguyên vẹn
 */
function rentalInspectionSlots(data, draft = DEFAULT_INSPECTION_DRAFT) {
  const shipmentId = String(data?.shipment?._id || '');
  const damagedSet = new Set((draft?.damagedIds || []).map(String));
  const missingSet = new Set((draft?.missingIds || []).map(String));

  return (data?.items || []).flatMap(detail => {
    const qty = Math.max(0, Number(detail.quantity || 0));
    const candidates = (data.physicalItems || []).filter(
      item =>
        item.status === 'handed_over' &&
        item.itemId &&
        String(item.detailId) === String(detail.detailId)
    );

    const damagedItems = candidates.filter(item =>
      damagedSet.has(String(item.itemId))
    );
    const missingItems = candidates.filter(
      item =>
        !damagedSet.has(String(item.itemId)) &&
        missingSet.has(String(item.itemId))
    );
    const okPool = candidates.filter(
      item =>
        !damagedSet.has(String(item.itemId)) &&
        !missingSet.has(String(item.itemId))
    );
    const okCount = Math.max(0, qty - damagedItems.length - missingItems.length);
    const chosen = [
      ...damagedItems.map(item => ({
        item,
        inspectionResult: 'needs_service',
        damageMode: draft?.damagedMode || 'percentage',
        damageValue: draft?.damagedValue ?? '0',
        note: draft?.damagedNote || '',
      })),
      ...missingItems.map(item => ({
        item,
        inspectionResult: 'missing',
        damageMode: draft?.missingMode || 'percentage',
        damageValue: draft?.missingValue ?? '100',
        note: draft?.missingNote || '',
      })),
      ...okPool.slice(0, okCount).map(item => ({
        item,
        inspectionResult: 'ok',
        damageMode: 'fixed',
        damageValue: '0',
        note: '',
      })),
    ];

    return Array.from({ length: qty }, (_, index) => {
      const picked = chosen[index];
      const itemId = picked ? String(picked.item.itemId) : '';

      return {
        key: `${shipmentId}:${detail.detailId}:${index}`,
        detail,
        candidates,
        index,
        itemId,
        inspectionResult: picked?.inspectionResult || 'ok',
        damageMode: picked?.damageMode || 'fixed',
        damageValue: picked?.damageValue ?? '0',
        note: picked?.note || '',
      };
    });
  });
}

/**
 * Xác định giới hạn mức bồi thường tối đa là 100 phần trăm hoặc tiền cọc từng hiện vật
 */
function rentalDamageLimit(slot) {
  if (slot.damageMode === 'percentage') return 100;

  const deposit = slot.detail.depositPerUnit;

  return Number.isSafeInteger(deposit) && deposit >= 0
    ? deposit
    : null;
}

/**
 * Giới hạn giá trị nhập bồi thường nằm trong khoảng hợp lệ và làm tròn số nguyên cho tiền VND
 */
function boundBatchInputValue(raw, mode, limit) {
  if (raw === '') return '';

  const value = Number(raw);

  if (!Number.isFinite(value) || limit == null) return '';

  if (value < 0) return '0';
  if (value > limit) return String(limit);

  // Tiền VND chỉ nhận số nguyên.
  if (mode === 'fixed') {
    return String(Math.floor(value));
  }

  return /[eE]/.test(raw) ? String(value) : raw;
}

/**
 * Tính số tiền bồi thường cụ thể cho một vị trí hiện vật thuê theo phần trăm hoặc cố định
 */
function inspectionAmount(slot) {
  if (slot.inspectionResult === 'ok') return 0;

  if (!['fixed', 'percentage'].includes(slot.damageMode)) {
    return null;
  }

  const value = Number(slot.damageValue);
  const limit = rentalDamageLimit(slot);

  if (
    String(slot.damageValue).trim() === '' ||
    limit == null ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > limit
  ) {
    return null;
  }

  if (slot.damageMode === 'percentage') {
    const basis = slot.detail.compensationValuePerUnit;

    if (
      !Number.isSafeInteger(basis) ||
      basis <= 0 ||
      !/^\d+(\.\d{1,2})?$/.test(String(slot.damageValue))
    ) {
      return null;
    }

    const cents = window.BigInt(Math.round(value * 100));

    return Number(
      (window.BigInt(basis) * cents + 5000n) / 10000n
    );
  }

  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Component khung chọn mã hiện vật theo nhóm lỗi cùng ghi chú và mức khấu trừ tương ứng
 */
function InspectionCategoryBox({
  title,
  entries,
  selectedIds,
  otherSelectedSet,
  otherLabel,
  onToggleItem,
  damageMode,
  onDamageModeChange,
  damageValue,
  onDamageValueChange,
  onDamageValueBlur,
  limit,
  allowPercentage,
  percentageLabel,
  fixedLabel,
  percentageHint,
  fixedHint,
  basisWarning,
  note,
  onNoteChange,
  notePlaceholder,
  summaryText,
  summaryInvalid,
  busy,
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(true);

  const selectedSet = new Set(selectedIds.map(String));
  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = normalizedQuery
    ? entries.filter(entry =>
        entry.searchText.includes(normalizedQuery)
      )
    : entries;

  const selectedEntries = entries.filter(entry =>
    selectedSet.has(entry.itemId)
  );

  return (
    <section
      className="border rounded p-3 mb-3 rr-inspection-item rr-cat-box"
      aria-label={title}
    >
      <div className="rr-cat-grid">
        <div className="rr-cat-left">
          <div className="rr-cat-heading-row">
            <h6 className="mb-0">{title}</h6>
            <span className="rr-cat-count">
              Đã chọn: {selectedIds.length}
            </span>
          </div>

          <div className="rr-cat-select-shell">
            <div className="rr-cat-select-bar">
              <input
                type="search"
                className="form-control rr-cat-search-input"
                aria-label={`Tìm mã sản phẩm cho ${title}`}
                placeholder="Mã sản phẩm (nhập ID / SKU để lọc)..."
                value={query}
                disabled={busy}
                onFocus={() => setOpen(true)}
                onChange={event => {
                  setQuery(event.target.value);
                  setOpen(true);
                }}
              />

              <button
                type="button"
                className="rr-cat-toggle-btn"
                aria-expanded={open}
                aria-label={open ? `Thu gọn danh sách ${title}` : `Mở danh sách ${title}`}
                onClick={() => setOpen(prev => !prev)}
              >
                {open ? '▲' : '▼'}
              </button>
            </div>

            {selectedEntries.length > 0 && (
              <div className="rr-cat-selected-tags">
                {selectedEntries.map(entry => (
                  <span key={entry.itemId} className="rr-cat-tag">
                    <span>{entry.itemCode}</span>
                    <button
                      type="button"
                      className="rr-cat-tag-remove"
                      aria-label={`Bỏ chọn ${entry.itemCode}`}
                      disabled={busy}
                      onClick={() => onToggleItem(entry.itemId, false)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            {open && (
              <div className="rr-cat-checkbox-list" role="group" aria-label={`Danh sách ${title}`}>
                {filteredEntries.length > 0 ? (
                  filteredEntries.map(entry => {
                    const checked = selectedSet.has(entry.itemId);
                    const inOther = otherSelectedSet.has(entry.itemId);
                    const quotaFull =
                      !checked &&
                      entry.currentIssueCountForDetail >= entry.maxForDetail;
                    const disabled = busy || inOther || quotaFull;

                    return (
                      <label
                        key={entry.itemId}
                        className={`rr-cat-checkbox-row ${
                          checked ? 'is-checked' : ''
                        } ${disabled ? 'is-disabled' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={event =>
                            onToggleItem(entry.itemId, event.target.checked)
                          }
                        />
                        <span className="rr-cat-item-main">
                          <span className="rr-cat-item-code">{entry.itemCode}</span>
                          <span className="rr-cat-item-sub">
                            {entry.productName}
                            {entry.sku ? ` · ${entry.sku}` : ''}
                            {entry.amountLabel ? ` · ${entry.amountLabel}` : ''}
                          </span>
                        </span>
                        {inOther ? (
                          <span className="rr-cat-item-badge">{otherLabel}</span>
                        ) : quotaFull ? (
                          <span className="rr-cat-item-badge">
                            Đủ SL trả ({entry.maxForDetail})
                          </span>
                        ) : null}
                      </label>
                    );
                  })
                ) : (
                  <div className="small text-muted p-2">
                    {entries.length === 0
                      ? 'Không có mã sản phẩm khả dụng.'
                      : 'Không tìm thấy mã sản phẩm phù hợp.'}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="rr-cat-right">
          <label className="d-block mb-2">
            <span className="rr-cat-field-label">Ghi chú</span>

            <textarea
              className="form-control mt-1"
              rows={3}
              maxLength={500}
              placeholder={notePlaceholder}
              value={note}
              disabled={busy}
              onChange={event => onNoteChange(event.target.value)}
            />
          </label>

          <div className="row g-2">
            <label className="col-sm-6">
              <span className="small fw-semibold d-block mb-1">Cách tính</span>

              <select
                className="form-select"
                value={damageMode}
                disabled={busy}
                onChange={event => onDamageModeChange(event.target.value)}
              >
                <option value="percentage" disabled={!allowPercentage}>
                  Phần trăm (%)
                </option>
                <option value="fixed">Số tiền cố định (VND)</option>
              </select>
            </label>

            <label className="col-sm-6">
              <span className="small fw-semibold d-block mb-1">
                {damageMode === 'percentage' ? percentageLabel : fixedLabel}
              </span>

              <div className="rr-amount-input">
                <input
                  className="form-control"
                  type="number"
                  min="0"
                  max={limit ?? 0}
                  step={damageMode === 'percentage' ? '0.01' : '1'}
                  inputMode={damageMode === 'percentage' ? 'decimal' : 'numeric'}
                  value={damageValue}
                  disabled={busy || (selectedIds.length > 0 && limit == null)}
                  onKeyDown={event => {
                    if (['e', 'E', '+', '-'].includes(event.key)) {
                      event.preventDefault();
                    }
                  }}
                  onChange={event =>
                    onDamageValueChange(
                      boundBatchInputValue(event.target.value, damageMode, limit)
                    )
                  }
                  onBlur={event => {
                    if (event.target.value === '') {
                      onDamageValueBlur?.();
                    }
                  }}
                />
                <span aria-hidden="true">
                  {damageMode === 'percentage' ? '%' : 'đ'}
                </span>
              </div>
            </label>
          </div>

          <small className="rr-field-hint">
            {damageMode === 'percentage' ? percentageHint : fixedHint}
          </small>

          {basisWarning && (
            <p className="small text-warning mb-0 mt-1">{basisWarning}</p>
          )}

          {summaryText && (
            <div className={`small mt-2 ${summaryInvalid ? 'text-danger' : 'fw-semibold'}`}>
              {summaryText}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Component giao diện nghiệm thu hàng loạt các hiện vật đơn thuê theo hai nhóm hỏng và mất
 */
function RentalBatchInspectionFields({
  data,
  slots,
  draft,
  busy,
  onChange,
}) {
  /**
   * Định dạng số tiền sang chuỗi hiển thị kiểu Việt Nam kèm ký hiệu đồng trong khối nghiệm thu thuê
   */
  const money = value =>
    Number(value || 0).toLocaleString('vi-VN') + 'đ';

  const damagedSet = new Set((draft?.damagedIds || []).map(String));
  const missingSet = new Set((draft?.missingIds || []).map(String));

  const issueCountByDetail = new Map();
  for (const detail of data?.items || []) {
    const detailId = String(detail.detailId);
    const count = (data?.physicalItems || []).filter(
      item =>
        item.status === 'handed_over' &&
        item.itemId &&
        String(item.detailId) === detailId &&
        (damagedSet.has(String(item.itemId)) ||
          missingSet.has(String(item.itemId)))
    ).length;
    issueCountByDetail.set(detailId, count);
  }

  const entries = (data?.items || []).flatMap(detail => {
    const detailId = String(detail.detailId);
    const maxForDetail = Math.max(0, Number(detail.quantity || 0));
    const currentIssueCountForDetail = issueCountByDetail.get(detailId) || 0;
    const hasBasis =
      Number.isSafeInteger(detail.compensationValuePerUnit) &&
      detail.compensationValuePerUnit > 0;

    return (data?.physicalItems || [])
      .filter(
        item =>
          item.status === 'handed_over' &&
          item.itemId &&
          String(item.detailId) === detailId
      )
      .map(item => ({
        itemId: String(item.itemId),
        itemCode: item.itemCode || String(item.itemId),
        detailId,
        productName: detail.name || 'Trang phục',
        sku: detail.sku || '',
        maxForDetail,
        currentIssueCountForDetail,
        hasBasis,
        depositPerUnit: detail.depositPerUnit,
        amountLabel:
          detail.compensationValuePerUnit > 0
            ? `Giá trị: ${money(detail.compensationValuePerUnit)}`
            : detail.depositPerUnit != null
              ? `Cọc: ${money(detail.depositPerUnit)}`
              : '',
        searchText: [item.itemCode, detail.name, detail.sku]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      }));
  });

  const allHaveBasis =
    entries.length === 0 || entries.every(entry => entry.hasBasis);

  /**
   * Tính mức bồi thường cố định tối đa dựa trên tiền cọc nhỏ nhất trong nhóm hiện vật đã chọn
   */
  const calcFixedLimit = ids => {
    if (!ids.length) return null;
    const deposits = ids
      .map(id => entries.find(e => e.itemId === id)?.depositPerUnit)
      .filter(d => Number.isSafeInteger(d) && d >= 0);
    if (deposits.length !== ids.length) return null;
    return Math.min(...deposits);
  };

  const damagedSlots = slots.filter(
    slot => slot.inspectionResult === 'needs_service'
  );
  const missingSlots = slots.filter(
    slot => slot.inspectionResult === 'missing'
  );

  const damagedAmounts = damagedSlots.map(inspectionAmount);
  const damagedValid = damagedAmounts.every(val => val != null);
  const damagedTotal = damagedValid
    ? damagedAmounts.reduce((sum, val) => sum + val, 0)
    : 0;

  const missingAmounts = missingSlots.map(inspectionAmount);
  const missingValid = missingAmounts.every(val => val != null);
  const missingTotal = missingValid
    ? missingAmounts.reduce((sum, val) => sum + val, 0)
    : 0;

  const damagedLimit =
    draft.damagedMode === 'percentage'
      ? 100
      : calcFixedLimit(draft.damagedIds);
  const missingLimit =
    draft.missingMode === 'percentage'
      ? 100
      : calcFixedLimit(draft.missingIds);

  /**
   * Bật hoặc tắt lựa chọn một mã hiện vật vào nhóm hỏng hoặc mất mà không cho phép trùng nhóm
   */
  const toggleIn = (field, otherField, itemId, checked) => {
    const current = new Set((draft[field] || []).map(String));
    const other = new Set((draft[otherField] || []).map(String));

    if (checked) {
      if (other.has(itemId)) return;
      current.add(itemId);
    } else {
      current.delete(itemId);
    }

    onChange({ [field]: [...current] });
  };

  return (
    <>
      <InspectionCategoryBox
        title="Sản phẩm hỏng/ cần xử lý"
        entries={entries}
        selectedIds={draft.damagedIds}
        otherSelectedSet={missingSet}
        otherLabel="Đã chọn Mất"
        onToggleItem={(itemId, checked) =>
          toggleIn('damagedIds', 'missingIds', itemId, checked)
        }
        damageMode={draft.damagedMode}
        onDamageModeChange={mode =>
          onChange({
            damagedMode: mode,
            damagedValue: '0',
          })
        }
        damageValue={draft.damagedValue}
        onDamageValueChange={value => onChange({ damagedValue: value })}
        onDamageValueBlur={() => onChange({ damagedValue: '0' })}
        limit={damagedLimit}
        allowPercentage={allHaveBasis}
        percentageLabel="Mức độ hư hỏng TB (%)"
        fixedLabel="Bồi thường / món (VND)"
        percentageHint="Đánh giá % hư hỏng trung bình (0–100%) áp dụng cho các sản phẩm hỏng đã tích."
        fixedHint={
          draft.damagedIds.length === 0
            ? 'Tích chọn sản phẩm hỏng bên trái để áp dụng mức bồi thường.'
            : damagedLimit == null
              ? 'Thiếu tiền cọc của hiện vật. Cần kiểm tra chi tiết đơn thuê.'
              : `Từ 0 đến ${money(damagedLimit)} mỗi hiện vật (theo tiền cọc nhỏ nhất trong nhóm đã chọn).`
        }
        basisWarning={
          !allHaveBasis && draft.damagedMode === 'percentage'
            ? 'Có sản phẩm chưa có giá trị để tính %. Vui lòng chuyển sang Số tiền cố định.'
            : ''
        }
        note={draft.damagedNote}
        onNoteChange={note => onChange({ damagedNote: note })}
        notePlaceholder="Ghi chú tình trạng hỏng / cần xử lý..."
        summaryInvalid={draft.damagedIds.length > 0 && !damagedValid}
        summaryText={
          draft.damagedIds.length === 0
            ? 'Chưa tích sản phẩm hỏng (tất cả sản phẩm chưa chọn mặc định Nguyên vẹn).'
            : !damagedValid
              ? 'Nhập mức bồi thường hợp lệ cho nhóm sản phẩm hỏng.'
              : `Bồi thường nhóm hỏng (${draft.damagedIds.length} món): ${money(damagedTotal)}`
        }
        busy={busy}
      />

      <InspectionCategoryBox
        title="Sản phẩm Mất"
        entries={entries}
        selectedIds={draft.missingIds}
        otherSelectedSet={damagedSet}
        otherLabel="Đã chọn Hỏng"
        onToggleItem={(itemId, checked) =>
          toggleIn('missingIds', 'damagedIds', itemId, checked)
        }
        damageMode={draft.missingMode}
        onDamageModeChange={mode =>
          onChange({
            missingMode: mode,
            missingValue: mode === 'percentage' ? '100' : '0',
          })
        }
        damageValue={draft.missingValue}
        onDamageValueChange={value => onChange({ missingValue: value })}
        onDamageValueBlur={() =>
          onChange({
            missingValue: draft.missingMode === 'percentage' ? '100' : '0',
          })
        }
        limit={missingLimit}
        allowPercentage={allHaveBasis}
        percentageLabel="Mức bồi thường (%)"
        fixedLabel="Bồi thường / món (VND)"
        percentageHint="Phần trăm giá trị sản phẩm (0–100%) áp dụng cho các sản phẩm mất đã tích."
        fixedHint={
          draft.missingIds.length === 0
            ? 'Tích chọn sản phẩm mất bên trái để tính bồi thường.'
            : missingLimit == null
              ? 'Thiếu tiền cọc của hiện vật. Cần kiểm tra chi tiết đơn thuê.'
              : `Từ 0 đến ${money(missingLimit)} mỗi hiện vật (theo tiền cọc nhỏ nhất trong nhóm đã chọn).`
        }
        basisWarning={
          !allHaveBasis && draft.missingMode === 'percentage'
            ? 'Có sản phẩm chưa có giá trị để tính %. Vui lòng chuyển sang Số tiền cố định.'
            : ''
        }
        note={draft.missingNote}
        onNoteChange={note => onChange({ missingNote: note })}
        notePlaceholder="Ghi chú sản phẩm bị mất..."
        summaryInvalid={draft.missingIds.length > 0 && !missingValid}
        summaryText={
          draft.missingIds.length === 0
            ? 'Chưa tích sản phẩm mất.'
            : !missingValid
              ? 'Nhập mức bồi thường hợp lệ cho nhóm sản phẩm mất.'
              : `Bồi thường nhóm mất (${draft.missingIds.length} món): ${money(missingTotal)}`
        }
        busy={busy}
      />
    </>
  );
}

/**
 * Component hiển thị, gán và bàn giao mã hiện vật thực tế cho các dòng trang phục đơn thuê
 */
function RentalInventoryFields({
  orderId,
  data,
  busy,
  run,
  inspections = {},
  setInspections,
  embedded = false,
}) {
  const [selectedByDetail, setSelectedByDetail] = useState({});
  const [filters, setFilters] = useState({});

  useEffect(() => {
    setSelectedByDetail({});
    setFilters({});
  }, [orderId]);

  if (!data?.canManage || data.completed) return null;

  const details = data.physicalDetails || [];
  const items = data.physicalItems || [];
  const batchDetails = data.items || [];

  /**
   * Lọc danh sách hiện vật vật lý thuộc về một dòng chi tiết đơn thuê cụ thể
   */
  const itemsFor = detailId =>
    items.filter(
      item => String(item.detailId) === String(detailId)
    );

  const needsLink = details.some(
    detail =>
      itemsFor(detail.detailId).length !== detail.quantity
  );

  const needsHandover =
    ['renting', 'overdue', 'partially_returned'].includes(
      data.rentalStatus
    ) &&
    items.some(item => item.status === 'assigned');

  const canEditSelection =
    ['renting', 'overdue', 'partially_returned'].includes(data.rentalStatus) ||
    data.canSelectInventory !== false;
  const showSelectionForm = canEditSelection && (needsLink || needsHandover);

  /**
   * Lấy danh sách mã hiện vật đã gán cố định của dòng đơn thuê để khóa thao tác bỏ chọn
   */
  const getLockedCodes = detailId =>
    itemsFor(detailId)
      .map(item => item.itemCode)
      .filter(Boolean);

  /**
   * Hợp nhất các mã hiện vật đã khóa và mã mới chọn không trùng lặp cho dòng đơn thuê
   */
  const getSelected = detailId => {
    const locked = getLockedCodes(detailId);
    const chosen = selectedByDetail[detailId] || [];
    return [...new Set([...locked, ...chosen])];
  };

  /**
   * Cập nhật danh sách mã hiện vật mới chọn sau khi loại bỏ các mã đã khóa sẵn của dòng đơn thuê
   */
  const setDetailCodes = (detailId, nextCodes) => {
    const locked = getLockedCodes(detailId);
    const lockedSet = new Set(locked);
    const selectable = nextCodes
      .map(c => c.trim())
      .filter(c => c && !lockedSet.has(c));
    setSelectedByDetail(prev => ({
      ...prev,
      [detailId]: [...new Set(selectable)],
    }));
  };

  /**
   * Thêm hoặc bỏ một mã hiện vật chưa khóa khỏi danh sách đang chọn của dòng đơn thuê
   */
  const toggleCode = (detailId, code) => {
    if (getLockedCodes(detailId).includes(code)) return;
    const current = getSelected(detailId);
    if (current.includes(code)) {
      setDetailCodes(detailId, current.filter(item => item !== code));
    } else {
      setDetailCodes(detailId, [...current, code]);
    }
  };

  /**
   * Gộp các mã hiện vật đang gán và mã khả dụng không trùng lặp cho một dòng đơn thuê
   */
  const getPoolForDetail = detail => {
    const currentAssigned = itemsFor(detail.detailId)
      .map(item => ({ itemId: item.itemId, itemCode: item.itemCode }));
    const available = detail.availableItems || [];
    const seen = new Set();
    const pool = [];
    for (const entry of [...currentAssigned, ...available]) {
      if (entry?.itemCode && !seen.has(entry.itemCode)) {
        seen.add(entry.itemCode);
        pool.push(entry);
      }
    }
    return pool;
  };

  /**
   * Tự động chọn đủ hoặc cắt gọn số lượng mã hiện vật cho khớp với số lượng dòng đơn thuê
   */
  const handleQuickSelect = detail => {
    const current = getSelected(detail.detailId);
    const locked = getLockedCodes(detail.detailId);
    const pool = getPoolForDetail(detail);
    if (current.length >= detail.quantity) {
      const keep = [
        ...locked,
        ...current.filter(c => !locked.includes(c)).slice(0, Math.max(0, detail.quantity - locked.length)),
      ];
      setDetailCodes(detail.detailId, keep);
      return;
    }
    const existingSet = new Set(current);
    const needed = detail.quantity - current.length;
    const additions = pool
      .filter(item => !existingSet.has(item.itemCode))
      .slice(0, needed)
      .map(item => item.itemCode);
    setDetailCodes(detail.detailId, [...current, ...additions]);
  };

  /**
   * Chọn toàn bộ mã hiện vật khả dụng trong danh sách cho dòng chi tiết đơn thuê
   */
  const handleSelectAllAvailable = detail => {
    const pool = getPoolForDetail(detail);
    setDetailCodes(detail.detailId, pool.map(item => item.itemCode));
  };

  /**
   * Bỏ chọn toàn bộ các mã hiện vật chưa bị khóa của một dòng chi tiết đơn thuê
   */
  const handleClearDetail = detailId => {
    setDetailCodes(detailId, []);
  };

  const assignments = details.map(detail => ({
    detailId: detail.detailId,
    itemCodes: getSelected(detail.detailId),
  }));
  const allCodes = assignments.flatMap(row => row.itemCodes);
  const duplicate = new Set(allCodes).size !== allCodes.length;
  const complete = details.length > 0 && assignments.every((row, index) =>
    row.itemCodes.length === details[index].quantity);

  const labels = {
    assigned: 'Đã gán',
    handed_over: 'Đã giao',
    returned: 'Đã trả',
    damaged: 'Đã trả, hư hỏng',
    missing: 'Mất',
  };

  return (
    <section
      className={
        embedded
          ? 'rr-inv-section'
          : 'border rounded p-3 mb-3 rr-inv-section'
      }
    >
      {!embedded && (
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
          <h6 className="mb-0">Hiện vật của đơn thuê</h6>
        </div>
      )}

      {showSelectionForm ? (
        <>
          <p className="text-muted small mb-3">
            Chọn đúng itemCode hiện vật đã đóng/giao cho khách (bấm chọn nhanh hoặc tích từng mã bên dưới).
          </p>

          {details.map(detail => {
            const locked = getLockedCodes(detail.detailId);
            const lockedSet = new Set(locked);
            const selected = getSelected(detail.detailId);
            const selectableCount = selected.filter(code => !lockedSet.has(code)).length;
            const pool = getPoolForDetail(detail);
            const query = (filters[detail.detailId] || '').trim().toLowerCase();
            const filteredPool = query
              ? pool.filter(item => item.itemCode.toLowerCase().includes(query))
              : pool;
            const selectedSet = new Set(selected);
            const countExact = selected.length === detail.quantity;
            const countOver = selected.length > detail.quantity;

            return (
              <div key={detail.detailId} className="rr-inv-card mb-3">
                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                  <div>
                    <strong>{detail.name || 'Trang phục'}</strong>
                    {detail.sku ? <span className="text-muted"> · {detail.sku}</span> : null}
                  </div>
                  <span
                    className={`rr-inv-count ${
                      countExact ? 'is-ready' : countOver ? 'is-over' : ''
                    }`}
                  >
                    Đã chọn: {selected.length} / {detail.quantity}
                  </span>
                </div>

                {selected.length > 0 && (
                  <div className="rr-inv-selected-box" aria-label="Danh sách mã đang chọn">
                    {selected.map(code => {
                      const isLocked = lockedSet.has(code);
                      return (
                        <span key={code} className="rr-inv-selected-tag">
                          <span>{code}</span>
                          {!isLocked && (
                            <button
                              type="button"
                              className="rr-inv-remove"
                              aria-label={`Xóa mã ${code}`}
                              title={`Xóa ${code}`}
                              disabled={busy}
                              onClick={() => toggleCode(detail.detailId, code)}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                )}

                {pool.length > 0 ? (
                  <>
                    <div className="rr-inv-toolbar">
                      <button
                        type="button"
                        className="rr-inv-btn rr-inv-btn-primary"
                        disabled={busy}
                        onClick={() => handleQuickSelect(detail)}
                      >
                        Chọn nhanh đủ {detail.quantity} mã
                      </button>
                      {pool.length <= detail.quantity && (
                        <button
                          type="button"
                          className="rr-inv-btn"
                          disabled={busy}
                          onClick={() => handleSelectAllAvailable(detail)}
                        >
                          Tích hết ({pool.length})
                        </button>
                      )}
                      {selectableCount > 0 && (
                        <button
                          type="button"
                          className="rr-inv-btn"
                          disabled={busy}
                          onClick={() => handleClearDetail(detail.detailId)}
                        >
                          Bỏ chọn tất cả
                        </button>
                      )}
                      <input
                        type="search"
                        className="form-control rr-inv-search"
                        placeholder="Lọc nhanh itemCode..."
                        disabled={busy}
                        value={filters[detail.detailId] || ''}
                        onChange={event =>
                          setFilters(prev => ({ ...prev, [detail.detailId]: event.target.value }))
                        }
                      />
                    </div>

                    <div className="rr-inv-grid">
                      {filteredPool.length > 0 ? (
                        filteredPool.map(item => {
                          const checked = selectedSet.has(item.itemCode);
                          const isLocked = lockedSet.has(item.itemCode);
                          return (
                            <label
                              key={item.itemId || item.itemCode}
                              className={`rr-inv-chip ${checked ? 'is-checked' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy || isLocked}
                                onChange={() => toggleCode(detail.detailId, item.itemCode)}
                              />
                              <span title={item.itemCode}>{item.itemCode}</span>
                            </label>
                          );
                        })
                      ) : (
                        <span className="small text-muted">Không có mã nào khớp từ khóa lọc.</span>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="small text-muted mb-0">
                    Không có hiện vật khả dụng trong kho chi nhánh cho sản phẩm này.
                  </p>
                )}

                {countOver && (
                  <p className="small text-danger mt-1 mb-0">
                    Đang chọn thừa {selected.length - detail.quantity} mã, vui lòng bấm × để bỏ bớt.
                  </p>
                )}
              </div>
            );
          })}

          {duplicate && <p role="alert" className="text-danger">Mã hiện vật bị trùng trong đơn.</p>}
          {!complete && <p className="small text-muted">Chọn đủ số lượng hiện vật cho từng dòng sản phẩm.</p>}

          <button
            type="button"
            className="rr-inv-btn rr-inv-btn-submit"
            disabled={busy || duplicate || !complete}
            onClick={() =>
              run(() =>
                linkRentalInventory(
                  orderId,
                  assignments
                )
              )
            }
          >
            Xác nhận đúng hiện vật
          </button>
        </>
      ) : (
        <>
          {setInspections && (
            <p>
              Chọn kết quả cho đúng hiện vật trả đợt này;
              để trống món chưa trả.
            </p>
          )}

          {items.length ? (
            items.map(item => (
              <div
                key={item.itemId || item.itemCode}
                className="mb-2"
              >
                <strong>{item.itemCode}</strong>{' '}

                {setInspections &&
                  item.status === 'handed_over' &&
                  batchDetails.some(
                    detail =>
                      String(detail.detailId) ===
                      String(item.detailId)
                  ) ? (
                  <select
                    className="form-select"
                    aria-label={`Kết quả nghiệm thu ${item.itemCode}`}
                    disabled={busy}
                    value={inspections[item.itemId] || ''}
                    onChange={event =>
                      setInspections(previous => ({
                        ...previous,
                        [item.itemId]: event.target.value,
                      }))
                    }
                  >
                    <option value="">
                      Chưa chọn / chưa trả đợt này
                    </option>

                    <option value="ok">
                      Nguyên vẹn
                    </option>

                    <option value="needs_service">
                      Hư hỏng — cần xử lý
                    </option>

                    <option value="missing">
                      Mất đồ
                    </option>
                  </select>
                ) : (
                  <span>
                    ({labels[item.status] || item.status})
                  </span>
                )}
              </div>
            ))
          ) : (
            <p>Chưa xác nhận hiện vật cho đơn thuê.</p>
          )}
        </>
      )}
      {data.inventoryReady && <p role="status" className="text-success mb-0 mt-2">Đã xác nhận đủ hiện vật.</p>}
      {!showSelectionForm && data.inventoryError && <p role="alert" className="text-danger mb-0 mt-2">{data.inventoryError}</p>}
    </section>
  );
}

/**
 * Component tải và hiển thị phần gán hiện vật cùng video đóng gói nhận hàng của đơn hàng
 */
function RentalDeliveryVideosBody({
  orderId,
  readOnly,
  orderType,
  onChange,
}) {
  const {
    data,
    error,
    busy,
    upload,
    run,
  } = useRentalEvidence(orderId, orderType);

  useEffect(() => {
    onChange?.(data);
  }, [data, onChange]);

  return (
    <section className="modal-section-card">
      <div className="modal-section-header">
        <h6 className="modal-section-title">
          5. Video giao hàng và nhận hàng
        </h6>
      </div>

      {error && (
        <div
          role="alert"
          className="alert alert-danger"
        >
          {error}
        </div>
      )}

      {orderType === 'rental' && !readOnly && (
        <RentalInventoryFields
          orderId={orderId}
          data={data}
          busy={busy}
          run={run}
        />
      )}

      {orderType === 'sale' && (
        <SalesInventoryFields
          key={orderId}
          orderId={orderId}
          data={data}
          busy={busy}
          run={run}
          readOnly={readOnly}
        />
      )}

      {data ? (
        <EvidenceVideos
          data={data}
          busy={busy}
          upload={upload}
          stage="delivery"
          orderType={orderType}
          readOnly={readOnly}
        />
      ) : (
        <p>Đang tải video…</p>
      )}

      {(orderType === 'sale' || orderType === 'rental') &&
        data?.videoPermissions?.packing &&
        !data.packingVideo && (
          <p className="small text-muted mt-2">
            Chi nhánh cần tải video đóng hàng trước khi tạo vận đơn
            hoặc xác nhận đã giao.
          </p>
        )}

      {busy && (
        <p role="status">
          Đang tải video lên…
        </p>
      )}
    </section>
  );
}
/**
 * Tạo danh sách vị trí hiện vật nghiệm thu đơn bán theo trạng thái cần xử lý hoặc nguyên vẹn
 */
function saleInspectionSlots(data, draft = DEFAULT_INSPECTION_DRAFT) {
  const damagedSet = new Set((draft?.damagedIds || []).map(String));

  return (data?.salesInspection?.lines || []).flatMap(line => {
    const qty = Math.max(0, Number(line.quantity || 0));
    const candidates = line.candidates || [];
    const damagedItems = candidates.filter(item =>
      damagedSet.has(String(item.itemId))
    );
    const okPool = candidates.filter(
      item => !damagedSet.has(String(item.itemId))
    );
    const okCount = Math.max(0, qty - damagedItems.length);
    const chosen = [
      ...damagedItems.map(candidate => ({
        candidate,
        inspectionResult: 'needs_service',
        damageMode: draft?.damagedMode || 'percentage',
        damageValue: draft?.damagedValue ?? '0',
        note: draft?.damagedNote || '',
      })),
      ...okPool.slice(0, okCount).map(candidate => ({
        candidate,
        inspectionResult: 'ok',
        damageMode: 'fixed',
        damageValue: '0',
        note: '',
      })),
    ];

    return Array.from({ length: qty }, (_, index) => {
      const picked = chosen[index];
      const itemId = picked?.candidate ? String(picked.candidate.itemId) : '';

      return {
        key: `sale:${line.detailId}:${index}`,
        line,
        index,
        itemId,
        inspectionResult: picked?.inspectionResult || 'ok',
        damageMode: picked?.damageMode || 'percentage',
        damageValue: picked?.damageValue ?? '0',
        note: picked?.note || '',
        candidate: picked?.candidate,
      };
    });
  });
}

/**
 * Tính trước tiền khấu trừ hư hỏng cho từng hiện vật trả hàng mua dựa trên tiền hàng
 */
function salePreviewFee(slot) {
  const base = slot.candidate?.baseAmount;

  if (!Number.isSafeInteger(base) || base < 0) return null;
  if (slot.inspectionResult === 'ok') return 0;
  if (slot.inspectionResult !== 'needs_service') return null;

  const raw = String(slot.damageValue).trim();
  const value = Number(raw);

  if (
    !/^\d+(\.\d{1,2})?$/.test(raw) ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    return null;
  }

  if (slot.damageMode === 'percentage') {
    return value <= 100
      ? Number(
        (
          BigInt(base) *
          BigInt(Math.round(value * 100)) +
          5000n
        ) / 10000n
      )
      : null;
  }

  return (
    slot.damageMode === 'fixed' &&
    Number.isSafeInteger(value) &&
    value <= base
  )
    ? value
    : null;
}

/**
 * Component giao diện nghiệm thu hàng loạt sản phẩm hư hỏng cho yêu cầu trả hàng đơn bán
 */
function SalesInspectionFields({
  data,
  slots,
  draft,
  busy,
  onChange,
}) {
  /**
   * Định dạng số tiền sang chuỗi Việt Nam đồng trong khung nghiệm thu trả hàng đơn bán
   */
  const money = value => Number(value || 0).toLocaleString('vi-VN') + 'đ';
  const damagedSet = new Set((draft?.damagedIds || []).map(String));
  const emptySet = new Set();

  const lines = data?.salesInspection?.lines || [];
  const entries = lines.flatMap(line => {
    const detailId = String(line.detailId);
    const maxForDetail = Math.max(0, Number(line.quantity || 0));
    const candidates = line.candidates || [];
    const currentIssueCountForDetail = candidates.filter(c =>
      damagedSet.has(String(c.itemId))
    ).length;

    return candidates.map(item => ({
      itemId: String(item.itemId),
      itemCode: item.itemCode || String(item.itemId),
      detailId,
      productName: line.name || 'Trang phục',
      sku: '',
      maxForDetail,
      currentIssueCountForDetail,
      baseAmount: item.baseAmount,
      amountLabel: item.baseAmount != null ? `Tiền hàng: ${money(item.baseAmount)}` : '',
      searchText: [item.itemCode, line.name]
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
    }));
  });

  const damagedSlots = slots.filter(
    slot => slot.inspectionResult === 'needs_service'
  );
  const damagedFees = damagedSlots.map(salePreviewFee);
  const damagedValid = damagedFees.every(val => val != null);
  const damagedTotal = damagedValid
    ? damagedFees.reduce((sum, val) => sum + val, 0)
    : 0;

  /**
   * Tính mức khấu trừ cố định tối đa theo tiền hàng nhỏ nhất của các sản phẩm hỏng đã chọn
   */
  const calcFixedLimit = () => {
    if (!draft.damagedIds.length) return null;
    const bases = draft.damagedIds
      .map(id => entries.find(e => e.itemId === id)?.baseAmount)
      .filter(b => Number.isSafeInteger(b) && b >= 0);
    if (bases.length !== draft.damagedIds.length) return null;
    return Math.min(...bases);
  };

  const damagedLimit =
    draft.damagedMode === 'percentage' ? 100 : calcFixedLimit();

  return (
    <>
      <InspectionCategoryBox
        title="Sản phẩm hỏng/ cần xử lý"
        entries={entries}
        selectedIds={draft.damagedIds}
        otherSelectedSet={emptySet}
        otherLabel=""
        onToggleItem={(itemId, checked) => {
          const next = new Set((draft.damagedIds || []).map(String));
          if (checked) next.add(itemId);
          else next.delete(itemId);
          onChange({ damagedIds: [...next] });
        }}
        damageMode={draft.damagedMode}
        onDamageModeChange={mode =>
          onChange({
            damagedMode: mode,
            damagedValue: '0',
          })
        }
        damageValue={draft.damagedValue}
        onDamageValueChange={value => onChange({ damagedValue: value })}
        onDamageValueBlur={() => onChange({ damagedValue: '0' })}
        limit={damagedLimit}
        allowPercentage
        percentageLabel="Mức độ hư hỏng TB (%)"
        fixedLabel="Khấu trừ / món (VND)"
        percentageHint="Đánh giá % hư hỏng trung bình (0–100%) áp dụng cho các sản phẩm hỏng đã tích."
        fixedHint={
          draft.damagedIds.length === 0
            ? 'Tích chọn sản phẩm hỏng bên trái để áp dụng mức khấu trừ.'
            : damagedLimit == null
              ? 'Không xác định được tiền hàng tối đa.'
              : `Từ 0 đến ${money(damagedLimit)} mỗi hiện vật.`
        }
        basisWarning=""
        note={draft.damagedNote}
        onNoteChange={note => onChange({ damagedNote: note })}
        notePlaceholder="Ghi chú kiểm định sản phẩm hỏng..."
        summaryInvalid={draft.damagedIds.length > 0 && !damagedValid}
        summaryText={
          draft.damagedIds.length === 0
            ? 'Chưa tích sản phẩm hỏng (tất cả sản phẩm chưa chọn mặc định Nguyên vẹn).'
            : !damagedValid
              ? 'Nhập mức khấu trừ hợp lệ cho nhóm sản phẩm hỏng.'
              : `Tổng khấu trừ nhóm hỏng (${draft.damagedIds.length} món): ${money(damagedTotal)}`
        }
        busy={busy}
      />

      <p className="small text-muted mb-3">
        Lưu ý: Trả hàng mua chỉ ghi nhận sản phẩm hỏng/cần xử lý (không áp dụng trạng thái mất); các mã không tích được mặc định là nguyên vẹn.
      </p>
    </>
  );
}
/**
 * Modal xử lý trọn vẹn quy trình trả hàng thuê hoặc bán gồm video, nghiệm thu và hoàn tiền
 */
function RentalReturnWorkflowBody({
  orderId,
  onClose,
  orderType,
  readOnly,
}) {
  const {
    data,
    error,
    notice,
    busy,
    run,
    upload,
    api,
  } = useRentalEvidence(orderId, orderType);

  const isSale = orderType === 'sale';

  const [confirmed, setConfirmed] = useState(false);
  const [inspectionDraft, setInspectionDraft] = useState(
    DEFAULT_INSPECTION_DRAFT
  );
  const [inspectionNote, setInspectionNote] = useState('');

  const slots = rentalInspectionSlots(data, inspectionDraft);
  const saleSlots = saleInspectionSlots(data, inspectionDraft);
  const hasRentalIssue =
    inspectionDraft.damagedIds.length > 0 ||
    inspectionDraft.missingIds.length > 0;

  const saleErrors = [];

  if (isSale) {
    if (data?.inspectionError) {
      saleErrors.push(data.inspectionError);
    }

    if (!saleSlots.length) {
      saleErrors.push('Chưa có danh sách hiện vật cần nghiệm thu.');
    }

    const used = new Set();

    for (const slot of saleSlots) {
      const label = `${slot.line.name} — món ${slot.index + 1}`;

      if (!slot.candidate) {
        saleErrors.push(`${label}: chọn mã hiện vật hợp lệ.`);
      } else if (used.has(slot.itemId)) {
        saleErrors.push(`${label}: mã hiện vật bị trùng.`);
      }

      used.add(slot.itemId);

      if (salePreviewFee(slot) == null) {
        saleErrors.push(
          `${label}: kiểm tra tình trạng và mức bồi thường.`
        );
      }
    }
  }

  const saleQuoteKey = JSON.stringify({
    shippingRefundAmount: data?.salesInspection?.shippingRefundAmount || 0,
    items: saleSlots.map(slot => [
      slot.key,
      slot.itemId,
      slot.candidate?.baseAmount,
      slot.inspectionResult,
      slot.damageMode,
      slot.damageValue,
      slot.note,
    ]),
  });

  const saleGoodsPreview = saleSlots.reduce(
    (sum, slot) => sum + (slot.candidate?.baseAmount || 0), 0
  );
  const saleDamagePreview = saleSlots.reduce(
    (sum, slot) => sum + (salePreviewFee(slot) || 0), 0
  );
  const saleShippingRefund = data?.salesInspection?.shippingRefundAmount || 0;
  const saleRefundPreview = saleGoodsPreview - saleDamagePreview + saleShippingRefund;

  const needsInventoryLink =
    !isSale &&
    (data?.physicalDetails || []).some(detail => {
      const rows = (data.physicalItems || []).filter(
        item => String(item.detailId) === String(detail.detailId)
      );

      return (
        rows.length !== detail.quantity ||
        rows.some(item => item.status === 'assigned')
      );
    });

  const inventoryErrors = [];

  if (!isSale) {
    if (needsInventoryLink) {
      inventoryErrors.push(
        'Cần xác nhận đủ mã hiện vật đã bàn giao.'
      );
    }

    if (!slots.length) {
      inventoryErrors.push(
        'Không có hiện vật cần nghiệm thu trong đợt này.'
      );
    }

    const used = new Set();

    for (const slot of slots) {
      const label = `${slot.detail.name} — món ${slot.index + 1}`;

      if (
        !slot.candidates.some(
          item => String(item.itemId) === slot.itemId
        )
      ) {
        inventoryErrors.push(
          `${label}: chưa chọn mã hiện vật hợp lệ.`
        );
      } else if (used.has(slot.itemId)) {
        inventoryErrors.push(
          `${label}: mã hiện vật bị chọn trùng.`
        );
      }

      used.add(slot.itemId);

      if (
        !['ok', 'needs_service', 'missing'].includes(
          slot.inspectionResult
        )
      ) {
        inventoryErrors.push(
          `${label}: chưa chọn tình trạng.`
        );
      } else if (inspectionAmount(slot) == null) {
        inventoryErrors.push(
          `${label}: mức bồi thường không hợp lệ.`
        );
      }
    }
  }

  const totalAssessedDamage = slots.reduce(
    (sum, slot) => sum + (inspectionAmount(slot) || 0),
    0
  );

  if (!isSale && !Number.isSafeInteger(totalAssessedDamage)) {
    inventoryErrors.push(
      'Tổng bồi thường vượt giới hạn xử lý.'
    );
  }

  const quoteKey = JSON.stringify(
    slots.map(slot => [
      slot.key,
      slot.itemId,
      slot.inspectionResult,
      slot.damageMode,
      slot.damageValue,
      slot.damageMode === 'percentage'
        ? slot.detail.compensationValuePerUnit
        : slot.detail.depositPerUnit,
    ])
  );

  useEffect(() => {
    setConfirmed(false);
  }, [quoteKey, saleQuoteKey]);

  const completionErrors = [
    ...inventoryErrors,
    ...saleErrors,
  ];
  if (!data?.returnReceivedVideo) {
    completionErrors.push(
      'Chưa có video shop nhận đồ trả.'
    );
  }

  if (!confirmed) {
    completionErrors.push(
      'Chưa tích xác nhận kết quả nghiệm thu.'
    );
  }

  const inspectionRows = slots.map(slot => ({
    itemId: slot.itemId,
    inspectionResult: slot.inspectionResult,
    damageMode:
      slot.inspectionResult === 'ok'
        ? 'fixed'
        : slot.damageMode,
    damageValue:
      slot.inspectionResult === 'ok'
        ? 0
        : slot.damageValue,
    expectedBaseValue: slot.detail.compensationValuePerUnit,
    note: slot.note.trim(),
  }));

  /**
   * Cập nhật bản nháp kết quả nghiệm thu và bỏ tích xác nhận để người dùng kiểm tra lại
   */
  function handleDraftChange(patch) {
    setInspectionDraft(previous => ({
      ...previous,
      ...patch,
    }));

    setConfirmed(false);
  }

  useEffect(() => {
    setInspectionDraft(DEFAULT_INSPECTION_DRAFT);
    setConfirmed(false);
    setInspectionNote('');
  }, [data?.shipment?._id]);

  const [batchNotice, setBatchNotice] = useState('');
  const errorRef = useRef(null);

  useEffect(() => {
    if (error) {
      errorRef.current?.scrollIntoView?.({
        block: 'nearest',
      });
    }
  }, [error]);

  const shipment = data?.shipment;
  const status = shipment?.shipmentStatus;

  /**
   * Định dạng thời gian sang chuỗi ngày giờ tiếng Việt hoặc trả về dấu gạch ngang nếu trống
   */
  const date = value =>
    value
      ? new Date(value).toLocaleString('vi-VN')
      : '—';

  return (
    <ReturnFlowModal
      className="rental-return-modal"
      show
      onHide={() => !busy && onClose()}
      size="lg"
      centered
      backdrop="static"
    >
      <ReturnFlowModal.Header closeButton={!busy}>
        <ReturnFlowModal.Title>
          {isSale
            ? 'Trả hàng đã mua'
            : 'Trả đồ thuê'}{' '}
          {data?.orderCode
            ? `#${data.orderCode}`
            : ''}
        </ReturnFlowModal.Title>
      </ReturnFlowModal.Header>

      <ReturnFlowModal.Body
        style={{
          maxHeight: '75vh',
          overflowY: 'auto',
        }}
      >
        {error && (
          <div
            ref={errorRef}
            role="alert"
            className="alert alert-danger"
          >
            {error}
          </div>
        )}

        {notice && !data?.completed && (
          <div
            role="status"
            className="alert alert-success"
          >
            {notice}
          </div>
        )}

        {!data ? (
          <p>Đang tải thông tin trả đồ…</p>
        ) : (
          <>

            <section className="border rounded p-3 mb-3">
              <h6>
                {isSale
                  ? 'Khách hàng & đơn mua'
                  : 'Khách hàng & thời gian thuê'}
              </h6>

              <div>
                {data.customer.name} · {data.customer.phone}
              </div>

              <p>{data.customer.address}</p>

              <div>
                {isSale ? (
                  <>Ngày mua: {date(data.createdAt)}</>
                ) : (
                  <>
                    Ngày thuê: {date(data.startDate)}
                    {' · '}
                    Hạn trả: {date(data.dueDate)}
                  </>
                )}
              </div>

              <hr />

              <strong>
                Nơi nhận trả: {data.shop.name}
              </strong>

              <div>
                {data.shop.address} · {data.shop.phone}
              </div>
            </section>

            <section className="border rounded p-3 mb-3">
              <h6>
                {!isSale && data.isPartialOrder
                  ? 'Trang phục trả đợt này'
                  : 'Trang phục hoàn trả'}
                {' '}
                (
                {data.items.reduce(
                  (sum, item) => sum + Number(item.quantity || 0),
                  0
                )}
                {' '}hiện vật)
              </h6>
              <div className="rr-table-wrap">
                <table className="table align-middle mb-0">
                  <thead>
                    <tr>
                      <th>Sản phẩm</th>
                      <th>Phân loại</th>
                      <th>Số lượng</th>
                    </tr>
                  </thead>

                  <tbody>
                    {data.items.map(item => (
                      <tr key={item.id}>
                        <td>
                          {item.image && (
                            <img
                              src={item.image}
                              alt=""
                              style={{
                                width: 48,
                                height: 60,
                                objectFit: 'cover',
                                marginRight: 10,
                              }}
                            />
                          )}

                          {item.name}

                          <div className="small text-muted">
                            {item.sku}
                          </div>
                        </td>

                        <td>
                          {[item.size, item.color]
                            .filter(Boolean)
                            .join(' · ')}
                        </td>

                        <td>{item.quantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="border rounded p-3 mb-3">
              <h6>Video trả đồ và nhận đồ trả</h6>

              <EvidenceVideos
                orderType={orderType}
                readOnly={readOnly}
                data={data}
                busy={busy}
                upload={upload}
                stage="return"
              />
            </section>

            {!isSale &&
              data.isPartialOrder &&
              !data.completed && (
                <div className="alert alert-info py-2 small mb-3">
                  Đã hoàn cọc các đợt trước:{' '}

                  <strong>
                    {Number(
                      data.refundedDepositAmount || 0
                    ).toLocaleString('vi-VN')}đ
                  </strong>

                  {Number(
                    data.deductedDepositAmount || 0
                  ) > 0 && (
                      <>
                        {' · '}
                        Đã khấu trừ:{' '}

                        <strong>
                          {Number(
                            data.deductedDepositAmount
                          ).toLocaleString('vi-VN')}đ
                        </strong>
                      </>
                    )}

                  {' · '}
                  Cọc còn lại đang giữ:{' '}

                  <strong>
                    {Number(
                      data.remainingDepositAmount || 0
                    ).toLocaleString('vi-VN')}đ
                  </strong>
                </div>
              )}

            {batchNotice && !data.completed && (
              <div
                role="status"
                className="alert alert-success"
              >
                {batchNotice}
              </div>
            )}

            {data.completed && (
              <div
                role="status"
                className="alert alert-success"
              >
                {isSale
                  ? 'Đã trả hàng hoàn tất. '
                  : 'Đã hoàn tất trả đồ. '}

                {data.refundedAmount != null &&
                  Number.isFinite(Number(data.refundedAmount)) && (
                    <>
                      Đã hoàn{' '}
                      {Number(data.refundedAmount).toLocaleString('vi-VN')}đ{' '}
                      {isSale ? 'tiền mua hàng' : 'tiền cọc'}{' '}
                      vào Ví Vestora của chủ đơn.
                    </>
                  )}
              </div>
            )}

            {/* Thêm khối chi tiết khấu trừ tại đây */}
            {isSale && data.completed && data.salesSettlement && (
              <div className="border rounded p-3 mb-3">
                <div>
                  Tổng khấu trừ hư hỏng:{' '}
                  <strong>
                    {Number(
                      data.salesSettlement.damageFee || 0
                    ).toLocaleString('vi-VN')}đ
                  </strong>
                </div>

                {(data.salesSettlement.items || []).map(row => (
                  <div
                    key={String(row.itemId)}
                    className="small mt-2"
                  >
                    {row.itemCode}:{' '}
                    {row.result === 'ok' ? 'Nguyên vẹn' : 'Cần xử lý'}
                    {' · '}Khấu trừ{' '}
                    {Number(row.damageFee || 0).toLocaleString('vi-VN')}đ
                    {' · '}Hoàn{' '}
                    {Number(row.refundAmount || 0).toLocaleString('vi-VN')}đ
                    {row.note && ` · ${row.note}`}
                  </div>
                ))}
              </div>
            )}

            {isSale &&
              data.requestBlockedReason &&
              !data.completed && (
                <p className="text-muted">
                  {data.requestBlockedReason}
                </p>
              )}

            {!data.completed &&
              (
                !shipment ||
                ['cancelled', 'failed'].includes(status)
              ) &&
              data.canRequest &&
              !readOnly &&
              !isSale && (
                data.simulatorEnabled ? (
                  <div className="mt-3">
                    {['cancelled', 'failed'].includes(status) && (
                      <div className="alert alert-warning py-2 mb-2 small">
                        Vận đơn trước đó đã bị{' '}
                        {status === 'cancelled'
                          ? 'hủy'
                          : 'thất bại'}.{' '}
                        Bạn có thể tạo lại vận đơn thu hồi GHN mới.
                      </div>
                    )}

                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        run(() => api.request(orderId))
                      }
                    >
                      Tạo đơn thu hồi đồ (GHN)
                    </button>
                  </div>
                ) : (
                  <div className="alert alert-info py-2 mb-0 small">
                    Vui lòng dùng nút thu hồi đồ thuê ở màn hình
                    chi tiết đơn hàng để chọn trang phục trả và
                    tạo vận đơn GHN.
                  </div>
                )
              )}

            {!data.completed &&
              (
                !shipment ||
                ['cancelled', 'failed'].includes(status)
              ) &&
              data.canRequest &&
              !readOnly &&
              isSale && (
                <div className="alert alert-info py-2 mb-0 small">
                  Vui lòng dùng nút tạo yêu cầu trả hàng qua GHN
                  ở màn hình chi tiết đơn hàng để chọn món cần trả
                  và địa chỉ lấy hàng.
                </div>
              )}

            {!data.completed &&
              data.canManage &&
              !readOnly && (
                <div className="mt-3">
                  {status === 'delivered' ? (
                    <>
                      {!isSale && (
                        <div className="border rounded p-3 mb-3">
                          <h6>
                            Nghiệm thu {slots.length} hiện vật của đợt trả
                          </h6>

                          <p className="small text-muted">
                            Tích chọn các mã sản phẩm hỏng hoặc mất (mỗi sản phẩm chỉ thuộc 1 trạng thái). Các sản phẩm không tích mặc định là nguyên vẹn.
                          </p>

                          {needsInventoryLink ? (
                            <RentalInventoryFields
                              embedded
                              orderId={orderId}
                              data={data}
                              busy={busy}
                              run={run}
                            />
                          ) : (
                            <RentalBatchInspectionFields
                              data={data}
                              slots={slots}
                              draft={inspectionDraft}
                              busy={busy}
                              onChange={handleDraftChange}
                            />
                          )}

                          <strong>
                            Tổng bồi thường đánh giá:
                            {' '}{totalAssessedDamage.toLocaleString('vi-VN')}đ
                          </strong>

                          <p className="small text-muted mt-2">
                            Phí quá hạn được trừ trước. Số thực thu không vượt
                            phần cọc quyết toán của đợt trả; cọc của món chưa trả
                            vẫn được giữ.
                          </p>

                          {hasRentalIssue && (
                            <label className="d-block mt-3">
                              Ghi chú chung của đợt trả (không bắt buộc)

                              <textarea
                                className="form-control"
                                rows={2}
                                maxLength={500}
                                value={inspectionNote}
                                disabled={busy}
                                onChange={event => {
                                  setInspectionNote(event.target.value);
                                  setConfirmed(false);
                                }}
                              />
                            </label>
                          )}
                        </div>
                      )}

                      {isSale && (
                        <section className="border rounded p-3 mb-3">
                          <h6>Nghiệm thu {saleSlots.length} hiện vật trả hàng mua</h6>
                          <p className="small text-muted">
                            Tích chọn các mã sản phẩm hỏng/cần xử lý và đánh giá % hư hỏng trung bình.
                            Tiền khấu trừ được tính trên tiền hàng thực trả của từng món.
                          </p>

                          <SalesInspectionFields
                            data={data}
                            slots={saleSlots}
                            draft={inspectionDraft}
                            busy={busy}
                            onChange={handleDraftChange}
                          />

                          {saleErrors.length === 0 && (
                            <section className="alert alert-info mb-0" aria-label="Tạm tính hoàn tiền" aria-live="polite">
                              <h6>Tạm tính hoàn tiền</h6>
                              <dl className="row mb-0">
                                <dt className="col-7">Tiền hàng các món trả</dt>
                                <dd className="col-5 text-end">{saleGoodsPreview.toLocaleString('vi-VN')}đ</dd>
                                <dt className="col-7">Khấu trừ hư hỏng</dt>
                                <dd className="col-5 text-end">{saleDamagePreview.toLocaleString('vi-VN')}đ</dd>
                                <dt className="col-7">Phí giao hàng được hoàn</dt>
                                <dd className="col-5 text-end">{saleShippingRefund.toLocaleString('vi-VN')}đ</dd>
                                <dt className="col-7">Tiền dự kiến hoàn ví</dt>
                                <dd className="col-5 text-end mb-0"><strong>{saleRefundPreview.toLocaleString('vi-VN')}đ</strong></dd>
                              </dl>
                            </section>
                          )}
                        </section>
                      )}

                      <label className="d-block mb-2">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          disabled={busy}
                          onChange={event =>
                            setConfirmed(event.target.checked)
                          }
                        />{' '}

                        Đã kiểm tra và ghi nhận đúng tình trạng từng hiện vật
                      </label>

                      {!data.returnReceivedVideo && (
                        <div
                          role="alert"
                          className="alert alert-warning py-2"
                        >
                          {isSale
                            ? 'Shop cần tải video nhận hàng trả ở mục phía trên trước khi hoàn tất và hoàn tiền.'
                            : 'Shop cần tải video nhận đồ trả ở mục phía trên trước khi hoàn tất và hoàn cọc.'}
                        </div>
                      )}

                      {completionErrors.length > 0 && (
                        <div className="alert alert-warning py-2" role="status">
                          Chưa thể hoàn tất:

                          <ul className="mb-0">
                            {completionErrors.map((message, index) => (
                              <li key={index}>{message}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <button
                        className="btn btn-success"
                        disabled={busy || completionErrors.length > 0}
                        onClick={async () => {
                          if (completionErrors.length) return;

                          const res = await run(() =>
                            isSale
                              ? api.complete(orderId, {
                                shipmentId: String(data.shipment._id),

                                inspections: saleSlots.map(slot => ({
                                  detailId: slot.line.detailId,
                                  itemId: slot.itemId,
                                  inspectionResult: slot.inspectionResult,

                                  damageMode:
                                    slot.inspectionResult === 'ok'
                                      ? 'fixed'
                                      : slot.damageMode,

                                  damageValue:
                                    slot.inspectionResult === 'ok'
                                      ? 0
                                      : slot.damageValue,

                                  expectedBaseValue:
                                    slot.candidate.baseAmount,

                                  note: slot.note.trim(),
                                })),
                              })
                              : api.complete(orderId, {
                                shipmentId: data.shipment._id,
                                inspections: inspectionRows,
                                note: hasRentalIssue ? inspectionNote.trim() : '',
                              })
                          );

                          const payload = res?.data || res;

                          if (
                            payload?.isPartial ||
                            payload?.status === 'partially_returned'
                          ) {
                            setConfirmed(false);
                            setInspectionDraft(DEFAULT_INSPECTION_DRAFT);
                            setInspectionNote('');

                            setBatchNotice(
                              `Đã hoàn ${Number(
                                payload.refundedAmount || 0
                              ).toLocaleString('vi-VN')}đ tiền cọc đợt này; đơn chuyển sang trạng thái đang trả một phần.`
                            );
                          }
                        }}
                      >
                        {isSale
                          ? 'Hoàn tất trả hàng & hoàn tiền'
                          : 'Hoàn tất trả đồ & hoàn cọc'}
                      </button>
                    </>
                  ) : (
                    shipment &&
                    ['preparing', 'shipped'].includes(status)
                  ) ? (
                    <p className="text-muted mb-0">
                      Vận đơn đang được Shipper xử lý; thao tác nghiệm thu sẽ mở sau khi hàng được giao về shop.
                    </p>
                  ) : null}
                </div>
              )}

            {busy && (
              <p role="status">
                Đang xử lý…
              </p>
            )}
          </>
        )}
      </ReturnFlowModal.Body>

      <ReturnFlowModal.Footer>
        <button
          className="btn btn-secondary"
          disabled={busy}
          onClick={onClose}
        >
          Đóng
        </button>
      </ReturnFlowModal.Footer>
    </ReturnFlowModal>
  );
}

/**
 * Component bọc luồng xử lý hoàn trả và nghiệm thu riêng cho đơn hàng bán
 */
export function SalesReturnWorkflow(props) {
  return (
    <RentalReturnWorkflow
      {...props}
      orderType="sale"
    />
  );
}

/**
 * Component bọc phần quản lý video đóng gói và nhận hàng riêng cho đơn hàng bán
 */
export function SalesDeliveryVideos(props) {
  return (
    <RentalDeliveryVideos
      {...props}
      orderType="sale"
    />
  );
}
