/** Hàm thuần cho quy trình nhập kho từ nhà cung cấp: tạo phiếu → tiếp nhận → duyệt → xếp hàng lên kệ. */
import { formatVariantName } from '../../../constants/warehouseLabels';
import { idOf } from '../shared/slipHelpers';

/** Chủ kho được hủy phiếu khi phiếu chưa hoàn tất / chưa bị từ chối. */
export const CANCELLABLE_STATUSES = ['awaiting_receiving', 'received', 'approved'];

/**
 * Trả về đối tượng dòng mặt hàng rỗng mặc định cho form tạo phiếu nhập
 */
export const emptyLine = () => ({ variantId: '', quantityExpected: '', unitCost: '' });

/** Màn phiếu nhập của chủ kho; gửi kèm state.inboundPrefill để mở form tạo phiếu nhập điền sẵn cho yêu cầu bổ sung. */
export const INBOUND_PREFILL_PATH = '/warehousemanager/inbound-receipts';

/** Tên mặt hàng của một dòng phiếu: "Tên · SKU · size · màu". */
export const lineName = (line) => formatVariantName(line.variantId) || 'Mặt hàng';

/** Số lượng hàng đạt chất lượng của một dòng (nhận - hỏng), không âm. */
export const acceptedQuantity = (line) => Math.max(0, line.quantityReceived - line.quantityDamaged);

/**
 * Tính tổng số lượng món đã được phân bổ qua các vị trí kệ
 */
export const sumAllocated = (allocations = []) => allocations
  .reduce((total, allocation) => total + (Number(allocation.quantity) || 0), 0);

/**
 * Kiểm tra giá trị có phải là số nguyên dương lớn hơn hoặc bằng 1
 */
const isPositiveInteger = (value) => Number.isInteger(Number(value)) && Number(value) >= 1;
/**
 * Kiểm tra giá trị có phải là số nguyên không âm lớn hơn hoặc bằng 0
 */
const isNonNegativeInteger = (value) => Number.isInteger(Number(value)) && Number(value) >= 0;
/**
 * Kiểm tra giá trị có phải là số hữu hạn không âm hay không
 */
const isNonNegativeNumber = (value) => Number.isFinite(Number(value)) && Number(value) >= 0;

/** Kiểm tra form tạo phiếu; trả message lỗi hoặc ''. */
export function validateCreate({ centralLocation, supplierId, assignedStaffId, lines }) {
  if (!centralLocation?._id) return 'Cần cấu hình duy nhất một kho tổng đang hoạt động.';
  const invalidLine = lines.some((line) => !line.variantId
    || !isPositiveInteger(line.quantityExpected)
    || line.unitCost === ''
    || !isNonNegativeNumber(line.unitCost));
  if (!supplierId || !assignedStaffId || invalidLine) {
    return 'Hãy chọn nhà cung cấp, nhân viên và nhập đầy đủ số lượng / giá hợp lệ cho từng dòng.';
  }
  return '';
}

/**
 * Chuyển dữ liệu form tạo phiếu nhập thành payload chuẩn để gửi lên API
 */
export function buildCreatePayload({ centralLocation, supplierId, assignedStaffId, note, lines, forTransferId }) {
  return {
    locationId: centralLocation._id,
    supplierId,
    assignedStaffId,
    note,
    ...(forTransferId ? { forTransferId } : {}),
    items: lines.map((line) => ({
      variantId: line.variantId,
      quantityExpected: Number(line.quantityExpected),
      unitCost: Number(line.unitCost),
    })),
  };
}

/**
 * Dòng ghi nhận ban đầu. Phiếu bị yêu cầu kiểm nhận lại (recountCount > 0) điền sẵn số đã nhận / hỏng lần trước
 * để nhân viên sửa; phiếu mới mặc định nhận đủ số dự kiến, không hỏng (TASK-015: chỉ sửa chỗ khác thường).
 */
export const initialReceiveLines = (receipt) => {
  const prefill = receipt.recountCount > 0;
  return receipt.items.map((item) => ({
    detailId: item._id,
    quantityReceived: prefill ? item.quantityReceived ?? '' : item.quantityExpected ?? '',
    quantityDamaged: prefill ? item.quantityDamaged ?? 0 : 0,
    note: item.note || '',
  }));
};

/** Số nhận và số hỏng phải là số nguyên không âm; số hỏng không lớn hơn số nhận. */
export function validateReceive(lines) {
  const invalid = lines.some((line) => line.quantityReceived === ''
    || line.quantityReceived == null
    || !isNonNegativeInteger(line.quantityReceived)
    || !isNonNegativeInteger(line.quantityDamaged)
    || Number(line.quantityDamaged) > Number(line.quantityReceived));
  if (invalid) return 'Số lượng nhận và hỏng phải là số nguyên không âm; số hỏng không được lớn hơn số nhận.';
  return '';
}

