import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Spinner, Tab, Table, Tabs } from 'react-bootstrap';
import { ItemCodeGroup } from '../../components/warehouse';
import { SALES_RETURN_RESULT_LABELS, formatVariantName, labelOf } from '../../constants/warehouseLabels';
import { createSalesReturn, getSalesReturnableItems, getSalesReturns } from '../../services/salesOrderApi';
import {
  buildReturnPayload, emptyReturnLine, initialReturnLines, resultOf, setItemResult, setReturnCount, toggleReturnItem,
  validateReturnForm,
} from './salesReturnRules';
import '../../components/warehouse/stackedModal.css';

/**
 * Trích xuất chuỗi định danh từ đối tượng dữ liệu hoặc giá trị ID thô.
 */
const idOf = (value) => String(value?._id || value || '');
/**
 * Lấy mã hiển thị của món hàng theo mã sản phẩm, số sê-ri hoặc 6 ký tự cuối ID.
 */
const codeOf = (item) => item?.itemCode || item?.serialNumber || idOf(item).slice(-6);

/** Một dòng đơn: số món trả (tự chọn món đầu danh sách), sửa món cụ thể, kết quả kiểm từng món (Đạt / Cần xử lý), ghi chú. */
function ReturnLine({ line, value, onChange }) {
  const items = line.items || [];
  const remaining = Number(line.quantity || 0) - Number(line.quantityReturned || 0);
  return (
    <div className="border rounded p-2 mb-2">
      <div className="d-flex justify-content-between flex-wrap gap-2">
        <strong>{formatVariantName(line.variant) || 'Mặt hàng'}</strong>
        <small className="text-muted">Đã mua {line.quantity} · đã trả {line.quantityReturned || 0} · còn trả được {items.length} món</small>
      </div>
      {items.length === 0 ? <small className="text-muted">{line.hasItemList === false
        ? 'Dòng đơn chưa có danh sách món đã bán (đơn cũ chưa được điền món) nên không trả theo món được.'
        : 'Không còn món nào trả được (đã trả hết).'}</small> : (
        <>
          <div className="d-flex gap-2 align-items-end flex-wrap mt-2">
            <Form.Group>
              <Form.Label className="small mb-0">Số món trả</Form.Label>
              <Form.Control size="sm" type="number" min="0" max={Math.min(items.length, remaining)} style={{ width: 90 }}
                value={value.itemIds.length} onChange={(event) => onChange(setReturnCount(value, line, event.target.value))} />
            </Form.Group>
            <Form.Group className="flex-grow-1">
              <Form.Label className="small mb-0">Ghi chú</Form.Label>
              <Form.Control size="sm" maxLength={500} value={value.note} onChange={(event) => onChange({ ...value, note: event.target.value })} />
            </Form.Group>
          </div>
          <div className="d-flex flex-wrap gap-3 mt-2">
            {items.map((item) => {
              const itemId = idOf(item);
              const checked = value.itemIds.includes(itemId);
              return (
                <div key={itemId} className="d-flex align-items-center gap-1">
                  <Form.Check type="checkbox" id={`return-item-${itemId}`} label={codeOf(item)} checked={checked}
                    onChange={(event) => onChange(toggleReturnItem(value, itemId, event.target.checked))} />
                  {checked && (
                    <Form.Select size="sm" style={{ width: 120 }} aria-label={`Kết quả kiểm ${codeOf(item)}`} value={resultOf(value, itemId)}
                      onChange={(event) => onChange(setItemResult(value, itemId, event.target.value))}>
                      {Object.entries(SALES_RETURN_RESULT_LABELS).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
                    </Form.Select>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** Danh sách phiếu trả đã ghi nhận của đơn. */
function ReturnHistory({ returns }) {
  if (!returns.length) return <p className="text-muted small mb-0">Đơn chưa có phiếu trả hàng.</p>;
  return (
    <Table size="sm" responsive className="mb-0">
      <thead><tr><th>Mã phiếu</th><th>Ngày</th><th>Lý do</th><th>Món trả</th><th>Người ghi nhận</th></tr></thead>
      <tbody>
        {returns.map((row) => (
          <tr key={row._id}>
            <td><strong>{row.returnCode}</strong><br /><Badge bg="secondary">{row.returnStatus === 'completed' ? 'Hoàn tất' : row.returnStatus}</Badge></td>
            <td>{row.createdAt ? new Date(row.createdAt).toLocaleString('vi-VN') : '—'}</td>
            <td>{row.returnReason}</td>
            <td>
              {(row.items || []).map((detail) => {
                const resultByItem = new Map((detail.inspectionResults || []).map((entry) => [idOf(entry.itemId), entry.result]));
                const groups = Object.keys(SALES_RETURN_RESULT_LABELS).map((result) => ({
                  result, items: (detail.itemIds || []).filter((item) => (resultByItem.get(idOf(item)) || 'ok') === result),
                })).filter((group) => group.items.length);
                return (
                  <div key={detail._id} className="mb-1">
                    {groups.map((group) => (
                      <ItemCodeGroup key={group.result} label={labelOf(SALES_RETURN_RESULT_LABELS, group.result, group.result)}
                        items={group.items} codeOf={codeOf} />
                    ))}
                  </div>
                );
              })}
            </td>
            <td>{row.createdBy?.FullName || '—'}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

/**
 * Trả hàng bán theo món (TASK-015) cho Branch Manager, chỉ đơn đã hoàn tất.
 * Chọn món trong số món đã bán của dòng đơn, kết quả kiểm từng món; phiếu ghi nhận ngay, món về chi nhánh.
 * Không làm hoàn tiền.
 */
export default function SalesReturnModal({ order, show, onHide, onCreated }) {
  const orderId = order?._id;
  const [tab, setTab] = useState('create');
  const [returnable, setReturnable] = useState([]);
  const [returns, setReturns] = useState([]);
  const [lines, setLines] = useState({});
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  /**
   * Tải song song danh sách món có thể trả và lịch sử phiếu trả của đơn bán.
   */
  const load = useCallback(async () => {
    if (!orderId) return;
    setLoading(true);
    setError('');
    try {
      const [returnableRes, returnsRes] = await Promise.all([getSalesReturnableItems(orderId), getSalesReturns(orderId)]);
      const nextReturnable = returnableRes?.data || [];
      setReturnable(nextReturnable);
      setLines(initialReturnLines(nextReturnable));
      setReturns(returnsRes?.data || []);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (!show) return;
    setReason('');
    setNotice('');
    load();
  }, [show, load]);

  /**
   * Kiểm tra dữ liệu biểu mẫu và gửi yêu cầu tạo phiếu trả hàng bán rồi tải lại lịch sử.
   */
  const submit = async () => {
    const message = validateReturnForm(reason, lines);
    if (message) { setError(message); return; }
    setSaving(true);
    setError('');
    try {
      const res = await createSalesReturn(orderId, buildReturnPayload(reason, lines));
      setNotice(`Đã ghi nhận phiếu trả ${res?.data?.returnCode || ''}.`);
      setReason('');
      await load();
      setTab('history');
      onCreated?.();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const selectedCount = Object.values(lines).reduce((sum, value) => sum + value.itemIds.length, 0);
  const returnWindowDays = 1;
  const completedDate = new Date(order?.completedAt || order?.updatedAt || Date.now());
  const deadline = new Date(completedDate.getTime() + returnWindowDays * 24 * 60 * 60 * 1000);
  const isExpired = new Date() > deadline;
  return (
    <Modal show={show} onHide={saving ? undefined : onHide} size="lg" centered scrollable
      className="wm-transfer-stacked" backdropClassName="wm-transfer-stacked-backdrop">
      <Modal.Header closeButton={!saving}>
        <Modal.Title as="h5">Trả hàng · đơn {order?.orderCode || order?.code || ''}</Modal.Title>

        {isExpired ? (
          <Badge bg="danger" className="ms-3 fw-normal">Quá hạn trả hàng (Hạn chót: {deadline.toLocaleDateString('vi-VN')})</Badge>
        ) : (
          <Badge bg="success" className="ms-3 fw-normal">Còn hạn tới {deadline.toLocaleDateString('vi-VN')}</Badge>
        )}
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger" className="py-2">{error}</Alert>}
        {notice && <Alert variant="success" className="py-2">{notice}</Alert>}
        {loading ? <div className="text-center py-4"><Spinner animation="border" size="sm" /> Đang tải...</div> : (
          <Tabs activeKey={tab} onSelect={(key) => setTab(key || 'create')} className="mb-3">
            <Tab eventKey="create" title="Tạo phiếu trả">
              <p className="small text-muted">
                Nhập số món khách trả (hệ thống tự chọn món, có thể bỏ / chọn lại từng mã). Món trả về kho chi nhánh của đơn:
                "Đạt" thì bán lại được; "Cần xử lý" thì tạm không khả dụng để chuyển về kho tổng xử lý.
              </p>
              {returnable.map((line) => (
                <ReturnLine key={idOf(line.salesOrderDetailId)} line={line}
                  value={lines[idOf(line.salesOrderDetailId)] || emptyReturnLine()}
                  onChange={(value) => setLines((old) => ({ ...old, [idOf(line.salesOrderDetailId)]: value }))} />
              ))}
              {!returnable.length && <p className="text-muted small">Đơn không có dòng hàng nào.</p>}
              <Form.Group className="mt-2">
                <Form.Label>Lý do trả hàng <span className="text-danger">*</span></Form.Label>
                <Form.Control as="textarea" rows={2} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
              </Form.Group>
            </Tab>
            <Tab eventKey="history" title={`Phiếu trả của đơn (${returns.length})`}>
              <ReturnHistory returns={returns} />
            </Tab>
          </Tabs>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" disabled={saving} onClick={onHide}>Đóng</Button>
        {tab === 'create' && (
          /* BỔ SUNG ĐIỀU KIỆN isExpired VÀO THUỘC TÍNH disabled */
          <Button variant="dark" disabled={saving || loading || !selectedCount || isExpired} onClick={submit}>
            {saving ? 'Đang lưu...' : `Ghi nhận trả ${selectedCount} món`}
          </Button>
        )}
      </Modal.Footer>
    </Modal >
  );
}
