import React, { useState } from 'react';
import { linkSalesInventory } from '../../services/salesOrderApi';

export default function SalesInventoryFields({ orderId, data, busy, run, readOnly = false }) {
  const [codes, setCodes] = useState({});
  if (!data) return null;

  const details = data.physicalDetails || [];
  const items = data.physicalItems || [];
  const canSelect = !readOnly && data.canSelectInventory && !items.length;
  const assignments = details.map(detail => ({
    detailId: detail.detailId,
    itemCodes: (codes[detail.detailId] || '').split(',').map(code => code.trim()).filter(Boolean),
  }));
  const allCodes = assignments.flatMap(row => row.itemCodes);
  const duplicate = new Set(allCodes).size !== allCodes.length;
  const complete = details.length > 0 && assignments.every((row, index) =>
    row.itemCodes.length === details[index].quantity);

  return (
    <section className="border rounded p-3 mb-3">
      <h6>Hiện vật của đơn bán</h6>
      {canSelect ? (
        <>
          <p>Nhập itemCode của từng hiện vật đã đóng cho khách, ngăn cách bằng dấu phẩy. Dùng mã hiện vật trong kho, không dùng SKU.</p>
          {details.map(detail => (
            <label key={detail.detailId} className="d-block mb-2">
              {detail.name} · {detail.sku} — {detail.quantity} hiện vật
              <input
                className="form-control"
                value={codes[detail.detailId] || ''}
                placeholder="Nhập itemCode"
                disabled={busy}
                onChange={event => setCodes(previous => ({ ...previous, [detail.detailId]: event.target.value }))}
              />
            </label>
          ))}
          {duplicate && <p role="alert" className="text-danger">Mã hiện vật bị trùng trong đơn.</p>}
          {!complete && <p className="small text-muted">Nhập đủ số lượng hiện vật cho từng dòng sản phẩm.</p>}
          <button
            type="button"
            className="btn btn-outline-primary"
            disabled={busy || duplicate || !complete}
            onClick={() => run(() => linkSalesInventory(orderId, assignments))}
          >
            Xác nhận đúng hiện vật
          </button>
        </>
      ) : items.length ? (
        details.map(detail => (
          <div key={detail.detailId} className="mb-2">
            {detail.name} · {detail.sku}:{' '}
            {items.filter(item => String(item.detailId) === String(detail.detailId))
              .map(item => item.itemCode).join(', ')}
          </div>
        ))
      ) : <p>Chưa xác nhận hiện vật cho đơn bán.</p>}
      {data.inventoryReady && <p role="status" className="text-success mb-0">Đã xác nhận đủ hiện vật.</p>}
      {!canSelect && data.inventoryError && <p role="alert" className="text-danger mb-0">{data.inventoryError}</p>}
    </section>
  );
}
