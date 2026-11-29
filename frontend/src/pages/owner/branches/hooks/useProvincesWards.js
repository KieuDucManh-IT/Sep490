import { useState, useEffect, useRef, useCallback } from 'react';
import { FALLBACK_PROVINCES } from '../utils/branchConstants';
import { getGHNNewProvincesApi, getGHNNewWardsApi } from '../../../../services/shippingApi';
import { extractV3ProvinceId, findBestAdminMatch } from '../utils/branchHelpers';

const normalizeProvince = (p) => ({
  ...p,
  _id: p._id,
  provinceId: p._id,
  code: String(p._id),
  name: p.name,
});

const normalizeWard = (w) => ({
  ...w,
  _id: w._id,
  wardCode: String(w._id),
  code: String(w._id),
  name: w.name,
});

export function useProvincesWards() {
  const [provinces, setProvinces] = useState([]);
  const [loadingProvinces, setLoadingProvinces] = useState(false);
  const [provincesError, setProvincesError] = useState('');

  const [wards, setWards] = useState([]);
  const [loadingWards, setLoadingWards] = useState(false);

  // Bộ nhớ đệm lưu danh sách phường theo provinceId GHN v3
  const wardCache = useRef({});
  const latestWardReqRef = useRef(0);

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
