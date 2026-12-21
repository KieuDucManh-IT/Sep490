import {
  resolveOptionalUserFromToken,
  listWardrobeItems,
  saveWardrobeItem,
  deleteWardrobeItemById,
} from '../services/wardrobeService.js';

/**
 * Middleware xác thực tuỳ chọn (khách vãng lai hoặc thành viên đã đăng nhập)
 */
export async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.get?.('Authorization') || req.headers?.authorization || '';
    const token =
      typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : req.cookies?.token;

    const user = await resolveOptionalUserFromToken(token);
    if (user) req.user = user;
  } catch (_) {}
  next();
}

/**
 * Lấy danh sách trang phục trong tủ đồ cá nhân theo người dùng hoặc mã khách
 */
export async function getWardrobe(req, res) {
  try {
    const formattedItems = await listWardrobeItems({
      userId: req.user?._id,
      guestId: req.query.guestId,
    });
    return res.json({ success: true, data: formattedItems });
  } catch (err) {
    console.error('[WardrobeController] Lỗi lấy tủ đồ:', err);
    return res.status(500).json({
      success: false,
      message: 'Không thể tải tủ đồ cá nhân, vui lòng thử lại.',
    });
  }
}

/**
 * Lưu trang phục vào tủ đồ cá nhân của người dùng hoặc khách và báo nếu đã tồn tại
 */
export async function createWardrobeItem(req, res) {
  try {
    const result = await saveWardrobeItem(req.body, {
      userId: req.user?._id,
      cookieGuestId: req.cookies?.guestId,
    });

    return res.status(result.alreadySaved ? 200 : 201).json({
      success: true,
      ...(result.alreadySaved ? { alreadySaved: true } : {}),
      data: result.data,
      message: result.message,
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[WardrobeController] Lỗi lưu tủ đồ:', err);
    return res.status(500).json({
      success: false,
      message: err.message || 'Lỗi khi lưu vào tủ đồ cá nhân.',
    });
  }
}

/**
 * Xóa trang phục khỏi tủ đồ cá nhân theo mã định danh
 */
export async function deleteWardrobeItem(req, res) {
  try {
    await deleteWardrobeItemById(req.params.id);
    return res.json({
      success: true,
      message: 'Đã bỏ trang phục khỏi tủ đồ cá nhân.',
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    console.error('[WardrobeController] Lỗi xoá tủ đồ:', err);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi gỡ trang phục khỏi tủ đồ.',
    });
  }
}
