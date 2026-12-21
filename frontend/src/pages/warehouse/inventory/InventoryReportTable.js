import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { EmptyState, TableLoadingRows, clickableRow } from '../../../components/warehouse';

/**
 * Định dạng giá trị số lượng tồn kho theo chuẩn tiếng Việt
 */
const number = (value) => Number(value || 0).toLocaleString('vi-VN');
const QUANTITY_FIELDS = ['quantityOnHand', 'quantityAvailable', 'quantityReserved', 'quantityUnavailable',
  'quantityRenting'];
/**
 * Khởi tạo đối tượng chứa các trường số lượng tồn kho với giá trị ban đầu bằng 0
 */
const emptyQuantities = () => Object.fromEntries(QUANTITY_FIELDS.map((field) => [field, 0]));
/**
 * Cộng dồn các trường số lượng tồn kho từ dòng nguồn vào đối tượng đích
 */
const addQuantities = (target, source) => {
  for (const field of QUANTITY_FIELDS) target[field] += Number(source[field]) || 0;
};
const NO_STORAGE = 'Chưa gán vị trí';
const COL_SPAN = 7;

/** Thẻ số liệu đầu trang. Tồn chỉ tính hàng đang ở kho, hàng cho thuê đếm riêng. */
export function summaryCards(summary = {}, { firstLabel = 'Tồn trong kho' } = {}) {
  return [
    { key: 'onHand', label: firstLabel, value: summary.totalOnHand, unit: 'cái', hint: 'Không gồm hàng đang cho thuê' },
    { key: 'available', label: 'Có thể sử dụng', value: summary.totalAvailable, unit: 'cái' },
    { key: 'reserved', label: 'Đang giữ chỗ', value: summary.totalReserved, unit: 'cái' },
    { key: 'unavailable', label: 'Không khả dụng', value: summary.totalUnavailable, unit: 'cái' },
    { key: 'renting', label: 'Đang cho thuê', value: summary.totalRenting, unit: 'cái', hint: 'Hàng đang ở chỗ khách' },
  ];
}

/** Cộng số lượng các dòng đang xem, dùng cho dòng tổng theo bộ lọc. */
export function totalsOf(rows = []) {
  const total = emptyQuantities();
  for (const row of rows) addQuantities(total, row);
  return total;
}

/**
 * Tạo nhãn hiển thị kích cỡ và màu sắc của biến thể hoặc dùng SKU thay thế
 */
const variantLabel = (variant) =>
  [variant.size && `Size ${variant.size}`, variant.color].filter(Boolean).join(' · ') || variant.sku;

// Mã vị trí cuối của đường dẫn, ví dụ "A / A-01 / A-01-03" thành "A-01-03"
const shelfCode = (row) => (row.storageId ? String(row.storagePath || '').split(' / ').pop() : NO_STORAGE);

/** Dòng báo cáo khớp từ khóa: tên, mã, loại, SKU / size / màu, kho, vị trí. */
export function rowMatches(row, query) {
  if (!query) return true;
  const text = [row.productName, row.productCode, row.categoryName, row.sku, row.size, row.color,
    row.locationCode, row.locationName, row.storagePath].join(' ');
  return text.toLowerCase().includes(query.toLowerCase());
}

/**
 * Gom các dòng báo cáo (biến thể theo kho / kệ) thành danh sách sản phẩm.
 * Mỗi biến thể tính theo từng kho / cửa hàng, cộng dồn mọi kệ; places giữ số tồn trên từng kệ.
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
        places: new Map(),
        ...emptyQuantities(),
      });
    }
    const variant = product.variants.get(variantKey);
    addQuantities(variant, row);
    const onHand = Number(row.quantityOnHand) || 0;
    if (onHand > 0) {
      const code = shelfCode(row);
      variant.places.set(code, (variant.places.get(code) || 0) + onHand);
    }
  }
  return [...products.values()]
    .map((product) => ({
      ...product,
      variants: [...product.variants.values()]
        .map((variant) => ({
          ...variant,
          places: [...variant.places.entries()]
            .map(([code, quantity]) => ({ code, quantity }))
            .sort((a, b) => a.code.localeCompare(b.code, 'vi')),
        }))
        .sort((a, b) => `${a.sku} ${a.locationCode}`.localeCompare(`${b.sku} ${b.locationCode}`, 'vi')),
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

/** Hiển thị vị trí của một dòng: kho tổng chưa xếp kệ thì ghi rõ, cửa hàng không chia kệ. */
export const storageText = (row) => {
  if (row.storageId) return row.storagePath;
  return row.locationType === 'warehouse' ? NO_STORAGE : '—';
};

/**
 * Gom các dòng báo cáo thành dòng "sản phẩm tại một vị trí" (kho + kệ).
 * Mỗi dòng giữ danh sách biến thể của sản phẩm trên đúng vị trí đó.
 */
