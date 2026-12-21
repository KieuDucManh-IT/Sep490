import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  getAssignedBranchApi,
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
} from '../../../owner/branches/utils/branchHelpers';
import { PROVINCE_DEFAULT_COORDS, FALLBACK_PROVINCES } from '../../../owner/branches/utils/branchConstants';
import { useProvincesWards } from '../../../owner/branches/hooks/useProvincesWards';
import {
  INITIAL_SETTINGS_FORM_DATA,
  validateBranchSettingsForm,
  shopToFormData,
} from '../utils/branchSettingsHelpers';

/**
 * [UC-12] Custom hook quản lý toàn bộ form cài đặt chi nhánh của Branch Manager.
 * - API sử dụng: GET /api/shops/assigned-branch, PUT /api/shops/:id/info, POST /api/shops/upload-image,
 *   GET /api/shops/reverse-geocode và danh mục hành chính GHN v3 (qua useProvincesWards).
 * - Bước tiếp theo: Trả về state, ref và các handler để BranchSettingsPage render UI và gửi cập nhật.
 */
export function useBranchSettingsForm() {
  const formRef = useRef(null);

  const [shop, setShop] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [isSyncingAddress, setIsSyncingAddress] = useState(false);
  const [toast, setToast] = useState(null);
  const [formErrors, setFormErrors] = useState({});

  const [formData, setFormData] = useState(INITIAL_SETTINGS_FORM_DATA);
  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const userTouchedLocationRef = useRef(false);
  const lastReconciledKeyRef = useRef('');
  const reconciledBaselineRef = useRef(null);
  const selfSyncingRef = useRef(false);
  const geoSeqRef = useRef(0);

  const {
    provinces,
    wards,
    setWards,
    loadingProvinces,
    loadingWards,
    fetchWardsByProvince,
  } = useProvincesWards();

  const avatarFileRef = useRef(null);
  const bannerFileRef = useRef(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [lightboxImage, setLightboxImage] = useState(null);

  const toastTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Không gọi API: hiển thị thông báo toast ở đầu trang và tự động ẩn sau 4 giây (reset bộ đếm nếu gọi liên tiếp).
  const showToast = useCallback((message, type = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ message, type });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4000);
  }, []);

  // Không gọi API: đồng bộ thông tin chi nhánh vừa lưu vào localStorage ('vestora_active_branch_id', 'vestora_branch_cache', 'vestora_managed_branches_cache'),
  // sau đó phát sự kiện 'vestora_branch_changed' để Header/Sidebar cập nhật tên và trạng thái chi nhánh mà không tự kích hoạt reload form.
  const syncBranchStorage = useCallback((updatedShop) => {
    if (!updatedShop?._id) return;
    try {
      localStorage.setItem('vestora_active_branch_id', updatedShop._id);
      localStorage.setItem('vestora_branch_cache', JSON.stringify(updatedShop));
      const cachedList = localStorage.getItem('vestora_managed_branches_cache');
      if (cachedList) {
        const list = JSON.parse(cachedList);
        if (Array.isArray(list)) {
          const updatedList = list.map((b) =>
            b._id?.toString() === updatedShop._id?.toString() ? { ...b, ...updatedShop } : b
          );
          localStorage.setItem('vestora_managed_branches_cache', JSON.stringify(updatedList));
        }
      }
    } catch {}
    selfSyncingRef.current = true;
    try {
      window.dispatchEvent(
        new CustomEvent('vestora_branch_changed', {
          detail: { branch: updatedShop, branchId: updatedShop._id, source: 'branch_settings_form' },
        })
      );
    } finally {
      selfSyncingRef.current = false;
    }
  }, []);

  /**
   * Tải thông tin chi nhánh được phân công cho Branch Manager hiện tại.
   * - Gọi API: getAssignedBranchApi(targetBranchId) -> GET /api/shops/assigned-branch
   * - Bước tiếp theo: Nếu thành công, lưu vào state shop, đồng bộ cache chi nhánh thực tế, reset cờ location và đổ dữ liệu sang formData qua shopToFormData();
   *   nếu chưa được phân công thì xóa cache cũ và đặt shop = null để hiển thị BranchEmptyState; nếu lỗi mạng/xác thực thì giữ loadError để hiển thị nút thử lại đúng ngữ cảnh.
   */
  const fetchAssignedBranch = useCallback(
    async (targetBranchId) => {
      try {
        setLoading(true);
        setLoadError(null);
        const res = await getAssignedBranchApi(targetBranchId);
        geoSeqRef.current += 1;
        setIsLocating(false);
        setIsSyncingAddress(false);
        if (res?.success && res.data) {
          userTouchedLocationRef.current = false;
          lastReconciledKeyRef.current = '';
          reconciledBaselineRef.current = null;
          setShop(res.data);
          setFormData(shopToFormData(res.data));
          syncBranchStorage(res.data);
        } else {
          setShop(null);
          try {
            localStorage.removeItem('vestora_branch_cache');
            localStorage.removeItem('vestora_active_branch_id');
            localStorage.removeItem('vestora_managed_branches_cache');
          } catch {}
          selfSyncingRef.current = true;
          try {
            window.dispatchEvent(
              new CustomEvent('vestora_branch_changed', {
                detail: { branch: null, branchId: null, source: 'branch_settings_form' },
              })
            );
          } finally {
            selfSyncingRef.current = false;
          }
        }
      } catch (err) {
        const message = err.message || 'Lỗi mạng';
        setLoadError(message);
        showToast('Không thể tải thông tin chi nhánh: ' + message, 'warning');
        setShop(null);
      } finally {
        setLoading(false);
      }
    },
    [showToast, syncBranchStorage]
  );

  // Tự động gọi fetchAssignedBranch() khi màn hình BranchSettingsPage được mount lần đầu.
  useEffect(() => {
    fetchAssignedBranch();
  }, [fetchAssignedBranch]);

  // Lắng nghe sự kiện chuyển chi nhánh từ Header/Sidebar ('vestora_branch_changed'),
  // bỏ qua nếu sự kiện do chính form này vừa phát ra, ngược lại gọi lại fetchAssignedBranch(branchId) để tải chi nhánh mới.
  useEffect(() => {
    /**
     * Tải lại thông tin chi nhánh được gán khi có sự kiện chuyển đổi chi nhánh từ giao diện ngoài
     */
    const handleBranchChanged = (e) => {
      if (selfSyncingRef.current || e.detail?.source === 'branch_settings_form') return;
      fetchAssignedBranch(e.detail?.branchId);
    };
    window.addEventListener('vestora_branch_changed', handleBranchChanged);
    return () => window.removeEventListener('vestora_branch_changed', handleBranchChanged);
  }, [fetchAssignedBranch]);

  // Không gọi trực tiếp API lưu: sau khi có danh sách tỉnh GHN v3 và dữ liệu shop, gọi resolveGhnLocationForShop
  // (có thể gọi GET /api/shipping/master-data/wards-new/:provinceId) để đối chiếu city/ward sang mã GHN chuẩn,
  // lưu mốc chuẩn vào reconciledBaselineRef cho isDirty và tự điền form nếu người dùng chưa tự chạm vào vùng địa chỉ.
  useEffect(() => {
    if (!shop?._id || !provinces.length || !shop.city) return;
    // Khóa định danh chống chạy lặp đối soát nhiều lần cho cùng một trạng thái dữ liệu shop + danh sách tỉnh.
    const key = `${shop._id}:${shop.city}:${shop.ward || ''}:${shop.provinceId ?? ''}:${shop.wardCode || ''}:${Boolean(shop.isNewAddress)}:${provinces.length}`;
    if (lastReconciledKeyRef.current === key) return;

    let cancelled = false;
    resolveGhnLocationForShop(shop.city, shop.ward, provinces, fetchWardsByProvince).then((resolved) => {
      if (cancelled) return;
      lastReconciledKeyRef.current = key;
      // Tạo mốc chuẩn sau đối soát để so sánh isDirty chính xác, tránh báo "chưa lưu" giả do khác chính tả tên hành chính.
      const baseline = buildReconciledShopBaseline(shop, resolved);
      if (!baseline) return;
      reconciledBaselineRef.current = baseline;
      // Nếu người dùng đã tự tay chọn Tỉnh/Xã trên form trước khi API trả về thì không ghi đè lựa chọn của họ.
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

  // Không gọi API: cập nhật giá trị một trường nhập liệu trên formData và xóa lỗi inline (nếu có) của trường đó.
  const handleFieldChange = useCallback((fieldName, value) => {
    setFormData((prev) => ({ ...prev, [fieldName]: value }));
    setFormErrors((prev) => (prev[fieldName] ? { ...prev, [fieldName]: '' } : prev));
  }, []);

  /**
   * Xử lý khi người dùng chọn Tỉnh/Thành phố mới trên dropdown.
   * - Gọi API (gián tiếp): fetchWardsByProvince() -> GET /api/shipping/master-data/wards-new/:provinceId
   * - Bước tiếp theo: Lưu provinceId GHN v3, xóa trắng ward/wardCode cũ, tự điền tọa độ tâm tỉnh nếu chưa có GPS, rồi tải danh sách Phường/Xã tương ứng.
   */
  const handleProvinceChange = useCallback(
    (cityName, opt) => {
      geoSeqRef.current += 1;
      setIsLocating(false);
      setIsSyncingAddress(false);
      const provName = cityName || opt?.value || opt?.label || opt?.name || '';
      const nextProvId = extractV3ProvinceId(opt) ?? extractV3ProvinceId(findBestAdminMatch(provinces, provName));
      const fallbackCoords = getProvinceCoords(provName);
      const hasExistingCoords = Boolean(formDataRef.current?.latitude && formDataRef.current?.longitude);
      userTouchedLocationRef.current = true;

      setFormErrors((prev) => ({
        ...prev,
        ...(prev.city ? { city: '' } : {}),
        ...(prev.ward ? { ward: '' } : {}),
        ...(!hasExistingCoords && fallbackCoords && prev.coordinates ? { coordinates: '' } : {}),
      }));

      setFormData((prev) => ({
        ...prev,
        city: provName,
        provinceId: nextProvId,
        ward: '',
        wardCode: null,
        isNewAddress: false,
        ...((!prev.latitude || !prev.longitude) && fallbackCoords
          ? {
              latitude: fallbackCoords.lat.toFixed(6),
              longitude: fallbackCoords.lng.toFixed(6),
            }
          : {}),
      }));

      fetchWardsByProvince(provName, opt);
    },
    [provinces, fetchWardsByProvince]
  );

  // Không gọi API: cập nhật Phường/Xã, wardCode và cờ isNewAddress (qua buildWardSelectionState) khi người dùng chọn xã mới, đồng thời xóa lỗi ward nếu có.
  const handleWardChange = useCallback((wardName, opt) => {
    geoSeqRef.current += 1;
    userTouchedLocationRef.current = true;
    const resolvedWard = wardName || opt?.value || opt?.label || opt?.name || '';
    setFormData((prev) => ({
      ...prev,
      ...buildWardSelectionState(resolvedWard, opt),
    }));
    setFormErrors((prev) => (prev.ward ? { ...prev, ward: '' } : prev));
  }, []);

  // Không gọi API: nhận tọa độ GPS mới khi người dùng click hoặc kéo ghim trên LeafletMapPicker, cập nhật latitude/longitude và xóa lỗi coordinates.
  const handleMapLocationChange = useCallback((coords) => {
    if (!coords) return;
    const lat = coords.latitude !== undefined ? coords.latitude : coords.lat;
    const lng = coords.longitude !== undefined ? coords.longitude : coords.lng;
    if (lat === undefined || lat === null || lng === undefined || lng === null) return;
    setFormData((prev) => ({
      ...prev,
      latitude: String(lat),
      longitude: String(lng),
    }));
    setFormErrors((prev) => (prev.coordinates ? { ...prev, coordinates: '' } : prev));
  }, []);

  /**
   * Ánh xạ dữ liệu địa chỉ từ kết quả reverse-geocode (city, ward, street) sang bộ danh mục GHN v3 của form.
   * - Gọi API (gián tiếp): fetchWardsByProvince() -> GET /api/shipping/master-data/wards-new/:provinceId
   * - Bước tiếp theo: Cập nhật Tỉnh/Thành, số nhà qua buildGeoLocationState(), khớp tiếp Phường/Xã qua findBestAdminMatch() và bật thông báo toast.
   */
  const applyGeoAddress = useCallback(
    async (geoData, successMsg, expectedSeq = geoSeqRef.current) => {
      if (expectedSeq !== geoSeqRef.current) return false;
      const { city, ward: geoWard, street } = geoData || {};
      if (!city) return false;

      const currentProvinces = provinces.length > 0 ? provinces : FALLBACK_PROVINCES;
      const matchedProv = findBestAdminMatch(currentProvinces, city);
      if (!matchedProv) return false;

      const isChangingProvince = matchedProv.name !== formDataRef.current?.city;
      userTouchedLocationRef.current = true;
      setFormData((prev) => ({
        ...prev,
        ...buildGeoLocationState(prev, matchedProv, street),
      }));
      setFormErrors((prev) => ({
        ...prev,
        city: '',
        coordinates: '',
        ...(isChangingProvince && prev.ward ? { ward: '' } : {}),
        ...(street ? { address: '' } : {}),
      }));

      const wardList = await fetchWardsByProvince(matchedProv.name, matchedProv);
      if (expectedSeq !== geoSeqRef.current) return false;
      const matchedWard = geoWard && wardList?.length > 0
        ? findBestAdminMatch(wardList, geoWard)
        : null;
      if (matchedWard) {
        setFormData((prev) => ({
          ...prev,
          ...buildWardSelectionState(matchedWard.name, matchedWard),
        }));
        setFormErrors((prev) => (prev.ward ? { ...prev, ward: '' } : prev));
      }
      showToast(successMsg || `Đã đồng bộ địa chỉ: ${matchedProv.name}!`, 'success');
      return true;
    },
    [provinces, fetchWardsByProvince, showToast]
  );

  /**
   * Nút "Đồng Bộ Địa Chỉ Từ Ghim": dịch ngược tọa độ ghim đang chọn trên bản đồ sang Tỉnh/Phường/Số nhà.
   * - Gọi API: reverseGeocodeApi(lat, lng) -> GET /api/shops/reverse-geocode?lat=...&lng=...
   * - Bước tiếp theo: Nếu API trả về địa chỉ hợp lệ, gọi applyGeoAddress() để tự điền vào dropdown Tỉnh/Xã và ô địa chỉ chi tiết.
   */
  const handleSyncAddressFromPin = useCallback(async () => {
    const lat = parseFloat(formDataRef.current?.latitude);
    const lng = parseFloat(formDataRef.current?.longitude);

    if (isNaN(lat) || isNaN(lng)) {
      showToast('Vui lòng ghim vị trí trên bản đồ trước khi đồng bộ địa chỉ.', 'warning');
      return;
    }

    const reqSeq = ++geoSeqRef.current;
    try {
      setIsSyncingAddress(true);
      const res = await reverseGeocodeApi(lat, lng);
      if (reqSeq !== geoSeqRef.current) return;
      if (res?.success && res.data) {
        const matched = await applyGeoAddress(
          res.data,
          `Đã đồng bộ địa chỉ từ vị trí ghim: ${res.data.city || ''}!`,
          reqSeq
        );
        if (reqSeq !== geoSeqRef.current) return;
        if (!matched) {
          showToast('Đã nhận diện tọa độ ghim, nhưng chưa đối chiếu được Tỉnh/Thành tương ứng.', 'info');
        }
      } else {
        showToast('Không tìm thấy địa giới hành chính tương ứng với vị trí này.', 'warning');
      }
    } catch {
      if (reqSeq === geoSeqRef.current) {
        showToast('Không thể kết nối dịch vụ định vị địa giới hành chính.', 'warning');
      }
    } finally {
      if (reqSeq === geoSeqRef.current) {
        setIsSyncingAddress(false);
      }
    }
  }, [applyGeoAddress, showToast]);

  /**
   * Nút "Lấy GPS Thiết Bị": lấy tọa độ thực tế từ trình duyệt (W3C Geolocation) cho chi nhánh.
   * - Gọi API: navigator.geolocation.getCurrentPosition -> gọi reverseGeocodeApi(lat, lng) (GET /api/shops/reverse-geocode)
   * - Bước tiếp theo: Cập nhật latitude/longitude lên form & bản đồ, rồi gọi applyGeoAddress() điền địa chỉ;
   *   nếu người dùng từ chối quyền hoặc timeout, fallback về tọa độ tâm Tỉnh/Thành (PROVINCE_DEFAULT_COORDS).
   */
  const handleGetDeviceLocation = useCallback(() => {
    if (!navigator.geolocation) {
      showToast('Trình duyệt của bạn không hỗ trợ định vị GPS.', 'warning');
      return;
    }
    const reqSeq = ++geoSeqRef.current;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        if (reqSeq !== geoSeqRef.current) return;
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        setFormData((prev) => ({ ...prev, latitude: lat, longitude: lng }));
        setFormErrors((prev) => (prev.coordinates ? { ...prev, coordinates: '' } : prev));
        try {
          const res = await reverseGeocodeApi(lat, lng);
          if (reqSeq !== geoSeqRef.current) return;
          if (res?.success && res.data) {
            const matched = await applyGeoAddress(
              res.data,
              `Đã lấy vị trí GPS & nhận diện: ${res.data.city || ''}!`,
              reqSeq
            );
            if (reqSeq !== geoSeqRef.current) return;
            if (matched) return;
          }
          showToast('Đã lấy tọa độ GPS từ thiết bị thành công!', 'success');
        } catch {
          if (reqSeq === geoSeqRef.current) {
            showToast('Đã lấy tọa độ thiết bị, nhưng không nhận diện được tên địa chỉ chi tiết.', 'info');
          }
        } finally {
          if (reqSeq === geoSeqRef.current) {
            setIsLocating(false);
          }
        }
      },
      (err) => {
        if (reqSeq !== geoSeqRef.current) return;
        setIsLocating(false);
        setFormData((prev) => {
          const fallback = getProvinceCoords(prev.city) || PROVINCE_DEFAULT_COORDS['Hồ Chí Minh'];
          return {
            ...prev,
            latitude: fallback.lat.toFixed(6),
            longitude: fallback.lng.toFixed(6),
          };
        });
        setFormErrors((prev) => (prev.coordinates ? { ...prev, coordinates: '' } : prev));
        showToast(
          err.code === 1
            ? 'Quyền truy cập vị trí bị từ chối. Đã lấy vị trí trung tâm Tỉnh/Thành.'
            : 'Không thể xác định vị trí GPS. Đã lấy vị trí trung tâm Tỉnh/Thành.',
          'info'
        );
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  }, [applyGeoAddress, showToast]);

  /**
   * Xử lý tải ảnh Logo hoặc Ảnh bìa chi nhánh khi người dùng chọn file.
   * - Gọi API:
   *   1) uploadShopImageApi(file, imageType) -> POST /api/shops/upload-image (nén Sharp & lưu Cloudinary/local)
   *   2) updateShopInfoApi(shop._id, { [updateField]: res.url }) -> PUT /api/shops/:id/info (tự động lưu URL ảnh vào DB ngay)
   * - Bước tiếp theo: Cập nhật state shop, formData, syncBranchStorage() (localStorage + sự kiện đổi chi nhánh) và hiện toast.
   */
  const handleUploadImageFile = useCallback(
    async (e, imageType) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;

      const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
      if (!allowedTypes.includes(file.type)) {
        e.target.value = '';
        showToast('Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WEBP).', 'warning');
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        e.target.value = '';
        showToast('Dung lượng ảnh không được vượt quá 10MB.', 'warning');
        return;
      }

      const updateField = imageType === 'banner' ? 'bannerUrl' : 'imageUrl';
      const setUploading = imageType === 'banner' ? setUploadingBanner : setUploadingAvatar;
      const currentFieldVal = formDataRef.current?.[updateField];
      const previousUrl =
        currentFieldVal && !currentFieldVal.startsWith('blob:')
          ? currentFieldVal
          : shop?.[updateField] || '';
      // Tạo URL tạm từ bộ nhớ trình duyệt (blob:) để hiển thị xem trước tức thì trong lúc chờ tải lên máy chủ.
      const localPreviewUrl = URL.createObjectURL(file);

      setFormData((prev) => ({ ...prev, [updateField]: localPreviewUrl }));
      setUploading(true);

      try {
        const res = await uploadShopImageApi(file, imageType);
        if (res?.success && res.url) {
          // Giải phóng blob URL tạm và thay bằng URL ảnh thật từ Cloudinary/local để tránh rò rỉ bộ nhớ.
          URL.revokeObjectURL(localPreviewUrl);
          setFormData((prev) => ({ ...prev, [updateField]: res.url }));

          // Nếu chi nhánh đã tồn tại trong DB, tự động lưu luôn trường ảnh mới qua PUT /api/shops/:id/info (không cần bấm nút Lưu).
          if (shop?._id) {
            try {
              const updatedRes = await updateShopInfoApi(shop._id, { [updateField]: res.url });
              const updatedData = updatedRes?.data || { ...shop, [updateField]: res.url };
              setShop(updatedData);
              syncBranchStorage(updatedData);
              showToast(
                `Đã tự động lưu ảnh ${imageType === 'banner' ? 'bìa' : 'logo'} mới vào hệ thống thành công!`,
                'success'
              );
            } catch {
              showToast('Tải ảnh thành công. Hãy bấm "Lưu Cập Nhật Cửa Hàng" bên dưới để hoàn tất.', 'info');
            }
          } else {
            showToast(`Đã tải ảnh ${imageType === 'banner' ? 'bìa' : 'logo'} thành công!`, 'success');
          }
        } else {
          throw new Error(res?.message || 'Không thể tải ảnh lên máy chủ');
        }
      } catch (err) {
        URL.revokeObjectURL(localPreviewUrl);
        setFormData((prev) =>
          prev[updateField] === localPreviewUrl
            ? { ...prev, [updateField]: previousUrl }
            : prev
        );
        showToast('Lỗi khi tải ảnh: ' + (err.message || 'Lỗi mạng'), 'warning');
      } finally {
        setUploading(false);
        e.target.value = '';
      }
    },
    [shop, syncBranchStorage, showToast]
  );

  const canToggleStatus = !shop?.status || ['ACTIVE', 'SUSPENDED'].includes(shop.status);

  // Không gọi API: so sánh formData hiện tại với dữ liệu shop gốc (và baseline GHN đã đối soát) để xác định form có thay đổi chưa lưu hay không.
  const isDirty = useMemo(() => {
    if (!shop) return false;
    const initial = shopToFormData(shop);
    // Ưu tiên so sánh phần địa chỉ theo baseline đã chuẩn hóa với danh mục GHN v3 (nếu đã đối soát xong cho shop hiện tại).
    const locBaseline = reconciledBaselineRef.current?.shopId === shop._id
      ? reconciledBaselineRef.current
      : {
          city: initial.city,
          ward: initial.ward,
          provinceId: initial.provinceId,
          wardCode: initial.wardCode,
        };
    return (
      (formData.name || '').trim() !== initial.name.trim() ||
      (formData.description || '').trim() !== initial.description.trim() ||
      (formData.phone || '').trim() !== initial.phone.trim() ||
      (formData.address || '').trim() !== initial.address.trim() ||
      (formData.city || '').trim() !== (locBaseline.city || '').trim() ||
      (formData.ward || '').trim() !== (locBaseline.ward || '').trim() ||
      Number(formData.provinceId || 0) !== Number(locBaseline.provinceId || 0) ||
      String(formData.wardCode || '') !== String(locBaseline.wardCode || '') ||
      String(formData.latitude || '') !== initial.latitude ||
      String(formData.longitude || '') !== initial.longitude ||
      (formData.bannerUrl || '') !== initial.bannerUrl ||
      (formData.imageUrl || '') !== initial.imageUrl ||
      (formData.openingHours || '').trim() !== initial.openingHours.trim() ||
      (canToggleStatus && Boolean(formData.isOpen) !== initial.isOpen)
    );
  }, [formData, shop, canToggleStatus]);

  // Không gọi API: bật cảnh báo xác nhận của trình duyệt khi người dùng đóng tab/tải lại trang lúc form vẫn còn thay đổi chưa lưu (isDirty).
  useEffect(() => {
    /**
     * Hiển thị cảnh báo trình duyệt trước khi rời trang nếu biểu mẫu cài đặt có thay đổi chưa lưu
     */
    const handleBeforeUnload = (e) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  /**
   * Xử lý submit nút "Lưu Cập Nhật Cửa Hàng" để lưu toàn bộ thông tin chi nhánh.
   * - Gọi API: updateShopInfoApi(shop._id, payload) -> PUT /api/shops/:id/info
   * - Bước tiếp theo: Kiểm tra không có ảnh đang upload -> validate form qua validateBranchSettingsForm() (cuộn tới lỗi đầu tiên nếu sai)
   *   -> chuẩn hóa SĐT & gắn mã địa chỉ GHN (buildShopGhnSubmitFields) -> gọi API lưu -> cập nhật shop, formData, reconciledBaselineRef, syncBranchStorage() và hiện toast.
   */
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

      const errs = validateBranchSettingsForm(formData, { requireWard: wards.length > 0 });
      setFormErrors(errs);
      if (Object.keys(errs).length > 0) {
        const firstKey = Object.keys(errs)[0];
        if (firstKey === 'coordinates') {
          document.getElementById('branch-map-container')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          const el = document.getElementById(`branch${firstKey.charAt(0).toUpperCase() + firstKey.slice(1)}`);
          el?.focus();
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        showToast('Vui lòng kiểm tra lại các trường thông tin bị lỗi.', 'warning');
        return;
      }

      setSaving(true);
      try {
        const cleanPhone = (formData.phone || '')
          .trim()
          .replace(/\s+/g, '')
          .replace(/^\+84/, '0');
        // Đọc cấu hình GHN (provinceId, wardCode, isNewAddress) chỉ gắn đủ khi hợp lệ hoặc khi người dùng vừa chỉnh địa chỉ.
        const payload = {
          name: (formData.name || '').trim(),
          description: (formData.description || '').trim() || 'Chưa cập nhật mô tả',
          phone: cleanPhone,
          address: (formData.address || '').trim(),
          city: (formData.city || '').trim(),
          ward: (formData.ward || '').trim(),
          latitude: formData.latitude !== '' ? Number(formData.latitude) : null,
          longitude: formData.longitude !== '' ? Number(formData.longitude) : null,
          imageUrl: (formData.imageUrl || '').trim(),
          bannerUrl: (formData.bannerUrl || '').trim(),
          openingHours: (formData.openingHours || '').trim() || '09:00 - 21:30 (Thứ 2 - Chủ Nhật)',
          ...(canToggleStatus ? { status: formData.isOpen ? 'ACTIVE' : 'SUSPENDED' } : {}),
          ...buildShopGhnSubmitFields(formData, { locationTouched: userTouchedLocationRef.current }),
        };

        const res = await updateShopInfoApi(shop._id, payload);
        if (res?.success && res.data) {
          userTouchedLocationRef.current = false;
          const saved = res.data;
          const nextBaseline = buildReconciledShopBaseline(saved, null);
          lastReconciledKeyRef.current = `${saved._id}:${saved.city || ''}:${saved.ward || ''}:${saved.provinceId ?? ''}:${saved.wardCode || ''}:${Boolean(saved.isNewAddress)}:${provinces.length}`;
          reconciledBaselineRef.current = nextBaseline;
          setShop(saved);
          setFormData(shopToFormData(saved));
          setFormErrors({});
          syncBranchStorage(saved);
          showToast('Cập nhật thông tin chi nhánh thành công!', 'success');
        } else {
          throw new Error(res?.message || 'Không thể lưu thông tin');
        }
      } catch (err) {
        showToast('Lỗi khi lưu thông tin: ' + (err.message || 'Lỗi mạng'), 'warning');
      } finally {
        setSaving(false);
      }
    },
    [formData, shop, saving, provinces.length, wards.length, showToast, syncBranchStorage, uploadingAvatar, uploadingBanner, canToggleStatus]
  );

  /**
   * Nút "Hoàn Tác": khôi phục toàn bộ formData về trạng thái đã lưu gần nhất của shop (kèm baseline GHN đã đối soát).
   * - Gọi API (gián tiếp): fetchWardsByProvince(resetCity) -> GET /api/shipping/master-data/wards-new/:provinceId để nạp lại danh sách Phường/Xã gốc.
   * - Bước tiếp theo: Xóa toàn bộ lỗi validate và hiển thị toast thông báo đã hoàn tác.
   */
  const handleReset = useCallback(() => {
    if (shop) {
      geoSeqRef.current += 1;
      setIsLocating(false);
      setIsSyncingAddress(false);
      userTouchedLocationRef.current = false;
      const locBaseline = reconciledBaselineRef.current?.shopId === shop._id
        ? reconciledBaselineRef.current
        : null;
      setFormData({
        ...shopToFormData(shop),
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

  return {
    shop,
    loading,
    loadError,
    canToggleStatus,
    saving,
    isLocating,
    isSyncingAddress,
    toast,
    setToast,
    formErrors,
    formData,
    provinces,
    wards,
    setWards,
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
    fetchAssignedBranch,
  };
}
