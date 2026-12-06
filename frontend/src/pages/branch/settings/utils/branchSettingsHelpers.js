import { parseOpeningHours, DAY_OPTIONS } from '../../../../components/OpeningHoursInput';

/**
 * [UC-12] Giá trị khởi tạo mặc định cho form Cài đặt chi nhánh.
 * Bao gồm các trường thông tin cơ bản, tọa độ GPS và bộ ba trường địa giới GHN (provinceId, wardCode, isNewAddress).
 */
export const INITIAL_SETTINGS_FORM_DATA = {
  name: '',
  description: '',
  phone: '',
  address: '',
  city: '',
  ward: '',
  provinceId: null,
  wardCode: null,
  isNewAddress: false,
  latitude: '',
  longitude: '',
  bannerUrl: '',
  imageUrl: '',
  openingHours: '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
  isOpen: true,
};

/**
 * [UC-12] Ánh xạ dữ liệu bản ghi Shop từ API thành object formData chuẩn để hiển thị và theo dõi thay đổi (isDirty).
 * - Không gọi API.
 * - Bước tiếp theo: Kết quả được nạp vào state formData trong useBranchSettingsForm().
 */
export const shopToFormData = (s) => ({
  name: s?.name || '',
  description: s?.description || '',
  phone: s?.phone || '',
  address: s?.address || '',
  city: s?.city || '',
  ward: s?.ward || '',
  provinceId: s?.provinceId ?? null,
  wardCode: s?.wardCode || null,
  isNewAddress: Boolean(s?.isNewAddress),
  latitude: s?.latitude != null ? String(s.latitude) : '',
  longitude: s?.longitude != null ? String(s.longitude) : '',
  imageUrl: s?.imageUrl || '',
  bannerUrl: s?.bannerUrl || '',
  openingHours: s?.openingHours || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
  isOpen: s?.status === 'ACTIVE',
});

/**
 * [UC-12] Kiểm tra tính hợp lệ của dữ liệu form cài đặt chi nhánh showroom trước khi gửi lên Backend.
 * - Không gọi API (validate thuần ở FE: tên 3-100 ký tự, hotline 10 số VN, tỉnh bắt buộc, địa chỉ <= 255 ký tự, tọa độ [-90..90]/[-180..180], giờ đóng > giờ mở & thứ kết thúc >= thứ bắt đầu, mô tả rỗng hoặc 10-1000 ký tự).
 * - Bước tiếp theo: Trả về object errors; nếu rỗng thì handleSubmit() tiếp tục gọi PUT /api/shops/:id/info.
 */
export function validateBranchSettingsForm(formData, { requireWard = false } = {}) {
  const errors = {};

  // 1. Kiểm tra Tên chi nhánh
  const trimmedName = (formData.name || '').trim();
  if (trimmedName.length === 0) {
    errors.name = 'Tên chi nhánh là bắt buộc.';
  } else if (trimmedName.length < 3 || trimmedName.length > 100) {
    errors.name = 'Tên chi nhánh phải từ 3 đến 100 ký tự.';
  }

  // 2. Kiểm tra Số điện thoại Hotline showroom
  const cleanPhone = (formData.phone || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/^\+84/, '0');
  const vietnamPhoneRegex = /^(0[35789])[0-9]{8}$/;

  if (cleanPhone.length === 0) {
    errors.phone = 'Hotline liên hệ là bắt buộc.';
  } else if (!vietnamPhoneRegex.test(cleanPhone)) {
    errors.phone = 'Số điện thoại không hợp lệ (10 số, đầu 03, 05, 07, 08, 09).';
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
  const hasLatitude =
    formData.latitude !== null &&
    formData.latitude !== undefined &&
    formData.latitude !== '';
  const hasLongitude =
    formData.longitude !== null &&
    formData.longitude !== undefined &&
    formData.longitude !== '';

  if (!hasLatitude || !hasLongitude) {
    errors.coordinates =
      'Vui lòng xác định vị trí GPS (bằng nút định vị hoặc click ghim trên bản đồ).';
  } else {
    const latNumber = Number(formData.latitude);
    const lngNumber = Number(formData.longitude);

    const isLatitudeInvalid =
      isNaN(latNumber) || latNumber < -90 || latNumber > 90;
    const isLongitudeInvalid =
      isNaN(lngNumber) || lngNumber < -180 || lngNumber > 180;

    if (isLatitudeInvalid || isLongitudeInvalid) {
      errors.coordinates =
        'Tọa độ GPS không hợp lệ (Vĩ độ: -90 đến 90, Kinh độ: -180 đến 180).';
    }
  }

  // 6. Kiểm tra Giờ mở cửa
  if (formData.openingHours) {
    const hasCompleteTimeRange = /^\s*\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}/.test(formData.openingHours);
    if (!hasCompleteTimeRange) {
      errors.openingHours = 'Vui lòng nhập đầy đủ giờ mở cửa và giờ đóng cửa.';
    } else {
      const parsedHours = parseOpeningHours(formData.openingHours);

      if (
        parsedHours.fromTime &&
        parsedHours.toTime &&
        parsedHours.toTime <= parsedHours.fromTime
      ) {
        errors.openingHours = 'Giờ đóng cửa phải sau giờ mở cửa.';
      } else if (parsedHours.fromDay && parsedHours.toDay) {
        const fromDayIndex = DAY_OPTIONS.indexOf(parsedHours.fromDay);
        const toDayIndex = DAY_OPTIONS.indexOf(parsedHours.toDay);

        if (fromDayIndex !== -1 && toDayIndex !== -1 && toDayIndex < fromDayIndex) {
          errors.openingHours = `Thứ kết thúc (${parsedHours.toDay}) phải sau hoặc cùng Thứ bắt đầu (${parsedHours.fromDay}) trong tuần.`;
        }
      }
    }
  }

  // 7. Kiểm tra Mô tả chi nhánh
  const trimmedDescription = (formData.description || '').trim();
  if (
    trimmedDescription.length > 0 &&
    (trimmedDescription.length < 10 || trimmedDescription.length > 1000)
  ) {
    errors.description =
      'Mô tả chi nhánh phải từ 10 đến 1000 ký tự (hoặc để trống để dùng mô tả mặc định).';
  }

  return errors;
}
