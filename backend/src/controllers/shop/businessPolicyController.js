import crypto from 'node:crypto';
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
 * Kiểm tra giá trị truyền vào có phải đối tượng thuần khác null và không phải mảng
 */
const isPlainObject = (val) => val !== null && typeof val === 'object' && !Array.isArray(val);

/**
 * [UC-15] Validate và chuẩn hóa các trường cơ bản của chính sách trước khi ghi DB.
 */
function parsePolicyFields(raw, { requireTitle = false } = {}) {
  if (!isPlainObject(raw)) {
    return { error: 'Dữ liệu chính sách không hợp lệ.' };
  }

  const data = {};

  if (requireTitle || raw.title !== undefined) {
    if (typeof raw.title !== 'string') {
      return { error: 'Vui lòng nhập tên chính sách.' };
    }
    const cleanTitle = raw.title.trim();
    if (!cleanTitle) {
      return { error: 'Vui lòng nhập tên chính sách.' };
    }
    if (cleanTitle.length > 200) {
      return { error: 'Tên chính sách không được vượt quá 200 ký tự.' };
    }
    data.title = cleanTitle;
  }

  if (raw.summary !== undefined) {
    if (typeof raw.summary !== 'string') {
      return { error: 'Tóm tắt chính sách không hợp lệ.' };
    }
    const cleanSummary = raw.summary.trim();
    if (cleanSummary.length > 500) {
      return { error: 'Tóm tắt chính sách không được vượt quá 500 ký tự.' };
    }
    data.summary = cleanSummary;
  }

  if (raw.content !== undefined) {
    if (typeof raw.content !== 'string') {
      return { error: 'Nội dung chính sách không hợp lệ.' };
    }
    data.content = raw.content.trim();
  }

  if (raw.isActive !== undefined) {
    if (typeof raw.isActive !== 'boolean') {
      return { error: 'Trạng thái kích hoạt chính sách không hợp lệ.' };
    }
    data.isActive = raw.isActive;
  }

  return { data };
}

/**
 * Sinh mã định danh slug duy nhất cho chính sách bằng cách thêm hậu tố ngẫu nhiên khi bị trùng
 */
function makeUniqueSlug(baseSlug, reservedKeys) {
  if (!reservedKeys.has(baseSlug)) {
    reservedKeys.add(baseSlug);
    return baseSlug;
  }
  let candidate = `${baseSlug}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  while (reservedKeys.has(candidate)) {
    candidate = `${baseSlug}-${crypto.randomBytes(3).toString('hex')}`;
  }
  reservedKeys.add(candidate);
  return candidate;
}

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
 * - Bước tiếp theo: Kiểm tra trùng tên không phân biệt hoa/thường -> sinh slug qua toSlug() (nối thêm hậu tố chống trùng nếu đã có key)
 *   -> lưu bản ghi vào BusinessPolicy và trả JSON HTTP 201.
 */
export const createPolicy = async (req, res) => {
  try {
    const { error: validationError, data } = parsePolicyFields(req.body, { requireTitle: true });
    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError,
      });
    }

    // Kiểm tra trùng tên chính sách không phân biệt hoa/thường trong MongoDB.
    const duplicate = await BusinessPolicy.findOne({
      title: { $regex: new RegExp(`^${escapeRegex(data.title)}$`, 'i') },
    });
    if (duplicate) {
      return res.status(400).json({
        success: false,
        message: `Chính sách có tên "${data.title}" đã tồn tại trong hệ thống.`,
      });
    }

    // Tự sinh key slug; nếu trùng slug đã có thì gắn thêm hậu tố để bảo đảm duy nhất.
    let key = toSlug(data.title);
    const keyExists = await BusinessPolicy.findOne({ key });
    if (keyExists) {
      key = `${key}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const newPolicy = await BusinessPolicy.create({
      title: data.title,
      key,
      summary: data.summary ?? '',
      content: data.content ?? '',
      isActive: data.isActive ?? true,
    });

    return res.status(201).json({
      success: true,
      message: 'Tạo chính sách mới thành công.',
      data: newPolicy,
    });
  } catch (error) {
    const isClientError = error.code === 11000 || error.name === 'ValidationError';
    return res.status(isClientError ? 400 : 500).json({
      success: false,
      message: error.code === 11000 ? 'Chính sách này đã tồn tại trong hệ thống.' : (error.message || 'Không thể tạo chính sách mới.'),
    });
  }
};

