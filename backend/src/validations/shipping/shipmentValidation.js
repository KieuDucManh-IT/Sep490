import { z } from 'zod';
import { objectIdSchema } from '../sale&rental/salesOrderValidation.js';
import { appError as fail } from '../../services/warehouse/shared/errors.js';

// [UC-53] Bộ kiểm tra kiểu dữ liệu tùy chọn dùng chung cho các schema Zod của vận đơn GHN:
// - optionalNonNegativeIntOrEmpty: cho phép rỗng/undefined hoặc số nguyên >= 0 (tiền thu hộ COD).
const optionalNonNegativeIntOrEmpty = (label) =>
  z.any().refine(
    (val) => {
      if (val === undefined || val === null || val === '') return true;
      if (typeof val === 'boolean' || typeof val === 'object') return false;
      if (typeof val === 'string' && val.trim() === '') return false;
      const num = Number(val);
      return Number.isInteger(num) && num >= 0;
    },
    { message: `${label} không hợp lệ.` }
  ).optional();

// - optionalPositiveMeasure: kiểm tra kích thước/khối lượng > 0 và không vượt trần GHN (gram <= 50.000, cm <= 200).
const optionalPositiveMeasure = (label, max) =>
  z.any().refine(
    (val) => {
      if (val === undefined || val === null || val === '') return true;
      if (typeof val === 'boolean' || typeof val === 'object') return false;
      const num = Number(val);
      return Number.isFinite(num) && num > 0 && num <= max;
    },
    { message: `${label} phải lớn hơn 0 và không vượt quá ${max}.` }
  ).optional();

// - optionalStringField: chuỗi tùy chọn giới hạn độ dài tối đa.
const optionalStringField = (label, max = 500) =>
  z.any().refine(
    (val) => val === undefined || val === null || (typeof val === 'string' && val.length <= max),
    { message: `${label} không hợp lệ (tối đa ${max} ký tự).` }
  ).optional();

// - optionalIdLike: số nguyên dương đại diện cho mã Tỉnh/Quận GHN.
const optionalIdLike = (label) =>
  z.any().refine(
    (val) => {
      if (val === undefined || val === null || val === '') return true;
      if (typeof val === 'boolean' || typeof val === 'object') return false;
      const num = Number(val);
      return Number.isInteger(num) && num > 0;
    },
    { message: `${label} không hợp lệ.` }
  ).optional();

// - optionalCodeLike: chuỗi hoặc số đại diện cho mã Phường/Xã GHN (<= 50 ký tự).
const optionalCodeLike = (label) =>
  z.any().refine(
    (val) =>
      val === undefined ||
      val === null ||
      ((typeof val === 'string' || typeof val === 'number') && String(val).length <= 50),
    { message: `${label} không hợp lệ.` }
  ).optional();

/**
 * [UC-53] Schema Zod kiểm tra dữ liệu đầu vào khi tính trước cước vận chuyển (POST /api/shipping/calculate-fee).
 * Nếu có truyền orderId thì superRefine bắt buộc phải kèm orderType ('sale' hoặc 'rental').
 */
export const calculateFeeSchema = z
  .object({
    orderType: z.enum(['sale', 'rental'], { message: 'Loại đơn hàng (orderType) phải là sale hoặc rental.' }).optional(),
    orderId: objectIdSchema.nullish(),
    toAddress: optionalStringField('Địa chỉ nhận hàng', 500),
    fromDistrictId: optionalIdLike('Mã Quận/Huyện gửi hàng'),
    toProvinceId: optionalIdLike('Mã Tỉnh/Thành'),
    toDistrictId: optionalIdLike('Mã Quận/Huyện'),
    toWardCode: optionalCodeLike('Mã Phường/Xã'),
    toProvinceName: optionalStringField('Tên Tỉnh/Thành', 150),
    toWardName: optionalStringField('Tên Phường/Xã', 150),
    isNewToAddress: z.boolean().optional(),
    weight: optionalPositiveMeasure('Khối lượng kiện hàng (gram)', 50000),
    length: optionalPositiveMeasure('Chiều dài kiện hàng (cm)', 200),
    width: optionalPositiveMeasure('Chiều rộng kiện hàng (cm)', 200),
    height: optionalPositiveMeasure('Chiều cao kiện hàng (cm)', 200),
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (data.orderId && !data.orderType) {
      ctx.addIssue({
        code: 'custom',
        message: 'Loại đơn hàng (orderType) phải là sale hoặc rental.',
        path: ['orderType'],
      });
    }
  });

