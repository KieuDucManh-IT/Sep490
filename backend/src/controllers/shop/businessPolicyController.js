import mongoose from 'mongoose';
import { BusinessPolicy } from '../../models/shop/BusinessPolicy.js';

// [UC-15] Thoát các ký tự đặc biệt trước khi đưa chuỗi vào RegExp tìm kiếm tên chính sách.
const escapeRegex = (str = '') => str.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');

// [UC-15] Tự động sinh mã định danh slug (key) từ tiêu đề tiếng Việt: bỏ dấu NFD, đổi 'đ' -> 'd', nối bằng '-', fallback timestamp nếu rỗng.
const toSlug = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || `policy-${Date.now()}`;

/**
 * [UC-15] Lấy danh sách toàn bộ chính sách kinh doanh của toàn chuỗi VESTORA cho Shop Owner (kể cả bản ghi đang ẩn).
 * - Route: GET /api/shops/policies/my-policy
 * - Bước tiếp theo: Truy vấn BusinessPolicy sắp xếp tăng dần theo ngày tạo (createdAt) -> trả JSON { success, data }.
 */
export const getMyPolicy = async (req, res) => {
  try {
    const policies = await BusinessPolicy.find()
      .sort({ createdAt: 1 })
      .lean();

    return res.json({
      success: true,
      data: policies,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Không thể tải danh sách chính sách kinh doanh chuỗi.',
    });
  }
};

/**
 * [UC-15] Tạo mới một chính sách kinh doanh chuỗi (kiểm tra rỗng/trùng tiêu đề và tự sinh slug key duy nhất).
 * - Route: POST /api/shops/policies
 * - Bước tiếp theo: Kiểm tra trùng tên không phân biệt hoa/thường -> sinh slug qua toSlug() (nối thêm timestamp base36 nếu trùng key)
 *   -> lưu bản ghi vào BusinessPolicy và trả JSON HTTP 201.
 */
export const createPolicy = async (req, res) => {
  try {
    const { title, summary, content, isActive } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập tên chính sách.',
      });
    }

    // Kiểm tra trùng tên chính sách không phân biệt hoa/thường trong MongoDB.
    const cleanTitle = title.trim();
    const duplicate = await BusinessPolicy.findOne({
      title: { $regex: new RegExp(`^${escapeRegex(cleanTitle)}$`, 'i') },
    });
    if (duplicate) {
      return res.status(400).json({
        success: false,
        message: `Chính sách có tên "${cleanTitle}" đã tồn tại trong hệ thống.`,
      });
    }

    // Tự sinh key slug; nếu trùng slug đã có thì gắn thêm hậu tố timestamp hệ 36 để bảo đảm duy nhất.
    let key = toSlug(cleanTitle);
    const keyExists = await BusinessPolicy.findOne({ key });
    if (keyExists) {
      key = `${key}-${Date.now().toString(36)}`;
    }

    const newPolicy = await BusinessPolicy.create({
      title: cleanTitle.slice(0, 200),
      key,
      summary: typeof summary === 'string' ? summary.trim().slice(0, 500) : '',
      content: typeof content === 'string' ? content.trim() : '',
      isActive: isActive !== false,
    });

    return res.status(201).json({
      success: true,
      message: 'Tạo chính sách mới thành công.',
      data: newPolicy,
    });
  } catch (error) {
    const isDup = error.code === 11000;
    return res.status(isDup ? 400 : 500).json({
      success: false,
      message: isDup ? 'Chính sách này đã tồn tại trong hệ thống.' : (error.message || 'Không thể tạo chính sách mới.'),
    });
  }
};

/**
 * [UC-15] Cập nhật hàng loạt toàn bộ danh sách chính sách kinh doanh của toàn chuỗi (Shop Owner).
 * - Route: PUT /api/shops/policies/my-policy
 * - Chức năng:
 *   1) Đọc mảng chính sách từ req.body (hỗ trợ cả mảng trực tiếp hoặc { policies }).
 *   2) Duyệt trước bằng Set seenTitles để chặn tên rỗng hoặc trùng tiêu đề trước khi ghi DB.
 *   3) Cập nhật từng chính sách theo ObjectId (hoặc key slug cũ nếu chưa phải ObjectId), tự sinh slug nếu thiếu key.
 * - Bước tiếp theo: Truy vấn lại danh sách đã sắp xếp theo createdAt và trả về FE đồng bộ state.
 */
