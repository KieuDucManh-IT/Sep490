import mongoose from 'mongoose';

/**
 * [UC-12 / UC-13] Hàm tạo đối tượng Error kèm mã HTTP statusCode để controller trả về đúng HTTP status.
 */
export const validationError = (message, statusCode = 400) => {
  return Object.assign(new Error(message), { statusCode });
};

/**
 * [UC-12 / UC-13] Kiểm tra giá trị có phải MongoDB ObjectId hợp lệ hay không (ném 400 nếu sai).
 */
export const validateObjectId = (value, fieldName = 'id') => {
  if (!value || !mongoose.isValidObjectId(value)) {
    throw validationError(`Mã ${fieldName} không hợp lệ.`, 400);
  }
};

/**
 * [UC-12 / UC-13] Chuẩn hóa (+84 -> 0, xóa khoảng trắng) và kiểm tra SĐT di động Việt Nam 10 chữ số (03/05/07/08/09).
 */
export const validatePhone = (phone, required = true) => {
  if (!phone) {
    if (required) {
      throw validationError('Số điện thoại không được để trống.', 400);
    }
    return '';
  }

  const cleanPhone = String(phone).trim().replace(/\s+/g, '').replace(/^\+84/, '0');
  const phoneRegex = /^(0[35789])[0-9]{8}$/;

  if (!phoneRegex.test(cleanPhone)) {
    throw validationError('Số điện thoại không hợp lệ (10 chữ số, bắt đầu bằng 03, 05, 07, 08, 09).', 400);
  }

  return cleanPhone;
};

/**
 * [UC-12 / UC-13] Kiểm tra tọa độ địa lý: vĩ độ trong [-90, 90] và kinh độ trong [-180, 180].
 */
export const validateCoordinates = (latitude, longitude, required = false) => {
  let validLat = null;
  let validLng = null;

  const hasLat = latitude !== undefined && latitude !== null && latitude !== '';
  const hasLng = longitude !== undefined && longitude !== null && longitude !== '';

  if (required && (!hasLat || !hasLng)) {
    throw validationError('Tọa độ GPS (Vĩ độ và Kinh độ) là bắt buộc.', 400);
  }

  if (hasLat) {
    const pLat = Number(latitude);
    if (isNaN(pLat) || pLat < -90 || pLat > 90) {
      throw validationError('Vĩ độ (Latitude) không hợp lệ (phải từ -90 đến 90).', 400);
    }
    validLat = pLat;
  }

  if (hasLng) {
    const pLng = Number(longitude);
    if (isNaN(pLng) || pLng < -180 || pLng > 180) {
      throw validationError('Kinh độ (Longitude) không hợp lệ (phải từ -180 đến 180).', 400);
    }
    validLng = pLng;
  }

  return { latitude: validLat, longitude: validLng };
};

