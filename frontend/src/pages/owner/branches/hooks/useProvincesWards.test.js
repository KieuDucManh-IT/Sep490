import { renderHook, act, waitFor } from '@testing-library/react';
import { useProvincesWards } from './useProvincesWards';
import { useBranchForm } from './useBranchForm';
import {
  findBestAdminMatch,
  buildShopGhnSubmitFields,
  buildReconciledShopBaseline,
  buildGeoLocationState,
  buildWardSelectionState,
  resolveGhnLocationForShop,
} from '../utils/branchHelpers';
import * as shippingApi from '../../../../services/shippingApi';

jest.mock('../../../../services/shippingApi', () => ({
  getGHNNewProvincesApi: jest.fn(),
  getGHNNewWardsApi: jest.fn(),
}));

describe('Phase 3: useProvincesWards & GHN v3 Shop Helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('nạp toàn bộ các tỉnh từ GHN v3 (không lọc riêng Hà Nội), cache phường và xử lý fast-switch loadingWards = false', async () => {
    shippingApi.getGHNNewProvincesApi.mockResolvedValue({
      data: [
        { _id: 1000000, name: 'Hà Nội', extension_names: ['thành phố hà nội'] },
        { _id: 1000001, name: 'Hồ Chí Minh', extension_names: ['tp hcm'] },
        { _id: 1000002, name: 'Đà Nẵng' },
      ],
    });

    let resolveSlowDn;
    shippingApi.getGHNNewWardsApi.mockImplementation((pId) => {
      if (Number(pId) === 1000000) {
        return Promise.resolve({
          data: [
            { _id: 1003414, name: 'Xã Hạ Bằng' },
            { _id: 1003430, name: 'Phường Ba Đình' },
          ],
        });
      }
      if (Number(pId) === 1000002) {
        return new Promise((resolve) => {
          resolveSlowDn = resolve;
        });
      }
      return Promise.resolve({ data: [] });
    });

    const { result } = renderHook(() => useProvincesWards());

    await waitFor(() => {
      expect(result.current.provinces).toHaveLength(3);
    });
    const hnProv = result.current.provinces.find((p) => p._id === 1000000);
    const dnProv = result.current.provinces.find((p) => p._id === 1000002);
    expect(hnProv).toEqual(
      expect.objectContaining({ _id: 1000000, provinceId: 1000000, code: '1000000', name: 'Hà Nội' })
    );

    let hnWards;
    await act(async () => {
      hnWards = await result.current.fetchWardsByProvince('Hà Nội', hnProv);
    });
    expect(hnWards).toHaveLength(2);
    const haBangWard = hnWards.find((w) => w._id === 1003414);
    expect(haBangWard).toEqual(
      expect.objectContaining({ _id: 1003414, wardCode: '1003414', code: '1003414', name: 'Xã Hạ Bằng' })
    );
    expect(result.current.loadingWards).toBe(false);

    let dnPromise;
    await act(async () => {
      dnPromise = result.current.fetchWardsByProvince('Đà Nẵng', dnProv);
    });
    expect(result.current.loadingWards).toBe(true);
    expect(result.current.wards).toEqual([]);

    await act(async () => {
      await result.current.fetchWardsByProvince('Hà Nội', hnProv);
    });
    expect(result.current.loadingWards).toBe(false);
    expect(result.current.wards).toHaveLength(2);
    expect(shippingApi.getGHNNewWardsApi).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSlowDn?.({ data: [{ _id: 9999999, name: 'Phường Hải Châu' }] });
      await dnPromise;
    });
    expect(result.current.wards.some((w) => w.name === 'Xã Hạ Bằng')).toBe(true);
  });

  it('fallback về FALLBACK_PROVINCES có _isFallback: true khi GHN master-data lỗi', async () => {
    shippingApi.getGHNNewProvincesApi.mockRejectedValue(new Error('GHN down'));

    const { result } = renderHook(() => useProvincesWards());

    await waitFor(() => {
      expect(result.current.provinces.length).toBeGreaterThan(0);
    });
    expect(result.current.provinces[0]._isFallback).toBe(true);
    expect(result.current.provincesError).toBeTruthy();

    await act(async () => {
      const w = await result.current.fetchWardsByProvince('Thành phố Hà Nội', result.current.provinces[0]);
      expect(w).toEqual([]);
    });
    expect(result.current.loadingWards).toBe(false);
  });

  it('branchHelpers: findBestAdminMatch ưu tiên exact trước substring, buildGeoLocationState & buildShopGhnSubmitFields chống trộn v2/v3', () => {
    const wardList = [
      { _id: 100101, wardCode: '100101', name: 'Phường Dịch Vọng' },
      { _id: 100102, wardCode: '100102', name: 'Phường Dịch Vọng Hậu' },
    ];
    expect(findBestAdminMatch(wardList, 'Phường Dịch Vọng Hậu')?.wardCode).toBe('100102');

    const provList = [
      { _id: 1000000, provinceId: 1000000, name: 'Hà Nội', extension_names: ['thành phố hà nội'] },
    ];
    expect(findBestAdminMatch(provList, 'Thành phố Hà Nội')?._id).toBe(1000000);

    const upgraded = buildGeoLocationState(
      { city: 'Hà Nội', ward: 'Xã Tiến Xuân', provinceId: 201, wardCode: '1B1921', isNewAddress: false, address: '' },
      provList[0],
      'Hòa Lạc'
    );
    expect(upgraded.provinceId).toBe(1000000);
    expect(upgraded.ward).toBe('');
    expect(upgraded.wardCode).toBeNull();
    expect(upgraded.isNewAddress).toBe(false);
    expect(upgraded.address).toBe('Hòa Lạc');

    const wardState = buildWardSelectionState('Phường Dịch Vọng Hậu', wardList[1]);
    expect(wardState).toEqual({ ward: 'Phường Dịch Vọng Hậu', wardCode: '100102', isNewAddress: true });

    expect(buildShopGhnSubmitFields({ provinceId: 1000000, wardCode: '1003414' })).toEqual({
      provinceId: 1000000,
      wardCode: '1003414',
      isNewAddress: true,
    });
    expect(buildShopGhnSubmitFields({ provinceId: 1, wardCode: null })).toEqual({});
    expect(buildShopGhnSubmitFields({ provinceId: 1000000, wardCode: null })).toEqual({
      provinceId: null,
      wardCode: null,
      isNewAddress: false,
    });

    // cleanName hỗ trợ đ -> d
    const dnWardList = [{ _id: 1003425, wardCode: '1003425', name: 'Xã Đông Anh' }];
    expect(findBestAdminMatch(dnWardList, 'Xa Dong Anh')?.wardCode).toBe('1003425');
  });

  it('resolveGhnLocationForShop bỏ qua FALLBACK_PROVINCES (_isFallback: true) để không ghi đè mất Shop legacy', async () => {
    const fetchWards = jest.fn();
    const res = await resolveGhnLocationForShop(
      'Hà Nội',
      'Phường Ba Đình',
      [{ code: 1, name: 'Thành phố Hà Nội', _isFallback: true }],
      fetchWards
    );
    expect(res).toBeNull();
    expect(fetchWards).not.toHaveBeenCalled();
  });

  it('bảo vệ Shop legacy khi thiếu ward v3 (buildReconciledShopBaseline / buildShopGhnSubmitFields) và xóa stale wards trong useBranchForm + useProvincesWards', async () => {
    const legacyShop = {
      _id: 'shop-legacy',
      city: 'Thành phố Hà Nội',
      ward: 'Phường Lỗi Thời',
      provinceId: 201,
      wardCode: '1B1921',
      isNewAddress: false,
    };

    // Province khớp 1000000 nhưng wardCode null -> giữ nguyên legacy thay vì ép nửa v3
    const partialBaseline = buildReconciledShopBaseline(legacyShop, {
      city: 'Hà Nội',
      provinceId: 1000000,
      ward: 'Phường Lỗi Thời',
      wardCode: null,
      isNewAddress: false,
    });
    expect(partialBaseline).toEqual({
      shopId: 'shop-legacy',
      city: 'Thành phố Hà Nội',
      ward: 'Phường Lỗi Thời',
      provinceId: 201,
      wardCode: '1B1921',
      isNewAddress: false,
    });

    // Chưa đụng vào ô địa chỉ -> không gửi { provinceId: null } để xóa sạch DB
    expect(buildShopGhnSubmitFields({ provinceId: 1000000, wardCode: null }, { locationTouched: false })).toEqual({});
    expect(buildShopGhnSubmitFields({ provinceId: 1000000, wardCode: null }, { locationTouched: true })).toEqual({
      provinceId: null,
      wardCode: null,
      isNewAddress: false,
    });

    const setWardsMock = jest.fn();
    const fetchWardsMock = jest.fn().mockResolvedValue([{ _id: 1003420, wardCode: '1003420', name: 'Phường Cầu Giấy' }]);
    const provinces = [{ _id: 1000000, provinceId: 1000000, name: 'Hà Nội', extension_names: ['thành phố hà nội'] }];

    const { result, rerender } = renderHook(
      ({ provs }) =>
        useBranchForm({
          provinces: provs,
          fetchWardsByProvince: fetchWardsMock,
          setWards: setWardsMock,
          showToast: jest.fn(),
          onSuccess: jest.fn(),
        }),
      { initialProps: { provs: [] } }
    );

    // Mở edit khi provinces chưa tải xong -> setWards([]) dọn sạch wards cũ, giữ legacy IDs
    act(() => {
      result.current.resetForm(legacyShop);
    });
    expect(setWardsMock).toHaveBeenCalledWith([]);
    expect(result.current.formData.provinceId).toBe(201);
    expect(result.current.formData.wardCode).toBe('1B1921');

    // Khi provinces tải xong -> tự kích hoạt fetchWardsByProvince
    rerender({ provs: provinces });
    await waitFor(() => {
      expect(fetchWardsMock).toHaveBeenCalled();
    });
    // Vì ward không khớp nên provinceId legacy vẫn được giữ nguyên (không thành 1000000 + wardCode null)
    expect(result.current.formData.provinceId).toBe(201);
    expect(result.current.formData.wardCode).toBe('1B1921');
  });
});