export function groupByProductAtStorage(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.locationId}:${row.storageId || 'none'}`;
    if (!groups.has(key)) groups.set(key, { rows: [], sample: row });
    groups.get(key).rows.push(row);
  }
  const result = [];
  for (const [key, group] of groups) {
    const { sample } = group;
    for (const product of groupByProduct(group.rows)) {
      result.push({
        ...product,
        key: `${key}:${product.key}`,
        locationId: sample.locationId,
        locationCode: sample.locationCode,
        locationName: sample.locationName,
        locationType: sample.locationType,
        storageId: sample.storageId || null,
        storagePath: sample.storagePath,
        storageLabel: storageText(sample),
      });
    }
  }
  // Theo kho, rồi vị trí ("Chưa gán vị trí" / "—" để cuối), rồi tên sản phẩm
  return result.sort((a, b) =>
    String(a.locationCode).localeCompare(String(b.locationCode), 'vi')
      || (!a.storageId) - (!b.storageId)
      || String(a.storagePath).localeCompare(String(b.storagePath), 'vi')
      || String(a.productName).localeCompare(String(b.productName), 'vi'));
}

/** Ghi chú cách đọc số tồn, hiện ngay trên bảng. */
export function StockLegend() {
  return <p className="wm-stock-legend">
    <strong>Tồn trong kho</strong> = Có thể sử dụng + Đang giữ + Không khả dụng.
    Hàng <strong>đang cho thuê</strong> nằm ở chỗ khách nên không tính vào tồn.
  </p>;
}

// Dòng tổng theo bộ lọc, nằm ngay dưới tiêu đề cột
function TotalRow({ totals, labelSpan, label = 'Tổng theo bộ lọc' }) {
  if (!totals) return null;
  return <tr className="wm-total-row">
    <th colSpan={labelSpan}>{label}</th>
    <QuantityCells row={totals} />
    <th />
  </tr>;
}

/**
 * Component hiển thị phần đầu bảng báo cáo tồn kho cùng dòng tổng số lượng
 */
function TableHead({ firstLabel, totals }) {
  return <thead>
    <tr>
      <th>{firstLabel}</th>
      <th className="wm-nowrap">Tồn trong kho<small className="d-block fw-normal">không gồm cho thuê</small></th>
      <th>Khả dụng</th>
      <th>Đang giữ</th>
      <th>Không khả dụng</th>
      <th>Đang cho thuê</th>
      <th />
    </tr>
    <TotalRow totals={totals} labelSpan={1} />
  </thead>;
}

/**
 * Component hiển thị các ô cột tồn trong kho, khả dụng, đang giữ, hỏng và đang thuê
 */
function QuantityCells({ row }) {
  return <>
    <td className="wm-nowrap fw-semibold">{number(row.quantityOnHand)}</td>
    <td className="wm-nowrap">{number(row.quantityAvailable)}</td>
    <td className="wm-nowrap">{number(row.quantityReserved)}</td>
    <td className="wm-nowrap">{number(row.quantityUnavailable)}</td>
    <td className="wm-nowrap">{number(row.quantityRenting)}</td>
  </>;
}

// Thụt lề theo cấp của dòng trong cây
const indent = (depth) => ({ paddingLeft: `${8 + depth * 22}px` });

/**
 * Component hiển thị biểu tượng mũi tên mở rộng hoặc thu gọn dòng trong bảng cây
 */
function Toggle({ open, label }) {
  return <span className="wm-toggle-button" aria-hidden="true" title={open ? `Thu gọn ${label}` : `Mở rộng ${label}`}>
    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
  </span>;
}

/**
 * Hook quản lý tập hợp các khóa dòng đang được mở rộng trong bảng báo cáo tồn kho
 */
function useExpanded() {
  const [expanded, setExpanded] = useState(() => new Set());
  /**
   * Đảo trạng thái mở rộng hoặc thu gọn cho một khóa dòng trong cây tồn kho
   */
  const toggle = (key) => setExpanded((old) => {
    const next = new Set(old);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return [expanded, toggle];
}

/**
 * Các dòng của một sản phẩm: dòng sản phẩm bấm được, mở ra các dòng biến thể kèm nút "Xem món".
 * showLocation: hiện kho / cửa hàng dưới tên biến thể; showPlaces: hiện số tồn trên từng kệ.
 */
function ProductRows({ product, depth, open, onToggle, showLocation, showPlaces, onShowItems }) {
  const label = product.productName;
  return <>
    <tr {...clickableRow(onToggle)} aria-expanded={open}>
      <td style={indent(depth)}>
        <span className="wm-tree-cell">
          <Toggle open={open} label={label} />
          <span>
            <strong>{label}</strong>
            <small className="d-block">
              {[product.productCode, product.categoryName, `${product.variantCount} biến thể`].filter(Boolean).join(' · ')}
            </small>
          </span>
        </span>
      </td>
      <QuantityCells row={product} />
      <td />
    </tr>
    {open && product.variants.map((variant) => (
      <tr key={variant.key} className="wm-tree-child-row">
        <td style={indent(depth + 1)}>
          <strong>{variantLabel(variant)}</strong>
          <small className="d-block">
            <span className="wm-code">{variant.sku}</span>{showLocation && variant.locationCode ? ` · ${variant.locationCode}` : ''}
          </small>
          {showPlaces && variant.places.some((place) => place.code !== NO_STORAGE) && <small className="d-block text-muted">
            {variant.places.map((place) => `${place.code}: ${number(place.quantity)}`).join(' · ')}
          </small>}
        </td>
        <QuantityCells row={variant} />
        <td>
          <button type="button" className="secondary wm-button-sm" onClick={() => onShowItems(variant)}>
            Xem món
          </button>
        </td>
      </tr>
    ))}
  </>;
}

/**
 * Bảng tồn theo sản phẩm: bấm dòng sản phẩm để mở các biến thể ngay bên dưới.
 * onShowItems(variant) mở danh sách mã hàng của biến thể tại một kho.
 */
export default function InventoryReportTable({
  products, loading, totals, showLocation = true, showPlaces = true, onShowItems,
}) {
  const [expanded, toggle] = useExpanded();
  return (
    <div className="wm-table-wrap">
      <table className="wm-tree-table">
        <TableHead firstLabel="Sản phẩm / biến thể" totals={totals} />
        <tbody>
          {loading && <TableLoadingRows colSpan={COL_SPAN} />}
          {!loading && products.map((product) => (
            <ProductRows key={product.key} product={product} depth={0} open={expanded.has(product.key)}
              onToggle={() => toggle(product.key)} showLocation={showLocation} showPlaces={showPlaces}
              onShowItems={onShowItems} />
          ))}
        </tbody>
      </table>
      {!loading && !products.length && <EmptyState title="Không có tồn kho phù hợp." />}
    </div>
  );
}

/**
 * Bảng tồn kho tổng: mỗi dòng là một sản phẩm tại một kho / vị trí.
 * Bấm dòng để mở các biến thể trên đúng vị trí đó; "Xem món" chỉ lấy món ở vị trí này.
 */
export function StorageProductTable({ rows, loading, totals, onShowItems }) {
  const [expanded, toggle] = useExpanded();
  const colSpan = 9;
  return (
    <div className="wm-table-wrap">
      <table className="wm-tree-table">
        <thead>
          <tr>
            <th>Kho / cửa hàng</th>
            <th>Vị trí</th>
            <th>Sản phẩm / biến thể</th>
            <th className="wm-nowrap">Tồn trong kho<small className="d-block fw-normal">không gồm cho thuê</small></th>
            <th>Khả dụng</th>
            <th>Đang giữ</th>
            <th>Không khả dụng</th>
            <th>Đang cho thuê</th>
            <th />
          </tr>
          <TotalRow totals={totals} labelSpan={3} />
        </thead>
        <tbody>
          {loading && <TableLoadingRows colSpan={colSpan} />}
          {!loading && rows.map((row) => {
            const open = expanded.has(row.key);
            return <React.Fragment key={row.key}>
              <tr {...clickableRow(() => toggle(row.key))} aria-expanded={open}>
                <td><strong>{row.locationCode}</strong><small className="d-block">{row.locationName}</small></td>
                <td className="wm-nowrap">{row.storageLabel}</td>
                <td>
                  <span className="wm-tree-cell">
                    <Toggle open={open} label={row.productName} />
                    <span>
                      <strong>{row.productName}</strong>
                      <small className="d-block">
                        {[row.productCode, row.categoryName, `${row.variantCount} biến thể`].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                  </span>
                </td>
                <QuantityCells row={row} />
                <td />
              </tr>
              {open && row.variants.map((variant) => (
                <tr key={variant.key} className="wm-tree-child-row">
                  <td />
                  <td />
                  <td style={indent(1)}>
                    <strong>{variantLabel(variant)}</strong>
                    <small className="d-block wm-code">{variant.sku}</small>
                  </td>
                  <QuantityCells row={variant} />
                  <td>
                    <button type="button" className="secondary wm-button-sm" onClick={() => onShowItems({
                      ...variant, itemLevel: 'variant', storageId: row.storageId, storagePath: row.storageLabel,
                    })}>
                      Xem món
                    </button>
                  </td>
                </tr>
              ))}
            </React.Fragment>;
          })}
        </tbody>
      </table>
      {!loading && !rows.length && <EmptyState title="Không có tồn kho phù hợp." />}
    </div>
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
