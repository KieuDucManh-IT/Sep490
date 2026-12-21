/**
 * Chuẩn hóa lỗi nghiệp vụ, lỗi trùng khóa MongoDB 11000 và lỗi validate thành phản hồi HTTP JSON
 */
const handleError = (error, res, next) => {
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  if (error.code === 11000) {
    // Chỉ mục ghép như (locationId, code) thì báo theo mã, không báo theo key đầu
    const entries = Object.entries(error.keyValue || {});
    const duplicate = entries.find(([key]) => key === 'code') || entries[0];
    const labels = { productCode: 'Mã sản phẩm', sku: 'SKU', supplierCode: 'Mã nhà cung cấp', code: 'Mã dữ liệu' };
    const storageCode = duplicate?.[0] === 'code' && /storagelocations/i.test(error.message || '');
    const label = storageCode ? 'Mã vị trí lưu trữ' : labels[duplicate?.[0]] || duplicate?.[0];
    const message = duplicate
      ? `${label} "${duplicate[1]}" đã tồn tại.`
      : 'Giá trị bị trùng đã tồn tại.';
    return res.status(409).json({ success: false, message });
  }
  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ success: false, message: error.message });
  }
  return next(error);
};

/**
 * Khởi tạo bộ handler CRUD chuẩn cho Express controller dựa trên service truyền vào
 */
export const createCrudController = (service) => ({
  /**
   * Lấy danh sách toàn bộ bản ghi qua service CRUD
   */
  list: async (req, res, next) => {
    try { res.json({ success: true, data: await service.list() }); }
    catch (error) { handleError(error, res, next); }
  },
  /**
   * Tạo mới một bản ghi từ dữ liệu gửi lên qua service CRUD
   */
  create: async (req, res, next) => {
    try { res.status(201).json({ success: true, data: await service.create(req.body) }); }
    catch (error) { handleError(error, res, next); }
  },
  /**
   * Cập nhật bản ghi theo ID qua service CRUD và trả 404 nếu không tồn tại
   */
  update: async (req, res, next) => {
    try {
      const data = await service.update(req.params.id, req.body);
      if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy dữ liệu.' });
      res.json({ success: true, data });
    } catch (error) { handleError(error, res, next); }
  },
  /**
   * Xóa bản ghi theo ID qua service CRUD và trả 404 nếu không tồn tại
   */
  remove: async (req, res, next) => {
    try {
      const data = await service.remove(req.params.id);
      if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy dữ liệu.' });
      res.json({ success: true, data });
    } catch (error) { handleError(error, res, next); }
  },
});
