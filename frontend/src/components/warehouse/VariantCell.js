import React from 'react';
import { skuCoversSpec, variantSpec } from '../../constants/warehouseLabels';

/**
 * Ô biến thể trong bảng kho: dòng 1 tên sản phẩm (đậm), dòng 2 SKU kiểu chữ mã.
 * SKU chưa chứa size, màu (SKU nhập tay) thì hiện thêm size, màu cạnh SKU.
 * @param {object} props
 * @param {object} props.variant biến thể đã populate productId
 * @param {string} [props.productName] tên sản phẩm khi productId chưa populate
 * @param {string} [props.fallback] chữ hiện khi không có biến thể
 */
export default function VariantCell({ variant, productName, fallback = 'Mặt hàng' }) {
  if (!variant) return <span className="wm-variant-cell"><strong>{fallback}</strong></span>;
  const name = productName || variant.productId?.name || fallback;
  const spec = skuCoversSpec(variant) ? '' : variantSpec(variant);
  return <span className="wm-variant-cell">
    <strong>{name}</strong>
    {(variant.sku || spec) && <small>
      {variant.sku && <span className="wm-code">{variant.sku}</span>}
      {spec && <span>{variant.sku ? ' · ' : ''}{spec}</span>}
    </small>}
  </span>;
}
