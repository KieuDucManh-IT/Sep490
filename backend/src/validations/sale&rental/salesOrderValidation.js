/**
 * Sales Order Zod Validation Schemas
 */

import { z } from 'zod';

export const objectIdSchema = z
  .any()
  .refine(
    (val) => {
      if (!val) return false;
      const str = String(val).trim();
      return /^[0-9a-fA-F]{24}$/.test(str);
    },
    { message: 'Mã ObjectId không hợp lệ' }
  )
  .transform((val) => String(val).trim());

export const salesOrderItemInputSchema = z.object({
  variantId: objectIdSchema,
  quantity: z.number().int().min(1, 'Số lượng mua tối thiểu là 1').max(1000, 'Số lượng mua tối đa là 1000'),
  note: z.string().max(500, 'Ghi chú tối đa 500 ký tự').optional(),
});

export const shippingAddressSchema = z.object({
  receiverName: z.string().trim().min(1, 'Tên người nhận không được để trống'),
  phone: z.string().trim().min(8, 'Số điện thoại không hợp lệ').max(15, 'Số điện thoại không hợp lệ'),
  street: z.string().trim().min(1, 'Địa chỉ đường/nhà không được để trống'),
  ward: z.string().trim().optional().default(''),
  district: z.string().trim().optional().default(''),
  city: z.string().trim().min(1, 'Tỉnh/Thành phố không được để trống'),
  provinceId: z.number().int().nullish(),
  districtId: z.number().int().nullish(),
  wardCode: z.string().trim().nullish(),
  isNewAddress: z.boolean().optional().default(false),
});

export const salesRequestKeySchema = z.string().trim().min(1).max(128);

export const legacySalesOrderSchema = z.object({
  locationId: objectIdSchema,
  items: z
    .array(salesOrderItemInputSchema)
    .min(1, 'Đơn mua phải có ít nhất 1 sản phẩm'),
  paymentMethod: z
    .enum(['wallet', 'cod'])
    .default('cod'),
  shippingAddress: shippingAddressSchema,
  note: z.string().max(500, 'Ghi chú tối đa 500 ký tự').nullish(),
});

const onlineId = z.string().trim().regex(/^[\da-f]{24}$/i).toLowerCase();
export const createSalesOrderSchema = legacySalesOrderSchema.extend({
  requestKey: salesRequestKeySchema,
  expectedTotalAmount: z.number().int().positive().refine(Number.isSafeInteger),
  locationId: onlineId,
  // Giới hạn số dòng và tổng số món độc lập: nhiều dòng cùng biến thể vẫn phải cộng hết số lượng.
  items: z.array(salesOrderItemInputSchema.extend({
    variantId: onlineId,
    note: z.string().trim().max(500).optional(),
  })).min(1).max(50).refine(lines => lines.reduce((n, line) => n + line.quantity, 0) <= 500,
    'Tổng số lượng mua không được vượt quá 500 sản phẩm.'),
  shippingAddress: shippingAddressSchema.extend({
    phone: z.string().trim().regex(/^[0-9]{10}$/, 'Số điện thoại phải gồm 10 chữ số.'),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  }),
  waitConsent: z.enum(['none', 'consolidation', 'replenishment']).default('none'),
  note: z.string().trim().max(500).nullish(),
});

export const salePreviewSchema = createSalesOrderSchema.omit({ requestKey: true, waitConsent: true });
export const saleBranchesSchema = createSalesOrderSchema.pick({ items: true }).extend({
  area: salePreviewSchema.shape.shippingAddress.pick({
    latitude: true, longitude: true, provinceId: true, wardCode: true, city: true, ward: true,
  }).partial().optional(),
});

export const updateSalesOrderStatusSchema = z.object({
  salesOrderId: objectIdSchema.optional(),
  orderStatus: z.enum(['confirmed', 'processing', 'shipped', 'completed', 'cancelled']),
  note: z.string().max(500, 'Ghi chú tối đa 500 ký tự').optional(),
});

export const cancelSalesOrderSchema = z.object({
  orderId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Mã đơn mua không hợp lệ'),
  cancelReason: z.string().trim().max(500, 'Lý do hủy tối đa 500 ký tự').optional().default(''),
});
