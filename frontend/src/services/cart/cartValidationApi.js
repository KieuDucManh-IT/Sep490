import api from '../api';

/**
 * Quote / pre-checkout validation via Native Fetch (Zero-Axios).
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-019
 * @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-020
 * @ears .sdd/features/shopping-cart/SPEC.md#NFR-TECH-01
 */
export const validateCart = (payload, config = {}) => api.post('/cart/validate', payload, config);
