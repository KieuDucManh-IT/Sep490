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

export function useBranchForm({ provinces, fetchWardsByProvince, setWards, showToast, onSuccess }) {
  const [formData, setFormData] = useState(INITIAL_BRANCH_FORM_DATA);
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

  const resetForm = useCallback(
    (branchToEdit = null) => {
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
    [provinces, fetchWardsByProvince, setWards, reconcilePendingBranch]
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
      ...(newCoords ? { coordinates: '' } : {}),
    }));

    await fetchWardsByProvince(provName, provinceOption);
  }, [provinces, fetchWardsByProvince]);

  const handleWardChange = useCallback((wardName, wardOption) => {
    resetSeqRef.current += 1;
    userTouchedLocationRef.current = true;
    setFormData((prev) => ({
      ...prev,
      ...buildWardSelectionState(wardName || wardOption?.value || wardOption?.label || '', wardOption),
    }));
  }, []);

  const handleMapLocationChange = useCallback(({ latitude, longitude }) => {
    setFormData((prev) => ({
      ...prev,
      latitude: String(latitude),
      longitude: String(longitude),
    }));

    setFormErrors((prev) => ({ ...prev, coordinates: '' }));
  }, []);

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

  // Tự động đối soát và điền Tỉnh/Thành, Phường/Xã từ vị trí ghim trên bản đồ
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

  // Lấy tọa độ vị trí hiện tại của thiết bị (Đồng bộ theo logic chuẩn của Branch Manager)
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

  // Xử lý nén và tải ảnh Logo hoặc Ảnh bìa chi nhánh
  const handleProcessUploadFile = useCallback(async (file, imageType) => {
    if (!file) return;

    const maxSizeBytes = 10 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      showToast('Kích thước ảnh không được vượt quá 10MB.', 'warning');
      return;
    }

    const setUploading = imageType === 'banner' ? setUploadingBanner : setUploadingAvatar;
    setUploading(true);

    try {
      const temporaryUrl = URL.createObjectURL(file);
      if (imageType === 'banner') {
        setFormData((prev) => ({ ...prev, bannerUrl: temporaryUrl }));
      } else {
        setFormData((prev) => ({ ...prev, imageUrl: temporaryUrl }));
      }

      const uploadResponse = await uploadShopImageApi(file, imageType);

      if (uploadResponse?.success && uploadResponse.url) {
        if (imageType === 'banner') {
          setFormData((prev) => ({ ...prev, bannerUrl: uploadResponse.url }));
        } else {
          setFormData((prev) => ({ ...prev, imageUrl: uploadResponse.url }));
        }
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
      showToast('Lỗi khi tải ảnh: ' + (err.message || 'Lỗi mạng.'), 'warning');
    } finally {
      setUploading(false);
    }
  }, [showToast]);

  const handleSubmitForm = useCallback(async (activeBranchId, isEditMode) => {
    if (submitting) return false;
    const errors = validateBranchForm(formData);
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
        status: formData.status,
        managerId: formData.managerId && formData.managerId !== 'none' ? formData.managerId : null,
        ...buildShopGhnSubmitFields(formData, { locationTouched: userTouchedLocationRef.current }),
      };

      let response;
      if (isEditMode) {
        response = await updateBranchInfoApi(activeBranchId, payload);
      } else {
        response = await createBranchApi(payload);
      }

      if (response?.success) {
        pendingBranchRef.current = null;
        userTouchedLocationRef.current = false;
        showToast(
          response.message || (isEditMode ? 'Cập nhật chi nhánh thành công!' : 'Tạo mới chi nhánh thành công!'),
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
      showToast(err.message || 'Có lỗi xảy ra khi lưu chi nhánh.', 'warning');
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [formData, submitting, showToast, onSuccess]);

  return {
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
