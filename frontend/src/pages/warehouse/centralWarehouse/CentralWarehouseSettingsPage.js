import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Col, Form, Row } from 'react-bootstrap';
import { KpiCards, PageHeader } from '../../../components/warehouse';
import inventoryLocationService from '../../../services/warehouse/inventoryLocationService';
import WarehousePageLayout from '../shared/WarehousePageLayout';

/**
 * Chuyển đổi dữ liệu thông tin kho tổng thành đối tượng giá trị cho form chỉnh sửa
 */
const toForm = (warehouse) => ({
  name: warehouse?.name || '',
  address: warehouse?.address || '',
  note: warehouse?.note || '',
});

// Kho tổng không có sức chứa riêng, sức chứa đặt ở từng kệ
const validate = (form) => (form.name.trim() ? '' : 'Vui lòng nhập tên kho.');

/**
 * "Thiết lập kho tổng" (TASK-014 A1): Quản lý kho chỉ sửa thông tin kho tổng duy nhất.
 * Mã kho và loại kho chỉ đọc; không tạo / xóa kho, không quản lý kho chi nhánh ở đây.
 * @param {object} props
 * @param {boolean} [props.readOnly] nhân viên kho chỉ xem
 */
export default function CentralWarehouseSettingsPage({ readOnly = false }) {
  const [warehouse, setWarehouse] = useState(null);
  const [form, setForm] = useState(toForm(null));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  /**
   * Tải thông tin kho tổng từ API và điền vào trạng thái trang và form
   */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await inventoryLocationService.central();
      setWarehouse(data);
      setForm(toForm(data));
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const currentQuantity = Number(warehouse?.currentQuantity) || 0;
  /**
   * Tạo handler cập nhật giá trị một trường nhập liệu trong form thông tin kho tổng
   */
  const set = (key) => (event) => setForm((old) => ({ ...old, [key]: event.target.value }));

  /**
   * Kiểm tra hợp lệ và gửi cập nhật tên, địa chỉ, ghi chú của kho tổng
   */
  const submit = async (event) => {
    event.preventDefault();
    setNotice('');
    const message = validate(form);
    if (message) { setError(message); return; }
    setSaving(true);
    setError('');
    try {
      await inventoryLocationService.update(warehouse._id, {
        name: form.name.trim(),
        address: form.address.trim(),
        note: form.note.trim(),
      });
      setNotice('Đã lưu thông tin kho tổng.');
      await load();
    } catch (saveError) {
      setError(saveError.message);
      if (saveError?.status === 409) await load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <WarehousePageLayout>
      <PageHeader
        eyebrow="KHO TỔNG / DANH MỤC DÙNG CHUNG"
        title="Thiết lập kho tổng"
        description="Thông tin kho tổng duy nhất của hệ thống. Kho chi nhánh do quản trị viên quản lý."
      />
      {error && <Alert variant="danger">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}
      {loading && <div className="wm-tree-empty">Đang tải thông tin kho tổng...</div>}
      {!loading && warehouse && (
        <>
          <KpiCards items={[
            { key: 'current', label: 'Đang chứa', value: currentQuantity, unit: 'cái' },
          ]} />
          <section className="wm-panel">
            <Form onSubmit={submit}>
              {!readOnly && <small className="wm-required-note">Trường có dấu * là bắt buộc</small>}
              <Row className="g-3">
                <Col md={6}>
                  <Form.Group controlId="central-code">
                    <Form.Label>Mã kho</Form.Label>
                    <Form.Control readOnly value={warehouse.code || '—'} />
                  </Form.Group>
                </Col>
                <Col md={6}>
                  <Form.Group controlId="central-type">
                    <Form.Label>Loại kho</Form.Label>
                    <Form.Control readOnly value="Kho tổng" />
                  </Form.Group>
                </Col>
                <Col md={6}>
                  <Form.Group controlId="central-name">
                    <Form.Label>Tên kho</Form.Label>
                    <Form.Control required maxLength={160} value={form.name} onChange={set('name')} disabled={readOnly} />
                  </Form.Group>
                </Col>
                <Col md={12}>
                  <Form.Group controlId="central-address">
                    <Form.Label>Địa chỉ</Form.Label>
                    <Form.Control maxLength={500} value={form.address} onChange={set('address')} disabled={readOnly} />
                  </Form.Group>
                </Col>
                <Col md={12}>
                  <Form.Group controlId="central-note">
                    <Form.Label>Ghi chú</Form.Label>
                    <Form.Control as="textarea" rows={3} maxLength={1000} value={form.note} onChange={set('note')} disabled={readOnly} />
                  </Form.Group>
                </Col>
              </Row>
              {!readOnly && (
                <div className="d-flex justify-content-end gap-2 mt-3">
                  <Button variant="outline-secondary" type="button" disabled={saving} onClick={() => setForm(toForm(warehouse))}>Hoàn tác</Button>
                  <Button variant="dark" type="submit" disabled={saving}>{saving ? 'Đang lưu...' : 'Lưu thay đổi'}</Button>
                </div>
              )}
            </Form>
          </section>
        </>
      )}
    </WarehousePageLayout>
  );
}
