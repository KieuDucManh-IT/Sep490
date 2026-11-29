import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '../../../../context/AuthContext';
import {
  getMyShopApi,
  updateShopInfoApi,
  reverseGeocodeApi,
  uploadShopImageApi,
} from '../../../../services/shopApi';
import {
  getProvinceCoords,
  findBestAdminMatch,
  extractV3ProvinceId,
  buildGeoLocationState,
  buildWardSelectionState,
  buildShopGhnSubmitFields,
  buildReconciledShopBaseline,
  resolveGhnLocationForShop,
} from '../../branches/utils/branchHelpers';
import { PROVINCE_DEFAULT_COORDS, FALLBACK_PROVINCES } from '../../branches/utils/branchConstants';
import { useProvincesWards } from '../../branches/hooks/useProvincesWards';
import { INITIAL_SETTINGS_FORM_DATA, validateShopSettingsForm } from '../utils/settingsHelpers';

const shopToForm = (s) => ({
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
  bannerUrl: s?.bannerUrl || '',
  imageUrl: s?.imageUrl || '',
  openingHours: s?.openingHours || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
  isOpen: s?.status === 'ACTIVE',
});

export function useShopSettingsForm() {
  const { user } = useAuth();
  const formRef = useRef(null);

  const [shop, setShop] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [isSyncingAddress, setIsSyncingAddress] = useState(false);
  const [toast, setToast] = useState(null);
  const [formErrors, setFormErrors] = useState({});

  const [formData, setFormData] = useState(INITIAL_SETTINGS_FORM_DATA);
  const userTouchedLocationRef = useRef(false);
  const lastReconciledKeyRef = useRef('');
  const reconciledBaselineRef = useRef(null);

  const {
    provinces,
    wards,
    loadingProvinces,
    loadingWards,
    fetchWardsByProvince,
  } = useProvincesWards();

  const avatarFileRef = useRef(null);
  const bannerFileRef = useRef(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [lightboxImage, setLightboxImage] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  // 1. Tải hồ sơ gian hàng từ Backend
  const fetchMyShop = useCallback(async () => {
    try {
      setLoading(true);
      const ownerId = user?._id || user?.id || user?.UserId || null;
      const res = await getMyShopApi(ownerId);
      if (res && res.success && res.data) {
        userTouchedLocationRef.current = false;
        lastReconciledKeyRef.current = '';
        reconciledBaselineRef.current = null;
        setShop(res.data);
        setFormData(shopToForm(res.data));
      } else {
        showToast('Chưa tìm thấy hồ sơ gian hàng liên kết với tài khoản này.', 'warning');
      }
    } catch (err) {
      showToast('Không thể tải thông tin gian hàng: ' + (err.message || 'Lỗi mạng'), 'warning');
    } finally {
      setLoading(false);
    }
  }, [user, showToast]);

  useEffect(() => {
    fetchMyShop();
  }, [fetchMyShop]);

  // 2. Tự động đối soát và nâng cấp mã GHN v3 khi Shop đã tải xong (giữ sạch isDirty ban đầu)
  useEffect(() => {
    if (!shop?._id || !provinces.length || !shop.city) return;
    const key = `${shop._id}:${shop.city}:${shop.ward || ''}:${shop.provinceId ?? ''}:${shop.wardCode || ''}:${Boolean(shop.isNewAddress)}:${provinces.length}`;
    if (lastReconciledKeyRef.current === key) return;

    let cancelled = false;
    resolveGhnLocationForShop(shop.city, shop.ward, provinces, fetchWardsByProvince).then((resolved) => {
      if (cancelled) return;
      lastReconciledKeyRef.current = key;
      const baseline = buildReconciledShopBaseline(shop, resolved);
      if (!baseline) return;
      reconciledBaselineRef.current = baseline;
      if (userTouchedLocationRef.current) return;

      setFormData((prev) => ({
        ...prev,
        city: baseline.city,
        ward: baseline.ward,
        provinceId: baseline.provinceId,
        wardCode: baseline.wardCode,
        isNewAddress: baseline.isNewAddress,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [provinces, shop, fetchWardsByProvince]);

  const handleFieldChange = useCallback((field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setFormErrors((prev) => (prev[field] ? { ...prev, [field]: '' } : prev));
  }, []);

  const handleProvinceChange = useCallback(
    (cityName, opt) => {
      const provName = cityName || opt?.value || opt?.label || opt?.name || '';
      const nextProvId = extractV3ProvinceId(opt) ?? extractV3ProvinceId(findBestAdminMatch(provinces, provName));
      userTouchedLocationRef.current = true;
      setFormErrors((prev) => (prev.city ? { ...prev, city: '' } : prev));

      const fallbackCoords = getProvinceCoords(provName);
      setFormData((prev) => ({
        ...prev,
        city: provName,
        provinceId: nextProvId,
        ward: '',
        wardCode: null,
        isNewAddress: false,
        ...((!prev.latitude || !prev.longitude) && fallbackCoords
          ? { latitude: fallbackCoords.lat.toFixed(6), longitude: fallbackCoords.lng.toFixed(6) }
          : {}),
      }));

      fetchWardsByProvince(provName, opt);
    },
    [provinces, fetchWardsByProvince]
  );

  const handleWardChange = useCallback((wardName, opt) => {
    const selectedWard = wardName || opt?.value || opt?.label || opt?.name || '';
    userTouchedLocationRef.current = true;
    setFormData((prev) => ({
      ...prev,
      ...buildWardSelectionState(selectedWard, opt),
    }));
  }, []);

  const handleMapLocationChange = useCallback(({ latitude, longitude }) => {
    setFormData((prev) => ({
      ...prev,
      latitude: latitude != null ? String(latitude) : '',
      longitude: longitude != null ? String(longitude) : '',
    }));
    setFormErrors((prev) => (prev.coordinates ? { ...prev, coordinates: '' } : prev));
  }, []);

  const applyGeoMatch = useCallback(
    async (geoData) => {
      const { city: geoCity, ward: geoWard, street } = geoData || {};
      const currentProvinces = provinces.length > 0 ? provinces : FALLBACK_PROVINCES;
      const matchedProv = geoCity ? findBestAdminMatch(currentProvinces, geoCity) : null;
      if (!matchedProv) return null;

      userTouchedLocationRef.current = true;
      setFormData((prev) => ({
        ...prev,
        ...buildGeoLocationState(prev, matchedProv, street),
      }));
      setFormErrors((prev) => ({
        ...prev,
        city: '',
        ...(street ? { address: '' } : {}),
      }));

      const wardList = await fetchWardsByProvince(matchedProv.name, matchedProv);
      const matchedWard = geoWard && Array.isArray(wardList) && wardList.length > 0
        ? findBestAdminMatch(wardList, geoWard)
        : null;
      if (matchedWard) {
        setFormData((prev) => ({
          ...prev,
          ...buildWardSelectionState(matchedWard.name, matchedWard),
        }));
      }
      return matchedProv;
    },
    [provinces, fetchWardsByProvince]
  );

  const handleSyncAddressFromPin = useCallback(async () => {
    const lat = parseFloat(formData.latitude);
    const lng = parseFloat(formData.longitude);
    if (isNaN(lat) || isNaN(lng)) {
      showToast('Chưa có tọa độ ghim trên bản đồ để đối soát địa chỉ.', 'warning');
      return;
    }

    setIsSyncingAddress(true);
    try {
      const geoRes = await reverseGeocodeApi(lat, lng);
      if (geoRes?.success && geoRes.data) {
        const matchedProv = await applyGeoMatch(geoRes.data);
        if (matchedProv) {
          showToast(`Đã đồng bộ địa chỉ theo ghim: ${matchedProv.name}!`, 'success');
          return;
        }
        showToast('Đã đối soát tọa độ vị trí ghim thành công.', 'success');
      } else {
        showToast('Không tìm thấy tên phường/xã tương ứng với vị trí này.', 'info');
      }
    } catch (_) {
      showToast('Không thể kết nối đến máy chủ giải mã địa chỉ.', 'warning');
    } finally {
      setIsSyncingAddress(false);
    }
  }, [formData.latitude, formData.longitude, applyGeoMatch, showToast]);

  const handleGetDeviceLocation = useCallback(() => {
    if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost') {
      const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Hồ Chí Minh'];
      setFormData((prev) => ({
        ...prev,
        latitude: fallback.lat.toFixed(6),
        longitude: fallback.lng.toFixed(6),
      }));
      showToast('Trình duyệt yêu cầu HTTPS để lấy GPS. Đã định vị theo trung tâm Tỉnh/Thành.', 'info');
      return;
    }

    if (!navigator.geolocation) {
      const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Hồ Chí Minh'];
      setFormData((prev) => ({
        ...prev,
        latitude: fallback.lat.toFixed(6),
        longitude: fallback.lng.toFixed(6),
      }));
      showToast('Trình duyệt không hỗ trợ định vị GPS. Đã định vị theo trung tâm Tỉnh/Thành.', 'info');
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          setFormData((prev) => ({
            ...prev,
            latitude: lat.toFixed(6),
            longitude: lng.toFixed(6),
          }));
          setFormErrors((prev) => (prev.coordinates ? { ...prev, coordinates: '' } : prev));

          const geoRes = await reverseGeocodeApi(lat, lng);
          if (geoRes?.success && geoRes.data) {
            const matchedProv = await applyGeoMatch(geoRes.data);
            if (matchedProv) {
              setFormErrors((prev) => ({ ...prev, coordinates: '' }));
              showToast(`Đã lấy vị trí GPS & nhận diện: ${matchedProv.name}!`, 'success');
              return;
            }
          }
          showToast('Đã lấy tọa độ GPS từ thiết bị thành công!', 'success');
        } catch (_) {
          showToast('Đã lấy tọa độ thiết bị, nhưng không nhận diện được tên địa chỉ chi tiết.', 'info');
        } finally {
          setIsLocating(false);
        }
      },
      (err) => {
        setIsLocating(false);
        const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Hồ Chí Minh'];
        setFormData((prev) => ({
          ...prev,
          latitude: fallback.lat.toFixed(6),
          longitude: fallback.lng.toFixed(6),
        }));
        showToast(
          err.code === 1
            ? 'Quyền truy cập vị trí bị từ chối. Đã lấy vị trí trung tâm Tỉnh/Thành.'
            : 'Không thể xác định vị trí GPS. Đã lấy vị trí trung tâm Tỉnh/Thành.',
          'info'
        );
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  }, [formData.city, applyGeoMatch, showToast]);

  const handleUploadImageFile = useCallback(
    async (e, imageType) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;

      if (!file.type.startsWith('image/')) {
        showToast('Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WEBP).', 'warning');
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        showToast('Dung lượng ảnh không được vượt quá 10MB.', 'warning');
        return;
      }

      const localPreviewUrl = URL.createObjectURL(file);
      if (imageType === 'banner') {
        setFormData((prev) => ({ ...prev, bannerUrl: localPreviewUrl }));
        setUploadingBanner(true);
      } else {
        setFormData((prev) => ({ ...prev, imageUrl: localPreviewUrl }));
        setUploadingAvatar(true);
      }

      try {
        const res = await uploadShopImageApi(file, imageType);
        if (res && res.success && res.url) {
          URL.revokeObjectURL(localPreviewUrl);
          const updateField = imageType === 'banner' ? 'bannerUrl' : 'imageUrl';
          setFormData((prev) => ({ ...prev, [updateField]: res.url }));

          if (shop?._id) {
            try {
              await updateShopInfoApi(shop._id, { [updateField]: res.url });
              setShop((prev) => (prev ? { ...prev, [updateField]: res.url } : prev));
              showToast(
                `Đã tự động lưu ảnh ${imageType === 'banner' ? 'bìa' : 'logo'} mới vào hệ thống thành công!`,
                'success'
              );
            } catch (saveErr) {
              console.warn('Auto-save image error:', saveErr?.message);
              showToast('Tải ảnh thành công. Hãy bấm "Lưu Thay Đổi" bên dưới để hoàn tất.', 'info');
            }
          } else {
            showToast(`Đã tải ảnh ${imageType === 'banner' ? 'bìa' : 'logo'} thành công!`, 'success');
          }
        } else {
          throw new Error(res?.message || 'Không thể tải ảnh lên máy chủ');
        }
      } catch (err) {
        URL.revokeObjectURL(localPreviewUrl);
        showToast('Lỗi khi tải ảnh: ' + (err.message || 'Lỗi mạng'), 'warning');
      } finally {
        if (imageType === 'banner') setUploadingBanner(false);
        else setUploadingAvatar(false);
        e.target.value = '';
      }
    },
    [shop, showToast]
  );

  const isDirty = useMemo(() => {
    if (!shop) return false;
    const locBaseline = reconciledBaselineRef.current?.shopId === shop._id
      ? reconciledBaselineRef.current
      : {
          city: shop.city || '',
          ward: shop.ward || '',
          provinceId: shop.provinceId ?? null,
          wardCode: shop.wardCode || null,
        };
    return (
      (formData.name || '').trim() !== (shop.name || '').trim() ||
      (formData.description || '').trim() !== (shop.description || '').trim() ||
      (formData.phone || '').trim() !== (shop.phone || '').trim() ||
      (formData.address || '').trim() !== (shop.address || '').trim() ||
      (formData.city || '').trim() !== (locBaseline.city || '').trim() ||
      (formData.ward || '').trim() !== (locBaseline.ward || '').trim() ||
      Number(formData.provinceId || 0) !== Number(locBaseline.provinceId || 0) ||
      String(formData.wardCode || '') !== String(locBaseline.wardCode || '') ||
      String(formData.latitude || '') !== String(shop.latitude != null ? shop.latitude : '') ||
      String(formData.longitude || '') !== String(shop.longitude != null ? shop.longitude : '') ||
      (formData.bannerUrl || '') !== (shop.bannerUrl || '') ||
      (formData.imageUrl || '') !== (shop.imageUrl || '') ||
      (formData.openingHours || '').trim() !== (shop.openingHours || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)').trim() ||
      Boolean(formData.isOpen) !== (shop.status === 'ACTIVE')
    );
  }, [formData, shop]);

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const handleReset = useCallback(() => {
    if (shop) {
      userTouchedLocationRef.current = false;
      const locBaseline = reconciledBaselineRef.current?.shopId === shop._id
        ? reconciledBaselineRef.current
        : null;
      setFormData({
        ...shopToForm(shop),
        ...(locBaseline ? {
          city: locBaseline.city,
          ward: locBaseline.ward,
          provinceId: locBaseline.provinceId,
          wardCode: locBaseline.wardCode,
          isNewAddress: locBaseline.isNewAddress,
        } : {}),
      });
      const resetCity = locBaseline?.city || shop.city;
      if (resetCity && fetchWardsByProvince) {
        fetchWardsByProvince(resetCity);
      }
      setFormErrors({});
      showToast('Đã hoàn tác các thay đổi chưa lưu.', 'info');
    }
  }, [shop, fetchWardsByProvince, showToast]);

  const handleSubmit = useCallback(
    async (e) => {
      if (e) e.preventDefault();
      if (!shop || saving) return;

      if (uploadingAvatar || uploadingBanner) {
        showToast('Đang tải ảnh lên hệ thống, vui lòng chờ trong giây lát...', 'warning');
        return;
      }
      if (formData.imageUrl?.startsWith('blob:') || formData.bannerUrl?.startsWith('blob:')) {
        showToast('Ảnh đang trong quá trình tải lên máy chủ, vui lòng đợi hoàn tất.', 'warning');
        return;
      }

      const errs = validateShopSettingsForm(formData);
      setFormErrors(errs);
      if (Object.keys(errs).length > 0) {
        const firstKey = Object.keys(errs)[0];
        if (firstKey === 'coordinates') {
          document.getElementById('shop-map-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          const el = document.getElementById(`shop${firstKey.charAt(0).toUpperCase() + firstKey.slice(1)}`);
          el?.focus();
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        showToast('Vui lòng kiểm tra lại các trường thông tin bị lỗi.', 'warning');
        return;
      }

      setSaving(true);
      try {
        const cleanPhone = (formData.phone || '').trim().replace(/\s+/g, '').replace(/^\+84/, '0');
        const payload = {
          name: (formData.name || '').trim(),
          description: (formData.description || '').trim() || 'Cửa hàng thời trang dạ tiệc và thiết kế cao cấp Vestora.',
          phone: cleanPhone,
          address: (formData.address || '').trim(),
          city: (formData.city || '').trim(),
          ward: (formData.ward || '').trim(),
          latitude: formData.latitude !== '' ? Number(formData.latitude) : null,
          longitude: formData.longitude !== '' ? Number(formData.longitude) : null,
          imageUrl: (formData.imageUrl || '').trim(),
          bannerUrl: (formData.bannerUrl || '').trim(),
          openingHours: (formData.openingHours || '').trim() || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
          status: formData.isOpen ? 'ACTIVE' : 'SUSPENDED',
          ...buildShopGhnSubmitFields(formData, { locationTouched: userTouchedLocationRef.current }),
        };

        const res = await updateShopInfoApi(shop._id, payload);
        if (res && res.success && res.data) {
          userTouchedLocationRef.current = false;
          const saved = res.data;
          const nextBaseline = buildReconciledShopBaseline(saved, null);
          lastReconciledKeyRef.current = `${saved._id}:${saved.city || ''}:${saved.ward || ''}:${saved.provinceId ?? ''}:${saved.wardCode || ''}:${Boolean(saved.isNewAddress)}:${provinces.length}`;
          reconciledBaselineRef.current = nextBaseline;
          setShop(saved);
          setFormData(shopToForm(saved));
          setFormErrors({});
          showToast('Cập nhật thông tin cửa hàng thành công!', 'success');
        } else {
          throw new Error(res?.message || 'Không thể lưu thông tin');
        }
      } catch (err) {
        showToast('Lỗi khi lưu thông tin: ' + (err.message || 'Lỗi mạng'), 'warning');
      } finally {
        setSaving(false);
      }
    },
    [shop, saving, uploadingAvatar, uploadingBanner, formData, provinces.length, showToast]
  );

  return {
    shop,
    loading,
    saving,
    isLocating,
    isSyncingAddress,
    toast,
    formErrors,
    formData,
    provinces,
    wards,
    loadingProvinces,
    loadingWards,
    avatarFileRef,
    bannerFileRef,
    uploadingAvatar,
    uploadingBanner,
    lightboxImage,
    setLightboxImage,
    isDirty,
    formRef,
    handleFieldChange,
    handleProvinceChange,
    handleWardChange,
    handleMapLocationChange,
    handleSyncAddressFromPin,
    handleGetDeviceLocation,
    handleUploadImageFile,
    handleReset,
    handleSubmit,
  };
}
