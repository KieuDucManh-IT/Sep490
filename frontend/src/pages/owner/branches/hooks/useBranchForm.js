import { useState, useCallback, useRef, useEffect } from 'react';
import { INITIAL_BRANCH_FORM_DATA, PROVINCE_DEFAULT_COORDS, FALLBACK_PROVINCES } from '../utils/branchConstants';
import {
  getProvinceCoords,
  validateBranchForm,
  findBestAdminMatch,
  isV3ProvinceId,
  extractV3ProvinceId,
  buildGeoLocationState,
  buildWardSelectionState,
  buildShopGhnSubmitFields,
  resolveGhnLocationForShop,
} from '../utils/branchHelpers';
import {
  createBranchApi,
  updateBranchInfoApi,
  uploadShopImageApi,
  reverseGeocodeApi,
} from '../../../../services/shopApi';

/**
 * [UC-13] Hook điều phối state form Khởi tạo / Chỉnh sửa chi nhánh, ảnh media, GPS và mã địa giới GHN v3 trong BranchFormModal.
 */
export function useBranchForm({ provinces, wards = [], fetchWardsByProvince, setWards, showToast, onSuccess }) {
  const [editingBranch, setEditingBranch] = useState(null);
  const [formData, setFormData] = useState(INITIAL_BRANCH_FORM_DATA);
  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const [formErrors, setFormErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  const [isLocating, setIsLocating] = useState(false);
  const [isSyncingAddress, setIsSyncingAddress] = useState(false);

  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [isDraggingBanner, setIsDraggingBanner] = useState(false);
  const resetSeqRef = useRef(0);
  const userTouchedLocationRef = useRef(false);
  const pendingBranchRef = useRef(null);
  const pendingReconcileRef = useRef(false);
  const blobUrlsRef = useRef({ avatar: null, banner: null });

  /**
   * Thu hồi URL blob xem trước ảnh đang lưu theo loại để giải phóng bộ nhớ
   */
  const revokeBlobUrl = useCallback((type) => {
    const activeUrl = blobUrlsRef.current[type];
    if (activeUrl) {
      URL.revokeObjectURL(activeUrl);
      blobUrlsRef.current[type] = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokeBlobUrl('avatar');
      revokeBlobUrl('banner');
    };
  }, [revokeBlobUrl]);

  /**
   * [UC-13] Đối soát ngầm địa chỉ Shop (city/ward) sang bộ mã GHN v3 khi danh mục Tỉnh/Thành tải xong.
   * - Chức năng: Chống ghi đè khi người dùng đã chọn lại vị trí hoặc đang mở branch khác (kiểm tra pendingReconcileBranchRef),
   *   tự động nạp danh sách Phường/Xã qua fetchWardsByProvince() nếu chưa có mã wardCode hợp lệ.
   */
  const reconcilePendingBranch = useCallback(
    (branch, seq) => {
      if (!branch) return;
      resolveGhnLocationForShop(branch.city || 'Hà Nội', branch.ward || '', provinces, fetchWardsByProvince).then((resolved) => {
        if (!resolved || !resolved.provinceId || !resolved.wardCode || seq !== resetSeqRef.current || userTouchedLocationRef.current) {
          return;
        }
        setFormData((prev) => {
          const needsUpgrade = !isV3ProvinceId(prev.provinceId) || !prev.wardCode || !prev.isNewAddress;
          if (!needsUpgrade) return prev;
          return {
            ...prev,
            city: resolved.city,
            provinceId: resolved.provinceId,
            ward: resolved.ward,
            wardCode: resolved.wardCode,
            isNewAddress: resolved.isNewAddress,
          };
        });
      });
    },
    [provinces, fetchWardsByProvince]
  );

  /**
   * [UC-13] Đặt lại toàn bộ dữ liệu form modal về trạng thái Tạo mới (null) hoặc Chỉnh sửa (branch):
   * - Khởi tạo tọa độ mặc định (Hà Nội) nếu tạo mới, hoặc gọi resolveGhnLocationForShop()/reconcilePendingBranch()
   *   để ánh xạ Tỉnh/Phường hiện tại của chi nhánh sang mã GHN v3 nếu đang sửa.
   */
  const resetForm = useCallback(
    (branchToEdit = null) => {
      revokeBlobUrl('avatar');
      revokeBlobUrl('banner');
      setEditingBranch(branchToEdit || null);
      const seq = ++resetSeqRef.current;
      userTouchedLocationRef.current = false;
      pendingBranchRef.current = branchToEdit || null;
      if (typeof setWards === 'function') setWards([]);
      if (branchToEdit) {
        const fallbackCoords = getProvinceCoords(branchToEdit.city) || PROVINCE_DEFAULT_COORDS['Thành phố Hà Nội'];
        const initCity = branchToEdit.city || 'Hà Nội';
        const initWard = branchToEdit.ward || '';
        setFormData({
          name: branchToEdit.name || '',
          imageUrl: branchToEdit.imageUrl || '',
          bannerUrl: branchToEdit.bannerUrl || INITIAL_BRANCH_FORM_DATA.bannerUrl,
          phone: branchToEdit.phone || '',
          openingHours: branchToEdit.openingHours || INITIAL_BRANCH_FORM_DATA.openingHours,
          description: branchToEdit.description || '',
          address: branchToEdit.address || '',
          city: initCity,
          ward: initWard,
          provinceId: branchToEdit.provinceId ?? null,
          wardCode: branchToEdit.wardCode || null,
          isNewAddress: Boolean(branchToEdit.isNewAddress),
          latitude: branchToEdit.latitude != null ? String(branchToEdit.latitude) : fallbackCoords.lat.toFixed(6),
          longitude: branchToEdit.longitude != null ? String(branchToEdit.longitude) : fallbackCoords.lng.toFixed(6),
          managerId: branchToEdit.managerId?._id ? String(branchToEdit.managerId._id) : '',
          status: branchToEdit.status || 'ACTIVE',
        });

        reconcilePendingBranch(branchToEdit, seq);
        pendingReconcileRef.current = !provinces || provinces.length === 0;
      } else {
        pendingReconcileRef.current = false;
        const defaultProv = findBestAdminMatch(provinces, INITIAL_BRANCH_FORM_DATA.city);
        const defaultProvId = extractV3ProvinceId(defaultProv);
        // Khởi tạo chi nhánh mới: Gán sẵn tọa độ mặc định chuẩn (Hà Nội) để bản đồ và form đồng bộ tức thì
        setFormData({
          ...INITIAL_BRANCH_FORM_DATA,
          city: defaultProv?.name || INITIAL_BRANCH_FORM_DATA.city,
          provinceId: defaultProvId,
          latitude: '21.028511',
          longitude: '105.854167',
        });
        if (fetchWardsByProvince && defaultProvId) {
          fetchWardsByProvince(defaultProv?.name || INITIAL_BRANCH_FORM_DATA.city, defaultProv);
        }
      }
      setFormErrors({});
    },
    [provinces, fetchWardsByProvince, setWards, reconcilePendingBranch, revokeBlobUrl]
  );

  // Nạp lại wards/đối soát v3 chỉ một lần khi modal mở trước lúc danh mục tỉnh tải xong
  useEffect(() => {
    if (!provinces || provinces.length === 0 || userTouchedLocationRef.current) return;
    if (pendingBranchRef.current && pendingReconcileRef.current) {
      pendingReconcileRef.current = false;
      reconcilePendingBranch(pendingBranchRef.current, resetSeqRef.current);
      return;
    }
    if (!pendingBranchRef.current && !formData.provinceId) {
      const defaultProv = findBestAdminMatch(provinces, formData.city || INITIAL_BRANCH_FORM_DATA.city);
      const defaultProvId = extractV3ProvinceId(defaultProv);
      if (defaultProvId) {
        setFormData((prev) => (prev.provinceId ? prev : { ...prev, city: defaultProv.name, provinceId: defaultProvId }));
        if (fetchWardsByProvince) fetchWardsByProvince(defaultProv.name, defaultProv);
      }
    }
  }, [provinces, fetchWardsByProvince, formData.city, formData.provinceId, reconcilePendingBranch]);

  /**
   * [UC-13] Cập nhật giá trị trường nhập liệu bất kỳ trong formData và tự động xóa thông báo lỗi của trường đó.
   */
  const handleFieldChange = useCallback((field, value) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));

    setFormErrors((prev) => {
      if (prev[field]) {
        const nextErrors = { ...prev };
        delete nextErrors[field];
        return nextErrors;
      }
      return prev;
    });
  }, []);

  /**
   * [UC-13] Xử lý khi chọn Tỉnh/Thành phố mới trong modal chi nhánh:
   * - Trích xuất provinceId GHN v3, xóa trắng Phường/Xã cũ, đánh dấu locationTouched = true và tự động đồng bộ tọa độ trung tâm tỉnh lên bản đồ.
   * - Bước tiếp theo: Gọi fetchWardsByProvince() -> GET /api/shipping/master-data/wards-new/:provinceId để tải danh sách Phường/Xã mới.
   */
  const handleProvinceChange = useCallback(async (provinceName, provinceOption) => {
    resetSeqRef.current += 1;
    userTouchedLocationRef.current = true;
    const provName = provinceName || provinceOption?.value || provinceOption?.label || provinceOption?.name || '';
    const nextProvId = extractV3ProvinceId(provinceOption) ?? extractV3ProvinceId(findBestAdminMatch(provinces, provName));
    const newCoords = getProvinceCoords(provName);

    setFormData((prev) => {
      const nextData = {
        ...prev,
        city: provName,
        provinceId: nextProvId,
        ward: '',
        wardCode: null,
        isNewAddress: false,
      };

      // Tự động đồng bộ tọa độ trung tâm của Tỉnh/Thành phố mới chọn vào form và di chuyển bản đồ
      if (newCoords) {
        nextData.latitude = newCoords.lat.toFixed(6);
        nextData.longitude = newCoords.lng.toFixed(6);
      }

      return nextData;
    });

    setFormErrors((prev) => ({
      ...prev,
      city: '',
      ward: '',
      ...(newCoords ? { coordinates: '' } : {}),
    }));

    await fetchWardsByProvince(provName, provinceOption);
  }, [provinces, fetchWardsByProvince]);

  /**
   * [UC-13] Cập nhật Phường/Xã, mã wardCode và cờ isNewAddress GHN v3 khi người dùng chọn (hoặc xóa) trong modal;
   * tăng resetSeqRef để hủy bất kỳ tác vụ đối soát ngầm nào đang chạy trước đó.
   */
  const handleWardChange = useCallback((wardName, wardOption) => {
    resetSeqRef.current += 1;
    userTouchedLocationRef.current = true;
    const cleanWardName = wardName || wardOption?.value || wardOption?.label || '';
    setFormData((prev) => ({
      ...prev,
      ...buildWardSelectionState(cleanWardName, wardOption),
    }));
    if (cleanWardName) {
      setFormErrors((prev) => ({ ...prev, ward: '' }));
    }
  }, []);

  /**
   * [UC-13] Cập nhật tọa độ latitude/longitude khi Owner ghim hoặc kéo điểm đánh dấu trên bản đồ Leaflet.
   */
  const handleMapLocationChange = useCallback(({ latitude, longitude }) => {
    setFormData((prev) => ({
      ...prev,
      latitude: String(latitude),
      longitude: String(longitude),
    }));

    setFormErrors((prev) => ({ ...prev, coordinates: '' }));
  }, []);

  /**
   * [UC-13] Đối soát dữ liệu địa chỉ dịch ngược (geoData) với danh mục GHN v3:
   * - Khớp Tỉnh/Thành qua findBestAdminMatch() (dùng FALLBACK_PROVINCES nếu cần), gọi fetchWardsByProvince()
   *   tải danh sách Phường/Xã rồi khớp tiếp wardCode.
   * - Bước tiếp theo: Trả về matchedProvince để thông báo kết quả cho Owner.
   */
  const applyGeoMatch = useCallback(
    async (geoData) => {
      const { city: geoCity, ward: geoWard, street } = geoData || {};
      const availableProvinces = provinces && provinces.length > 0 ? provinces : FALLBACK_PROVINCES;
      const matchedProvince = geoCity ? findBestAdminMatch(availableProvinces, geoCity) : null;
      if (!matchedProvince) return null;

      resetSeqRef.current += 1;
      userTouchedLocationRef.current = true;
      setFormData((prev) => ({
        ...prev,
        ...buildGeoLocationState(prev, matchedProvince, street),
      }));
      setFormErrors((prev) => ({
        ...prev,
        city: '',
        coordinates: '',
        ...(street ? { address: '' } : {}),
      }));

      const wardList = await fetchWardsByProvince(matchedProvince.name, matchedProvince);
      const matchedWard = geoWard && Array.isArray(wardList) && wardList.length > 0
        ? findBestAdminMatch(wardList, geoWard)
        : null;
      if (matchedWard) {
        setFormData((prev) => ({
          ...prev,
          ...buildWardSelectionState(matchedWard.name, matchedWard),
        }));
      }
      return matchedProvince;
    },
    [provinces, fetchWardsByProvince]
  );

  /**
   * [UC-13] Đồng bộ Tỉnh/Thành, Phường/Xã và số nhà từ tọa độ ghim hiện tại trên bản đồ.
   * - Gọi API: GET /api/shops/reverse-geocode?lat=...&lng=... (qua reverseGeocodeApi).
   * - Bước tiếp theo: Đưa kết quả địa chỉ vào applyGeoMatch() để tự động điền form và ánh xạ mã GHN v3.
   */
  const handleSyncAddressFromPin = useCallback(async () => {
    const lat = parseFloat(formData.latitude);
    const lng = parseFloat(formData.longitude);

    if (isNaN(lat) || isNaN(lng)) {
      showToast('Vui lòng chọn vị trí trên bản đồ trước.', 'warning');
      return;
    }

    setIsSyncingAddress(true);
    try {
      const response = await reverseGeocodeApi(lat, lng);

      if (response?.success && response.data) {
        const matchedProvince = await applyGeoMatch(response.data);
        if (matchedProvince) {
          showToast(`Đã xác định địa chỉ theo vị trí đã chọn: ${matchedProvince.name}!`, 'success');
          return;
        }
        showToast('Đã tìm thấy địa chỉ theo vị trí đã chọn.', 'success');
      } else {
        showToast('Chưa tìm được tên phường/xã cho vị trí này.', 'info');
      }
    } catch {
      showToast('Không thể tự động tìm địa chỉ cho vị trí này.', 'warning');
    } finally {
      setIsSyncingAddress(false);
    }
  }, [formData.latitude, formData.longitude, applyGeoMatch, showToast]);

  /**
   * [UC-13] Lấy tọa độ GPS hiện tại của thiết bị (nếu không phải HTTPS/localhost hoặc bị từ chối quyền thì dùng tâm Tỉnh/Thành;
   * nếu lỗi không phải code 1 thì thử lại bằng định vị độ chính xác thấp qua WiFi/mạng).
   * - Gọi API: GET /api/shops/reverse-geocode (reverseGeocodeApi) -> truyền sang applyGeoMatch() để tự điền Tỉnh/Phường/đường.
   */
  const handleGetDeviceLocation = useCallback(() => {
    if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Thành phố Hà Nội'];
      setFormData((prev) => ({
        ...prev,
        latitude: fallback.lat.toFixed(6),
        longitude: fallback.lng.toFixed(6),
      }));
      showToast('Trình duyệt yêu cầu HTTPS để lấy GPS. Đã định vị theo trung tâm Tỉnh/Thành.', 'info');
      return;
    }

    if (!navigator.geolocation) {
      const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Thành phố Hà Nội'];
      setFormData((prev) => ({
        ...prev,
        latitude: fallback.lat.toFixed(6),
        longitude: fallback.lng.toFixed(6),
      }));
      showToast('Trình duyệt không hỗ trợ định vị GPS. Đã định vị theo trung tâm Tỉnh/Thành.', 'info');
      return;
    }

    setIsLocating(true);

    /**
     * Lưu tọa độ GPS lấy từ thiết bị và giải mã địa chỉ thành tỉnh thành tương ứng
     */
    const onPositionSuccess = async (pos) => {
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
    };

    /**
     * Thử lấy lại vị trí qua mạng khi GPS lỗi hoặc gán tọa độ mặc định theo tỉnh thành
     */
    const onPositionError = (err) => {
      // Nếu không phải bị từ chối quyền (code !== 1), thử lại với độ chính xác WiFi mạng (cho PC/Laptop)
      if (err.code !== 1) {
        navigator.geolocation.getCurrentPosition(
          onPositionSuccess,
          (retryErr) => {
            setIsLocating(false);
            const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Thành phố Hà Nội'];
            setFormData((prev) => ({
              ...prev,
              latitude: fallback.lat.toFixed(6),
              longitude: fallback.lng.toFixed(6),
            }));
            showToast(
              retryErr.code === 1
                ? 'Quyền truy cập vị trí bị từ chối. Đã lấy vị trí trung tâm Tỉnh/Thành.'
                : 'Không thể xác định vị trí GPS. Đã lấy vị trí trung tâm Tỉnh/Thành.',
              'info'
            );
          },
          { timeout: 10000, enableHighAccuracy: false }
        );
        return;
      }

      setIsLocating(false);
      const fallback = getProvinceCoords(formData.city) || PROVINCE_DEFAULT_COORDS['Thành phố Hà Nội'];
      setFormData((prev) => ({
        ...prev,
        latitude: fallback.lat.toFixed(6),
        longitude: fallback.lng.toFixed(6),
      }));
      showToast('Quyền truy cập vị trí bị từ chối. Đã lấy vị trí trung tâm Tỉnh/Thành.', 'info');
    };

    navigator.geolocation.getCurrentPosition(
      onPositionSuccess,
      onPositionError,
      { timeout: 10000, enableHighAccuracy: true }
    );
  }, [formData.city, applyGeoMatch, showToast]);

  /**
   * [UC-13] Kiểm tra định dạng/dung lượng tệp ảnh Logo hoặc Ảnh bìa (tối đa 10MB), hiển thị xem trước cục bộ (blob:)
   * rồi tải lên Cloudinary.
   * - Gọi API: POST /api/shops/upload-image (uploadShopImageApi).
   * - Bước tiếp theo: Cập nhật URL ảnh thật vào formData để gửi kèm khi bấm Lưu chi nhánh.
   */
  const handleProcessUploadFile = useCallback(async (file, imageType) => {
    if (!file) return;

    const maxSizeBytes = 10 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      showToast('Kích thước ảnh không được vượt quá 10MB.', 'warning');
      return;
    }

    const updateField = imageType === 'banner' ? 'bannerUrl' : 'imageUrl';
    const currentFieldVal = formDataRef.current?.[updateField];
    const previousUrl =
      currentFieldVal && !currentFieldVal.startsWith('blob:')
        ? currentFieldVal
        : editingBranch?.[updateField] || '';
    const setUploading = imageType === 'banner' ? setUploadingBanner : setUploadingAvatar;
    setUploading(true);

    let temporaryUrl = null;
    try {
      revokeBlobUrl(imageType);
      temporaryUrl = URL.createObjectURL(file);
      blobUrlsRef.current[imageType] = temporaryUrl;
      setFormData((prev) => ({ ...prev, [updateField]: temporaryUrl }));

      const uploadResponse = await uploadShopImageApi(file, imageType);

      if (uploadResponse?.success && uploadResponse.url) {
        revokeBlobUrl(imageType);
        setFormData((prev) => ({ ...prev, [updateField]: uploadResponse.url }));
        showToast(
          imageType === 'banner'
            ? 'Tải ảnh bìa cửa hàng thành công!'
            : 'Tải logo chi nhánh thành công!',
          'success'
        );
      } else {
        throw new Error(uploadResponse?.message || 'Không nhận được đường dẫn ảnh sau khi tải.');
      }
    } catch (err) {
      revokeBlobUrl(imageType);
      setFormData((prev) =>
        temporaryUrl && prev[updateField] === temporaryUrl
          ? { ...prev, [updateField]: previousUrl }
          : prev
      );
      showToast('Lỗi khi tải ảnh: ' + (err.message || 'Lỗi mạng.'), 'warning');
    } finally {
      setUploading(false);
    }
  }, [editingBranch, revokeBlobUrl, showToast]);

  /**
   * [UC-13] Xác thực dữ liệu form chi nhánh (validateBranchForm), đóng gói payload kèm mã địa giới GHN (buildShopGhnSubmitFields) và gọi POST /api/shops.
   */
  const handleSubmitForm = useCallback(async () => {
    if (submitting) return false;
    const hasWardsLoaded = Array.isArray(wards) && wards.length > 0;
    const errors = validateBranchForm(formData, { requireWard: hasWardsLoaded });
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      showToast('Vui lòng kiểm tra lại các trường thông tin bị thiếu hoặc không hợp lệ.', 'warning');
      return false;
    }

    setSubmitting(true);
    try {
      const cleanPhone = (formData.phone || '').trim().replace(/\s+/g, '').replace(/^\+84/, '0');
      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        phone: cleanPhone,
        address: formData.address.trim(),
        city: formData.city.trim(),
        ward: formData.ward.trim(),
        latitude: parseFloat(formData.latitude),
        longitude: parseFloat(formData.longitude),
        imageUrl: formData.imageUrl.trim(),
        bannerUrl: formData.bannerUrl.trim(),
        openingHours: formData.openingHours.trim(),
        managerId: formData.managerId && formData.managerId !== 'none' ? formData.managerId : null,
        hasWardsLoaded,
        ...(editingBranch ? { status: formData.status || 'ACTIVE' } : {}),
        ...buildShopGhnSubmitFields(formData, { locationTouched: userTouchedLocationRef.current }),
      };

      const response = editingBranch
        ? await updateBranchInfoApi(editingBranch._id, payload)
        : await createBranchApi(payload);

      if (response?.success) {
        pendingBranchRef.current = null;
        userTouchedLocationRef.current = false;
        showToast(
          response.message || (editingBranch ? 'Cập nhật chi nhánh thành công!' : 'Tạo mới chi nhánh thành công!'),
          'success'
        );
        if (onSuccess) {
          await onSuccess();
        }
        return true;
      } else {
        throw new Error(response?.message || 'Thao tác không thành công.');
      }
    } catch (err) {
      if (err.message && err.message.toLowerCase().includes('tên chi nhánh')) {
        setFormErrors((prev) => ({ ...prev, name: err.message }));
      }
      if (err.message && err.message.toLowerCase().includes('quản lý')) {
        setFormErrors((prev) => ({ ...prev, managerId: err.message }));
      }
      if (err.message && err.message.toLowerCase().includes('phường')) {
        setFormErrors((prev) => ({ ...prev, ward: err.message }));
      }
      showToast(err.message || (editingBranch ? 'Có lỗi xảy ra khi cập nhật chi nhánh.' : 'Có lỗi xảy ra khi tạo chi nhánh.'), 'warning');
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [editingBranch, formData, wards, submitting, showToast, onSuccess]);

  return {
    editingBranch,
    formData,
    setFormData,
    formErrors,
    setFormErrors,
    submitting,
    isLocating,
    isSyncingAddress,
    uploadingAvatar,
    uploadingBanner,
    isDraggingBanner,
    setIsDraggingBanner,
    resetForm,
    handleFieldChange,
    handleProvinceChange,
    handleWardChange,
    handleMapLocationChange,
    handleSyncAddressFromPin,
    handleGetDeviceLocation,
    handleProcessUploadFile,
    handleSubmitForm,
  };
}