/**
 * [UC-53] Schema Zod kiểm tra payload khi Branch Manager tạo vận đơn chiều giao đi (POST /api/shipping/create-outbound).
 */
export const createOutboundSchema = z
  .object({
    orderType: z.enum(['sale', 'rental'], { message: 'Loại đơn hàng (orderType) phải là sale hoặc rental.' }),
    orderId: objectIdSchema,
    toName: optionalStringField('Tên người nhận', 150),
    toPhone: optionalStringField('Số điện thoại người nhận', 30),
    toAddress: optionalStringField('Địa chỉ nhận hàng', 500),
    toProvinceId: optionalIdLike('Mã Tỉnh/Thành'),
    toDistrictId: optionalIdLike('Mã Quận/Huyện'),
    toWardCode: optionalCodeLike('Mã Phường/Xã'),
    toProvinceName: optionalStringField('Tên Tỉnh/Thành', 150),
    toWardName: optionalStringField('Tên Phường/Xã', 150),
    isNewToAddress: z.boolean().optional(),
    weight: optionalPositiveMeasure('Khối lượng kiện hàng (gram)', 50000),
    length: optionalPositiveMeasure('Chiều dài kiện hàng (cm)', 200),
    width: optionalPositiveMeasure('Chiều rộng kiện hàng (cm)', 200),
    height: optionalPositiveMeasure('Chiều cao kiện hàng (cm)', 200),
    note: optionalStringField('Ghi chú giao hàng', 500),
    customCodAmount: optionalNonNegativeIntOrEmpty('Số tiền thu hộ COD'),
  })
  .passthrough();

/**
 * [UC-53] Schema Zod kiểm tra payload khi tạo vận đơn thu hồi / hoàn trả hàng (POST /api/shipping/create-return).
 */
export const createReturnSchema = z
  .object({
    orderType: z
      .enum(['sale', 'rental'], {
        message: 'Loại đơn hàng thu hồi không hợp lệ (rental hoặc sale).',
      })
      .optional()
      .default('rental'),
    orderId: objectIdSchema,
    fromName: optionalStringField('Tên người trả hàng', 150),
    fromPhone: optionalStringField('Số điện thoại người trả', 30),
    fromAddress: optionalStringField('Địa chỉ lấy hàng trả', 500),
    fromProvinceId: optionalIdLike('Mã Tỉnh/Thành lấy hàng'),
    fromDistrictId: optionalIdLike('Mã Quận/Huyện lấy hàng'),
    fromWardCode: optionalCodeLike('Mã Phường/Xã lấy hàng'),
    fromProvinceName: optionalStringField('Tên Tỉnh/Thành lấy hàng', 150),
    fromWardName: optionalStringField('Tên Phường/Xã lấy hàng', 150),
    isNewFromAddress: z
      .boolean()
      .nullish()
      .transform((val) => (typeof val === 'boolean' ? val : undefined)),
    weight: optionalPositiveMeasure('Khối lượng kiện hàng (gram)', 50000),
    length: optionalPositiveMeasure('Chiều dài kiện hàng (cm)', 200),
    width: optionalPositiveMeasure('Chiều rộng kiện hàng (cm)', 200),
    height: optionalPositiveMeasure('Chiều cao kiện hàng (cm)', 200),
    note: optionalStringField('Ghi chú thu hồi', 500),
    reason: optionalStringField('Lý do trả hàng', 1000),
    items: z.array(z.any()).optional(),
  })
  .passthrough();

/**
 * [UC-53] Hàm chạy kiểm tra Zod tổng quát cho controller vận đơn (gọi từ shipmentController.calculateFeeHandler & createOutboundHandler).
 * - Bước tiếp theo: Trả về result.data đã xác thực; nếu sai định dạng thì ném lỗi HTTP 400 gộp toàn bộ thông báo lỗi.
 */
export const validateShippingInput = (schema, rawInput) => {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw fail('Dữ liệu yêu cầu tạo/tính phí vận đơn không hợp lệ.', 400);
  }
  const result = schema.safeParse(rawInput);
  if (!result.success) {
    const message = result.error.issues.map((i) => i.message).filter(Boolean).join('; ') || 'Dữ liệu đầu vào không hợp lệ.';
    throw fail(message, 400);
  }
  return result.data;
};
