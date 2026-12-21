// Kho / cửa hàng và vị trí lưu trữ: dùng CRUD chung, riêng cập nhật kho và lấy kho tổng viết thêm ở đây.
import {
  getCentralWarehouseSettings,
  inventoryLocationService,
  storageLocationService,
} from '../../services/warehouse/locationService.js';
import { createCrudController } from '../../generic/crudController.js';
import { asyncHandler, ok, sendError } from './shared/http.js';

const inventoryCrud = createCrudController(inventoryLocationService);

export const inventoryLocationController = {
  ...inventoryCrud,
  // Truyền người dùng để service giới hạn Quản lý kho chỉ sửa kho tổng.
  update: async (req, res, next) => {
    try {
      const data = await inventoryLocationService.update(req.params.id, req.body, req.user);
      if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy dữ liệu.' });
      return ok(res, data);
    } catch (error) {
      if (error.name === 'ValidationError' || error.name === 'CastError') {
        return res.status(400).json({ success: false, message: error.message });
      }
      return sendError(error, res, next);
    }
  },
  /**
   * Lấy cấu hình thông tin của kho tổng
   */
  central: asyncHandler(async (_req, res) => {
    const data = await getCentralWarehouseSettings();
    ok(res, data);
  }),
};

export const storageLocationController = createCrudController(storageLocationService);
