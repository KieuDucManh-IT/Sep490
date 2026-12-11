import { TRANSFER_STATUS_LABELS, formatVariantName, labelOf } from '../../../constants/warehouseLabels';

/** Lấy id dạng chuỗi từ object đã populate hoặc id thô. */
export const idOf = (value) => String(value?._id || value || '');

/** "Mã · Tên" của kho / chi nhánh. */
export const locationName = (location) => `${location?.code || ''} · ${location?.name || ''}`;

/** "Tên sản phẩm · SKU · size · màu" của một dòng phiếu. */
export const lineName = (line) => formatVariantName(line?.variantId);

/** Mã hiển thị của một món hàng. */
export const itemCodeOf = (item) => item?.itemCode || item?.serialNumber || idOf(item).slice(-6);

/** Nhãn trạng thái; phiếu gom từ chi nhánh đang chờ thì chờ chi nhánh lấy xác nhận, không phải kho tổng duyệt. */
export const transferStatusLabel = (transfer) => {
  if (transfer?.status === 'requested' && transfer?.direction === 'branch_to_branch' && transfer?.sourceOrderId) {
    return 'Chờ chi nhánh lấy xác nhận';
  }
  return labelOf(TRANSFER_STATUS_LABELS, transfer?.status, transfer?.status);
};