// [UC-12 / UC-13] Kiểm tra và chuẩn hóa cặp mã địa chỉ GHN (provinceId, wardCode, isNewAddress) phân biệt v2 3 cấp với v3 2 cấp (>= 1_000_000).
const parseGhnLocationFields = (body = {}, { partial = false } = {}) => {
  const parsed = {};
  const hasProv = body.provinceId !== undefined;
  const hasWard = body.wardCode !== undefined;
  const hasNew = body.isNewAddress !== undefined;
  // Khi cập nhật từng phần (PUT /:id/info) mà payload không nhắc tới trường GHN nào thì bỏ qua để giữ nguyên dữ liệu cũ.
  if (partial && !hasProv && !hasWard && !hasNew) return parsed;

  let parsedProv = null;
  if (hasProv && body.provinceId !== null && body.provinceId !== '') {
    if (typeof body.provinceId === 'boolean' || typeof body.provinceId === 'object') {
      throw validationError('Mã Tỉnh/Thành GHN (provinceId) không hợp lệ.', 400);
    }
    const n = Number(body.provinceId);
    if (!Number.isInteger(n) || n <= 0) {
      throw validationError('Mã Tỉnh/Thành GHN (provinceId) không hợp lệ.', 400);
    }
    parsedProv = n;
  }

  let parsedWard = null;
  if (hasWard && body.wardCode !== null && body.wardCode !== '') {
    if (typeof body.wardCode !== 'string' && typeof body.wardCode !== 'number') {
      throw validationError('Mã Phường/Xã GHN (wardCode) không hợp lệ.', 400);
    }
    const trimmed = String(body.wardCode).trim();
    if (!trimmed || trimmed.length > 32) {
      throw validationError('Mã Phường/Xã GHN (wardCode) không hợp lệ.', 400);
    }
    parsedWard = trimmed;
  }

  let parsedNew;
  if (hasNew) {
    if (typeof body.isNewAddress !== 'boolean') {
      throw validationError('Trạng thái địa chỉ mới (isNewAddress) không hợp lệ.', 400);
    }
    parsedNew = body.isNewAddress;
  }

  // Cho phép client gửi rõ null/rỗng để xóa mã GHN cũ (khi người dùng chọn lại tỉnh chưa map), còn lại bắt buộc đủ cặp provinceId + wardCode.
  const isExplicitClear = parsedProv === null && parsedWard === null && (!hasNew || parsedNew === false);
  if (!isExplicitClear && (parsedProv !== null) !== (parsedWard !== null)) {
    throw validationError('Cần cung cấp đồng bộ cả Tỉnh/Thành (provinceId) và Phường/Xã (wardCode) GHN.', 400);
  }

  // Nếu không truyền isNewAddress tường minh thì tự suy luận theo ngưỡng ID GHN v3 (>= 1_000_000).
  const effIsNew = parsedNew !== undefined
    ? parsedNew
    : (parsedProv !== null && parsedProv >= 1000000 ? true : undefined);

  if (effIsNew === true) {
    if (parsedProv === null || parsedWard === null) {
      throw validationError('Mã Tỉnh/Thành và Phường/Xã GHN v3 không được để trống khi isNewAddress: true.', 400);
    }
    if (parsedProv < 1000000) {
      throw validationError('Mã Tỉnh/Thành v2 không thể đi kèm isNewAddress: true.', 400);
    }
    // Mã phường/xã chuẩn GHN v3 luôn là chuỗi toàn chữ số.
    if (!/^\d+$/.test(parsedWard)) {
      throw validationError('Mã Phường/Xã GHN v3 (wardCode) không hợp lệ.', 400);
    }
  } else if (effIsNew === false && parsedProv !== null && parsedProv >= 1000000) {
    throw validationError('Mã Tỉnh/Thành GHN v3 yêu cầu isNewAddress: true.', 400);
  }

  if (hasProv) parsed.provinceId = parsedProv;
  if (hasWard) parsed.wardCode = parsedWard;
  if (effIsNew !== undefined) parsed.isNewAddress = effIsNew;

  return parsed;
};

/**
 * Kiểm tra đường dẫn ảnh cửa hàng là URL HTTP(S) hoặc đường dẫn tải lên cục bộ hợp lệ
 */
const validateShopImageUrl = (rawUrl, fieldLabel = 'Đường dẫn ảnh') => {
  if (rawUrl === undefined || rawUrl === null) return '';
  const trimmed = String(rawUrl).trim();
  if (!trimmed) return '';
  if (!/^(\/[^/]|https?:\/\/)/i.test(trimmed)) {
    throw validationError(`${fieldLabel} phải là đường dẫn HTTP(S) hoặc đường dẫn tải lên hợp lệ.`, 400);
  }
  return trimmed;
};

/**
 * [UC-13] Kiểm tra và chuẩn hóa toàn bộ payload đầu vào khi tạo chi nhánh mới (gọi từ shopController.createBranch - POST /api/shops).
 * - Chức năng: Validate tên (3-100 ký tự), SĐT Việt Nam (validatePhone bắt buộc), Tỉnh/Thành, tọa độ GPS (không bắt buộc),
 *   địa chỉ (<= 255 ký tự), ObjectId của managerId/ownerId và cặp mã địa giới GHN (parseGhnLocationFields).
 * - Bước tiếp theo: Trả về object validated sạch để truyền sang shopBranchService.createNewBranch().
 */
