import React from 'react';
import { Button, Modal } from 'react-bootstrap';
import { Eye, ListTree } from 'lucide-react';
import { EmptyState, TableLoadingRows } from '../../../components/warehouse';

const number = (value) => Number(value || 0).toLocaleString('vi-VN');
const QUANTITY_FIELDS = ['quantityOnHand', 'quantityAvailable', 'quantityReserved', 'quantityUnavailable',
  'quantityRenting', 'quantityOverdue'];
const emptyQuantities = () => Object.fromEntries(QUANTITY_FIELDS.map((field) => [field, 0]));
const addQuantities = (target, source) => {
  for (const field of QUANTITY_FIELDS) target[field] += Number(source[field]) || 0;
};

/** Thẻ số liệu đầu trang. Tồn chỉ tính hàng đang ở kho, hàng cho thuê đếm riêng. */
export function summaryCards(summary = {}, { firstLabel = 'Tồn trong kho' } = {}) {
  const overdue = Number(summary.totalOverdue) || 0;
  return [
    { key: 'onHand', label: firstLabel, value: summary.totalOnHand, unit: 'cái', hint: 'Không gồm hàng đang cho thuê' },
    { key: 'available', label: 'Có thể sử dụng', value: summary.totalAvailable, unit: 'cái' },
    { key: 'reserved', label: 'Đang giữ chỗ', value: summary.totalReserved, unit: 'cái' },
    { key: 'unavailable', label: 'Không khả dụng', value: summary.totalUnavailable, unit: 'cái' },
    { key: 'renting', label: 'Đang cho thuê', value: summary.totalRenting, unit: 'cái', hint: 'Hàng đang ở chỗ khách' },
    { key: 'overdue', label: 'Trong đó quá hạn trả', value: summary.totalOverdue, unit: 'cái', tone: overdue > 0 ? 'danger' : 'default' },
  ];
}

/**
 * Gom các dòng báo cáo (biến thể theo kho / kệ) thành danh sách sản phẩm.
 * Mỗi sản phẩm có danh sách biến thể theo từng kho / cửa hàng (cộng dồn mọi kệ).
 */
export function groupByProduct(rows = []) {
  const products = new Map();
  for (const row of rows) {
    const productKey = String(row.productId || row.productCode || row.productName);
    if (!products.has(productKey)) {
      products.set(productKey, {
        key: productKey,
        productId: row.productId,
        productName: row.productName,
        productCode: row.productCode,
        categoryName: row.categoryName,
        variants: new Map(),
        ...emptyQuantities(),
      });
    }
    const product = products.get(productKey);
    addQuantities(product, row);
    const variantKey = `${row.variantId}:${row.locationId}`;
    if (!product.variants.has(variantKey)) {
      product.variants.set(variantKey, {
        key: variantKey,
        variantId: row.variantId,
        productId: row.productId,
        productName: row.productName,
        productCode: row.productCode,
        sku: row.sku,
        size: row.size,
        color: row.color,
        locationId: row.locationId,
        locationCode: row.locationCode,
        locationName: row.locationName,
        ...emptyQuantities(),
      });
    }
    addQuantities(product.variants.get(variantKey), row);
  }
  return [...products.values()]
    .map((product) => ({
      ...product,
      variants: [...product.variants.values()].sort((a, b) =>
        `${a.sku} ${a.locationCode}`.localeCompare(`${b.sku} ${b.locationCode}`, 'vi')),
      variantCount: new Set([...product.variants.values()].map((variant) => String(variant.variantId))).size,
    }))
    .sort((a, b) => String(a.productName).localeCompare(String(b.productName), 'vi'));
}

/** Sản phẩm khớp từ khóa: tên, mã, loại, SKU / size / màu của biến thể, kho. */
export function productMatches(product, query) {
  if (!query) return true;
  const text = [
    product.productName, product.productCode, product.categoryName,
    ...product.variants.flatMap((variant) => [variant.sku, variant.size, variant.color, variant.locationCode, variant.locationName]),
  ].join(' ');
  return text.toLowerCase().includes(query.toLowerCase());
}

