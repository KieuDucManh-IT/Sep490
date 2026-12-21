import jwt from 'jsonwebtoken';
import User from '../models/system/User.js';
import Wardrobe from '../models/system/Wardrobe.js';
import { Product } from '../models/masterdata/Product.js';
import { isCustomerVisibleProduct } from './masterdata/productPricing.js';

/**
 * Giải mã JWT token tùy chọn để lấy thông tin người dùng nếu hợp lệ
 */
export async function resolveOptionalUserFromToken(token) {
  if (!token) return null;
  const decoded = jwt.verify(token, process.env.JWT_SECRET || 'your_jwt_secret');
  const userId = decoded.id || decoded.userId || decoded._id;
  if (!userId) return null;
  return User.findById(userId).select('-password').lean();
}

/**
 * Lấy danh sách trang phục trong tủ đồ theo userId hoặc guestId kèm ngày lưu
 */
export async function listWardrobeItems({ userId, guestId }) {
  const query = {};
  if (userId) {
    query.$or = [{ userId }];
    if (guestId) {
      query.$or.push({ guestId });
    }
  } else if (guestId) {
    query.guestId = guestId;
  }

  const items = await Wardrobe.find(query).sort({ createdAt: -1 }).lean();

  return items.map((item) => ({
    ...item,
    id: item._id.toString(),
    savedDate: item.createdAt
      ? new Date(item.createdAt).toLocaleDateString('vi-VN', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })
      : 'Hôm nay',
  }));
}

/**
 * Kiểm tra sản phẩm, chống trùng ảnh thử đồ và lưu trang phục vào tủ đồ
 */
export async function saveWardrobeItem(payload, { userId, cookieGuestId }) {
  const {
    productId,
    productCode,
    title,
    image,
    tryOnImageUrl,
    category,
    typeBadge,
    matchScore,
    aiNote,
    price,
    priceUnit,
    selectedSize,
    tags,
    guestId,
  } = payload;

  if (!title && !productId) {
    const err = new Error('Thiếu thông tin sản phẩm cần lưu vào tủ đồ.');
    err.status = 400;
    throw err;
  }

  let finalTitle = title;
  let finalImage = image;
  let finalPrice = price || 0;
  let finalCategory = category || 'Thời trang cao cấp';
  let finalProductCode = productCode || '';

  if (productId) {
    try {
      const prod = await Product.findById(productId).lean();
      if (prod && !isCustomerVisibleProduct(prod)) {
        const err = new Error(`Sản phẩm [${prod.name || productId}] chưa được mở bán.`);
        err.status = 422;
        throw err;
      }
      if (prod) {
        if (!finalTitle) finalTitle = prod.name;
        if (!finalImage) finalImage = prod.image || (Array.isArray(prod.images) && prod.images[0]);
        if (!finalPrice) finalPrice = prod.rentalPricePerDay || prod.salePrice || 0;
        if (!finalCategory && Array.isArray(prod.category)) {
          finalCategory = prod.category[0] || 'Thời trang cao cấp';
        }
        if (!finalProductCode) finalProductCode = prod.productCode || '';
      }
    } catch (prodErr) {
      if (prodErr.status) throw prodErr;
      console.warn('[WardrobeService] Không tìm thấy sản phẩm:', prodErr.message);
    }
  }

  const targetUserId = userId || null;
  const targetGuestId = guestId || cookieGuestId || null;

  if (tryOnImageUrl) {
    const duplicateQuery = { tryOnImageUrl };
    if (targetUserId) {
      duplicateQuery.userId = targetUserId;
    } else if (targetGuestId) {
      duplicateQuery.guestId = targetGuestId;
    }

    const existingItem = await Wardrobe.findOne(duplicateQuery).lean();
    if (existingItem) {
      return {
        alreadySaved: true,
        data: existingItem,
        message: 'Trang phục và ảnh thử này đã có sẵn trong tủ đồ của bạn!',
      };
    }
  }

  const newWardrobeItem = await Wardrobe.create({
    userId: targetUserId,
    guestId: targetGuestId,
    productId: productId || null,
    productCode: finalProductCode,
    title: finalTitle || 'Trang phục thử đồ AI',
    image: finalImage || '',
    tryOnImageUrl: tryOnImageUrl || '',
    category: finalCategory,
    typeBadge: typeBadge || 'rental',
    matchScore: Number(matchScore) || 98,
    aiNote:
      aiNote ||
      'Đã thử qua AI Try-On thành công. Thiết kế vừa vặn và tôn vóc dáng của bạn.',
    price: Number(finalPrice) || 0,
    priceUnit: priceUnit || '/ ngày',
    selectedSize: selectedSize || 'S',
    tags: Array.isArray(tags) && tags.length > 0 ? tags : ['tryon-history', 'ai-suggested'],
  });

  return {
    alreadySaved: false,
    data: newWardrobeItem,
    message: 'Đã lưu trang phục vào Tủ Đồ Cá Nhân thành công!',
  };
}

/**
 * Xóa một trang phục khỏi tủ đồ theo ID và báo lỗi 404 nếu không thấy
 */
export async function deleteWardrobeItemById(id) {
  const item = await Wardrobe.findByIdAndDelete(id);
  if (!item) {
    const err = new Error('Trang phục không tồn tại hoặc đã được gỡ bỏ.');
    err.status = 404;
    throw err;
  }
  return item;
}
