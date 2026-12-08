/**
 * [UC-13] URL ảnh đại diện (Logo) mặc định khi tạo chi nhánh mới chưa tải ảnh riêng.
 */
export const DEFAULT_SHOP_IMAGE =
  'https://res.cloudinary.com/dw00bqqfi/image/upload/v1795939912/vestora/shops/avatar/1795939929157-46516ef1-06ec-4b93-a518-145ea6debcec.webp';
export const DEFAULT_SHOP_BANNER =
  'https://res.cloudinary.com/dw00bqqfi/image/upload/v1793286857/vestora/shops/banner/1793286876464-e4aff2b7-36c9-45c7-85a0-f89084b489d5.webp';

/**
 * [UC-13] Bản đồ tọa độ GPS trung tâm mặc định của các tỉnh/thành phố Việt Nam (dùng khi chưa có GPS chi tiết).
 */
export const PROVINCE_DEFAULT_COORDS = {
  // Các thành phố trực thuộc trung ương
  'Hà Nội': { lat: 21.028511, lng: 105.854167 },
  'Thành phố Hà Nội': { lat: 21.028511, lng: 105.854167 },
  'Hồ Chí Minh': { lat: 10.776889, lng: 106.700806 },
  'Thành phố Hồ Chí Minh': { lat: 10.776889, lng: 106.700806 },
  'Đà Nẵng': { lat: 16.054407, lng: 108.202167 },
  'Thành phố Đà Nẵng': { lat: 16.054407, lng: 108.202167 },
  'Hải Phòng': { lat: 20.844912, lng: 106.688084 },
  'Thành phố Hải Phòng': { lat: 20.844912, lng: 106.688084 },
  'Cần Thơ': { lat: 10.045162, lng: 105.746857 },
  'Thành phố Cần Thơ': { lat: 10.045162, lng: 105.746857 },

  // Miền Bắc
  'Bắc Giang': { lat: 21.273078, lng: 106.194604 },
  'Bắc Kạn': { lat: 22.147042, lng: 105.834812 },
  'Bắc Ninh': { lat: 21.186096, lng: 106.076315 },
  'Cao Bằng': { lat: 22.666497, lng: 106.263889 },
  'Điện Biên': { lat: 21.386009, lng: 103.023223 },
  'Hà Giang': { lat: 22.823333, lng: 104.983889 },
  'Hà Nam': { lat: 20.583333, lng: 105.916667 },
  'Hải Dương': { lat: 20.937222, lng: 106.315000 },
  'Hòa Bình': { lat: 20.817167, lng: 105.337583 },
  'Hưng Yên': { lat: 20.646389, lng: 106.051111 },
  'Lai Châu': { lat: 22.395556, lng: 103.458889 },
  'Lạng Sơn': { lat: 21.853611, lng: 106.761667 },
  'Lào Cai': { lat: 22.485556, lng: 103.970833 },
  'Nam Định': { lat: 20.434444, lng: 106.168333 },
  'Ninh Bình': { lat: 20.253889, lng: 105.975000 },
  'Phú Thọ': { lat: 21.322778, lng: 105.401944 },
  'Quảng Ninh': { lat: 20.950454, lng: 107.073364 },
  'Sơn La': { lat: 21.326389, lng: 103.918889 },
  'Thái Bình': { lat: 20.450000, lng: 106.333333 },
  'Thái Nguyên': { lat: 21.594167, lng: 105.848056 },
  'Tuyên Quang': { lat: 21.823333, lng: 105.218056 },
  'Vĩnh Phúc': { lat: 21.308889, lng: 105.604722 },
  'Yên Bái': { lat: 21.716667, lng: 104.900000 },

  // Miền Trung & Tây Nguyên
  'Hà Tĩnh': { lat: 18.355944, lng: 105.898861 },
  'Nghệ An': { lat: 19.333333, lng: 104.833333 },
  'Quảng Bình': { lat: 17.468889, lng: 106.622500 },
  'Quảng Nam': { lat: 15.566667, lng: 108.000000 },
  'Quảng Ngãi': { lat: 15.120556, lng: 108.792222 },
  'Quảng Trị': { lat: 16.750000, lng: 107.183333 },
  'Thanh Hóa': { lat: 19.800000, lng: 105.766667 },
  'Thừa Thiên Huế': { lat: 16.463713, lng: 107.590866 },
  'Huế': { lat: 16.463713, lng: 107.590866 },
  'Bình Định': { lat: 14.166667, lng: 108.900000 },
  'Bình Thuận': { lat: 11.090288, lng: 108.072223 },
  'Khánh Hòa': { lat: 12.238791, lng: 109.196749 },
  'Ninh Thuận': { lat: 11.565556, lng: 108.988056 },
  'Phú Yên': { lat: 13.088056, lng: 109.092778 },
  'Đắk Lắk': { lat: 12.666667, lng: 108.050000 },
  'Đắk Nông': { lat: 12.003926, lng: 107.687498 },
  'Gia Lai': { lat: 13.983333, lng: 108.000000 },
  'Kon Tum': { lat: 14.350000, lng: 108.000000 },
  'Lâm Đồng': { lat: 11.940419, lng: 108.458313 },

  // Miền Nam
  'Bà Rịa - Vũng Tàu': { lat: 10.542422, lng: 107.242998 },
  'Bình Dương': { lat: 10.980461, lng: 106.651871 },
  'Bình Phước': { lat: 11.751227, lng: 106.723485 },
  'Đồng Nai': { lat: 10.957413, lng: 106.842713 },
  'Tây Ninh': { lat: 11.310000, lng: 106.098333 },
  'An Giang': { lat: 10.521584, lng: 105.125895 },
  'Bạc Liêu': { lat: 9.294002, lng: 105.721532 },
  'Bến Tre': { lat: 10.243355, lng: 106.375651 },
  'Cà Mau': { lat: 9.176945, lng: 105.152423 },
  'Đồng Tháp': { lat: 10.457375, lng: 105.632483 },
  'Hậu Giang': { lat: 9.784485, lng: 105.470123 },
  'Kiên Giang': { lat: 10.012500, lng: 105.080833 },
  'Long An': { lat: 10.695556, lng: 106.243056 },
  'Sóc Trăng': { lat: 9.603333, lng: 105.980000 },
  'Tiền Giang': { lat: 10.428333, lng: 106.341667 },
  'Trà Vinh': { lat: 9.934722, lng: 106.345556 },
  'Vĩnh Long': { lat: 10.253611, lng: 105.972222 },
};

