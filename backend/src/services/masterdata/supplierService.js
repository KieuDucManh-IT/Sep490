import { Supplier } from '../../models/masterdata/Supplier.js';
import { InboundReceipt } from '../../models/warehouse/inbound/InboundReceipt.js';
import { validateSupplier } from '../../validations/masterdata/supplierValidation.js';
import { createCrudService } from '../../generic/crudService.js';
import { appError } from '../warehouse/shared/errors.js';

const crud = createCrudService(Supplier, validateSupplier);

export const supplierService = {
  ...crud,
  // NCC đã có phiếu nhập (kể cả phiếu đã hủy) thì giữ lại để tra cứu, chỉ cho ngừng hợp tác
  remove: async (id) => {
    if (await InboundReceipt.exists({ supplierId: id })) {
      throw appError('Không thể xóa nhà cung cấp đã có phiếu nhập, hãy chuyển sang ngừng hợp tác.', 409);
    }
    return crud.remove(id);
  },
};
