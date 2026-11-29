import {
  cleanText,
  filterHanoiProvinces,
  autoMatchProvince,
  autoMatchWard,
  formatShippingError,
} from './shippingUtils';

describe('filterHanoiProvinces (Hanoi-only scope)', () => {
  it('chỉ giữ lại Hà Nội trong danh sách Tỉnh/Thành và chuẩn hóa đầy đủ trường v3/v2', () => {
    const raw = [
      { _id: '1000001', name: 'Thành phố Hồ Chí Minh' },
      { _id: '1000000', name: 'Thành phố Hà Nội' },
      { _id: '1000002', name: 'Thành phố Đà Nẵng' },
    ];

    expect(filterHanoiProvinces(raw)).toEqual([
      {
        _id: '1000000',
        ProvinceID: '1000000',
        name: 'Thành phố Hà Nội',
        ProvinceName: 'Thành phố Hà Nội',
      },
    ]);
  });

  it('fallback trả nguyên danh sách đã chuẩn hóa nếu API không trả bản ghi khớp Hà Nội', () => {
    const raw = [{ _id: '2', name: 'Đà Nẵng' }];
    expect(filterHanoiProvinces(raw)).toEqual([
      {
        _id: '2',
        ProvinceID: '2',
        name: 'Đà Nẵng',
        ProvinceName: 'Đà Nẵng',
      },
    ]);
  });
});

describe('cleanText, autoMatchProvince & autoMatchWard edge cases', () => {
  it('cleanText xử lý viết tắt dính liền TP.HCM và autoMatchProvince không khớp sai từ gợi ý 2 ký tự hoặc tên đường', () => {
    expect(cleanText('TP.HCM')).toBe('hcm');
    const provs = [
      { _id: '10', name: 'Tỉnh Hà Giang' },
      { _id: '1000000', name: 'Thành phố Hà Nội' },
      { _id: '1000001', name: 'Thành phố Hồ Chí Minh' },
      { _id: '1000004', name: 'Thành phố Hải Phòng' },
    ];

    expect(autoMatchProvince('TP.HCM', '', provs)?._id).toBe('1000001');
    expect(autoMatchProvince('ha', '', provs)).toBeNull();
    expect(autoMatchProvince('', '50 Ngõ Hà Nội, Quận Lê Chân, Thành phố Hải Phòng', provs)?._id).toBe('1000004');
  });

  it('autoMatchWard ưu tiên WardCode/_id, chặn parseInt GSO collision, phường đánh số ngắn và tên đường trong fullAddr', () => {
    const wards = [
      { _id: 'W012', WardCode: '100012', WardName: 'Phường Sai Số 12', GovernmentCode: '00012' },
      { _id: 'W001', WardCode: '200102', WardName: 'Phường 10', NameExtension: ['P.10', 'Phuong 10'], GovernmentCode: '00999' },
      { _id: 'W002', WardCode: '200103', WardName: 'Phường 1', NameExtension: ['P.1'], GovernmentCode: '00998' },
      { _id: 'WKM', WardCode: '100105', WardName: 'Phường Kim Mã', GovernmentCode: '00015' },
      { _id: 'WNK', WardCode: '100106', WardName: 'Phường Ngọc Khánh', GovernmentCode: '00016' },
      { _id: 'WHB', WardCode: '100107', WardName: 'Phường Hàng Bạc', GovernmentCode: '00001' },
    ];

    // "12 Hàng Bạc" không bị parseInt("12") khớp nhầm sang GovernmentCode "00012"
    expect(autoMatchWard('12 Hàng Bạc', '', '', wards)?.WardCode).toBe('100107');

    // WardCode 200102 khớp trực tiếp ngay cả khi trùng dạng số
    const collisionList = [
      { _id: 'A', WardCode: '999999', WardName: 'Xã Sai', GovernmentCode: '200102' },
      { _id: 'B', WardCode: '200102', WardName: 'Phường Đúng', GovernmentCode: '00050' },
    ];
    expect(autoMatchWard('', '200102', '', collisionList)?.WardCode).toBe('200102');

    // "Phường 1" không khớp nhầm "Phường 10"
    expect(autoMatchWard('Phường 1', '', '', wards)?.WardCode).toBe('200103');

    // fullAddr "50 Kim Mã, Phường Ngọc Khánh, ..." không chọn nhầm "Phường Kim Mã"
    expect(autoMatchWard('', '', '50 Kim Mã, Phường Ngọc Khánh, Quận Ba Đình, Hà Nội', wards)?.WardCode).toBe('100106');

    // Viết tắt "P. Ngọc Khánh" có dấu chấm không bị regex \b làm trượt match theo segment "50 Kim Mã"
    expect(autoMatchWard('', '', 'Tòa nhà A, 50 Kim Mã, P. Ngọc Khánh, Ba Đình, Hà Nội', wards)?.WardCode).toBe('100106');
  });
});

describe('formatShippingError', () => {
  it('chuyển log kỹ thuật context deadline exceeded, URL nội bộ GHN và 504/ECONNABORTED sang thông báo thân thiện cho khách hàng', () => {
    const rawDeadline = {
      status: 400,
      message:
        'Lỗi gọi API: inside_warehouse_route_by_address - Post "https://hub-stg-api.ghn.dev/hms/v2/route-by-address": context deadline exceeded (Client.Timeout exceeded while awaiting headers)',
    };
    const resCustomer = formatShippingError(rawDeadline, { isCustomer: true });
    expect(resCustomer.needCooldown).toBe(true);
    expect(resCustomer.msg).not.toMatch(/hub-stg-api|context deadline|route-by-address|timeout/i);
    expect(resCustomer.msg).toMatch(/quý khách vui lòng đợi vài giây/i);

    const abortErr = { code: 'ECONNABORTED', message: 'Thời gian chờ phản hồi quá 60s, vui lòng bấm thử lại.' };
    expect(formatShippingError(abortErr, { isCustomer: true }).needCooldown).toBe(true);
    expect(formatShippingError(abortErr, { isCustomer: true }).msg).not.toMatch(/timeout|60s/i);

    const upstreamErr = { status: 502, code: 'GHN_UPSTREAM_ERROR', message: 'Cổng vận chuyển GHN đang gặp sự cố xác thực hoặc kết nối' };
    expect(formatShippingError(upstreamErr, { isCustomer: true }).msg).toMatch(/tạm thời bị gián đoạn/i);

    const rawUrlErr = new Error('Lỗi gọi API: xyz https://internal.ghn.dev/test');
    expect(formatShippingError(rawUrlErr, { isCustomer: false }).msg).not.toMatch(/internal\.ghn\.dev/);
    expect(formatShippingError(rawUrlErr, { isCustomer: false }).needCooldown).toBe(true);

    const validationErr = { status: 400, message: 'Địa chỉ nhận hàng bị xung đột trên GHN (To address conflict): vui lòng kiểm tra lại.' };
    expect(formatShippingError(validationErr, { isCustomer: false })).toEqual({
      msg: 'Địa chỉ nhận hàng bị xung đột trên GHN (To address conflict): vui lòng kiểm tra lại.',
      needCooldown: false,
    });
  });
});