export const validateCreateBranchInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Dữ liệu yêu cầu phải là một object.', 400);
  }

  const {
    name,
    description,
    phone,
    address,
    city,
    ward,
    latitude,
    longitude,
    imageUrl,
    bannerUrl,
    openingHours,
    managerId,
  } = body;

  const trimmedName = name?.trim();
  if (!trimmedName || trimmedName.length < 3 || trimmedName.length > 100) {
    throw validationError('Tên chi nhánh là bắt buộc và phải từ 3 đến 100 ký tự.', 400);
  }

  // Chuẩn hóa + kiểm tra định dạng SĐT di động Việt Nam (bắt buộc).
  const cleanPhone = validatePhone(phone, true);

  if (!city || !city.trim()) {
    throw validationError('Tỉnh/Thành phố của chi nhánh là bắt buộc.', 400);
  }

  const trimmedWard = ward ? ward.trim() : '';
  const hasProvinceCode = body.provinceId !== undefined && body.provinceId !== null && body.provinceId !== '';
  if ((body.hasWardsLoaded === true || hasProvinceCode) && !trimmedWard) {
    throw validationError('Phường/Xã của chi nhánh là bắt buộc.', 400);
  }

  // Kiểm tra kinh độ/vĩ độ nếu có truyền lên (khi tạo chi nhánh cho phép bỏ trống tọa độ).
  const coords = validateCoordinates(latitude, longitude, false);

  const trimmedAddress = address ? address.trim() : '';
  if (trimmedAddress.length > 255) {
    throw validationError('Địa chỉ gian hàng không được vượt quá 255 ký tự.', 400);
  }

  // Chỉ validate ObjectId khi người dùng chọn bổ nhiệm Quản lý (bỏ qua giá trị rỗng hoặc chuỗi 'null'/'none').
  if (managerId && managerId !== 'null' && managerId !== 'none') {
    validateObjectId(managerId, 'người quản lý (managerId)');
  }

  return {
    name: trimmedName,
    description: description?.trim() || 'Cửa hàng thời trang dạ tiệc và thiết kế cao cấp Vestora.',
    phone: cleanPhone,
    address: trimmedAddress,
    city: city.trim(),
    ward: trimmedWard,
    latitude: coords.latitude,
    longitude: coords.longitude,
    imageUrl: validateShopImageUrl(imageUrl, 'Logo chi nhánh'),
    bannerUrl: validateShopImageUrl(bannerUrl, 'Ảnh bìa chi nhánh'),
    openingHours: openingHours?.trim() || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
    managerId: (managerId && managerId !== 'null' && managerId !== 'none') ? managerId : null,
    ...parseGhnLocationFields(body),
  };
};

/**
 * [UC-13] Kiểm tra đầu vào khi Shop Owner bổ nhiệm Quản lý cho chi nhánh chưa có người phụ trách (PATCH /api/shops/:id/manager).
 */
export const validateAssignManagerInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Dữ liệu yêu cầu phải là một object.', 400);
  }
  const { managerId } = body;
  if (!managerId || managerId === 'null' || managerId === 'none') {
    throw validationError('Vui lòng chọn Quản lý chi nhánh để bổ nhiệm.', 400);
  }
  validateObjectId(managerId, 'người quản lý (managerId)');
  return { managerId: String(managerId).trim() };
};

/**
 * [UC-12] Kiểm tra dữ liệu đầu vào khi cập nhật riêng địa chỉ & GPS chi nhánh (gọi bởi shopController.updateShopAddress).
 * - Bước tiếp theo: Trả về object địa chỉ, tọa độ và mã GHN sạch để truyền sang shopBranchService.updateBranchAddress().
 */
