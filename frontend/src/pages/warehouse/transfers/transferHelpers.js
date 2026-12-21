import { TRANSFER_STATUS_LABELS, formatVariantName, labelOf } from '../../../constants/warehouseLabels';

/** Lấy id dạng chuỗi từ object đã populate hoặc id thô. */
export const idOf = (value) => String(value?._id || value || '');

/** "Mã · Tên" của kho / chi nhánh. */
export const locationName = (location) => `${location?.code || ''} · ${location?.name || ''}`;

/** "Tên sản phẩm · SKU · size · màu" của một dòng phiếu. */
export const lineName = (line) => formatVariantName(line?.variantId);

/** Mã hiển thị của một món hàng. */
export const itemCodeOf = (item) => item?.itemCode || item?.serialNumber || idOf(item).slice(-6);

/** Yêu cầu bổ sung của chi nhánh (phiếu cha): kho tổng về chi nhánh, không phải phiếu con hay phiếu gom của đơn. */
export const isReplenishmentRequest = (transfer) => transfer?.direction === 'central_to_branch'
  && !transfer?.parentTransferId && !transfer?.sourceOrderId;

/** Phiếu lấy hàng do kho tổng điều phối: phiếu gom của đơn hoặc phiếu con của yêu cầu bổ sung. */
export const isDispatchedSource = (transfer) => Boolean(transfer?.sourceOrderId) || transfer?.childKind === 'dispatch';

/**
 * Nhãn trạng thái; phiếu lấy hàng từ chi nhánh đang chờ thì chờ chi nhánh lấy xác nhận, không phải kho tổng duyệt.
 * Yêu cầu bổ sung chờ kho tổng điều phối, bị giảm thì chờ điều phối lại.
 */
/** Phiếu cha giao phần thiếu của đơn khách cho NCC: trỏ về đơn và có thông tin điều phối. */
export const isOrderSupplierParent = (transfer) => Boolean(transfer?.sourceOrderId && transfer?.dispatch?.status
  && !transfer?.parentTransferId);

/** Phiếu cha: yêu cầu bổ sung của chi nhánh hoặc phiếu cha NCC của đơn khách. */
export const isParentRequest = (transfer) => isReplenishmentRequest(transfer) || isOrderSupplierParent(transfer);

/** Dòng tiến độ của phiếu cha từ khối progress backend trả về. */
export const progressText = (transfer, progress) => {
  if (!progress) return '';
  if (isOrderSupplierParent(transfer)) return `Chờ hàng NCC · đã chuyển ${progress.shipped}/${progress.requested}`;
  return `Đã gửi ${progress.shipped}/${progress.requested} · Đã nhận ${progress.received}`;
};

/**
 * Trả về nhãn trạng thái tiếng Việt của phiếu điều chuyển theo hướng chuyển và ngữ cảnh điều phối
 */
export const transferStatusLabel = (transfer) => {
  if (isOrderSupplierParent(transfer) && transfer?.status === 'dispatched') return 'Chờ hàng NCC';
  if (transfer?.status === 'requested' && transfer?.direction === 'branch_to_branch' && isDispatchedSource(transfer)) {
    return 'Chờ chi nhánh lấy xác nhận';
  }
  if (isReplenishmentRequest(transfer) && transfer?.status === 'requested') return 'Chờ kho tổng điều phối';
  if (isReplenishmentRequest(transfer) && transfer?.status === 'dispatched' && transfer?.dispatch?.status === 'pending') {
    return 'Chờ điều phối lại';
  }
  return labelOf(TRANSFER_STATUS_LABELS, transfer?.status, transfer?.status);
};