/** Ghi chú cách đọc số tồn, hiện ngay trên bảng. */
export function StockLegend() {
  return <p className="wm-stock-legend">
    <strong>Tồn trong kho</strong> = Có thể sử dụng + Đang giữ + Không khả dụng.
    Hàng <strong>đang cho thuê</strong> nằm ở chỗ khách nên không tính vào tồn.
  </p>;
}

const QUANTITY_HEADERS = [
  <th key="onHand" className="wm-nowrap">Tồn trong kho<small className="d-block fw-normal">không gồm cho thuê</small></th>,
  <th key="available">Khả dụng</th>,
  <th key="reserved">Đang giữ</th>,
  <th key="unavailable">Không khả dụng</th>,
  <th key="renting">Đang cho thuê</th>,
];

function QuantityCells({ row }) {
  return <>
    <td className="wm-nowrap fw-semibold">{number(row.quantityOnHand)}</td>
    <td className="wm-nowrap">{number(row.quantityAvailable)}</td>
    <td className="wm-nowrap">{number(row.quantityReserved)}</td>
    <td className="wm-nowrap">{number(row.quantityUnavailable)}</td>
    <td className="wm-nowrap">{number(row.quantityRenting)}</td>
  </>;
}

/** Bảng tồn theo sản phẩm; bấm "Xem chi tiết" để mở danh sách biến thể. */
export default function InventoryReportTable({ products, loading, onShowDetail }) {
  return (
    <div className="wm-table-wrap">
      <table>
        <thead>
          <tr>
            <th>Sản phẩm</th>
            <th className="wm-nowrap">Số biến thể</th>
            {QUANTITY_HEADERS}
            <th />
          </tr>
        </thead>
        <tbody>
          {loading && <TableLoadingRows colSpan={8} />}
          {!loading && products.map((product) => (
            <tr key={product.key}>
              <td>
                <strong>{product.productName}</strong><br />
                <small>{[product.productCode, product.categoryName].filter(Boolean).join(' · ')}</small>
              </td>
              <td className="wm-nowrap">{product.variantCount}</td>
              <QuantityCells row={product} />
              <td>
                <button type="button" className="secondary wm-button-sm" onClick={() => onShowDetail(product)}>
                  <ListTree />Xem chi tiết
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Danh sách biến thể của một sản phẩm kèm số lượng; bấm "Xem món" để xem các mã hàng.
 * showLocation: báo cáo kho tổng có nhiều kho / cửa hàng nên hiện thêm cột kho.
 */
export function ProductStockModal({ product, showLocation = true, onShowItems, onClose }) {
  const colSpan = showLocation ? 8 : 7;
  return (
    <Modal show onHide={onClose} size="xl" centered scrollable>
      <Modal.Header closeButton>
        <div>
          <small className="text-muted">{[product.productCode, product.categoryName].filter(Boolean).join(' · ')}</small>
          <Modal.Title as="h5">{product.productName}</Modal.Title>
        </div>
      </Modal.Header>
      <Modal.Body>
        <StockLegend />
        <div className="wm-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Biến thể</th>
                {showLocation && <th>Kho / cửa hàng</th>}
                {QUANTITY_HEADERS}
                <th />
              </tr>
            </thead>
            <tbody>
              {product.variants.map((variant) => (
                <tr key={variant.key}>
                  <td>
                    <strong>{[variant.size && `Size ${variant.size}`, variant.color].filter(Boolean).join(' · ') || variant.sku}</strong>
                    <small className="d-block">{variant.sku}</small>
                  </td>
                  {showLocation && <td><strong>{variant.locationCode}</strong><br />{variant.locationName}</td>}
                  <QuantityCells row={variant} />
                  <td>
                    <button type="button" className="secondary wm-button-sm" onClick={() => onShowItems(variant)}>
                      <Eye />Xem món
                    </button>
                  </td>
                </tr>
              ))}
              {!product.variants.length && <tr><td colSpan={colSpan}><EmptyState title="Không có biến thể nào." /></td></tr>}
            </tbody>
          </table>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose}>Đóng</Button>
      </Modal.Footer>
    </Modal>
  );
}

/** Dữ liệu mở danh sách món của một biến thể tại một kho (mọi vị trí). */
export const itemsOfVariant = (variant, extra = {}) => ({
  ...variant,
  storageId: 'all',
  storagePath: 'Mọi vị trí',
  itemLevel: 'variant',
  ...extra,
});
