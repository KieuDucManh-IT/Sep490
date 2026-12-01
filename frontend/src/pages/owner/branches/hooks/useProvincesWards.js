import { useState, useEffect, useRef, useCallback } from 'react';
import { FALLBACK_PROVINCES } from '../utils/branchConstants';
import { getGHNNewProvincesApi, getGHNNewWardsApi } from '../../../../services/shippingApi';
import { extractV3ProvinceId, findBestAdminMatch } from '../utils/branchHelpers';

/**
 * [UC-12 / UC-13] Chuẩn hóa một bản ghi Tỉnh/Thành từ API GHN v3 (gán thống nhất code, _id, provinceId, name).
 */
const normalizeProvince = (p) => ({
  ...p,
  _id: p._id,
  provinceId: p._id,
  code: String(p._id),
  name: p.name,
});

/**
 * [UC-12 / UC-13] Chuẩn hóa một bản ghi Phường/Xã từ API GHN v3 (giữ chuỗi wardCode đồng nhất để gửi về BE).
 */
const normalizeWard = (w) => ({
  ...w,
  _id: w._id,
  wardCode: String(w._id),
  code: String(w._id),
  name: w.name,
});

/**
 * [UC-12 / UC-13] Hook dùng chung tải danh mục Tỉnh/Thành phố & Phường/Xã chuẩn GHN v3 (có cache & chống race condition).
 * - Gọi API:
 *   + GET /api/shipping/master-data/provinces-new (1 lần khi mount)
 *   + GET /api/shipping/master-data/wards-new/:provinceId (khi chọn Tỉnh hoặc đối soát địa chỉ)
 * - Bước tiếp theo: Trả về { provinces, wards, loadingProvinces, loadingWards, fetchWardsByProvince, setWards }.
 */
//GET /api/shipping/master-data/provinces-new
export function useProvincesWards() {
  const [provinces, setProvinces] = useState([]);
  const [loadingProvinces, setLoadingProvinces] = useState(false);
  const [provincesError, setProvincesError] = useState('');

  const [wards, setWards] = useState([]);
  const [loadingWards, setLoadingWards] = useState(false);

  // Bộ nhớ đệm lưu danh sách phường theo provinceId GHN v3
  const wardCache = useRef({});
  const latestWardReqRef = useRef(0);

  // Khởi tạo danh mục Tỉnh/Thành GHN v3 1 lần khi mount (gọi GET /api/shipping/master-data/provinces-new, lỗi thì dùng FALLBACK_PROVINCES).
  useEffect(() => {
    let isMounted = true;
    setLoadingProvinces(true);
    setProvincesError('');

    getGHNNewProvincesApi()
      .then((res) => {
        if (!isMounted) return;
        const rawList = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        const valid = rawList
          .filter((p) => p && p._id && p.name)
          .map(normalizeProvince)
          .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
        if (valid.length > 0) {
          setProvinces(valid);
        } else {
          setProvinces(FALLBACK_PROVINCES);
          setProvincesError('Không tải được danh mục Tỉnh/Thành GHN, đang dùng danh sách dự phòng.');
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setProvinces(FALLBACK_PROVINCES);
        setProvincesError(err?.message || 'Không thể tải danh mục Tỉnh/Thành GHN.');
      })
      .finally(() => {
        if (isMounted) setLoadingProvinces(false);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  /**
   * [UC-12 / UC-13] Tải danh sách Phường/Xã theo Tỉnh/Thành đang chọn.
   * - Kiểm tra bộ nhớ đệm wardCache trước; nếu chưa có thì gọi GET /api/shipping/master-data/wards-new/:provinceId.
   * - Dùng latestWardReqRef đánh số thứ tự request để hủy kết quả cũ nếu người dùng đổi tỉnh liên tục (tránh race condition).
   */
  const fetchWardsByProvince = useCallback(
    async (provinceName, provinceOption) => {
      const reqId = ++latestWardReqRef.current;
      const currentProvinces = provinces.length > 0 ? provinces : FALLBACK_PROVINCES;

      let matchedOpt = provinceOption || null;
      if (!extractV3ProvinceId(matchedOpt) && provinceName) {
        matchedOpt = findBestAdminMatch(currentProvinces, provinceName);
      }

      const provinceId = extractV3ProvinceId(matchedOpt);
      if (!provinceId) {
        setLoadingWards(false);
        setWards([]);
        return [];
      }

      const cacheKey = String(provinceId);
      if (wardCache.current[cacheKey]) {
        const cachedWards = wardCache.current[cacheKey];
        setLoadingWards(false);
        setWards(cachedWards);
        return cachedWards;
      }

      setWards([]);
      setLoadingWards(true);
      try {
        const res = await getGHNNewWardsApi(provinceId);
        if (reqId !== latestWardReqRef.current) return [];

        const rawList = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        const wardList = rawList
          .filter((w) => w && w._id && w.name)
          .map(normalizeWard)
          .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));

        wardCache.current[cacheKey] = wardList;
        setWards(wardList);
        return wardList;
      } catch {
        if (reqId !== latestWardReqRef.current) return [];
        setWards([]);
        return [];
      } finally {
        if (reqId === latestWardReqRef.current) {
          setLoadingWards(false);
        }
      }
    },
    [provinces]
  );

  return {
    provinces,
    wards,
    setWards,
    loadingProvinces,
    loadingWards,
    provincesError,
    fetchWardsByProvince,
  };
}
