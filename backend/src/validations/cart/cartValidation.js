import { z } from 'zod';
import { parseCalendarDate } from '../sale&rental/rentalOrderValidation.js';

const id = z.string().regex(/^[a-fA-F0-9]{24}$/);
const base = { cartItemId: z.string().max(200).optional(), productId: id.optional(), variantId: id };
const price = z.number().finite().min(0).optional();

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-027 */
export const cartValidateSaleItemSchema = z.object({
  ...base,
  quantity: z.number().int().min(1).max(500),
  clientSalePrice: price,
});

/**
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-019
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-022
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-027
 */
export const cartValidateRentalItemSchema = z.object({
  ...base,
  quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => Boolean(parseCalendarDate(v))),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => Boolean(parseCalendarDate(v))),
  clientRentalPricePerDay: price,
  clientDepositPerUnit: price,
});

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-019 */
export const validateCartSchema = z.object({
  locationId: id.nullish(),
  rentalItems: z.array(cartValidateRentalItemSchema).max(50).default([]),
  saleItems: z.array(cartValidateSaleItemSchema).max(50).default([]),
}).refine((v) => v.rentalItems.length + v.saleItems.length > 0, 'Giỏ hàng phải có ít nhất 1 sản phẩm.')
  .refine((v) => v.rentalItems.length + v.saleItems.length <= 50, 'Giỏ hàng tối đa 50 dòng.')
  .refine((v) => v.saleItems.reduce((sum, row) => sum + row.quantity, 0) <= 500, 'Một đơn mua tối đa 500 sản phẩm.');
