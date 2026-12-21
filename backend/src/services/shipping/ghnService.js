import crypto from 'node:crypto';
import { ghnRequest, ghnConfig } from './ghnConfig.js';
import { mapGhnStatus } from './ghnStatusMapper.js';
import { appError as fail } from '../warehouse/shared/errors.js';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // Bộ nhớ đệm 24 giờ cho dữ liệu địa giới hành chính
const MAX_CACHE_ENTRIES = 200;
let cachedProvinces = null;
let cachedProvincesTime = 0;

const cachedDistricts = new Map(); // provinceId -> { data, timestamp }
const cachedWards = new Map(); // districtId -> { data, timestamp }
const cachedWardsByProvince = new Map(); // provinceId -> { data, timestamp }
let cachedNewProvinces = null;
let cachedNewProvincesTime = 0;
const cachedNewWardsByProvince = new Map(); // provinceId -> { data, timestamp }

/**
 * [UC-53] Kiểm tra và ép kiểu ID hành chính GHN (tỉnh/quận) thành số nguyên dương hợp lệ.
 * Gọi từ: getDistricts, getWards, getWardsByProvince, getNewWards trước khi gọi GHN Master Data API.
 */
const parsePositiveIntId = (raw, label) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw fail(label, 400);
  }
  return id;
};

/**
 * [UC-53] Lưu dữ liệu danh mục GHN vào Map cache có giới hạn kích thước FIFO.
 * Nếu cache đạt ngưỡng MAX_CACHE_ENTRIES thì xóa mục cũ nhất trước khi ghi mới để tránh tràn RAM.
 */
const setBoundedCache = (cacheMap, key, data) => {
  if (!cacheMap.has(key) && cacheMap.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheMap.keys().next().value;
    if (oldestKey !== undefined) cacheMap.delete(oldestKey);
  }
  cacheMap.set(key, { data, timestamp: Date.now() });
};

/**
 * [UC-53] Xóa toàn bộ cache danh mục địa giới hành chính GHN (v2 và v3) trong bộ nhớ tiến trình.
 * Bước tiếp theo: các lần tra cứu tỉnh/quận/phường sau đó sẽ tải lại dữ liệu mới nhất từ GHN.
 */
export const clearMasterDataCache = () => {
  cachedProvinces = null;
  cachedProvincesTime = 0;
  cachedNewProvinces = null;
  cachedNewProvincesTime = 0;
  cachedDistricts.clear();
  cachedWards.clear();
  cachedWardsByProvince.clear();
  cachedNewWardsByProvince.clear();
};

/**
 * Danh mục GHN v3 theo mô hình địa chỉ 2 cấp (tỉnh/thành -> phường/xã).
 * API cũ bên dưới vẫn được giữ cho các màn hình vận hành đang dùng mã quận/huyện cũ.
 */
export const getNewProvinces = async () => {
  if (cachedNewProvinces && Date.now() - cachedNewProvincesTime < CACHE_TTL_MS) {
    return cachedNewProvinces;
  }

  const data = await ghnRequest('/shiip/public-api/v3/master-data/province/all', {
    params: { offset: 0, limit: 200 },
    timeoutMs: 15000,
  }).catch((err) => {
    if (Array.isArray(cachedNewProvinces) && cachedNewProvinces.length > 0) return { code: 200, data: cachedNewProvinces };
    throw err;
  });
  if (data?.code === 200 && Array.isArray(data.data)) {
    const list = data.data
      .filter((province) => province && province.name && province.status !== 2 && province.status !== 10)
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    cachedNewProvinces = list;
    cachedNewProvincesTime = Date.now();
    return list;
  }
  throw new Error(data?.message || 'Không thể tải danh sách Tỉnh/Thành mới từ GHN');
};

/**
 * Tải toàn bộ danh sách phường xã mới từ API GHN v3 theo tỉnh thành kèm phân trang và cache
 */
