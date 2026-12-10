// [UC-53 / UC-72] Bảng ánh xạ trạng thái nội bộ của vận đơn sang nhãn tiếng Việt, class CSS chip và màu badge Bootstrap.
export const SHIPMENT_STATUS_MAP = {
  pending_confirmation: { text: 'Chờ xác nhận', chipClass: 'pending', color: 'secondary' },
  preparing: { text: 'Chờ lấy hàng', chipClass: 'confirmed', color: 'warning' },
  shipped: { text: 'Đang giao hàng', chipClass: 'processing', color: 'primary' },
  delivered: { text: 'Giao thành công', chipClass: 'completed', color: 'success' },
  failed: { text: 'Giao thất bại', chipClass: 'cancelled', color: 'danger' },
  cancelled: { text: 'Đã hủy', chipClass: 'cancelled', color: 'secondary' },
};

// [UC-53] Định dạng số tiền sang chuỗi tiền tệ tiếng Việt kèm hậu tố VND.
export const formatCurrency = (val) => {
  const num = Number(val || 0);
  const formatted = new Intl.NumberFormat('vi-VN').format(isNaN(num) ? 0 : num);
  return `${formatted} VND`;
};

/**
 * [UC-53 / UC-72] Định dạng ngày giờ theo chuẩn tiếng Việt (DD/MM/YYYY HH:mm; trả '—' nếu không hợp lệ).
 */