/**
 * Chuẩn hóa mảng dòng hàng thành payload ghi nhận thực nhận với số liệu dạng số
 */
export const buildReceivePayload = (lines) => ({
  items: lines.map((line) => ({
    ...line,
    quantityReceived: Number(line.quantityReceived),
    quantityDamaged: Number(line.quantityDamaged),
  })),
});

/** Phân bổ kệ đã lưu trước đó (nếu có), nếu không thì một dòng trống chứa toàn bộ số cần xếp. */
function savedAllocations(saved = [], total, fallbackStorageId) {
  if (saved.length) {
    return saved.map((allocation) => ({ storageId: idOf(allocation.storageId), quantity: allocation.quantity }));
  }
  if (fallbackStorageId) return [{ storageId: idOf(fallbackStorageId), quantity: total }];
  if (total > 0) return [{ storageId: '', quantity: total }];
  return [];
}

/**
 * Mỗi đơn vị thực nhận thành một món trên kệ (TASK-015): phần tốt xếp theo `allocations`,
 * phần hỏng xếp theo `damagedAllocations` (món hỏng vẫn chiếm chỗ trên kệ).
 */
export const initialPutawayLines = (receipt) => receipt.items.map((item) => {
  const accepted = acceptedQuantity(item);
  const damaged = Math.max(0, Number(item.quantityDamaged || 0));
  return {
    detailId: item._id,
    accepted,
    damaged,
    allocations: savedAllocations(item.storageAllocations, accepted, item.storageId),
    damagedAllocations: savedAllocations(item.damagedStorageAllocations, damaged),
  };
});

/**
 * Kiểm tra phân bổ kệ có thiếu kệ, số lượng không dương hoặc lệch tổng cần xếp
 */
const allocationsInvalid = (allocations, total) => sumAllocated(allocations) !== total
  || allocations.some((allocation) => !allocation.storageId || !(Number(allocation.quantity) > 0));

/** Tổng phân bổ phần tốt / phần hỏng phải khớp số tương ứng; mọi dòng phân bổ phải có kệ, số lượng > 0. */
export function validatePutaway(lines) {
  if (lines.some((line) => allocationsInvalid(line.allocations, line.accepted))) {
    return 'Tổng số món phân bổ và kệ phải khớp với số hàng đạt chất lượng.';
  }
  if (lines.some((line) => allocationsInvalid(line.damagedAllocations || [], line.damaged || 0))) {
    return 'Hàng hỏng cũng được xếp lên kệ: tổng số món hỏng phân bổ phải khớp số hỏng.';
  }
  return '';
}

/**
 * Chuyển danh sách phân bổ kệ thành mảng chỉ gồm storageId và quantity dạng số
 */
const toPayloadAllocations = (allocations = []) => allocations
  .map(({ storageId, quantity }) => ({ storageId, quantity: Number(quantity) }));

/**
 * Tạo payload xếp hàng lên kệ gồm phân bổ hàng tốt và hàng hỏng nếu có
 */
export const buildPutawayPayload = (lines) => ({
  items: lines.map(({ detailId, allocations, damagedAllocations, damaged }) => {
    const item = { detailId, allocations: toPayloadAllocations(allocations) };
    if (damaged > 0) item.damagedAllocations = toPayloadAllocations(damagedAllocations);
    return item;
  }),
});

/**
 * Định dạng danh sách phân bổ kệ thành chuỗi mã kệ kèm số lượng
 */
const positionsText = (allocations) => allocations
  .map((allocation) => `${allocation.storageId?.code || 'Kệ'} (${allocation.quantity})`)
  .join(', ');

/** Vị trí đã xếp của một dòng, ví dụ "K-01 (5), K-02 (3) · hỏng: K-03 (1)". */
export function storedPositions(item) {
  let text = item.storageId?.code || 'Chưa xếp';
  if (item.storageAllocations?.length) text = positionsText(item.storageAllocations);
  if (item.damagedStorageAllocations?.length) text += ` · hỏng: ${positionsText(item.damagedStorageAllocations)}`;
  return text;
}
/**
 * Định dạng giá trị số thành chuỗi tiền tệ tiếng Việt kèm ký hiệu ₫
 */
export const money = (value) => `${Number(value || 0).toLocaleString('vi-VN')} ₫`;