/**
 * [UC-12 / UC-13] Danh sách Tỉnh/Thành phố dự phòng khi API danh mục GHN gặp sự cố hoặc phản hồi chậm.
 */
export const FALLBACK_PROVINCES = [
  { code: 1, name: 'Thành phố Hà Nội', _isFallback: true },
  { code: 79, name: 'Thành phố Hồ Chí Minh', _isFallback: true },
  { code: 48, name: 'Thành phố Đà Nẵng', _isFallback: true },
  { code: 31, name: 'Thành phố Hải Phòng', _isFallback: true },
  { code: 92, name: 'Thành phố Cần Thơ', _isFallback: true },
  { code: 46, name: 'Thành phố Huế', _isFallback: true },
  { code: 22, name: 'Thành phố Quảng Ninh', _isFallback: true },
  { code: 56, name: 'Tỉnh Khánh Hòa', _isFallback: true },
  { code: 68, name: 'Tỉnh Lâm Đồng', _isFallback: true },
  { code: 75, name: 'Thành phố Đồng Nai', _isFallback: true },
  { code: 24, name: 'Thành phố Bắc Ninh', _isFallback: true },
];

/**
 * [UC-13] Giá trị khởi tạo rỗng mặc định cho form Tạo mới chi nhánh trong BranchFormModal.
 */
export const INITIAL_BRANCH_FORM_DATA = {
  name: '',
  imageUrl: DEFAULT_SHOP_IMAGE,
  bannerUrl: DEFAULT_SHOP_BANNER,
  phone: '',
  openingHours: '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
  description: '',
  address: '',
  city: 'Hà Nội',
  ward: '',
  provinceId: null,
  wardCode: null,
  isNewAddress: false,
  latitude: '21.028511',
  longitude: '105.854167',
  managerId: '',
  status: 'ACTIVE',
};