export const formatDate = (dateStr) => {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

// [UC-53 / UC-72] Làm sạch mô tả sự kiện vận chuyển: ẩn các thẻ nội bộ/Sandbox/Simulate và mã ShopID kỹ thuật trước khi hiển thị ra UI.
export const sanitizeTimelineText = (text) => {
  if (!text) return 'Cập nhật tiến trình';
  return String(text)
    .replace(/\s*\((?:[^()]*\([^()]*\))*[^()]*Shipper Simulate[^()]*\)/gi, '')
    .replace(/\s*\(Shipper Simulate\)/gi, '')
    .replace(/\s*\(Cập nhật trạng thái vận chuyển qua Sandbox\)/gi, '')
    .replace(/\s*\(Cập nhật trạng thái giao hàng\)/gi, '')
    .replace(/\s*\(Giao hàng thành công(?:\s*\(Có ảnh xác nhận\))?\)/gi, '')
    .replace(/\s*\(Đang giao hàng\)/gi, '')
    .replace(/\s*\(Có ảnh xác nhận\)/gi, '')
    .replace(/\s*\(Sandbox\)/gi, '')
    .replace(/\s*\(mô phỏng\)/gi, '')
    .replace(/Cập nhật thủ công:\s*/gi, '')
    .replace(/trên Shop (ID )?\d+/gi, 'tại cửa hàng')
    .replace(/sang Shop (ID )?\d+/gi, 'sang thông tin mới')
    .replace(/\s*\(\s*\)/g, '')
    .trim();
};

/**
 * [UC-53] Chuẩn hóa chuỗi tiếng Việt (bỏ dấu, tách cụm hành chính) phục vụ so khớp địa chỉ với danh mục GHN.
 * Bước tiếp theo: kết quả dùng trong autoMatchProvince, autoMatchWard và lọc danh mục.
 */
export const cleanText = (str) =>
  String(str || '')
    .replace(/đ/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^(?:(?:tp|t|tt|tx|p|x|q|h)\.(?:\s*)|(?:thanh pho|tinh|thi tran|thi xa|phuong|xa|quan|huyen)\s+)/i, '')
    .replace(/[\s\-_,.]/g, '');

/**
 * [UC-53] Chuẩn hóa danh mục Tỉnh/Thành GHN và lọc theo phạm vi Hà Nội (mặc định giữ toàn bộ nếu không khớp tên).
 * Bước tiếp theo: kết quả dùng cho dropdown chọn Tỉnh/Thành trên modal tạo/trả vận đơn GHN.
 */
export const filterHanoiProvinces = (list = []) => {
  const normalized = (Array.isArray(list) ? list : [])
    .filter(Boolean)
    .map((p) => {
      const name = p.name || p.ProvinceName || '';
      const id = p._id ?? p.ProvinceID;
      return {
        ...p,
        _id: id,
        ProvinceID: p.ProvinceID ?? id,
        name,
        ProvinceName: p.ProvinceName || name,
      };
    });
  const hanoiOnly = normalized.filter((p) => cleanText(p.name).includes('hanoi'));
  return hanoiOnly.length > 0 ? hanoiOnly : normalized;
};

/**
 * [UC-53] Tự động khớp Tỉnh/Thành phố từ dữ liệu địa chỉ khách hàng với danh mục GHN (hỗ trợ cả GHN v3 và v2).
 * Bước tiếp theo: dùng ID Tỉnh/Thành tìm được để tải danh sách Phường/Xã hoặc Quận/Huyện tương ứng.
 */
export const autoMatchProvince = (hint, fullAddr, provList) => {
  if (!Array.isArray(provList) || !provList.length) return null;
  const cHint = cleanText(hint);

  if (cHint) {
    // 1. So khớp trực tiếp theo ID (cả v3 _id và v2 ProvinceID)
    const byId = provList.find((p) => String(p._id ?? p.ProvinceID) === String(hint));
    if (byId) return byId;

    // Ánh xạ mã cũ v2 hoặc tên viết tắt phổ biến
    if (String(hint) === '201') {
      const hn = provList.find((p) => cleanText(p.name || p.ProvinceName).includes('hanoi') || String(p._id ?? p.ProvinceID) === '1000000');
      if (hn) return hn;
    }
    if (String(hint) === '202' || cHint === 'hcm' || cHint === 'tphcm') {
      const hcm = provList.find((p) => cleanText(p.name || p.ProvinceName).includes('hochiminh'));
      if (hcm) return hcm;
    }

    // 2. So khớp theo tên tỉnh (không tìm chuỗi con với gợi ý ngắn <= 2 ký tự để tránh khớp nhầm)
    const direct = provList.find((p) => {
      const pClean = cleanText(p.ProvinceName || p.name);
      const exts = Array.isArray(p.NameExtension) ? p.NameExtension : Array.isArray(p.extension_names) ? p.extension_names : [];
      return (
        pClean === cHint ||
        (cHint.length > 2 && pClean.length > 2 && (cHint.includes(pClean) || pClean.includes(cHint))) ||
        exts.some((ext) => cleanText(ext) === cHint)
      );
    });
    if (direct) return direct;
  }

  if (fullAddr) {
    // Ưu tiên kiểm tra phân đoạn cuối (Tỉnh/Thành phố thực sự) trước khi quét tên đường
    const rawParts = String(fullAddr).split(',').map((s) => s.trim()).filter(Boolean);
    const tailCandidates = rawParts.length > 1 ? rawParts.slice(-2).reverse() : rawParts;
    for (const seg of tailCandidates) {
      const cSeg = cleanText(seg);
      if (cSeg.length <= 2) continue;
      const bySeg = provList.find((p) => {
        const pClean = cleanText(p.ProvinceName || p.name);
        return pClean.length > 2 && (cSeg === pClean || cSeg.includes(pClean));
      });
      if (bySeg) return bySeg;
    }

    const cFull = cleanText(fullAddr);
    if (cFull) {
      const byAddr = provList.find((p) => {
        const pClean = cleanText(p.ProvinceName || p.name);
        return pClean.length > 2 && cFull.includes(pClean);
      });
      if (byAddr) return byAddr;
    }
  }

  return null;
};

/**
 * [UC-53] Tự động khớp Phường / Xã với danh mục GHN theo 6 tầng ưu tiên
 * (WardCode/_id -> mã GSO thuần số -> tên khớp chính xác -> tên mở rộng GHN -> chuỗi con > 2 ký tự -> tách đoạn Phường/Xã từ fullAddr).
 */
export const autoMatchWard = (wardNameHint, wardCodeHint = '', fullAddr = '', wardList = []) => {
  if (!Array.isArray(wardList) || !wardList.length) return null;

  const cHint = cleanText(wardNameHint);
  const rawCodeCandidate = String(wardCodeHint || wardNameHint || '').trim();

  // 1. Khớp trực tiếp qua WardCode / _id của GHN (cả v2 và v3) trước khi thử GSO
  if (rawCodeCandidate) {
    const targetCode = rawCodeCandidate.toLowerCase();
    const byCode = wardList.find((w) => {
      const wCode = String(w.WardCode || w._id || '').trim().toLowerCase();
      return wCode && wCode === targetCode;
    });
    if (byCode) return byCode;
  }

  // 2. Khớp qua GovernmentCode GSO chỉ khi đầu vào thuần chữ số (tránh "12 Hàng Bạc" bị parseInt -> 12)
  if (/^\d+$/.test(rawCodeCandidate)) {
    const numCode = Number(rawCodeCandidate);
    if (numCode > 0) {
      const byGov = wardList.find((w) => {
        if (!w.GovernmentCode) return false;
        return parseInt(w.GovernmentCode, 10) === numCode;
      });
      if (byGov) return byGov;
    }
  }

  // 3. Khớp chính xác tên đã chuẩn hóa
  if (cHint) {
    const exact = wardList.find((w) => cleanText(w.WardName || w.name) === cHint);
    if (exact) return exact;
  }

  // 4. Khớp qua NameExtension / extension_names của GHN (khớp chính xác hoặc chuỗi dài > 2 ký tự)
  if (cHint) {
    const byExt = wardList.find((w) => {
      const exts = Array.isArray(w.NameExtension) ? w.NameExtension : Array.isArray(w.extension_names) ? w.extension_names : [];
      return exts.some((ext) => {
        const extClean = cleanText(ext);
        if (!extClean) return false;
        return extClean === cHint || (cHint.length > 2 && extClean.length > 2 && extClean.includes(cHint));
      });
    });
    if (byExt) return byExt;
  }

  // 5. Khớp chuỗi con tên xã (yêu cầu chặt chẽ > 2 ký tự ở cả hai vế để tránh khớp sai)
  if (cHint && cHint.length > 2) {
    const sub = wardList.find((w) => {
      const wClean = cleanText(w.WardName || w.name);
      return wClean.length > 2 && (wClean.includes(cHint) || cHint.includes(wClean));
    });
    if (sub) return sub;
  }

  // 6. Khớp từ chuỗi địa chỉ đầy đủ (ưu tiên phân đoạn ghi phường/xã, bỏ qua số nhà/tên đường đầu tiên)
  if (fullAddr) {
    const segments = String(fullAddr).split(',').map((s) => s.trim()).filter(Boolean);
    const wardSegs = segments.filter((seg) => /^(?:(?:phường|xã|thị trấn|phuong|xa|thi tran)\b|(?:p|x|tt)\.)/i.test(seg));
    const searchOrder = wardSegs.length > 0
      ? wardSegs
      : segments.length > 1
        ? segments.slice(1)
        : segments;

    for (const seg of searchOrder) {
      const cSeg = cleanText(seg);
      if (!cSeg) continue;
      const exactSeg = wardList.find((w) => cleanText(w.WardName || w.name) === cSeg);
      if (exactSeg) return exactSeg;
      if (cSeg.length > 3) {
        const matchSeg = wardList.find((w) => {
          const wClean = cleanText(w.WardName || w.name);
          return wClean.length > 3 && cSeg.includes(wClean);
        });
        if (matchSeg) return matchSeg;
      }
    }
  }

  return null;
};

/**
 * [UC-53] Trích xuất và bóc tách dữ liệu địa chỉ khách hàng từ đơn hàng (thông tin người nhận, tỉnh/quận/phường, cờ GHN v3).
 * Bước tiếp theo: kết quả được truyền vào autoMatchProvince / autoMatchWard để tự điền form tạo hoặc thu hồi vận đơn.
 */
export const extractOrderAddressInfo = (order) => {
  if (!order) return {};

  const customer = order.customerId || order.customerInfo || order.customer || {};
  const info = (Array.isArray(customer.Information) ? customer.Information[0] : customer.Information) || {};
  const shipAddr = order.shippingAddress || {};

  const receiverName =
    shipAddr.receiverName ||
    shipAddr.toName ||
    shipAddr.name ||
    customer.FullName ||
    customer.fullName ||
    customer.name ||
    '';

  const receiverPhone =
    shipAddr.phone ||
    shipAddr.toPhone ||
    info.Phone ||
    customer.phone ||
    customer.Phone ||
    '';

  const provHint =
    shipAddr.city ||
    shipAddr.province ||
    shipAddr.provinceName ||
    info.ProvinceName ||
    info.ProvinceCode ||
    '';

  const wardHint =
    shipAddr.ward ||
    shipAddr.wardName ||
    info.WardName ||
    '';

  const wardCodeHint =
    shipAddr.wardCode ||
    info.WardCode ||
    '';

  const districtHint =
    shipAddr.district ||
    shipAddr.districtName ||
    info.DistrictName ||
    '';

  const detailedAddress =
    shipAddr.street ||
    shipAddr.address ||
    info.AddressDetail ||
    customer.address ||
    '';

  const fullAddr = [detailedAddress, wardHint, districtHint, provHint].filter(Boolean).join(', ');

  return {
    receiverName,
    receiverPhone: String(receiverPhone || '').trim(),
    detailedAddress,
    provHint,
    districtHint,
    wardHint,
    wardCodeHint,
    provinceIdHint: shipAddr.provinceId || null,
    districtIdHint: shipAddr.districtId || null,
    provinceNameHint: shipAddr.city || shipAddr.province || shipAddr.provinceName || '',
    districtNameHint: districtHint,
    wardNameHint: shipAddr.ward || shipAddr.wardName || '',
    isNewAddress: Boolean(shipAddr.isNewAddress || (shipAddr.provinceId && Number(shipAddr.provinceId) >= 1000000)),
    fullAddr,
  };
};

/**
 * [UC-53] Chuẩn hóa danh sách sản phẩm hiển thị trên thẻ vận đơn bằng cách gộp dữ liệu snapshot của vận đơn với chi tiết đơn hàng gốc.
 * Bước tiếp theo: kết quả được render ở phần danh sách hàng hóa trong timeline vận đơn.
 */
export const normalizeShipmentDisplayItems = (items = [], orderItems = []) => {
  const list = Array.isArray(items) ? items : [];
  const orderList = Array.isArray(orderItems) ? orderItems : [];

  return list.map((it, i) => {
    const matched = orderList.find(
      (oi) =>
        (it.salesOrderDetailId && String(oi._id) === String(it.salesOrderDetailId)) ||
        (it.rentalOrderDetailId && String(oi._id) === String(it.rentalOrderDetailId)) ||
        (it.sku && (oi.variantId?.sku === it.sku || oi.sku === it.sku))
    );
    const v = it.variantId || matched?.variantId;
    return {
      name: it.name || it.productName || v?.productId?.name || v?.variantName || `Sản phẩm #${i + 1}`,
      size: it.size || v?.size || '',
      color: it.color || v?.color || '',
      sku: it.sku || v?.sku || '',
      quantity: it.quantity || it.quantityReturned || 1,
    };
  });
};

/**
 * [UC-53] Kiểm tra và chuẩn hóa số điện thoại Việt Nam dùng chung cho chiều đi và thu hồi (di động 10 số & cố định 02x 10-11 số, hỗ trợ +84/84).
 */
export const validateVnShippingPhone = (
  rawPhone,
  emptyMessage = 'Vui lòng nhập số điện thoại.'
) => {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) {
    return { valid: false, cleanPhone: '', error: emptyMessage };
  }
  let cleanPhone = trimmed.replace(/[\s.-]/g, '');
  if (cleanPhone.startsWith('+84')) cleanPhone = '0' + cleanPhone.slice(3);
  else if (cleanPhone.startsWith('84') && cleanPhone.length >= 11) {
    cleanPhone = '0' + cleanPhone.slice(2);
  }

  const vnPhoneRegex = /^(0(3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-9])[0-9]{7}|02[0-9]{8,9})$/;
  if (!vnPhoneRegex.test(cleanPhone)) {
    return {
      valid: false,
      cleanPhone,
      error: 'Số điện thoại không hợp lệ. Vui lòng nhập số di động 10 số hoặc số cố định 02x hợp lệ tại Việt Nam.',
    };
  }
  return { valid: true, cleanPhone, error: '' };
};