/**
 * [UC-15] Cập nhật hàng loạt toàn bộ danh sách chính sách kinh doanh của toàn chuỗi (Shop Owner).
 * - Route: PUT /api/shops/policies/my-policy
 * - Chức năng:
 *   1) Yêu cầu payload dạng mảng chính sách (hoặc { policies: [...] }).
 *   2) Validate kiểu dữ liệu, kiểm tra rỗng & trùng tiêu đề trong mảng lẫn các bản ghi khác trong DB.
 *   3) Cập nhật theo bản ghi DB khớp _id/key và giữ nguyên slug key cũ của bản ghi.
 * - Bước tiếp theo: Truy vấn lại danh sách đã sắp xếp theo createdAt và trả về FE đồng bộ state.
 */
export const updateMyPolicy = async (req, res) => {
  try {
    const policiesList = Array.isArray(req.body)
      ? req.body
      : isPlainObject(req.body) && Array.isArray(req.body.policies)
      ? req.body.policies
      : null;

    if (!policiesList) {
      return res.status(400).json({
        success: false,
        message: 'Danh sách chính sách gửi lên không hợp lệ.',
      });
    }

    const seenTitles = new Set();
    const parsedItems = [];

    // Vòng 1: Validate kiểu, độ dài, không rỗng và không trùng tên trong mảng gửi lên.
    for (let idx = 0; idx < policiesList.length; idx++) {
      const item = policiesList[idx];
      if (!isPlainObject(item)) {
        return res.status(400).json({
          success: false,
          message: `Dữ liệu chính sách (mục số ${idx + 1}) không hợp lệ.`,
        });
      }

      if (typeof item.title !== 'string' || !item.title.trim()) {
        return res.status(400).json({
          success: false,
          message: `Tên chính sách (mục số ${idx + 1}) không được để trống.`,
        });
      }

      const { error: itemError, data } = parsePolicyFields(item, { requireTitle: true });
      if (itemError) {
        return res.status(400).json({
          success: false,
          message: `${itemError} (mục số ${idx + 1})`,
        });
      }

      const cleanLower = data.title.toLowerCase();
      if (seenTitles.has(cleanLower)) {
        return res.status(400).json({
          success: false,
          message: `Tên chính sách "${data.title}" bị trùng lặp trong danh mục.`,
        });
      }
      seenTitles.add(cleanLower);

      const rawId = item._id || item.id || item.key;
      const policyId = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId).trim() : '';
      if (!policyId) {
        return res.status(400).json({
          success: false,
          message: `Thiếu định danh chính sách ở mục số ${idx + 1}.`,
        });
      }

      parsedItems.push({ policyId, data });
    }

    // Tải danh sách DB hiện có để đối chiếu ID, giữ nguyên slug key cũ và chặn trùng tên với bản ghi ngoài payload.
    const existingDocs = await BusinessPolicy.find().lean();
    if (parsedItems.length === 0) {
      if (existingDocs.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'Danh sách chính sách cập nhật không được để trống.',
        });
      }
      return res.json({
        success: true,
        message: 'Cập nhật chính sách kinh doanh toàn chuỗi thành công.',
        data: [],
      });
    }

    const byId = new Map(existingDocs.map((doc) => [String(doc._id), doc]));
    const byKey = new Map(existingDocs.filter((doc) => doc.key).map((doc) => [doc.key, doc]));
    const reservedKeys = new Set(existingDocs.map((doc) => doc.key).filter(Boolean));
    const matchedDocIds = new Set();
    const resolvedUpdates = [];

    for (const { policyId, data } of parsedItems) {
      const isOid = mongoose.Types.ObjectId.isValid(policyId);
      const matched = isOid ? byId.get(policyId) : byKey.get(policyId);

      if (!matched) {
        return res.status(isOid ? 404 : 400).json({
          success: false,
          message: isOid ? 'Không tìm thấy chính sách cần cập nhật.' : 'Định danh chính sách không hợp lệ.',
        });
      }

      const matchedId = String(matched._id);
      if (matchedDocIds.has(matchedId)) {
        return res.status(400).json({
          success: false,
          message: `Chính sách "${data.title}" bị lặp lại trong danh sách cập nhật.`,
        });
      }
      matchedDocIds.add(matchedId);
      resolvedUpdates.push({ matched, isOid, policyId, data });
    }

    // Chặn trùng tên với những bản ghi DB không nằm trong danh sách payload gửi lên.
    for (const doc of existingDocs) {
      if (!matchedDocIds.has(String(doc._id))) {
        const existingTitle = String(doc.title || '').trim().toLowerCase();
        if (existingTitle && seenTitles.has(existingTitle)) {
          return res.status(400).json({
            success: false,
            message: `Chính sách có tên "${doc.title}" đã tồn tại trong hệ thống.`,
          });
        }
      }
    }

    // Vòng 2: Ghi từng chính sách vào MongoDB, chỉ sinh slug mới nếu bản ghi DB chưa có key.
    for (const { matched, isOid, policyId, data } of resolvedUpdates) {
      const updateData = {
        title: data.title,
        isActive: data.isActive !== undefined ? data.isActive : (matched.isActive ?? true),
      };
      if (data.summary !== undefined) updateData.summary = data.summary;
      if (data.content !== undefined) updateData.content = data.content;
      if (!matched.key) {
        updateData.key = makeUniqueSlug(toSlug(data.title), reservedKeys);
      }

      if (isOid) {
        await BusinessPolicy.findByIdAndUpdate(policyId, { $set: updateData }, { runValidators: true });
      } else {
        await BusinessPolicy.findOneAndUpdate({ key: policyId }, { $set: updateData }, { runValidators: true });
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
    const isClientError = error.code === 11000 || error.name === 'ValidationError' || error.name === 'CastError';
    return res.status(isClientError ? 400 : 500).json({
      success: false,
      message: error.message || 'Không thể cập nhật chính sách kinh doanh.',
    });
  }
};