export const validateUpdateShopAddressInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Dữ liệu yêu cầu phải là một object.', 400);
  }

  const { address, city, ward, latitude, longitude, phone } = body;

  if (!city || !city.trim()) {
    throw validationError('Tỉnh/Thành phố là bắt buộc.', 400);
  }

  const trimmedAddress = address ? address.trim() : '';
  if (trimmedAddress.length > 255) {
    throw validationError('Địa chỉ gian hàng không được vượt quá 255 ký tự.', 400);
  }

  const coords = validateCoordinates(latitude, longitude, false);

  let cleanPhone = undefined;
  if (phone !== undefined && phone !== null && phone !== '') {
    cleanPhone = validatePhone(phone, false);
  }

  return {
    address: trimmedAddress,
    city: city.trim(),
    ward: ward ? ward.trim() : '',
    latitude: coords.latitude,
    longitude: coords.longitude,
    phone: cleanPhone,
    ...parseGhnLocationFields(body),
  };
};

/**
 * [UC-12 / UC-13] Kiểm tra từng trường dữ liệu được gửi lên khi cập nhật thông tin chi nhánh (gọi bởi shopController.updateShopInfo).
 * - Chức năng: Validate tên (3-100 ký tự), mô tả (10-1000 ký tự), hotline, địa chỉ (<= 255 ký tự), tọa độ, trạng thái (ACTIVE/SUSPENDED), managerId và mã GHN.
 * - Bước tiếp theo: Trả về object result chứa các trường đã làm sạch cho shopBranchService.updateBranchInfo().
 */
export const validateUpdateShopInfoInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Dữ liệu yêu cầu phải là một object.', 400);
  }

  const result = {};

  if (body.name !== undefined) {
    const trimmed = body.name?.trim();
    if (!trimmed || trimmed.length < 3 || trimmed.length > 100) {
      throw validationError('Tên gian hàng phải từ 3 đến 100 ký tự.', 400);
    }
    result.name = trimmed;
  }

  if (body.description !== undefined) {
    const trimmed = body.description?.trim();
    if (!trimmed || trimmed.length < 10 || trimmed.length > 1000) {
      throw validationError('Mô tả gian hàng phải từ 10 đến 1000 ký tự.', 400);
    }
    result.description = trimmed;
  }

  if (body.phone !== undefined) {
    result.phone = validatePhone(body.phone, true);
  }

  if (body.address !== undefined) {
    const trimmed = body.address ? body.address.trim() : '';
    if (trimmed.length > 255) {
      throw validationError('Địa chỉ gian hàng không được vượt quá 255 ký tự.', 400);
    }
    result.address = trimmed;
  }

  if (body.city !== undefined) {
    result.city = body.city ? body.city.trim() : '';
  }

  if (body.ward !== undefined) {
    const trimmedWard = body.ward ? body.ward.trim() : '';
    const hasProvinceCode =
      body.provinceId !== undefined && body.provinceId !== null && body.provinceId !== '';
    if ((body.hasWardsLoaded === true || hasProvinceCode) && !trimmedWard) {
      throw validationError('Phường/Xã của chi nhánh là bắt buộc.', 400);
    }
    result.ward = trimmedWard;
  }

  if (body.latitude !== undefined || body.longitude !== undefined) {
    const coords = validateCoordinates(body.latitude, body.longitude, false);
    if (body.latitude !== undefined) result.latitude = coords.latitude;
    if (body.longitude !== undefined) result.longitude = coords.longitude;
  }

  if (body.imageUrl !== undefined) {
    result.imageUrl = validateShopImageUrl(body.imageUrl, 'Logo chi nhánh');
  }

  if (body.bannerUrl !== undefined) {
    result.bannerUrl = validateShopImageUrl(body.bannerUrl, 'Ảnh bìa chi nhánh');
  }

  if (body.openingHours !== undefined) {
    result.openingHours = body.openingHours?.trim() || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)';
  }

  if (body.status !== undefined) {
    const s = String(body.status).toUpperCase();
    if (!['ACTIVE', 'SUSPENDED'].includes(s)) {
      throw validationError('Trạng thái chỉ có thể là ACTIVE hoặc SUSPENDED.', 400);
    }
    result.status = s;
  }

  if (body.managerId !== undefined) {
    if (!body.managerId || body.managerId === 'null' || body.managerId === 'none') {
      result.managerId = null;
    } else {
      validateObjectId(body.managerId, 'người quản lý (managerId)');
      result.managerId = body.managerId;
    }
  }

  Object.assign(result, parseGhnLocationFields(body, { partial: true }));

  return result;
};