/**
 * [UC-53] Kiểm tra khối lượng (1..50.000g) và kích thước 3 chiều (1..200cm) kiện hàng GHN.
 */
export const validateShippingPackageMeasures = ({ weight, length, width, height }) => {
  const w = Number(weight);
  if (!Number.isFinite(w) || w <= 0) {
    return 'Khối lượng kiện hàng phải lớn hơn 0 (gram).';
  }
  if (w > 50000) {
    return 'Khối lượng kiện hàng không vượt quá 50.000 (gram).';
  }
  const dims = [length, width, height].map((d) => Number(d));
  if (dims.some((d) => !Number.isFinite(d) || d <= 0)) {
    return 'Kích thước kiện hàng (Dài, Rộng, Cao) phải lớn hơn 0 cm.';
  }
  if (dims.some((d) => d > 200)) {
    return 'Kích thước kiện hàng (Dài, Rộng, Cao) không vượt quá 200 cm.';
  }
  return '';
};

/**
 * [UC-53] Chuẩn hóa lỗi từ Backend/GHN API thành thông báo tiếng Việt thân thiện cho nhân viên hoặc khách hàng, đồng thời bật cờ needCooldown (khi 429) để UI khóa nút gửi dồn.
 * Bước tiếp theo: trả về { msg, needCooldown, status, code } cho modal tạo/trả vận đơn hiển thị cảnh báo.
 */