/**
 * [UC-15] Cập nhật một chính sách cụ thể theo ObjectId hoặc mã slug key (Shop Owner).
 * - Route: PUT /api/shops/policies/:key
 * - Chức năng: Phân biệt filter theo ObjectId hay slug key; kiểm tra kiểu/độ dài/rỗng/trùng tên (loại trừ chính nó).
 * - Bước tiếp theo: Lưu và trả về document chính sách sau cập nhật (404 nếu không tìm thấy).
 */
export const updatePolicyByKey = async (req, res) => {
  try {
    const key = String(req.params?.key || '').trim();
    if (!key) {
      return res.status(400).json({
        success: false,
        message: 'Thiếu định danh chính sách cần cập nhật.',
      });
    }

    const { error: validationError, data } = parsePolicyFields(req.body, { requireTitle: false });
    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError,
      });
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp thông tin cần cập nhật.',
      });
    }

    const isOid = mongoose.Types.ObjectId.isValid(key);
    const filter = isOid ? { _id: key } : { key };

    if (data.title !== undefined) {
      const duplicate = await BusinessPolicy.findOne({
        title: { $regex: new RegExp(`^${escapeRegex(data.title)}$`, 'i') },
        ...(isOid ? { _id: { $ne: key } } : { key: { $ne: key } }),
      });
      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Chính sách có tên "${data.title}" đã tồn tại. Vui lòng chọn tên khác.`,
        });
      }
    }

    const updated = await BusinessPolicy.findOneAndUpdate(
      filter,
      { $set: data },
      { returnDocument: 'after', runValidators: true }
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
    const isClientError = error.code === 11000 || error.name === 'ValidationError' || error.name === 'CastError';
    return res.status(isClientError ? 400 : 500).json({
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
    const policyId = String(req.params?.key || '').trim();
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
