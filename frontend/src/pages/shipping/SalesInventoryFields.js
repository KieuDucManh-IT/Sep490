import React, { useState, useEffect } from 'react';
import { linkSalesInventory } from '../../services/salesOrderApi';
import '../../styles/ShippingModal.css';

/**
 * Component hiển thị và cho phép gán hoặc đổi mã hiện vật thực tế của đơn hàng bán
 */
export default function SalesInventoryFields({ orderId, data, busy, run, readOnly = false }) {
  const [selectedByDetail, setSelectedByDetail] = useState({});
  const [filters, setFilters] = useState({});
  const [isEditing, setIsEditing] = useState(false);

  const details = data?.physicalDetails || [];
  const items = data?.physicalItems || [];
  const canModify = !readOnly && Boolean(data?.canSelectInventory);
  const showPicker = canModify && (!items.length || isEditing);

  // Khi dữ liệu đơn thay đổi hoặc đã lưu xong, thoát chế độ chỉnh sửa
  useEffect(() => {
    setIsEditing(false);
  }, [orderId, items.length]);

  if (!data) return null;

  /**
   * Lấy danh sách mã hiện vật đang được chọn cho một dòng chi tiết đơn bán
   */
  const getSelected = detailId => selectedByDetail[detailId] || [];

  /**
   * Chuẩn hóa và lưu danh sách mã hiện vật duy nhất theo từng dòng chi tiết đơn bán
   */
  const setDetailCodes = (detailId, nextCodes) => {
    const unique = [...new Set(nextCodes.map(c => c.trim()).filter(Boolean))];
    setSelectedByDetail(prev => ({ ...prev, [detailId]: unique }));
  };

  /**
   * Thêm hoặc bỏ chọn một mã hiện vật khỏi danh sách đã chọn của dòng chi tiết đơn bán
   */
  const toggleCode = (detailId, code) => {
    const current = getSelected(detailId);
    if (current.includes(code)) {
      setDetailCodes(detailId, current.filter(item => item !== code));
    } else {
      setDetailCodes(detailId, [...current, code]);
    }
  };

  /**
   * Tổng hợp danh sách mã hiện vật đang gán và khả dụng không trùng lặp cho dòng đơn bán
   */
  const getPoolForDetail = detail => {
    const currentAssigned = items
      .filter(item => String(item.detailId) === String(detail.detailId))
      .map(item => ({ itemId: item.itemId, itemCode: item.itemCode }));
    const available = detail.availableItems || [];
    const seen = new Set();
    const pool = [];
    for (const entry of [...currentAssigned, ...available]) {
      if (entry?.itemCode && !seen.has(entry.itemCode)) {
        seen.add(entry.itemCode);
        pool.push(entry);
      }
    }
    return pool;
  };

  /**
   * Nạp các mã hiện vật đã gán hiện tại vào bộ chọn và bật chế độ chỉnh sửa
   */
  const handleStartEdit = () => {
    const initial = {};
    for (const detail of details) {
      initial[detail.detailId] = items
        .filter(item => String(item.detailId) === String(detail.detailId))
        .map(item => item.itemCode);
    }
    setSelectedByDetail(initial);
    setFilters({});
    setIsEditing(true);
  };

  /**
   * Thoát chế độ chỉnh sửa mã hiện vật đơn bán và xóa từ khóa lọc đang nhập
   */
  const handleCancelEdit = () => {
    setIsEditing(false);
    setFilters({});
  };

  /**
   * Tự động chọn thêm hoặc cắt bớt mã hiện vật cho khớp đúng số lượng của dòng đơn bán
   */
  const handleQuickSelect = detail => {
    const current = getSelected(detail.detailId);
    const pool = getPoolForDetail(detail);
    if (current.length >= detail.quantity) {
      setDetailCodes(detail.detailId, current.slice(0, detail.quantity));
      return;
    }
    const existingSet = new Set(current);
    const needed = detail.quantity - current.length;
    const additions = pool
      .filter(item => !existingSet.has(item.itemCode))
      .slice(0, needed)
      .map(item => item.itemCode);
    setDetailCodes(detail.detailId, [...current, ...additions]);
  };

  /**
   * Chọn toàn bộ mã hiện vật khả dụng trong kho cho dòng chi tiết đơn bán
   */
  const handleSelectAllAvailable = detail => {
    const pool = getPoolForDetail(detail);
    setDetailCodes(detail.detailId, pool.map(item => item.itemCode));
  };

  /**
   * Xóa toàn bộ mã hiện vật đang chọn của một dòng chi tiết đơn bán
   */
  const handleClearDetail = detailId => {
    setDetailCodes(detailId, []);
  };

  const assignments = details.map(detail => ({
    detailId: detail.detailId,
    itemCodes: getSelected(detail.detailId),
  }));
  const allCodes = assignments.flatMap(row => row.itemCodes);
  const duplicate = new Set(allCodes).size !== allCodes.length;
  const complete = details.length > 0 && assignments.every((row, index) =>
    row.itemCodes.length === details[index].quantity);

  /**
   * Gửi danh sách mã hiện vật đã gán cho đơn bán lên API và tắt chế độ chỉnh sửa
   */
  const handleSubmit = () => {
    run(async () => {
      const res = await linkSalesInventory(orderId, assignments);
      setIsEditing(false);
      return res;
    });
  };

  return (
    <section className="border rounded p-3 mb-3 rr-inv-section">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <h6 className="mb-0">Hiện vật của đơn bán</h6>
        {canModify && items.length > 0 && !isEditing && (
          <button
            type="button"
            className="rr-inv-btn"
            disabled={busy}
            onClick={handleStartEdit}
          >
            Chỉnh sửa / Đổi mã
          </button>
        )}
      </div>

      {showPicker ? (
        <>
          <p className="text-muted small mb-3">
            {isEditing
              ? 'Bấm × để xóa mã đóng nhầm, sau đó tích thêm mã mới từ kho bên dưới rồi lưu thay đổi.'
              : 'Chọn đúng itemCode hiện vật đã đóng cho khách (bấm chọn nhanh hoặc tích từng mã bên dưới).'}
          </p>
          {details.map(detail => {
            const selected = getSelected(detail.detailId);
            const pool = getPoolForDetail(detail);
            const query = (filters[detail.detailId] || '').trim().toLowerCase();
            const filteredPool = query
              ? pool.filter(item => item.itemCode.toLowerCase().includes(query))
              : pool;
            const selectedSet = new Set(selected);
            const countExact = selected.length === detail.quantity;
            const countOver = selected.length > detail.quantity;

            return (
              <div key={detail.detailId} className="rr-inv-card mb-3">
                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                  <div>
                    <strong>{detail.name}</strong>
                    {detail.sku ? <span className="text-muted"> · {detail.sku}</span> : null}
                  </div>
                  <span
                    className={`rr-inv-count ${
                      countExact ? 'is-ready' : countOver ? 'is-over' : ''
                    }`}
                  >
                    Đã chọn: {selected.length} / {detail.quantity}
                  </span>
                </div>

                {selected.length > 0 && (
                  <div className="rr-inv-selected-box" aria-label="Danh sách mã đang chọn">
                    {selected.map(code => (
                      <span key={code} className="rr-inv-selected-tag">
                        <span>{code}</span>
                        <button
                          type="button"
                          className="rr-inv-remove"
                          aria-label={`Xóa mã ${code}`}
                          title={`Xóa ${code}`}
                          disabled={busy}
                          onClick={() => toggleCode(detail.detailId, code)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {pool.length > 0 ? (
                  <>
                    <div className="rr-inv-toolbar">
                      <button
                        type="button"
                        className="rr-inv-btn rr-inv-btn-primary"
                        disabled={busy}
                        onClick={() => handleQuickSelect(detail)}
                      >
                        Chọn nhanh đủ {detail.quantity} mã
                      </button>
                      {pool.length <= detail.quantity && (
                        <button
                          type="button"
                          className="rr-inv-btn"
                          disabled={busy}
                          onClick={() => handleSelectAllAvailable(detail)}
                        >
                          Tích hết ({pool.length})
                        </button>
                      )}
                      {selected.length > 0 && (
                        <button
                          type="button"
                          className="rr-inv-btn"
                          disabled={busy}
                          onClick={() => handleClearDetail(detail.detailId)}
                        >
                          Bỏ chọn tất cả
                        </button>
                      )}
                      <input
                        type="search"
                        className="form-control rr-inv-search"
                        placeholder="Lọc nhanh itemCode..."
                        disabled={busy}
                        value={filters[detail.detailId] || ''}
                        onChange={event =>
                          setFilters(prev => ({ ...prev, [detail.detailId]: event.target.value }))
                        }
                      />
                    </div>

                    <div className="rr-inv-grid">
                      {filteredPool.length > 0 ? (
                        filteredPool.map(item => {
                          const checked = selectedSet.has(item.itemCode);
                          return (
                            <label
                              key={item.itemId || item.itemCode}
                              className={`rr-inv-chip ${checked ? 'is-checked' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy}
                                onChange={() => toggleCode(detail.detailId, item.itemCode)}
                              />
                              <span title={item.itemCode}>{item.itemCode}</span>
                            </label>
                          );
                        })
                      ) : (
                        <span className="small text-muted">Không có mã nào khớp từ khóa lọc.</span>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="small text-muted mb-0">
                    Không có hiện vật khả dụng trong kho chi nhánh cho sản phẩm này.
                  </p>
                )}

                {countOver && (
                  <p className="small text-danger mt-1 mb-0">
                    Đang chọn thừa {selected.length - detail.quantity} mã, vui lòng bấm × để bỏ bớt.
                  </p>
                )}
              </div>
            );
          })}
          {duplicate && <p role="alert" className="text-danger">Mã hiện vật bị trùng trong đơn.</p>}
          {!complete && <p className="small text-muted">Chọn đủ số lượng hiện vật cho từng dòng sản phẩm.</p>}
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="rr-inv-btn rr-inv-btn-submit"
              disabled={busy || duplicate || !complete}
              onClick={handleSubmit}
            >
              {isEditing ? 'Lưu thay đổi hiện vật' : 'Xác nhận đúng hiện vật'}
            </button>
            {isEditing && (
              <button
                type="button"
                className="rr-inv-btn"
                disabled={busy}
                onClick={handleCancelEdit}
              >
                Hủy
              </button>
            )}
          </div>
        </>
      ) : items.length ? (
        details.map(detail => {
          const detailItems = items.filter(
            item => String(item.detailId) === String(detail.detailId)
          );
          const query = (filters[detail.detailId] || '').trim().toLowerCase();
          const filteredItems = query
            ? detailItems.filter(item =>
                String(item.itemCode || '').toLowerCase().includes(query)
              )
            : detailItems;

          return (
            <div key={detail.detailId} className="rr-inv-card mb-3">
              <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                <div>
                  <strong>{detail.name}</strong>
                  {detail.sku ? <span className="text-muted"> · {detail.sku}</span> : null}
                </div>
                <span className="rr-inv-count is-ready">
                  {detailItems.length} / {detail.quantity} hiện vật
                </span>
              </div>

              {detailItems.length > 8 && (
                <div className="rr-inv-toolbar">
                  <input
                    type="search"
                    className="form-control rr-inv-search"
                    style={{ marginLeft: 0, maxWidth: 280 }}
                    placeholder="Tìm itemCode đã chọn..."
                    value={filters[detail.detailId] || ''}
                    onChange={event =>
                      setFilters(prev => ({ ...prev, [detail.detailId]: event.target.value }))
                    }
                  />
                </div>
              )}

              <div className="rr-inv-grid">
                {filteredItems.length > 0 ? (
                  filteredItems.map(item => (
                    <div
                      key={item.itemId || item.itemCode}
                      className="rr-inv-chip is-checked"
                      style={{ cursor: 'default' }}
                    >
                      <span aria-hidden="true">✓</span>
                      <span title={item.itemCode}>{item.itemCode}</span>
                    </div>
                  ))
                ) : (
                  <span className="small text-muted">Không có mã nào khớp từ khóa tìm kiếm.</span>
                )}
              </div>
            </div>
          );
        })
      ) : <p>Chưa xác nhận hiện vật cho đơn bán.</p>}
      {data.inventoryReady && !isEditing && <p role="status" className="text-success mb-0">Đã xác nhận đủ hiện vật.</p>}
      {!showPicker && data.inventoryError && <p role="alert" className="text-danger mb-0">{data.inventoryError}</p>}
    </section>
  );
}
