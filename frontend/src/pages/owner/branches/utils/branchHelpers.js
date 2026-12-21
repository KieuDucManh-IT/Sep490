import { PROVINCE_DEFAULT_COORDS } from './branchConstants';
import { parseOpeningHours, DAY_OPTIONS } from '../../../../components/OpeningHoursInput';

/**
 * Chuẩn hóa tên đơn vị hành chính tiếng Việt:
 * 1. Chuyển thành chữ thường
 * 2. Tách dấu thanh (NFD) và xóa dấu tiếng Việt
 * 3. Bỏ các tiền tố hành chính (thành phố, tỉnh, quận, huyện, xã, phường, thị xã...)
 * 4. Xóa khoảng trắng thừa ở hai đầu
 */
export function cleanName(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return '';
  }

  // Chuyển về chữ thường
  const lowerText = rawText.toLowerCase().replace(/đ/g, 'd');

  // Bỏ dấu tiếng Việt
  const normalizedText = lowerText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  // Xóa các tiền tố hành chính phổ biến
  const withoutPrefix = normalizedText.replace(
    /^(thanh pho|tinh|quan|huyen|thi xa|phuong|xa|thi tran|tp\.?)\s+/gi,
    ''
  );

  return withoutPrefix.trim();
}

/**
 * Tìm kiếm tọa độ trung tâm mặc định của một tỉnh/thành phố
 */
export function getProvinceCoords(provinceName) {
  if (!provinceName || typeof provinceName !== 'string') {
    return null;
  }

  const cleanedInput = cleanName(provinceName);
  if (!cleanedInput) {
    return null;
  }

  // Duyệt qua danh sách tọa độ mặc định để tìm tỉnh tương ứng
  for (const [key, coords] of Object.entries(PROVINCE_DEFAULT_COORDS)) {
    const cleanedKey = cleanName(key);

    const isExactMatch = cleanedKey === cleanedInput;
    const isInputContainsProvince = cleanedInput.includes(cleanedKey);
    const isProvinceContainsInput = cleanedKey.includes(cleanedInput);

    if (isExactMatch || isInputContainsProvince || isProvinceContainsInput) {
      return coords;
    }
  }

  return null;
}

/**
 * Kiểm tra tính hợp lệ của toàn bộ form chi nhánh:
 * Viết theo từng bước rõ ràng, dễ hiểu.
 * Trả về object chứa lỗi của từng trường (nếu có).
 */