export const formatShippingError = (err, { isCustomer = false, defaultMessage = '' } = {}) => {
  const status = Number(err?.status ?? err?.response?.status ?? 0);
  const code = String(err?.code || err?.data?.code || err?.response?.data?.code || '').toUpperCase();
  const raw = typeof err === 'string' ? err : String(err?.message || '');
  const low = raw.toLowerCase();

  const isTimeout =
    code === 'GHN_TIMEOUT' ||
    code === 'ECONNABORTED' ||
    status === 504 ||
    low.includes('context deadline exceeded') ||
    low.includes('client.timeout') ||
    low.includes('awaiting headers') ||
    low.includes('quá 60s') ||
    low.includes('quá chậm');

  if (isTimeout) {
    return {
      msg: isCustomer
        ? 'Hệ thống đơn vị vận chuyển đang phản hồi chậm, quý khách vui lòng đợi vài giây rồi bấm gửi lại nhé.'
        : 'Cổng GHN đang phản hồi chậm, vui lòng đợi vài giây rồi thử lại.',
      needCooldown: true,
    };
  }

  const isRateLimit =
    status === 429 ||
    code === 'GHN_RATE_LIMIT' ||
    low.includes('too many request') ||
    low.includes('is processing') ||
    low.includes('đang xử lý yêu cầu cho đơn hàng này');

  if (isRateLimit) {
    return {
      msg: isCustomer
        ? 'Yêu cầu của quý khách đang được đơn vị vận chuyển xử lý, vui lòng đợi vài giây rồi thử lại nhé.'
        : 'GHN đang xử lý yêu cầu cho đơn hàng này, vui lòng đợi 3-5 giây rồi thử lại.',
      needCooldown: true,
    };
  }

  const isTechnicalOrUpstream =
    status === 502 ||
    status >= 500 ||
    code === 'GHN_UPSTREAM_ERROR' ||
    /https?:\/\//i.test(raw) ||
    low.includes('lỗi gọi api:') ||
    low.includes('inside_warehouse') ||
    low.includes('hms/v2') ||
    low.includes('corev2_') ||
    low.includes('dial tcp') ||
    low.includes('failed to fetch') ||
    low.includes('network error');

  if (isTechnicalOrUpstream) {
    return {
      msg: isCustomer
        ? 'Kết nối tới đơn vị vận chuyển tạm thời bị gián đoạn. Quý khách vui lòng kiểm tra lại địa chỉ hoặc thử lại sau ít phút nhé.'
        : 'Kết nối tới hệ thống GHN đang tạm thời gián đoạn. Vui lòng kiểm tra lại địa chỉ hoặc thử lại sau vài giây.',
      needCooldown: true,
    };
  }

  return {
    msg: raw || defaultMessage || 'Không thể xử lý yêu cầu vận chuyển lúc này.',
    needCooldown: false,
  };
};
