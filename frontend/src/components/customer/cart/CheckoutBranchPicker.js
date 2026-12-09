import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import productService from '../../../services/productService';
import { getShopsListApi } from '../../../services/shopApi';
import { pendingCheckout, acknowledgeCheckoutHistory, uncertainMessage } from '../../../services/cart/checkoutFlow';
import { ORDER_TYPES } from '../../../services/cart/cartTypes';
import { variantStock } from '../../../services/cart/productSelection';
import { useCartStore } from '../../../stores/useCartStore';

const isRentalItem = (item) => item?.orderType === ORDER_TYPES.RENTAL || item?.orderType === 'rental';
const EMPTY_ITEMS = [];
const normalizeActiveBranch = (shop) => {
  const locationId = shop?.availability?.locationId || shop?.locationId;
  if (!locationId || !/^[0-9a-fA-F]{24}$/.test(String(locationId))) return null;
  if (String(shop.status || '').toUpperCase() !== 'ACTIVE' || shop.isDeleted === true) return null;
  if (String(shop.type || '').toLowerCase() === 'warehouse') return null;
  return {
    locationId: String(locationId),
    name: String(shop.name || 'Chi nhánh'),
    address: String(shop.address || [shop.ward, shop.city].filter(Boolean).join(', ') || ''),
  };
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032 */
export const loadRentalCheckoutBranches = async (productId) => {
  if (!productId) return [];
  const response = await getShopsListApi({ status: 'ACTIVE', limit: 100, productId: String(productId) });
  if (response?.success === false) {
    throw new Error(response.message || 'Không thể tải danh sách chi nhánh đang hoạt động.');
  }
  if (response?.success !== true || !Array.isArray(response.data)) return [];
  return response.data.map(normalizeActiveBranch).filter(Boolean);
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032 */
export const loadSaleCheckoutBranches = async (item) => {
  const response = await productService.getProductById(item.productId);
  const product = response?.data;
  if (!product?.variants?.some(v => String(v._id) === String(item.variantId))) {
    throw new Error('Biến thể không còn khả dụng. Vui lòng chọn lại sản phẩm từ trang chi tiết.');
  }
  return (product.branches || []).filter(branch => (variantStock(branch, item.variantId) ?? 0) >= item.quantity);
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-025 */
export const loadRentalSelectionBranches = async (items) => {
  const firstProductId = items.find(item => isRentalItem(item) && item?.productId)?.productId;
  return loadRentalCheckoutBranches(firstProductId);
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032 */
export const loadSaleSelectionBranches = async (_items, item) => {
  if (!item) return [];
  return loadSaleCheckoutBranches(item);
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-025
 * Keep sale-checkout's per-line branch selection/stock behavior; rental checkout uses one active branch for the snapshot.
 */
export const loadCheckoutBranches = async (items, item) =>
  isRentalItem(item) ? loadRentalSelectionBranches(items) : loadSaleSelectionBranches(items, item);

/** Branch changes always require explicit customer selection; never repair a variant silently. */
export default function CheckoutBranchPicker({ items = EMPTY_ITEMS, disabled = false, onBranchChange, selectedBranch = null }) {
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const [, refresh] = useState(0);
  const isRentalCheckout = items.length > 0 && items.every(isRentalItem);
  const open = async (item) => {
    const token = ++request.current;
    setError(''); setSelection({ item, branches: null });
    try {
      const branches = await loadCheckoutBranches(items, item);
      if (token === request.current) setSelection({ item, branches });
    } catch (e) { if (token === request.current) { setSelection(null); setError(e.message); } }
  };

  const applySelection = (branch) => {
    const selected = {
      locationId: String(branch.locationId),
      name: String(branch.name || 'Chi nhánh'),
      address: String(branch.address || ''),
    };
    if (isRentalCheckout) {
      onBranchChange?.(selected);
    } else {
      useCartStore.getState().updateItemBranch(selection.item.cartItemId, selected);
    }
    setSelection(null);
  };

  return <section className="cart-branch-picker" aria-label="Chi nhánh nhận đơn">
    {pendingCheckout(items) && <div role="alert">
      <p>{uncertainMessage}</p>
      <Link to="/rental-orders" target="_blank" rel="noopener noreferrer">Mở lịch sử đơn hàng</Link>
      {!isRentalCheckout && <button type="button" disabled={disabled} onClick={() => {
        acknowledgeCheckoutHistory(items); refresh(value => value + 1);
      }}>Tôi đã kiểm tra lịch sử và chưa có đơn, cho phép đặt lại</button>}
    </div>}
    {isRentalCheckout ? (
      <div>
        <span>Chi nhánh nhận đơn: {selectedBranch?.name || 'Chưa chọn chi nhánh'}</span>
        <button type="button" disabled={disabled} onClick={() => open(items[0])}>Chọn / đổi chi nhánh</button>
      </div>
    ) : items.map(item => <div key={item.cartItemId}>
      <span>{item.name} ({item.size} / {item.color}): {item.selectedBranch?.name || 'Chưa chọn chi nhánh'}</span>
      <button type="button" disabled={disabled} onClick={() => open(item)}>Chọn / đổi chi nhánh</button>
    </div>)}
    {selection && <div>
      <label>Chi nhánh cho {isRentalCheckout ? 'đơn thuê' : selection.item.name}
        <select value="" disabled={disabled || !selection.branches} onChange={e => {
          const branch = selection.branches.find(b => String(b.locationId) === e.target.value);
          if (branch) applySelection(branch);
        }}>
          <option value="">{selection.branches ? 'Chọn chi nhánh' : 'Đang tải chi nhánh...'}</option>
          {(selection.branches || []).map(b => (
            <option value={String(b.locationId)} key={String(b.locationId)}>
              {b.name}{isRentalCheckout ? '' : ` — còn ${variantStock(b, selection.item.variantId)}`}
            </option>
          ))}
        </select>
      </label>
      {selection.branches?.length === 0 && <p>{isRentalCheckout ? 'Không có chi nhánh đang hoạt động.' : 'Không có chi nhánh đủ số lượng cho biến thể này.'}</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