export function validateBranchForm(formData, { requireWard = false } = {}) {
  const errors = {};

  // 1. Kiểm tra Tên chi nhánh
  const trimmedName = (formData.name || '').trim();
  if (trimmedName.length === 0) {
    errors.name = 'Tên chi nhánh không được để trống.';
  } else if (trimmedName.length < 3) {
    errors.name = 'Tên chi nhánh quá ngắn, phải có ít nhất 3 ký tự.';
  } else if (trimmedName.length > 100) {
    errors.name = 'Tên chi nhánh không được vượt quá 100 ký tự.';
  }

  // 2. Kiểm tra Số điện thoại hotline
  const cleanPhone = (formData.phone || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/^\+84/, '0');
  const vietnamPhoneRegex = /^(0[35789])[0-9]{8}$/;

  if (cleanPhone.length === 0) {
    errors.phone = 'Hotline liên hệ là bắt buộc.';
  } else if (!vietnamPhoneRegex.test(cleanPhone)) {
    errors.phone = 'Số điện thoại không hợp lệ (cần 10 chữ số, bắt đầu bằng 03, 05, 07, 08, 09).';
  }

  // 3. Kiểm tra Tỉnh / Thành phố & Phường / Xã
  const selectedCity = (formData.city || '').trim();
  if (selectedCity.length === 0 || selectedCity === 'ALL') {
    errors.city = 'Vui lòng chọn Tỉnh / Thành phố.';
  } else if (requireWard && (formData.ward || '').trim().length === 0) {
    errors.ward = 'Vui lòng chọn Phường / Xã.';
  }

  // 4. Kiểm tra Địa chỉ chi tiết
  const trimmedAddress = (formData.address || '').trim();
  if (trimmedAddress.length > 255) {
    errors.address = 'Địa chỉ chi tiết không được vượt quá 255 ký tự.';
  }

  // 5. Kiểm tra Tọa độ vị trí GPS
  const hasLatitude = formData.latitude !== null && formData.latitude !== undefined && formData.latitude !== '';
  const hasLongitude = formData.longitude !== null && formData.longitude !== undefined && formData.longitude !== '';

  if (!hasLatitude || !hasLongitude) {
    errors.coordinates = 'Vui lòng chọn vị trí cửa hàng trên bản đồ hoặc dùng nút lấy vị trí hiện tại.';
  } else {
    const latNumber = Number(formData.latitude);
    const lngNumber = Number(formData.longitude);

    const isLatitudeInvalid = isNaN(latNumber) || latNumber < -90 || latNumber > 90;
    const isLongitudeInvalid = isNaN(lngNumber) || lngNumber < -180 || lngNumber > 180;

    if (isLatitudeInvalid || isLongitudeInvalid) {
      errors.coordinates = 'Tọa độ vị trí không hợp lệ. Vui lòng chọn lại điểm trên bản đồ.';
    }
  }

  // 6. Kiểm tra Giờ mở cửa & Dải ngày trong tuần
  if (formData.openingHours) {
    const hasCompleteTimeRange = /^\s*\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}/.test(formData.openingHours);
    if (!hasCompleteTimeRange) {
      errors.openingHours = 'Vui lòng nhập đầy đủ giờ mở cửa và giờ đóng cửa.';
    } else {
      const parsedHours = parseOpeningHours(formData.openingHours);

      // Kiểm tra giờ đóng cửa phải sau giờ mở cửa
      if (parsedHours.fromTime && parsedHours.toTime) {
        if (parsedHours.toTime <= parsedHours.fromTime) {
          errors.openingHours = 'Giờ đóng cửa phải sau giờ mở cửa.';
        }
      }

      // Kiểm tra thứ kết thúc phải sau hoặc cùng thứ bắt đầu
      if (parsedHours.fromDay && parsedHours.toDay) {
        const fromDayIndex = DAY_OPTIONS.indexOf(parsedHours.fromDay);
        const toDayIndex = DAY_OPTIONS.indexOf(parsedHours.toDay);

        if (fromDayIndex !== -1 && toDayIndex !== -1) {
          if (toDayIndex < fromDayIndex) {
            errors.openingHours = `Thứ kết thúc (${parsedHours.toDay}) phải sau hoặc cùng Thứ bắt đầu (${parsedHours.fromDay}) trong tuần.`;
          }
        }
      }
    }
  }

  // 7. Kiểm tra Mô tả chi nhánh
  const trimmedDescription = (formData.description || '').trim();
  if (trimmedDescription.length > 0 && trimmedDescription.length < 10) {
    errors.description = 'Mô tả chi nhánh phải có ít nhất 10 ký tự.';
  } else if (trimmedDescription.length > 1000) {
    errors.description = 'Mô tả chi nhánh không được vượt quá 1000 ký tự.';
  }

  return errors;
}

/**
 * [UC-13] Chuẩn hóa danh sách Quản lý chi nhánh rảnh (hoặc quản lý hiện tại khi sửa chi nhánh) thành options cho SearchableSelect.
 */
export function buildManagerSelectOptions(
  managers = [],
  { includeUnassignedOption = true, currentManager = null } = {}
) {
  const eligibleManagers = (Array.isArray(managers) ? managers : []).filter(
    (m) => (m.assignedBranchesCount || 0) === 0
  );

  const list = [...eligibleManagers];
  if (
    currentManager?._id &&
    !list.some((m) => String(m._id) === String(currentManager._id))
  ) {
    list.unshift({
      ...currentManager,
      _isCurrentAssigned: true,
    });
  }

  const mapped = list.map((m) => ({
    value: String(m._id),
    label: m.FullName || 'Quản lý chi nhánh',
    subLabel: m._isCurrentAssigned ? 'Đang phụ trách chi nhánh này' : 'Sẵn sàng nhận chi nhánh',
    email: m.Email || '',
    avatar: m.Avatar || '',
    phone: m.phone || '',
  }));

  if (!includeUnassignedOption) {
    return mapped;
  }

  return [
    {
      value: '',
      label: '— Chưa phân công quản lý —',
      subLabel: 'Có thể bổ nhiệm sau từ danh sách chi nhánh',
    },
    ...mapped,
  ];
}