export const updateMyPolicy = async (req, res) => {
  try {
    const policiesList = Array.isArray(req.body)
      ? req.body
      : req.body?.policies && Array.isArray(req.body.policies)
      ? req.body.policies
      : [];

    if (policiesList.length > 0) {
      const seenTitles = new Set();
      // Vòng 1: Kiểm tra trước toàn bộ danh sách để đảm bảo không rỗng và không trùng tên chính sách.
      for (let idx = 0; idx < policiesList.length; idx++) {
        const item = policiesList[idx];
        const clean = String(item.title || '').trim().toLowerCase();
        if (!clean) {
          return res.status(400).json({
            success: false,
            message: `Tên chính sách (mục số ${idx + 1}) không được để trống.`,
          });
        }
        if (seenTitles.has(clean)) {
          return res.status(400).json({
            success: false,
            message: `Tên chính sách "${String(item.title).trim()}" bị trùng lặp trong danh mục.`,
          });
        }
        seenTitles.add(clean);
      }

      // Vòng 2: Cập nhật từng chính sách vào MongoDB theo _id (ưu tiên) hoặc theo slug key cũ.
      for (let idx = 0; idx < policiesList.length; idx++) {
        const item = policiesList[idx];
        const policyId = item._id || item.id || item.key;
        if (!policyId) continue;

        const isOid = mongoose.Types.ObjectId.isValid(policyId);
        const updateData = {
          title: String(item.title).trim().slice(0, 200),
          summary: typeof item.summary === 'string' ? item.summary.trim().slice(0, 500) : item.summary,
          content: typeof item.content === 'string' ? item.content.trim() : item.content,
          isActive: item.isActive !== false,
        };
        if (!item.key) {
          updateData.key = toSlug(item.title);
        }

        if (isOid) {
          await BusinessPolicy.findByIdAndUpdate(policyId, { $set: updateData });
        } else {
          await BusinessPolicy.findOneAndUpdate({ key: policyId }, { $set: updateData });
        }
      }
    }

    const updatedPolicies = await BusinessPolicy.find()
      .sort({ createdAt: 1 })
      .lean();

    return res.json({
      success: true,
      message: 'Cập nhật chính sách kinh doanh toàn chuỗi thành công.',
      data: updatedPolicies,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Không thể cập nhật chính sách kinh doanh.',
    });
  }
};

/**
 * [UC-15] Cập nhật một chính sách cụ thể theo ObjectId hoặc mã slug key (Shop Owner).
 * - Route: PUT /api/shops/policies/:key
 * - Chức năng: Phân biệt filter theo ObjectId hay slug key; nếu có sửa title thì kiểm tra rỗng & trùng tên (loại trừ chính nó).
 * - Bước tiếp theo: Lưu và trả về document chính sách sau cập nhật (404 nếu không tìm thấy).
 */
export const updatePolicyByKey = async (req, res) => {
  try {
    const { key } = req.params;
    const { title, summary, content, isActive } = req.body;

    const isOid = mongoose.Types.ObjectId.isValid(key);
    const filter = isOid ? { _id: key } : { key };

    const updateFields = {};
    if (title !== undefined) {
      const cleanTitle = typeof title === 'string' ? title.trim() : '';
      if (!cleanTitle) {
        return res.status(400).json({
          success: false,
          message: 'Tên chính sách không được để trống.',
        });
      }

      const duplicate = await BusinessPolicy.findOne({
        title: { $regex: new RegExp(`^${escapeRegex(cleanTitle)}$`, 'i') },
        ...(isOid ? { _id: { $ne: key } } : { key: { $ne: key } }),
      });
      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Chính sách có tên "${cleanTitle}" đã tồn tại. Vui lòng chọn tên khác.`,
        });
      }

      updateFields.title = cleanTitle.slice(0, 200);
    }
    if (typeof summary === 'string') updateFields.summary = summary.trim().slice(0, 500);
    if (typeof content === 'string') updateFields.content = content.trim();
    if (typeof isActive === 'boolean') updateFields.isActive = isActive;

    const updated = await BusinessPolicy.findOneAndUpdate(
      filter,
      { $set: updateFields },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy chính sách cần cập nhật.',
      });
    }

    return res.json({
      success: true,
      message: 'Cập nhật chính sách thành công.',
      data: updated,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Không thể cập nhật chính sách.',
    });
  }
};

/**
 * [UC-15] Xóa chính sách kinh doanh theo ObjectId hoặc mã slug key (Shop Owner).
 * - Route: DELETE /api/shops/policies/:key
 * - Chức năng: Thử xóa theo MongoDB ObjectId trước (nếu hợp lệ), nếu không thấy thì tìm xóa tiếp theo trường slug key.
 * - Bước tiếp theo: Trả về danh sách các chính sách còn lại sắp xếp theo createdAt để FE cập nhật lại giao diện.
 */
export const deletePolicy = async (req, res) => {
  try {
    const { key: policyId } = req.params;
    if (!policyId) {
      return res.status(400).json({
        success: false,
        message: 'Thiếu định danh chính sách cần xóa.',
      });
    }

    // Thử xóa theo _id trước nếu định danh là ObjectId hợp lệ; nếu không tìm thấy thì thử tiếp theo slug key.
    let deleted = null;
    if (mongoose.Types.ObjectId.isValid(policyId)) {
      deleted = await BusinessPolicy.findByIdAndDelete(policyId);
    }
    if (!deleted) {
      deleted = await BusinessPolicy.findOneAndDelete({ key: policyId });
    }

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy chính sách cần xóa.',
      });
    }

    const remaining = await BusinessPolicy.find()
      .sort({ createdAt: 1 })
      .lean();

    return res.json({
      success: true,
      message: 'Xóa chính sách thành công.',
      data: remaining,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Không thể xóa chính sách.',
    });
  }
};

/**
 * [UC-71] Lấy danh sách chính sách kinh doanh công khai đang kích hoạt (`isActive: true`) để hiển thị trên Cổng Khách Hàng.
 * - Route gọi tới: GET /api/shops/policies/public
 * - Bước tiếp theo: Truy vấn MongoDB collection `BusinessPolicy` lọc `isActive: true`, sắp xếp tăng dần theo `createdAt` -> trả JSON `{ success, data }` cho `PolicyPage`.
 */
export const getPublicPolicies = async (req, res) => {
  try {
    const activePolicies = await BusinessPolicy.find({ isActive: true })
      .sort({ createdAt: 1 })
      .lean();

    return res.json({
      success: true,
      data: activePolicies,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Không thể tải chính sách hoạt động.',
    });
  }
};
