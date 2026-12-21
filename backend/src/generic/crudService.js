/**
 * Khởi tạo bộ service CRUD dùng chung cho Mongoose model kèm validate và populate
 */
export const createCrudService = (Model, validate, populateFields = []) => ({
  /**
   * Truy vấn danh sách bản ghi sắp xếp mới nhất trước và populate các trường liên kết
   */
  list: () => {
    let query = Model.find().sort({ createdAt: -1 });
    for (const field of populateFields) query = query.populate(field);
    return query;
  },
  /**
   * Kiểm tra hợp lệ dữ liệu đầu vào và tạo mới bản ghi trong cơ sở dữ liệu
   */
  create: async (payload) => Model.create(validate(payload)),
  /**
   * Tìm bản ghi theo ID, kiểm tra hợp lệ dữ liệu thay đổi và lưu cập nhật
   */
  update: async (id, payload) => {
    const document = await Model.findById(id);
    if (!document) return null;
    const changes = validate(payload, document.toObject());
    Object.assign(document, changes);
    return document.save();
  },
  /**
   * Xóa bản ghi khỏi cơ sở dữ liệu theo ID
   */
  remove: (id) => Model.findByIdAndDelete(id),
});
