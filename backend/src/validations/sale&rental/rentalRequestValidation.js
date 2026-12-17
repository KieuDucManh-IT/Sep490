import { z } from 'zod';
import { computeCalendarRentalDays, formatLocalDateString, parseCalendarDate } from './rentalOrderValidation.js';

const objectIdSchema = z.string().trim().regex(/^[0-9a-fA-F]{24}$/, 'Mã không hợp lệ');
const safeNonNegativeInteger = z.number().refine(
  value => Number.isSafeInteger(value) && value >= 0,
  'Phải là số nguyên an toàn không âm'
);
const safePositiveQuantity = z.number().refine(
  value => Number.isSafeInteger(value) && value > 0,
  'Số lượng phải là số nguyên an toàn dương'
);
const phoneSchema = z.string().trim().regex(/^[0-9]{10}$/, 'Số điện thoại phải gồm đúng 10 chữ số ASCII');

export const rentalRequestShippingAddressSchema = z.object({
  receiverName: z.string().trim().min(1, 'Tên người nhận không được để trống'),
  phone: phoneSchema,
  street: z.string().trim().min(1, 'Địa chỉ đường không được để trống'),
  provinceId: z.number().int().positive('Mã tỉnh không hợp lệ'),
  wardCode: z.string().trim().min(1, 'Mã phường/xã không hợp lệ'),
  city: z.string().trim().optional(),
  ward: z.string().trim().optional(),
  district: z.string().trim().optional(),
  districtId: z.number().int().nullish(),
  isNewAddress: z.boolean().optional(),
}).strict();

const rentalRequestItemSchema = z.object({
  variantId: objectIdSchema,
  quantity: safePositiveQuantity,
  note: z.string().max(500).optional(),
}).strict();

const calendarDate = z.string().refine(value => parseCalendarDate(value) !== null, {
  message: 'Ngày không hợp lệ',
});

const rentalRequestShape = {
  requestKey: z.string().trim().min(1),
  expectedTotalAmount: safeNonNegativeInteger,
  paymentConfirmed: z.literal(true),
  deliveryRiskAccepted: z.boolean().default(false),
  locationId: objectIdSchema,
  startDate: calendarDate,
  dueDate: calendarDate,
  items: z.array(rentalRequestItemSchema).min(1),
  shippingAddress: rentalRequestShippingAddressSchema,
  note: z.string().max(500).nullish(),
};

export const createRentalRequestStructureSchema = z.object(rentalRequestShape).strict();

export const createRentalRequestSchema = createRentalRequestStructureSchema.superRefine((payload, ctx) => {
  const start = parseCalendarDate(payload.startDate);
  const due = parseCalendarDate(payload.dueDate);
  const today = parseCalendarDate(formatLocalDateString(new Date()));
  if (start && today && start < today) {
    ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'Ngày nhận không được ở quá khứ' });
  }
  if (start && due && due < start) {
    ctx.addIssue({ code: 'custom', path: ['dueDate'], message: 'Ngày trả phải sau hoặc bằng ngày nhận' });
  }
  if (start && due && due >= start && computeCalendarRentalDays(payload.startDate, payload.dueDate) > 30) {
    ctx.addIssue({ code: 'custom', path: ['dueDate'], message: 'Thời gian thuê tối đa 30 ngày' });
  }
});

export const createRentalRequestInputSchema = createRentalRequestSchema;
export const rentalRequestItemInputSchema = rentalRequestItemSchema;
export const rentalRequestPayloadSchema = createRentalRequestSchema;

export const checkRentalRequestSchema = z.object({
  locationId: objectIdSchema,
  includeAlternatives: z.boolean().optional(),
  groups: z.array(z.object({
    startDate: calendarDate,
    dueDate: calendarDate,
    items: z.array(rentalRequestItemSchema).min(1),
  }).strict()).min(1),
  customerPosition: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).strict().optional(),
}).strict().superRefine((payload, ctx) => {
  for (const [index, group] of payload.groups.entries()) {
    const start = parseCalendarDate(group.startDate);
    const due = parseCalendarDate(group.dueDate);
    if (start && due && (due < start || computeCalendarRentalDays(group.startDate, group.dueDate) > 30)) {
      ctx.addIssue({ code: 'custom', path: ['groups', index, 'dueDate'], message: 'Kỳ thuê phải theo thứ tự ngày và tối đa 30 ngày' });
    }
  }
});
