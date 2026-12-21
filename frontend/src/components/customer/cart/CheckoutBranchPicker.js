import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getShopsListApi } from '../../../services/shopApi';
import { getSaleCheckoutBranches } from '../../../services/salesOrderApi';
import { pendingCheckout, uncertainMessage, groupCheckoutItems, rentalAssessmentGroups } from '../../../services/cart/checkoutFlow';
import { checkRentalRequestApi } from '../../../services/rentalRequestApi';
import { ORDER_TYPES } from '../../../services/cart/cartTypes';
import { getUserLocation } from '../../../utils/userLocation';
import { calculateHaversineDistanceKm, formatDistanceLabel } from '../../../utils/geoUtils';

/**
 * Kiểm tra một mục trong giỏ hàng có thuộc loại đơn thuê trang phục hay không.
 */
const isRentalItem = (item) => item?.orderType === ORDER_TYPES.RENTAL || item?.orderType === 'rental';
const EMPTY_ITEMS = [];
/**
 * Lọc và chuẩn hóa thông tin chi nhánh đang hoạt động kèm khoảng cách GPS nếu có tọa độ chính xác.
 */
const normalizeActiveBranch = (shop, position) => {
  const locationId = shop?.availability?.locationId || shop?.locationId;
  if (!locationId || !/^[0-9a-fA-F]{24}$/.test(String(locationId))) return null;
  if (String(shop.status || '').toUpperCase() !== 'ACTIVE' || shop.isDeleted === true) return null;
  if (String(shop.type || '').toLowerCase() === 'warehouse') return null;
  return {
    locationId: String(locationId),
    name: String(shop.name || 'Chi nhánh'),
    address: String(shop.address || [shop.ward, shop.city].filter(Boolean).join(', ') || ''),
    distanceKm: position?.isExactGps ? calculateHaversineDistanceKm(position.latitude, position.longitude, shop.latitude, shop.longitude) : null,
  };
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-032 */
/**
 * Tải danh sách các chi nhánh đang hoạt động theo sản phẩm và sắp xếp tăng dần theo khoảng cách.
 */
export const loadRentalCheckoutBranches = async (productId) => {
  if (!productId) return [];
  const response = await getShopsListApi({ status: 'ACTIVE', limit: 100, productId: String(productId) });
  if (response?.success === false) {
    throw new Error(response.message || 'Không thể tải danh sách chi nhánh đang hoạt động.');
  }
  if (response?.success !== true || !Array.isArray(response.data)) return [];
  const position = getUserLocation();
  return response.data.map(shop => normalizeActiveBranch(shop, position)).filter(Boolean)
    .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
};

/** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-025 */
/**
 * Tải các chi nhánh khả dụng và kiểm tra khả năng đáp ứng đơn thuê để xếp ưu tiên chi nhánh đủ hàng.
 */
export const loadRentalSelectionBranches = async (items) => {
  const firstProductId = items.find(item => isRentalItem(item) && item?.productId)?.productId;
  const branches = await loadRentalCheckoutBranches(firstProductId);
  if (!branches.length) return branches;
  const locationId = branches[0].locationId;
  try {
    const groups = rentalAssessmentGroups(groupCheckoutItems(items.filter(isRentalItem), true, { locationId }));
    const response = await checkRentalRequestApi({ locationId, groups, includeAlternatives: true });
    const data = response?.data;
    if (!response?.success || !Array.isArray(data?.suggestions) || data.groups?.length !== groups.length ||
        !data.groups.every(group => typeof group.branchEnough === 'boolean')) return branches;
    const enough = new Set(data.suggestions.map(branch => branch.locationId));
    if (data.groups.every(group => group.branchEnough)) enough.add(locationId);
    return branches.map(branch => ({ ...branch, enough: enough.has(branch.locationId) }))
      .sort((a, b) => Number(b.enough) - Number(a.enough));
  } catch {
    return branches;
  }
};

const saleLabels = { none: 'Đủ toàn bộ đơn', consolidation: 'Cần gom hàng', replenishment: 'Chờ bổ sung hàng' };

/**
 * Gọi API lấy và kiểm tra tính hợp lệ danh sách chi nhánh tiếp nhận đơn mua theo khu vực và tồn kho.
 */
async function loadSaleBranches(items, area) {
  const { latitude, longitude, isExactGps } = getUserLocation();
  const response = await getSaleCheckoutBranches({
    items: items.map(({ variantId, quantity }) => ({ variantId, quantity })),
    area: { ...area, ...(isExactGps === true && { latitude, longitude }) },
  });
  const branches = response?.data?.branches;
  if (!response?.success || !Array.isArray(branches) || branches.some(branch =>
    !/^[a-f0-9]{24}$/i.test(branch?.locationId) || !branch.name || !Object.hasOwn(saleLabels, branch.waitLevel))) {
    throw new Error('Chưa kiểm tra được khả năng đáp ứng. Vui lòng thử lại.');
  }
  return branches;
}

/**
 * Trả về câu gợi ý chọn chi nhánh dựa trên mức độ đủ hàng cho đơn mua hoặc kỳ thuê.
 */
function branchHint(first, sale) {
  if (sale) return first.waitLevel === 'none' ? 'Ưu tiên chi nhánh đủ toàn bộ đơn mua. Bạn có thể chọn nơi khác.'
    : 'Chưa có chi nhánh nào đủ toàn bộ đơn mua. Bạn vẫn có thể chọn nơi tiếp nhận.';
  if (first.enough === undefined) return 'Chưa kiểm tra được khả năng đáp ứng theo kỳ thuê.';
  return first.enough ? 'Ưu tiên chi nhánh đủ toàn bộ đơn trong kỳ thuê.'
    : 'Chưa có chi nhánh nào đủ toàn bộ đơn trong kỳ thuê. Bạn vẫn có thể chọn nơi tiếp nhận.';
}

/** Branch changes always require explicit customer selection; never repair a variant silently. */
export default function CheckoutBranchPicker({ items = EMPTY_ITEMS, disabled = false, onBranchChange, selectedBranch = null, saleArea }) {
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const sale = items.length > 0 && items.every(item => item.orderType === ORDER_TYPES.SALE);
  if (!items.length || (!sale && !items.every(isRentalItem))) return null;
  /**
   * Tải danh sách chi nhánh phù hợp với giỏ mua hoặc thuê và mở khung chọn chi nhánh.
   */
  const open = async () => {
    const token = ++request.current;
    setError(''); setSelection({ branches: null });
    try {
      const branches = sale ? await loadSaleBranches(items, saleArea) : await loadRentalSelectionBranches(items);
      if (token === request.current) setSelection({ branches });
    } catch (e) { if (token === request.current) { setSelection(null); setError(e.message); } }
  };

  /**
   * Chuẩn hóa thông tin chi nhánh được chọn, truyền về component cha và đóng danh sách chọn chi nhánh.
   */
  const applySelection = (branch) => {
    const selected = {
      locationId: String(branch.locationId),
      name: String(branch.name || 'Chi nhánh'),
      address: String(branch.address || ''),
      ...(branch.distanceKm != null ? { distanceKm: branch.distanceKm } : {}),
    };
    onBranchChange?.(selected);
    setSelection(null);
  };

  return <section className={sale ? 'cart-branch-picker cart-branch-picker--sale' : 'cart-branch-picker'} aria-label="Chi nhánh nhận đơn">
    {pendingCheckout(items) && <div role="alert">
      <p>{uncertainMessage}</p>
      <Link to="/rental-orders" target="_blank" rel="noopener noreferrer">Mở lịch sử đơn hàng</Link>
    </div>}
      <div className={sale ? 'cart-branch-picker__sale' : 'cart-branch-picker__rental'}>
        <div className="cart-branch-picker__details">
          <strong>{selectedBranch?.name || 'Chưa chọn chi nhánh'}</strong>
          {selectedBranch?.address && <span>{selectedBranch.address}</span>}
          {selectedBranch?.distanceKm != null && <span>Cách bạn khoảng {formatDistanceLabel(selectedBranch.distanceKm)} (đường chim bay)</span>}
        </div>
        <button type="button" disabled={disabled} onClick={open}>Chọn / đổi chi nhánh</button>
      </div>
    {selection && <div className="cart-branch-picker__selection">
      {selection.branches?.length > 0 && <p className="cart-branch-picker__hint">{branchHint(selection.branches[0], sale)}</p>}
      <label>{sale ? 'Chi nhánh cho đơn mua' : 'Chi nhánh cho đơn thuê'}
        <select value="" disabled={disabled || !selection.branches} onChange={e => {
          const branch = selection.branches.find(b => String(b.locationId) === e.target.value);
          if (branch) applySelection(branch);
        }}>
          <option value="">{selection.branches ? 'Chọn chi nhánh' : 'Đang tải chi nhánh...'}</option>
          {(selection.branches || []).map(b => (
            <option value={String(b.locationId)} key={String(b.locationId)}>
              {b.name}{sale && ` — ${saleLabels[b.waitLevel]}`}{b.enough === true && ' — Đủ toàn bộ đơn'}{b.enough === false && ' — Chưa đủ tại chi nhánh'}{b.distanceKm != null ? ` — khoảng ${formatDistanceLabel(b.distanceKm)}` : ' — chưa có khoảng cách'}
            </option>
          ))}
        </select>
      </label>
      {selection.branches?.length === 0 && <p>Không có chi nhánh đang hoạt động.</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