/**
 * [UC-12 / UC-74] Kiểm tra tham số query tọa độ (lat/latitude, lng/longitude) cho API GET /api/shops/reverse-geocode.
 * - Bước tiếp theo: Trả về { targetLat, targetLng } cho shopController.reverseGeocodeAddress gọi geoService.resolveReverseGeocode().
 */
export const validateReverseGeocodeQuery = (query) => {
  const { lat, lng, latitude, longitude } = query || {};
  /**
   * Chuyển giá trị tọa độ dạng số hoặc chuỗi sang số thực để kiểm tra kinh độ và vĩ độ
   */
  const parseCoord = (val) => {
    if (typeof val === 'number') return val;
    if (typeof val !== 'string' || !val.trim()) return NaN;
    return Number(val.trim());
  };
  const targetLat = parseCoord(lat ?? latitude);
  const targetLng = parseCoord(lng ?? longitude);

  if (
    !Number.isFinite(targetLat) ||
    !Number.isFinite(targetLng) ||
    targetLat < -90 ||
    targetLat > 90 ||
    targetLng < -180 ||
    targetLng > 180
  ) {
    throw validationError('Tọa độ không hợp lệ (Vĩ độ phải từ -90 đến 90, Kinh độ từ -180 đến 180).', 400);
  }

  return { targetLat, targetLng };
};

const ALLOWED_REPORT_PRESETS = ['TODAY', 'WEEK', 'MONTH', 'QUARTER', 'YEAR', 'CUSTOM'];

/**
 * Phân tích chuỗi ngày thành đối tượng Date theo lịch địa phương và chỉnh cuối ngày nếu cần
 */
const parseLocalCalendarDate = (rawValue, isEndOfDay = false) => {
  const str = String(rawValue || '').trim();
  if (!str) return null;

  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]) - 1;
    const day = Number(ymdMatch[3]);
    const parsed = isEndOfDay
      ? new Date(year, month, day, 23, 59, 59, 999)
      : new Date(year, month, day, 0, 0, 0, 0);
    if (
      parsed.getFullYear() === year &&
      parsed.getMonth() === month &&
      parsed.getDate() === day
    ) {
      return parsed;
    }
    return null;
  }

  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return null;
  if (isEndOfDay) {
    parsed.setHours(23, 59, 59, 999);
  }
  return parsed;
};

/**
 * Validate query parameters for branch performance report
 * @ears .sdd/features/branch-performance-reports/SPEC.md#REQ-BPR-001
 * @ears .sdd/features/branch-performance-reports/SPEC.md#REQ-BPR-004
 */
export const validateBranchPerformanceQuery = (query = {}) => {
  const rawBranchId = query.branchId ? String(query.branchId).trim() : '';
  if (rawBranchId) {
    validateObjectId(rawBranchId, 'chi nhánh');
  }

  const preset = String(query.timeRange || 'MONTH').trim().toUpperCase();
  if (!ALLOWED_REPORT_PRESETS.includes(preset)) {
    throw validationError(
      `Khoảng thời gian thống kê không hợp lệ. Cho phép: ${ALLOWED_REPORT_PRESETS.join(', ')}.`,
      400
    );
  }

  let parsedStart = null;
  let parsedEnd = null;

  if (preset === 'CUSTOM') {
    if (!query.startDate || !query.endDate) {
      throw validationError('Vui lòng chọn đầy đủ ngày bắt đầu và ngày kết thúc khi lọc tùy chỉnh.', 400);
    }

    parsedStart = parseLocalCalendarDate(query.startDate, false);
    parsedEnd = parseLocalCalendarDate(query.endDate, true);

    if (!parsedStart || !parsedEnd) {
      throw validationError('Định dạng ngày bắt đầu hoặc ngày kết thúc không hợp lệ.', 400);
    }

    if (parsedStart.getTime() > parsedEnd.getTime()) {
      throw validationError('Ngày bắt đầu không được lớn hơn ngày kết thúc.', 400);
    }
  }

  return {
    branchId: rawBranchId || null,
    timeRange: preset,
    startDate: parsedStart,
    endDate: parsedEnd,
  };
};