/**
 * [UC-12 / UC-13] Kiểm tra mã tỉnh có thuộc danh mục GHN v3 2 cấp mới hay không (ngưỡng quy ước >= 1.000.000).
 */
export function isV3ProvinceId(id) {
  const num = Number(id);
  return Number.isInteger(num) && num >= 1000000;
}

/**
 * [UC-12 / UC-13] So khớp Tỉnh/Thành hoặc Phường/Xã theo tên đã chuẩn hóa: ưu tiên khớp chính xác trước khi tìm theo chuỗi con.
 * - Bước tiếp theo: Trả về phần tử danh mục khớp nhất (chứa provinceId / wardCode GHN v3) hoặc null nếu không tìm thấy.
 */
export function findBestAdminMatch(list, targetName) {
  if (!Array.isArray(list) || list.length === 0 || !targetName) return null;
  const cleanTarget = cleanName(targetName);
  if (!cleanTarget) return null;

  /**
   * Kiểm tra tên chính thức hoặc tên mở rộng của đơn vị hành chính có khớp chính xác không
   */
  const isExact = (item) => {
    if (cleanName(item?.name) === cleanTarget) return true;
    return (
      Array.isArray(item?.extension_names) &&
      item.extension_names.some((ext) => cleanName(ext) === cleanTarget)
    );
  };
  /**
   * Thoát các ký tự đặc biệt trong chuỗi để sử dụng an toàn trong biểu thức chính quy
   */
  const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /**
   * Kiểm tra chuỗi đích có chứa từ khóa tìm kiếm như một từ độc lập hoàn toàn không
   */
  const containsWholeTerm = (haystack, needle) =>
    haystack.includes(needle) &&
    new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`).test(haystack);

  /**
   * Trả về độ dài từ khớp nguyên cụm giữa chuỗi ứng viên và chuỗi mục tiêu
   */
  const getBoundaryMatchLength = (candidate, target) => {
    if (!candidate || !target) return 0;
    if (containsWholeTerm(target, candidate) || containsWholeTerm(candidate, target)) {
      return candidate.length;
    }
    return 0;
  };

  let bestPartial = null;
  let bestScore = 0;
  for (const item of list) {
    let score = getBoundaryMatchLength(cleanName(item?.name), cleanTarget);
    if (Array.isArray(item?.extension_names)) {
      for (const ext of item.extension_names) {
        const extScore = getBoundaryMatchLength(cleanName(ext), cleanTarget);
        if (extScore > score) score = extScore;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestPartial = item;
    }
  }

  return list.find(isExact) || bestPartial || null;
}

/**
 * [UC-12 / UC-13] Trích xuất mã tỉnh GHN v3 hợp lệ từ option người dùng chọn (trả null nếu là dữ liệu dự phòng hoặc mã cũ v2).
 */
export function extractV3ProvinceId(opt) {
  if (!opt || opt._isFallback) return null;
  const raw = opt.provinceId ?? opt._id ?? opt.code;
  return isV3ProvinceId(raw) ? Number(raw) : null;
}

/**
 * [UC-12 / UC-13] Tạo phần state cập nhật Tỉnh/Thành, provinceId GHN v3 và tên đường (khi nhận dữ liệu dịch ngược GPS),
 * đồng thời đặt lại Phường/Xã để chờ bước khớp ward kế tiếp.
 */
export function buildGeoLocationState(prev, matchedProv, street = '') {
  const nextProvId = extractV3ProvinceId(matchedProv);
  const sameV3Province = Boolean(
    nextProvId &&
      Number(prev?.provinceId) === nextProvId &&
      prev?.city === matchedProv?.name
  );
  return {
    city: matchedProv?.name || '',
    provinceId: nextProvId,
    ward: sameV3Province ? (prev?.ward || '') : '',
    wardCode: sameV3Province ? (prev?.wardCode || null) : null,
    isNewAddress: sameV3Province ? Boolean(prev?.isNewAddress) : false,
    ...(street && !prev?.address ? { address: street } : {}),
  };
}

/**
 * [UC-12 / UC-13] Tạo phần state cập nhật khi người dùng chọn Phường/Xã (gắn tên phường, mã wardCode và cờ isNewAddress cho GHN v3).
 */
export function buildWardSelectionState(wardName, wardOpt) {
  if (!wardName) return { ward: '', wardCode: null, isNewAddress: false };
  const rawCode =
    !wardOpt?._isFallback && (wardOpt?.wardCode || wardOpt?._id || (/^\d{5,}$/.test(String(wardOpt?.code || '')) ? wardOpt.code : null));
  return {
    ward: wardName,
    wardCode: rawCode ? String(rawCode) : null,
    isNewAddress: Boolean(rawCode),
  };
}

/**
 * [UC-12 / UC-13] Đóng gói bộ 3 trường địa giới GHN (provinceId, wardCode, isNewAddress) vào payload gửi BE khi lưu Shop/Chi nhánh:
 * - Nếu đã có đủ cặp mã GHN v3 hợp lệ thì luôn gửi kèm.
 * - Nếu người dùng chủ động chỉnh Tỉnh/Phường nhưng chưa đủ cặp mã thì gửi null để BE xóa mã GHN cũ bị lệch.
 */
export function buildShopGhnSubmitFields(formData, { locationTouched = true } = {}) {
  const pId = Number(formData?.provinceId);
  if (!isV3ProvinceId(pId)) return {};
  const wCode = String(formData?.wardCode || '').trim();
  if (!wCode || !/^\d+$/.test(wCode)) {
    return locationTouched ? { provinceId: null, wardCode: null, isNewAddress: false } : {};
  }
  return { provinceId: pId, wardCode: wCode, isNewAddress: true };
}

/**
 * [UC-12 / UC-13] Tạo mốc vị trí đã đối soát GHN v3 của Shop hiện tại để tính toán isDirty chính xác
 * (tránh báo "Có thay đổi chưa lưu" giả khi form vừa tự động nâng cấp mã tỉnh/phường lên chuẩn GHN v3).
 */
export function buildReconciledShopBaseline(shop, resolved) {
  if (!shop) return null;
  const shopHasV3 = isV3ProvinceId(shop.provinceId) && Boolean(shop.wardCode && String(shop.wardCode).trim());
  if (shopHasV3) {
    return {
      shopId: shop._id,
      city: resolved?.city || shop.city || '',
      ward: resolved?.ward || shop.ward || '',
      provinceId: Number(shop.provinceId),
      wardCode: String(shop.wardCode).trim(),
      isNewAddress: true,
    };
  }
  if (resolved && isV3ProvinceId(resolved.provinceId) && resolved.wardCode) {
    return {
      shopId: shop._id,
      city: resolved.city,
      ward: resolved.ward,
      provinceId: Number(resolved.provinceId),
      wardCode: String(resolved.wardCode),
      isNewAddress: true,
    };
  }
  return {
    shopId: shop._id,
    city: shop.city || '',
    ward: shop.ward || '',
    provinceId: shop.provinceId ?? null,
    wardCode: shop.wardCode || null,
    isNewAddress: Boolean(shop.isNewAddress),
  };
}

/**
 * [UC-12 / UC-13] Đối soát tên Tỉnh/Phường hiện tại của Shop sang danh mục GHN v3 và nạp sẵn danh sách Phường/Xã.
 * - Được gọi từ: useBranchSettingsForm và useBranchForm (reconcilePendingBranch) khi tải xong danh mục Tỉnh.
 * - Bước tiếp theo: Khớp tỉnh qua findBestAdminMatch() -> gọi fetchWardsByProvince() -> khớp phường -> trả bộ mã GHN v3.
 */
export async function resolveGhnLocationForShop(city, ward, provinces, fetchWardsByProvince) {
  if (!Array.isArray(provinces) || provinces.length === 0 || !city || !fetchWardsByProvince) {
    return null;
  }
  const matchedProv = findBestAdminMatch(provinces, city);
  const provId = extractV3ProvinceId(matchedProv);
  if (!matchedProv || matchedProv._isFallback || !provId) return null;

  const wardList = await fetchWardsByProvince(matchedProv.name, matchedProv);
  const matchedWard = ward && Array.isArray(wardList) && wardList.length > 0
    ? findBestAdminMatch(wardList, ward)
    : null;

  const wardCode = matchedWard?.wardCode ? String(matchedWard.wardCode) : null;
  return {
    city: matchedProv.name,
    provinceId: provId,
    ward: matchedWard ? matchedWard.name : (ward || ''),
    wardCode,
    isNewAddress: Boolean(provId && wardCode),
    wardList: Array.isArray(wardList) ? wardList : [],
  };
}