export const getNewWards = async (provinceId) => {
  const pId = parsePositiveIntId(provinceId, 'Mã Tỉnh/Thành mới không hợp lệ.');

  const cached = cachedNewWardsByProvince.get(pId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  const limit = 200;
  const maxPages = 10;
  const allItems = [];
  try {
    for (let page = 0; page < maxPages; page += 1) {
      const data = await ghnRequest('/shiip/public-api/v3/master-data/ward/all-by-province-id', {
        params: { province_id: pId, offset: page * limit, limit },
        timeoutMs: 15000,
      });
      if (data?.code !== 200 || !Array.isArray(data.data)) {
        throw new Error(data?.message || 'Không thể tải danh sách Phường/Xã mới từ GHN');
      }
      allItems.push(...data.data);
      if (data.data.length < limit) break;
    }
  } catch (err) {
    if (Array.isArray(cached?.data) && cached.data.length > 0) return cached.data;
    throw err;
  }

  const list = allItems
    .filter((ward) => ward && ward.name && ward.status !== 2 && ward.status !== 10)
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  setBoundedCache(cachedNewWardsByProvince, pId, list);
  return list;
};

/**
 * [UC-53] Lấy danh sách Tỉnh/Thành từ GHN v2 API (Endpoint: master-data/province) kèm cache 24h.
 * Gọi từ: getProvincesHandler (`GET /api/shipping/provinces`), resolveGpsToGhn.
 * Bước tiếp theo: loại bỏ các tỉnh test/rác trên Sandbox và ưu tiên Hà Nội, TP.HCM, Đà Nẵng lên đầu danh sách.
 */
export const getProvinces = async () => {
  if (cachedProvinces && Date.now() - cachedProvincesTime < CACHE_TTL_MS) {
    return cachedProvinces;
  }

  const data = await ghnRequest('/shiip/public-api/master-data/province', {
    timeoutMs: 15000,
  }).catch((err) => {
    if (Array.isArray(cachedProvinces) && cachedProvinces.length > 0) return { code: 200, data: cachedProvinces };
    throw err;
  });
  if (data?.code === 200 && Array.isArray(data.data)) {
    // Loại bỏ các tỉnh test / rác trên GHN Sandbox (Hà Nội 02, Test - Alert...)
    const KNOWN_DIRTY_IDS = new Set([2002, 298]);
    const cleanList = data.data.filter((p) => {
      if (!p || !p.ProvinceName) return false;
      if (KNOWN_DIRTY_IDS.has(Number(p.ProvinceID))) return false;
      const nameLower = p.ProvinceName.toLowerCase().trim();
      if (nameLower.includes('test') || nameLower.includes('alert') || nameLower.includes(' 02')) {
        return false;
      }
      if (p.Status === 2) return false;
      return true;
    });

    // Ưu tiên Hà Nội, TP.HCM, Đà Nẵng ở đầu danh sách, các tỉnh còn lại xếp theo A-Z tiếng Việt
    const PRIORITY_IDS = [201, 202, 203];
    const sorted = cleanList.sort((a, b) => {
      const aPri = PRIORITY_IDS.indexOf(Number(a.ProvinceID));
      const bPri = PRIORITY_IDS.indexOf(Number(b.ProvinceID));
      if (aPri !== -1 && bPri !== -1) return aPri - bPri;
      if (aPri !== -1) return -1;
      if (bPri !== -1) return 1;
      return a.ProvinceName.localeCompare(b.ProvinceName, 'vi');
    });

    cachedProvinces = sorted;
    cachedProvincesTime = Date.now();
    return sorted;
  }
  throw new Error(data?.message || 'Không thể tải danh sách Tỉnh/Thành từ GHN');
};

/**
 * [UC-53] Lấy danh sách Quận/Huyện theo Tỉnh/Thành từ GHN v2 API (Endpoint: master-data/district) kèm cache 24h theo provinceId.
 * Gọi từ: getDistrictsHandler (`GET /api/shipping/districts/:provinceId`), getWardsByProvince, resolveGpsToGhn.
 * Bước tiếp theo: làm sạch dữ liệu thử nghiệm và sắp xếp theo thứ tự bảng chữ cái tiếng Việt.
 */
export const getDistricts = async (provinceId) => {
  const pId = parsePositiveIntId(provinceId, 'Mã Tỉnh/Thành phố không hợp lệ.');

  const cached = cachedDistricts.get(pId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  const data = await ghnRequest('/shiip/public-api/master-data/district', {
    method: 'POST',
    data: { province_id: pId },
    timeoutMs: 15000,
  }).catch((err) => {
    if (Array.isArray(cached?.data) && cached.data.length > 0) return { code: 200, data: cached.data };
    throw err;
  });

  if (data?.code === 200 && Array.isArray(data.data)) {
    const list = data.data
      .filter((d) => d && d.DistrictName && !d.DistrictName.toLowerCase().includes('test') && d.Status !== 2)
      .sort((a, b) => a.DistrictName.localeCompare(b.DistrictName, 'vi'));

    setBoundedCache(cachedDistricts, pId, list);
    return list;
  }
  throw new Error(data?.message || `Không thể tải danh sách Quận/Huyện của tỉnh ${provinceId} từ GHN`);
};

/**
 * [UC-53] Lấy danh sách Phường/Xã theo Quận/Huyện từ GHN v2 API (Endpoint: master-data/ward) kèm cache 24h theo districtId.
 * Gọi từ: getWardsHandler (`GET /api/shipping/wards/:districtId`), getWardsByProvince, resolveGpsToGhn.
 * Bước tiếp theo: sắp xếp danh sách Phường/Xã theo bảng chữ cái tiếng Việt và chuẩn hóa WardCode dạng chuỗi.
 */
export const getWards = async (districtId) => {
  const dId = parsePositiveIntId(districtId, 'Mã Quận/Huyện không hợp lệ.');

  const cached = cachedWards.get(dId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  const data = await ghnRequest('/shiip/public-api/master-data/ward', {
    method: 'POST',
    data: { district_id: dId },
    timeoutMs: 15000,
  }).catch((err) => {
    if (Array.isArray(cached?.data) && cached.data.length > 0) return { code: 200, data: cached.data };
    throw err;
  });

  if (data?.code === 200 && Array.isArray(data.data)) {
    const list = data.data
      .filter((w) => w && w.WardName && !w.WardName.toLowerCase().includes('test') && w.Status !== 2)
      .sort((a, b) => a.WardName.localeCompare(b.WardName, 'vi'));

    setBoundedCache(cachedWards, dId, list);
    return list;
  }
  throw new Error(data?.message || `Không thể tải danh sách Phường/Xã của quận/huyện ${districtId} từ GHN`);
};

/**
 * [UC-53] Lấy toàn bộ danh sách Phường/Xã theo Tỉnh/Thành bằng cách tải song song danh sách Quận/Huyện theo từng chunk (tối đa 6 request/lượt) kèm cache 24h.
 * Gọi từ: getWardsByProvinceHandler (`GET /api/shipping/wards-by-province/:provinceId`), resolveGpsToGhn.
 * Bước tiếp theo: gộp, gắn kèm DistrictID/DistrictName và sắp xếp A-Z để FE hiển thị chọn xã theo tỉnh.
 */
export const getWardsByProvince = async (provinceId) => {
  const pId = parsePositiveIntId(provinceId, 'Mã Tỉnh/Thành phố không hợp lệ.');

  const cached = cachedWardsByProvince.get(pId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  const districts = await getDistricts(pId);
  if (!Array.isArray(districts) || !districts.length) {
    return [];
  }

  // Tải song song có giới hạn theo chunk (tối đa 6 request/chunk) để không nghẽn kết nối
  const CHUNK_SIZE = 6;
  const flattenedWards = [];

  for (let i = 0; i < districts.length; i += CHUNK_SIZE) {
    const chunk = districts.slice(i, i + CHUNK_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (dist) => {
        try {
          const wards = await getWards(dist.DistrictID);
          return wards.map((w) => ({
            WardCode: String(w.WardCode),
            WardName: w.WardName,
            DistrictID: dist.DistrictID,
            DistrictName: dist.DistrictName,
            GovernmentCode: w.GovernmentCode ? String(w.GovernmentCode) : '',
            NameExtension: Array.isArray(w.NameExtension) ? w.NameExtension : [],
            label: `${w.WardName} (${dist.DistrictName})`,
          }));
        } catch {
          return [];
        }
      })
    );
    chunkResults.forEach((wards) => flattenedWards.push(...wards));
  }

  flattenedWards.sort((a, b) => a.WardName.localeCompare(b.WardName, 'vi'));
  if (flattenedWards.length > 0) {
    setBoundedCache(cachedWardsByProvince, pId, flattenedWards);
  }
  return flattenedWards;
};

const GHN_RATE_LIMIT_RULE = {
  /**
   * Nhận diện thông báo lỗi giới hạn tần suất hoặc đang xử lý từ API GHN
   */
  match: (msg) => msg.includes('too many request') || msg.includes('is processing'),
  message: 'GHN đang xử lý yêu cầu cho đơn hàng này, vui lòng đợi 3-5 giây rồi thử lại.',
  // GHN đôi khi bọc lỗi "Too many request"/"is processing" trong HTTP 400; chuẩn hóa về 429 để UI kích hoạt cooldown
  status: 429,
  fallbackStatus: 429,
  code: 'GHN_RATE_LIMIT',
};

const GHN_GATEWAY_TIMEOUT_RULE = {
  // GHN Sandbox đôi lúc bọc timeout microservice nội bộ (vd: hub-stg-api.ghn.dev/hms/v2/route-by-address) trong HTTP 400
  match: (msg) =>
    msg.includes('context deadline exceeded') ||
    msg.includes('client.timeout exceeded') ||
    msg.includes('inside warehouse route by address') ||
    msg.includes('awaiting headers') ||
    msg.includes('timeout exceeded') ||
    msg.includes('timed out') ||
    msg.includes('gateway timeout') ||
    msg.includes('bad gateway') ||
    msg.includes('service unavailable') ||
    msg.includes('connection refused') ||
    msg.includes('dial tcp'),
  message: 'Hệ thống giao nhận GHN đang phản hồi chậm (timeout), vui lòng đợi vài giây rồi thử lại.',
  status: 504,
  fallbackStatus: 504,
  code: 'GHN_TIMEOUT',
};

const GHN_TECHNICAL_FALLBACK_RULE = {
  /**
   * Nhận diện lỗi kỹ thuật nội bộ hoặc URL nhạy cảm rò rỉ trong thông báo lỗi GHN
   */
  match: (msg, _code, rawMsg) =>
    msg.includes('lỗi gọi api:') ||
    msg.includes('rpc error') ||
    msg.includes('hms/v2') ||
    msg.includes('corev2 ') ||
    msg.includes('invalid character') ||
    /https?:\/\//i.test(rawMsg),
  message:
    'Hệ thống vận chuyển GHN đang tạm gián đoạn khi xử lý yêu cầu, vui lòng kiểm tra lại địa chỉ hoặc thử lại sau vài giây.',
  status: 502,
  fallbackStatus: 502,
  code: 'GHN_UPSTREAM_ERROR',
};

const GHN_FEE_ERRORS = [
  GHN_RATE_LIMIT_RULE,
  GHN_GATEWAY_TIMEOUT_RULE,
  {
    /**
     * Nhận diện lỗi không tìm thấy hoặc không hợp lệ phường xã khi tính phí giao hàng GHN
     */
    match: (msg, code) =>
      code === 'SEND_WARD_IS_INVALID' ||
      msg.includes('to ward not found') ||
      msg.includes('ward is invalid'),
    code: 'SEND_WARD_IS_INVALID',
    message:
      'Không tra cứu được cước phí cho Phường/Xã nhận hàng trên hệ thống GHN. Vui lòng kiểm tra lại "Số nhà, tên đường chi tiết" khớp với Phường/Xã đã chọn rồi thử lại.',
    fallbackStatus: 400,
  },
  GHN_TECHNICAL_FALLBACK_RULE,
];

const GHN_CREATE_ERRORS = [
  GHN_RATE_LIMIT_RULE,
  GHN_GATEWAY_TIMEOUT_RULE,
  {
    /**
     * Nhận diện lỗi xung đột địa chỉ người nhận khi tạo vận đơn trên GHN
     */
    match: (msg, code) => code === 'TO_ADDRESS_CONFLICT' || msg.includes('to address conflict'),
    code: 'TO_ADDRESS_CONFLICT',
    message: 'Địa chỉ nhận hàng bị xung đột trên GHN (To address conflict): vui lòng kiểm tra lại "Số nhà, tên đường chi tiết" khớp với Phường/Xã đã chọn, hoặc thử gửi lại sau vài giây.',
    fallbackStatus: 400,
  },
  {
    /**
     * Nhận diện lỗi xung đột địa chỉ người gửi khi tạo vận đơn trên GHN
     */
    match: (msg, code) => code === 'FROM_ADDRESS_CONFLICT' || msg.includes('from address conflict'),
    code: 'FROM_ADDRESS_CONFLICT',
    message: 'Địa chỉ lấy hàng bị xung đột trên GHN (From address conflict): vui lòng kiểm tra lại địa chỉ chi tiết và Phường/Xã lấy hàng, hoặc thử lại sau vài giây.',
    fallbackStatus: 400,
  },
  {
    /**
     * Nhận diện lỗi xung đột địa chỉ hoàn hàng khi tạo vận đơn trên GHN
     */
    match: (msg, code) => code === 'RETURN_ADDRESS_CONFLICT' || msg.includes('return address conflict'),
    code: 'RETURN_ADDRESS_CONFLICT',
    message: 'Địa chỉ hoàn hàng bị xung đột trên GHN (Return address conflict): vui lòng kiểm tra lại địa chỉ cửa hàng nhận hoàn và Phường/Xã tương ứng.',
    fallbackStatus: 400,
  },
  {
    /**
     * Nhận diện lỗi phường xã mới của người gửi không tồn tại khi tạo vận đơn GHN
     */
    match: (msg, code) =>
      code === 'SEND_WARD_IS_INVALID' || msg.includes('phường/xã người gửi mới không tồn tại'),
    code: 'SEND_WARD_IS_INVALID',
    message:
      'GHN chưa phân giải được Phường/Xã gửi hàng (v3) và không thể dự phòng sang mã v2. Vui lòng kiểm tra địa chỉ cửa hàng hoặc thử lại sau.',
    fallbackStatus: 400,
  },
  {
    /**
     * Nhận diện lỗi phường xã mới của người nhận không tồn tại khi tạo vận đơn GHN
     */
    match: (msg, code) =>
      code === 'RECEIVE_WARD_IS_INVALID' || msg.includes('phường/xã người nhận mới không tồn tại'),
    code: 'RECEIVE_WARD_IS_INVALID',
    message:
      'GHN chưa phân giải được Phường/Xã nhận hàng (v3) và không thể dự phòng sang mã v2. Vui lòng kiểm tra địa chỉ nhận hàng hoặc thử lại sau.',
    fallbackStatus: 400,
  },
  GHN_TECHNICAL_FALLBACK_RULE,
];

/**
 * [UC-53] Ánh xạ mã lỗi hoặc thông báo kỹ thuật từ GHN API thành lỗi HTTP tiếng Việt thân thiện dựa trên bảng quy tắc (rate-limit 429 -> timeout cổng -> quy tắc theo nghiệp vụ -> fallback 502).
 * Gọi từ: mapGhnFeeError, mapGhnCreateError.
 */
const mapGhnErrorByTable = (err, rules) => {
  if (!err || err.code === 'GHN_TIMEOUT' || err.code === 'GHN_UPSTREAM_ERROR') return err;
  const rawMsg = String(err.message || '');
  const msg = rawMsg.toLowerCase().replace(/_/g, ' ');
  const code = String(err.data?.code_message || '').toUpperCase();
  const matched = rules.find((entry) => entry.match(msg, code, rawMsg));
  if (!matched) return err;
  const rawStatus = Number(err.statusCode || err.status);
  const resolvedStatus = matched.status ?? (rawStatus >= 400 ? rawStatus : matched.fallbackStatus);
  return Object.assign(new Error(matched.message), {
    status: resolvedStatus,
    statusCode: resolvedStatus,
    ...(matched.code ? { code: matched.code } : {}),
    data: err.data,
  });
};

/**
 * Ánh xạ lỗi API tính cước GHN sang thông báo tiếng Việt thân thiện theo bảng quy tắc
 */
export const mapGhnFeeError = (err) => mapGhnErrorByTable(err, GHN_FEE_ERRORS);
/**
 * Ánh xạ lỗi API tạo vận đơn GHN sang thông báo tiếng Việt thân thiện theo bảng quy tắc
 */
export const mapGhnCreateError = (err) => mapGhnErrorByTable(err, GHN_CREATE_ERRORS);

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/**
 * Kiểm tra hệ thống có đang cho phép dùng dữ liệu giả lập dự phòng ngoài môi trường production
 */
const isDemoFallbackAllowed = () =>
  process.env.NODE_ENV !== 'production' &&
  String(process.env.GHN_FALLBACK_MOCK || '').trim().toLowerCase() === 'true';

/**
 * Kiểm tra lỗi phát sinh có thuộc nhóm sự cố kết nối mạng hoặc ngắt socket hay không
 */
const isNetworkFailure = (err) => {
  const msg = String(err?.message || '').toLowerCase();
  const causeCode = String(err?.cause?.code || err?.code || '').toUpperCase();
  return (
    NETWORK_ERROR_CODES.has(causeCode) ||
    msg.includes('fetch failed') ||
    msg.includes('networkerror') ||
    msg.includes('socket hang up')
  );
};

/**
 * Xác định lỗi gọi GHN có phải do timeout, máy chủ GHN sập 5xx hoặc mất kết nối mạng
 */
const isGhnServerDownError = (err) => {
  if (!err) return false;
  // Không che lỗi xác thực (401/403) do sai token/cấu hình.
  if (err.upstreamStatus === 401 || err.upstreamStatus === 403) return false;
  if (err.code === 'GHN_TIMEOUT') return true;
  if (err.code === 'GHN_UPSTREAM_ERROR') {
    const up = Number(err.upstreamStatus);
    return !up || up >= 500;
  }
  const status = Number(err.statusCode ?? err.status);
  if (Number.isFinite(status) && status >= 500) return true;
  return !status && isNetworkFailure(err);
};

/**
 * Ước tính cước vận chuyển dự phòng theo khối lượng kiện hàng khi chạy chế độ mô phỏng
 */
const estimateDemoFallbackFee = (weight) =>
  Math.max(42900, Math.ceil(Math.max(1, Number(weight) || 500) / 1000) * 42900);

/**
 * Tạo dữ liệu phản hồi vận đơn GHN mô phỏng dự phòng kèm mã đơn, cước và ngày giao dự kiến
 */
const buildDemoFallbackOrder = (weight) => {
  const expectedDate = new Date();
  expectedDate.setDate(expectedDate.getDate() + 2);
  return {
    order_code: `GHN-SIM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    total_fee: estimateDemoFallbackFee(weight),
    expected_delivery_time: expectedDate,
    isMock: true,
    isSimulated: true,
  };
};

/**
 * [UC-53] Tính cước phí vận chuyển thực tế qua GHN API (Endpoint: v2/shipping-order/fee).
 * Gọi từ: shipmentService.calculateOrderShippingFee (`POST /api/shipping/calculate-fee`).
 * Bước tiếp theo: dựng payload theo chế độ GHN v3 (is_new_from_address/is_new_to_address) hoặc v2 (DistrictID/WardCode), gọi ghnRequest và ánh xạ lỗi qua mapGhnFeeError nếu thất bại.
 */
export const calculateShippingFee = async ({
  shopId,
  fromDistrictId,
  fromWardCode,
  fromWardIdV2,
  fromAddressV2,
  isNewFromAddress = false,
  toDistrictId,
  toWardCode,
  toWardIdV2,
  toAddressV2,
  isNewToAddress = false,
  weight = 500,
  length = 30,
  width = 20,
  height = 10,
  insuranceValue = 0,
}) => {
  const effFromWardIdV2 = Number(
    fromWardIdV2 || (isNewFromAddress && /^\d+$/.test(String(fromWardCode || '').trim()) ? fromWardCode : 0)
  );
  const useNewFrom = Boolean(
    isNewFromAddress && Number.isInteger(effFromWardIdV2) && effFromWardIdV2 > 0 && String(fromAddressV2 || '').trim()
  );

  const effToWardIdV2 = Number(
    toWardIdV2 || (isNewToAddress && /^\d+$/.test(String(toWardCode || '').trim()) ? toWardCode : 0)
  );
  const useNewTo = Boolean(
    isNewToAddress && Number.isInteger(effToWardIdV2) && effToWardIdV2 > 0 && String(toAddressV2 || '').trim()
  );

  if (!useNewFrom && !fromDistrictId) {
    throw fail('Thiếu thông tin Quận/Huyện gửi hàng.', 400);
  }
  if (!useNewTo && !toDistrictId) {
    throw fail('Thiếu thông tin Quận/Huyện nhận hàng.', 400);
  }

  const payload = {
    service_type_id: 2, // Dịch vụ Chuẩn/Nhanh của GHN
    ...(useNewFrom
      ? {
          is_new_from_address: true,
          from_ward_id_v2: effFromWardIdV2,
          from_address_v2: String(fromAddressV2).trim(),
        }
      : {
          from_district_id: Number(fromDistrictId),
          from_ward_code: String(fromWardCode || ''),
        }),
    ...(useNewTo
      ? {
          is_new_to_address: true,
          to_ward_id_v2: effToWardIdV2,
          to_address_v2: String(toAddressV2).trim(),
        }
      : {
          to_district_id: Number(toDistrictId),
          to_ward_code: String(toWardCode || ''),
        }),
    weight: Number(weight) || 500,
    length: Number(length) || 30,
    width: Number(width) || 20,
    height: Number(height) || 10,
    insurance_value: Math.max(0, Math.min(5000000, Number(insuranceValue) || 0)),
  };

  let res;
  try {
    res = await ghnRequest('/shiip/public-api/v2/shipping-order/fee', {
      method: 'POST',
      ...(shopId ? { shopId: Number(shopId) } : {}),
      data: payload,
      timeoutMs: 15000,
    });
  } catch (err) {
    const mappedErr = mapGhnFeeError(err);
    if (isDemoFallbackAllowed() && isGhnServerDownError(mappedErr)) {
      const expectedDate = new Date();
      expectedDate.setDate(expectedDate.getDate() + 2);
      const fallbackFee = estimateDemoFallbackFee(weight);
      return {
        total_fee: fallbackFee,
        service_fee: fallbackFee,
        insurance_fee: 0,
        expected_delivery_time: expectedDate,
        isMock: true,
      };
    }
    throw mappedErr;
  }

  if (res?.code === 200 && res.data) {
    const expectedDate = new Date();
    expectedDate.setDate(expectedDate.getDate() + 2);

    return {
      total_fee: res.data.total || 0,
      service_fee: res.data.service_fee || 0,
      insurance_fee: res.data.insurance_fee || 0,
      expected_delivery_time: expectedDate,
      isMock: false,
    };
  }

  throw fail(res?.message || 'Không thể tính phí vận chuyển từ GHN', 400);
};

/**
 * [UC-53] Chuẩn hóa xâu địa danh tiếng Việt (bỏ dấu NFD, bỏ tiền tố phường/xã/thành phố) phục vụ kiểm tra trùng lắp trong appendNewAddressSuffix.
 */
const normGeoToken = (str) =>
  String(str || '')
    .replace(/đ/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/**
 * [UC-53] Bổ sung tên Phường/Xã và Tỉnh/Thành vào cuối địa chỉ chi tiết khi gửi GHN v3 nếu địa chỉ gốc chưa chứa các đơn vị hành chính này.
 * Gọi từ: shipmentService.calculateOrderShippingFee, createGHNOrder.
 * Mục đích: tránh lỗi phân giải địa giới của GHN v3 (`to ward not found`, `TO_ADDRESS_CONFLICT`) khi địa chỉ chỉ ghi số nhà ngắn.
 */
export const appendNewAddressSuffix = (rawAddress, wardName, provinceName) => {
  const raw = String(rawAddress || '').trim();
  // GHN v3 parser trả `to ward not found` / `TO_ADDRESS_CONFLICT` tại xã ngoại thành nếu địa chỉ chỉ là số nhà trần (vd: "12")
  const addr = /^\d+[a-zA-Z0-9/-]*$/.test(raw) ? `Số ${raw}` : raw;
  const cleanAddr = normGeoToken(addr);
  const parts = [addr];
  const cleanWard = normGeoToken(wardName).replace(/^(phuong|xa|thi tran)\s+/i, '');
  if (wardName && (!cleanWard || !cleanAddr.includes(cleanWard))) {
    parts.push(wardName);
  }
  const cleanProv = normGeoToken(provinceName).replace(/^(thanh pho|tinh|tp\.)\s+/i, '');
  if (provinceName && (!cleanProv || !cleanAddr.includes(cleanProv))) {
    parts.push(provinceName);
  }
  return parts.filter(Boolean).join(', ');
};

// Ánh xạ dự phòng các phường/xã Hà Nội mới
const HANOI_V3_TO_V2_FALLBACK = {
  'xã đoài phương': { districtId: 1711, wardHint: 'Xã Xuân Sơn' },
  'phường tùng thiện': { districtId: 1711, wardHint: 'Xã Xuân Sơn' },
  'phường hoàn kiếm': { districtId: 1489, wardHint: 'Phường Hàng Mã' },
  'phường văn miếu - quốc tử giám': { districtId: 1486, wardHint: 'Phường Văn Miếu' },
  'phường láng': { districtId: 1486, wardHint: 'Phường Láng Thượng' },
  'xã hưng đạo': { districtId: 2004, wardHint: 'Thị trấn Quốc Oai' },
  'phường từ liêm': { districtId: 3440, wardHint: 'Phường Cầu Diễn' },
  'xã ứng thiên': { districtId: 1810, wardHint: 'Thị trấn Vân Đình' },
  'xã vĩnh thanh': { districtId: 1582, wardHint: 'Xã Vĩnh Ngọc' },
  'xã thư lâm': { districtId: 1582, wardHint: 'Xã Thụy Lâm' },
  'xã thiên lộc': { districtId: 1582, wardHint: 'Xã Võng La' },
  'xã phúc thịnh': { districtId: 1582, wardHint: 'Xã Bắc Hồng' },
  'xã ô diên': { districtId: 1804, wardHint: 'Xã Hạ Mỗ' },
  'xã liên minh': { districtId: 1804, wardHint: 'Xã Phương Đình' },
  'xã yên xuân': { districtId: 1808, wardHint: 'Xã Yên Bình' },
  'xã tây phương': { districtId: 1808, wardHint: 'Xã Phùng Xá' },
  'xã hòa lạc': { districtId: 1808, wardHint: 'Xã Thạch Hoà' },
  'xã thượng phúc': { districtId: 3303, wardHint: 'Xã Tân Minh' },
  'xã nam phù': { districtId: 1710, wardHint: 'Xã Vạn Phúc' },
  'xã đa phúc': { districtId: 1583, wardHint: 'Xã Xuân Giang' },
  'xã nội bài': { districtId: 1583, wardHint: 'Xã Phú Minh' },
  'xã kim anh': { districtId: 1583, wardHint: 'Xã Minh Trí' },
  'xã kiều phú': { districtId: 2004, wardHint: 'Thị trấn Quốc Oai' },
  'xã phúc lộc': { districtId: 1807, wardHint: 'Thị trấn Phúc Thọ' },
  'xã phúc sơn': { districtId: 1806, wardHint: 'Thị trấn Đại Nghĩa' },
  'xã yên lãng': { districtId: 1581, wardHint: 'Xã Đại Thịnh' },
  'xã dương hòa': { districtId: 1805, wardHint: 'Xã Dương Liễu' },
  'xã thuận an': { districtId: 1703, wardHint: 'Thị trấn Trâu Quỳ' },
  'xã hòa phú': { districtId: 1810, wardHint: 'Xã Hòa Phú' },
  'xã suối hai': { districtId: 1803, wardHint: 'Xã Ba Trại' },
  'xã quảng oai': { districtId: 1803, wardHint: 'Xã Tiên Phong' },
  'xã bất bạt': { districtId: 1803, wardHint: 'Xã Thuần Mỹ' },
};

/**
 * Chuẩn hóa tên địa danh giữ nguyên dấu tiếng Việt, đổi dấu chấm thành khoảng trắng và cắt gọn
 */
const normKeepAccent = (str) =>
  String(str || '').toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Loại bỏ dấu tiếng Việt, tiền tố đơn vị hành chính và ký tự ngăn cách khỏi tên địa danh
 */
const stripAdminPrefix = (str) =>
  normGeoToken(str)
    .replace(/\./g, ' ')
    .replace(/^(phuong|xa|thi tran|quan|huyen|thi xa|thanh pho|tinh|tp)\s+/i, '')
    .replace(/[\s\-_,.]/g, '');

/**
 * Kiểm tra mã phường xã GHN v2 có thuộc dải 910 cũ đã ngừng sử dụng hay không
 */
const isDeprecatedGhnV2Ward = (ward) => /^910/.test(String(ward?.WardCode || ''));

/**
 * Kiểm tra lỗi GHN trả về có phải lỗi phường xã v3 không tồn tại để kích hoạt quy đổi v2
 */
const isV3WardInvalidError = (err) => {
  const code = String(err?.data?.code_message || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'SEND_WARD_IS_INVALID' ||
    code === 'RECEIVE_WARD_IS_INVALID' ||
    msg.includes('phường/xã người gửi mới không tồn tại') ||
    msg.includes('phường/xã người nhận mới không tồn tại')
  );
};

/**
 * [UC-53] Quy đổi địa chỉ GHN v3 (provinceName, wardName) sang mã GHN v2 (districtId, wardCode) làm phương án dự phòng
 * khi GHN Sandbox tạm lỗi tra cứu `is_new_from_address` / `is_new_to_address` trên `/create`.
 */
export const resolveGhnV2Address = async ({ provinceName, wardName }) => {
  const provStrip = stripAdminPrefix(provinceName);
  const wardKey = normKeepAccent(wardName);
  const wardStrip = stripAdminPrefix(wardName);
  if (!provStrip || !wardStrip) return null;

  const provinces = await getProvinces();
  const matchedProv = provinces.find((p) => {
    const pStrip = stripAdminPrefix(p.ProvinceName);
    return pStrip === provStrip || (provStrip.length > 2 && pStrip.length > 2 && (pStrip.includes(provStrip) || provStrip.includes(pStrip)));
  });
  if (!matchedProv) return null;

  const districts = await getDistricts(matchedProv.ProvinceID);
  const allWards = await getWardsByProvince(matchedProv.ProvinceID);
  const activeWards = allWards.filter((w) => !isDeprecatedGhnV2Ward(w));
  const wards = activeWards.length > 0 ? activeWards : allWards;

  // 1) Ưu tiên bảng ánh xạ riêng cho phường/xã Hà Nội mới / mã 910xxx đã bị GHN Sandbox vô hiệu hóa
  if (Number(matchedProv.ProvinceID) === 201 && HANOI_V3_TO_V2_FALLBACK[wardKey]) {
    const fb = HANOI_V3_TO_V2_FALLBACK[wardKey];
    const distWardsRaw = await getWards(fb.districtId);
    const distWardsActive = distWardsRaw.filter((w) => !isDeprecatedGhnV2Ward(w));
    const distWards = distWardsActive.length > 0 ? distWardsActive : distWardsRaw;
    const hintStrip = stripAdminPrefix(fb.wardHint);
    const picked = distWards.find((w) => stripAdminPrefix(w.WardName) === hintStrip) || distWards[0];
    if (picked) {
      const distObj = districts.find((d) => Number(d.DistrictID) === Number(fb.districtId));
      return { districtId: Number(fb.districtId), wardCode: String(picked.WardCode), wardName: picked.WardName, districtName: distObj?.DistrictName || '' };
    }
  }

  // 2) Khớp chính xác có dấu (giữ tiền tố Phường/Xã để tách Sơn Đồng vs Sơn Đông, Phù Đổng vs Phú Đông)
  const exactAccent = wards.filter((w) => normKeepAccent(w.WardName) === wardKey);
  if (exactAccent.length === 1) {
    return { districtId: Number(exactAccent[0].DistrictID), wardCode: String(exactAccent[0].WardCode), wardName: exactAccent[0].WardName, districtName: exactAccent[0].DistrictName };
  }

  // 3) Khớp không dấu duy nhất (xử lý lệch tiền tố Phường/Xã, kiểu bỏ dấu oà/òa, hoặc Thị trấn cũ)
  const exactStrip = wards.filter((w) => stripAdminPrefix(w.WardName) === wardStrip);
  if (exactStrip.length === 1) {
    return { districtId: Number(exactStrip[0].DistrictID), wardCode: String(exactStrip[0].WardCode), wardName: exactStrip[0].WardName, districtName: exactStrip[0].DistrictName };
  }

  // 4) Fallback theo tên Quận/Huyện cũ (vd: Phường Cầu Giấy -> Quận Cầu Giấy, Xã Thạch Thất -> Huyện Thạch Thất)
  const matchedDist = districts.find((d) => stripAdminPrefix(d.DistrictName) === wardStrip);
  if (matchedDist) {
    const distWardsRaw = await getWards(matchedDist.DistrictID);
    const distWardsActive = distWardsRaw.filter((w) => !isDeprecatedGhnV2Ward(w));
    const distWards = distWardsActive.length > 0 ? distWardsActive : distWardsRaw;
    if (distWards.length > 0) {
      return { districtId: Number(matchedDist.DistrictID), wardCode: String(distWards[0].WardCode), wardName: distWards[0].WardName, districtName: matchedDist.DistrictName };
    }
  }

  return null;
};

/**
 * [UC-53] Tạo vận đơn thực tế trên hệ thống GHN API (Endpoint: v2/shipping-order/create).
 * Dữ liệu người gửi (Shop) và người nhận (Khách hàng/Chi nhánh) lấy 100% từ MongoDB Atlas, hỗ trợ cả địa chỉ mới GHN v3 (`from_ward_name`/`to_ward_name`) và v2 (`district_id`/`ward_code`).
 * Gọi từ: shipmentService.createGhnOrderWithTimeoutTracking -> createOutboundShipment / executeReturnShipment.
 * Bước tiếp theo: gắn `appendNewAddressSuffix` cho địa chỉ v3 để tránh lỗi `TO_ADDRESS_CONFLICT`, gửi request timeout 40s và ánh xạ lỗi qua `mapGhnCreateError`.
 */
export const createGHNOrder = async (orderPayload) => {
  const {
    shopId,
    paymentTypeId,
    fromName,
    fromPhone,
    fromAddress,
    fromWardCode,
    fromDistrictId,
    fromProvinceName,
    fromWardName,
    isNewFromAddress = false,
    returnPhone,
    returnAddress,
    returnDistrictId,
    returnWardCode,
    toName,
    toPhone,
    toAddress,
    toWardCode,
    toDistrictId,
    toProvinceName,
    toWardName,
    isNewToAddress = false,
    codAmount = 0,
    weight = 500,
    length = 30,
    width = 20,
    height = 10,
    note = 'Cho khách xem hàng không cho thử',
    items = [],
    clientOrderCode = '',
    insuranceValue = 0,
  } = orderPayload;

  // Kiểm tra dữ liệu bắt buộc từ MongoDB Atlas, không fallback giá trị ảo
  if (!fromName) throw fail('Thiếu tên cửa hàng gửi hàng.', 400);
  if (!fromPhone) throw fail('Thiếu số điện thoại cửa hàng gửi hàng.', 400);
  if (!fromAddress) throw fail('Thiếu địa chỉ cửa hàng gửi hàng.', 400);
  /**
   * Kiểm tra tên phường xã bị thiếu hoặc chỉ là chuỗi chữ số trùng mã phường
   */
  const isMissingOrNumericWardName = (wardName, wardCode) => {
    const trimmed = String(wardName || '').trim();
    return Boolean(!trimmed || (wardCode && trimmed === String(wardCode).trim() && /^\d+$/.test(trimmed)));
  };

  const useNewFromAddress = Boolean(isNewFromAddress || (!fromDistrictId && fromProvinceName && fromWardName));
  if (useNewFromAddress) {
    if (!fromProvinceName) throw fail('Thiếu Tỉnh/Thành phố mới của người gửi.', 400);
    if (isMissingOrNumericWardName(fromWardName, fromWardCode)) {
      throw fail('Thiếu tên Phường/Xã mới hợp lệ của người gửi.', 400);
    }
  } else {
    if (!fromDistrictId) throw fail('Thiếu thông tin Quận/Huyện của cửa hàng gửi hàng.', 400);
    if (!fromWardCode) throw fail('Thiếu thông tin Phường/Xã của cửa hàng gửi hàng.', 400);
  }

  if (!toName) throw fail('Thiếu họ tên người nhận.', 400);
  if (!toPhone) throw fail('Thiếu số điện thoại người nhận.', 400);
  if (!toAddress) throw fail('Thiếu địa chỉ giao hàng.', 400);
  const useNewToAddress = Boolean(isNewToAddress || (!toDistrictId && toProvinceName && toWardName));
  if (useNewToAddress) {
    if (!toProvinceName) throw fail('Thiếu Tỉnh/Thành phố mới của người nhận.', 400);
    if (isMissingOrNumericWardName(toWardName, toWardCode)) {
      throw fail('Thiếu tên Phường/Xã mới hợp lệ của người nhận.', 400);
    }
  } else {
    if (!toDistrictId) throw fail('Thiếu Quận/Huyện người nhận.', 400);
    if (!toWardCode) throw fail('Thiếu Phường/Xã người nhận.', 400);
  }

  const totalItemQty = items.length
    ? items.reduce((sum, it) => sum + Math.max(1, Number(it.quantity) || 1), 0)
    : 1;
  const perUnitWeight = Math.max(1, Math.round((Number(weight) || 500) / Math.max(1, totalItemQty)));

  const ghnItems = items.length
    ? items.map((it) => ({
        name: it.name || 'Trang phục thời trang Vestora',
        code: it.sku || 'SKU-VESTORA',
        quantity: Math.max(1, Number(it.quantity) || 1),
        price: Math.max(0, Math.round(Number(it.price) || 0)),
        weight: perUnitWeight,
      }))
    : [
        {
          name: 'Trang phục thời trang cao cấp Vestora',
          code: clientOrderCode || 'ORDER-VESTORA',
          quantity: 1,
          price: Math.max(0, Math.round(Number(codAmount) || 0)),
          weight: Math.max(1, Number(weight) || 500),
        },
      ];

  const deliveryToAddress = useNewToAddress
    ? appendNewAddressSuffix(toAddress, toWardName, toProvinceName)
    : String(toAddress || '').trim();
  const pickupFromAddress = useNewFromAddress
    ? appendNewAddressSuffix(fromAddress, fromWardName, fromProvinceName)
    : String(fromAddress || '').trim();

  const returnUseReceiver = Number(paymentTypeId) === 2;
  const returnTargetIsV3 = Boolean(returnUseReceiver ? useNewToAddress : useNewFromAddress);
  const effReturnDistrict = returnTargetIsV3
    ? undefined
    : (returnDistrictId || (returnUseReceiver ? toDistrictId : fromDistrictId));
  const effReturnWard = returnTargetIsV3
    ? undefined
    : (returnWardCode || (returnUseReceiver ? toWardCode : fromWardCode));

  const payload = {
    payment_type_id: Number(paymentTypeId) || 1, // 1: Người gửi trả cước, 2: Người nhận (Shop) trả cước
    note: note || 'Cho xem hàng không cho thử đồ',
    required_note: 'CHOXEMHANGKHONGTHU',
    client_order_code: clientOrderCode || undefined,
    // Thông tin người gửi lấy trực tiếp từ MongoDB Shop
    from_name: fromName,
    from_phone: fromPhone,
    from_address: pickupFromAddress,
    ...(useNewFromAddress
      ? {
          from_province_name: String(fromProvinceName),
          from_ward_name: String(fromWardName),
          is_new_from_address: true,
        }
      : {
          from_district_id: Number(fromDistrictId),
          from_ward_code: String(fromWardCode),
        }),
    // Thông tin khách hàng nhận
    to_name: toName,
    to_phone: toPhone,
    to_address: deliveryToAddress,
    ...(useNewToAddress
      ? {
          to_province_name: String(toProvinceName),
          to_ward_name: String(toWardName),
          is_new_to_address: true,
        }
      : {
          to_ward_code: String(toWardCode),
          to_district_id: Number(toDistrictId),
        }),
    // Địa chỉ trả hàng khi giao không thành công (chiều đi hoàn về shop, chiều thu hồi hoàn về shop nhận)
    return_phone: returnPhone || (returnUseReceiver && toPhone ? toPhone : fromPhone),
    return_address: returnAddress || (returnUseReceiver && deliveryToAddress ? deliveryToAddress : pickupFromAddress),
    ...(returnTargetIsV3
      ? {
          return_province_name: String(returnUseReceiver ? toProvinceName : fromProvinceName),
          return_ward_name: String(returnUseReceiver ? toWardName : fromWardName),
          is_new_return_address: true,
        }
      : {}),
    ...(Number.isFinite(Number(effReturnDistrict)) && Number(effReturnDistrict) > 0
      ? { return_district_id: Number(effReturnDistrict) }
      : {}),
    ...(effReturnWard ? { return_ward_code: String(effReturnWard) } : {}),
    cod_amount: Math.max(0, Number(codAmount) || 0),
    weight: Number(weight) || 500,
    length: Number(length) || 30,
    width: Number(width) || 20,
    height: Number(height) || 10,
    insurance_value: Math.max(0, Math.min(5000000, Number(insuranceValue) || 0)),
    service_type_id: 2,
    items: ghnItems,
  };

  let res;
  try {
    res = await ghnRequest('/shiip/public-api/v2/shipping-order/create', {
      method: 'POST',
      shopId: shopId ? Number(shopId) : undefined,
      data: payload,
      timeoutMs: 40000,
    });
  } catch (err) {
    let finalErr;
    // GHN Sandbox có thể lỗi tra cứu v3 (SEND_WARD_IS_INVALID / RECEIVE_WARD_IS_INVALID) trong khi v2 vẫn chạy bình thường.
    // Chỉ retry sang v2 khi GHN trả 400 (chưa tạo đơn) để không bao giờ sinh trùng vận đơn.
    if ((useNewFromAddress || useNewToAddress) && isV3WardInvalidError(err)) {
      try {
        const [v2From, v2To] = await Promise.all([
          useNewFromAddress
            ? resolveGhnV2Address({ provinceName: fromProvinceName, wardName: fromWardName })
            : { districtId: Number(fromDistrictId), wardCode: String(fromWardCode) },
          useNewToAddress
            ? resolveGhnV2Address({ provinceName: toProvinceName, wardName: toWardName })
            : { districtId: Number(toDistrictId), wardCode: String(toWardCode) },
        ]);

        if (v2From && v2To) {
          const fallbackReturn = Number(paymentTypeId) === 2 ? v2To : v2From;
          const v2Payload = { ...payload };
          delete v2Payload.from_province_name;
          delete v2Payload.from_ward_name;
          delete v2Payload.is_new_from_address;
          delete v2Payload.to_province_name;
          delete v2Payload.to_ward_name;
          delete v2Payload.is_new_to_address;
          delete v2Payload.return_province_name;
          delete v2Payload.return_ward_name;
          delete v2Payload.is_new_return_address;

          Object.assign(v2Payload, {
            from_district_id: v2From.districtId,
            from_ward_code: v2From.wardCode,
            to_district_id: v2To.districtId,
            to_ward_code: v2To.wardCode,
            return_district_id: fallbackReturn.districtId,
            return_ward_code: fallbackReturn.wardCode,
          });

          res = await ghnRequest('/shiip/public-api/v2/shipping-order/create', {
            method: 'POST',
            shopId: shopId ? Number(shopId) : undefined,
            data: v2Payload,
            timeoutMs: 40000,
          });
        } else {
          finalErr = mapGhnCreateError(err);
        }
      } catch (fallbackErr) {
        if (fallbackErr === err || fallbackErr?.code === 'SEND_WARD_IS_INVALID' || fallbackErr?.code === 'RECEIVE_WARD_IS_INVALID') {
          finalErr = mapGhnCreateError(fallbackErr);
        } else {
          const mappedFallback = mapGhnCreateError(fallbackErr);
          finalErr = isGhnServerDownError(mappedFallback)
            ? mappedFallback
            : mapGhnCreateError(fallbackErr?.statusCode ? fallbackErr : err);
        }
      }
    } else {
      finalErr = mapGhnCreateError(err);
    }

    if (!res && finalErr) {
      if (isDemoFallbackAllowed() && isGhnServerDownError(finalErr)) {
        return buildDemoFallbackOrder(weight);
      }
      throw finalErr;
    }
  }

  if (res?.code === 200 && res.data) {
    if (!res.data.order_code) {
      throw new Error('GHN không trả về mã vận đơn (order_code).');
    }
    const expectedDate = new Date();
    expectedDate.setDate(expectedDate.getDate() + 2);

    return {
      order_code: res.data.order_code,
      total_fee: res.data.total_fee || 0,
      expected_delivery_time: res.data.expected_delivery_time
        ? new Date(res.data.expected_delivery_time)
        : expectedDate,
      isMock: false,
    };
  }

  throw new Error(res?.message || 'Lỗi khi tạo vận đơn GHN');
};

/**
 * [UC-53] Tra cứu chi tiết vận đơn trực tiếp từ GHN API (Endpoint: v2/shipping-order/detail).
 * Gọi từ: shipmentSyncService để đối soát trạng thái và log hành trình thực tế từ GHN.
 */
export const getGHNOrderDetail = async (orderCode, shopId = undefined) => {
  if (!orderCode) throw new Error('Mã vận đơn không được để trống.');

  const numericShopId = Number(shopId);
  const res = await ghnRequest('/shiip/public-api/v2/shipping-order/detail', {
    method: 'POST',
    ...(Number.isInteger(numericShopId) && numericShopId > 0 ? { shopId: numericShopId } : {}),
    data: { order_code: orderCode },
  });

  if (res?.code === 200 && res.data) {
    return res.data;
  }
  throw new Error(res?.message || `Không tìm thấy chi tiết vận đơn ${orderCode} trên GHN`);
};

/**
 * [UC-53] Hủy vận đơn trực tiếp trên hệ thống GHN API (Endpoint: v2/shipping-order/cancel).
 * Gọi từ: shipmentService.cancelShipment (`PUT /api/shipping/:id/cancel`), rollbackGhnOrder (khi ghi DB thất bại sau khi đã tạo đơn GHN).
 */
export const cancelGHNOrder = async (orderCode, shopId = undefined) => {
  if (!orderCode) throw new Error('Mã vận đơn cần hủy không được để trống.');

  const res = await ghnRequest('/shiip/public-api/v2/switch-status/cancel', {
    method: 'POST',
    ...(shopId ? { shopId: Number(shopId) } : {}),
    data: { order_codes: [orderCode] },
  });

  if (res?.code === 200) {
    return { success: true, message: 'Đã hủy vận đơn trên hệ thống GHN' };
  }
  throw new Error(res?.message || 'Không thể hủy vận đơn GHN');
};

/**
 * [UC-53] Tạo token in phiếu gửi hàng khổ A5 trực tiếp từ GHN API (Endpoint: v2/a5/gen-token).
 * Gọi từ: getPrintTokenHandler (`GET /api/shipping/print-token/:trackingCode`).
 * Bước tiếp theo: trả về token và đường dẫn in phiếu gửi hàng khổ A5 để Frontend mở tab in trực tiếp từ GHN.
 */
export const generatePrintToken = async (orderCodes, shopId = undefined) => {
  const codes = (Array.isArray(orderCodes) ? orderCodes : [orderCodes])
    .map((c) => String(c || '').trim())
    .filter(Boolean);
  if (!codes.length) throw new Error('Cần cung cấp ít nhất một mã vận đơn GHN để in phiếu.');

  const res = await ghnRequest('/shiip/public-api/v2/a5/gen-token', {
    method: 'POST',
    ...(shopId ? { shopId: Number(shopId) } : {}),
    data: { order_codes: codes },
  });

  if (res?.code === 200 && res.data?.token) {
    const token = res.data.token;
    return {
      token,
      printUrl: `${ghnConfig.apiUrl}/a5/public-api/printA5?token=${token}`,
    };
  }
  throw new Error(res?.message || 'Không thể tạo mã in phiếu GHN từ GHN API');
};
