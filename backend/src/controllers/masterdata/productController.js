import { resolveProductPricing, isCustomerVisibleProduct, customerVisibleProductFilter } from '../../services/masterdata/productPricing.js';

import mongoose from 'mongoose';
import { Product } from '../../models/masterdata/Product.js';
import { Category } from '../../models/masterdata/Category.js';
import { ProductVariant } from '../../models/masterdata/ProductVariant.js';
import { ProductImage } from '../../models/masterdata/ProductImages.js';
import { Review } from '../../models/masterdata/Review.js';
import { productService } from '../../services/masterdata/productService.js';
import { createCrudController } from '../../generic/crudController.js';
import { enrichProductsWithInventory } from '../../services/warehouse/productInventoryHelper.js';
import { visibleImageRecords, orderedImageUrls, colorImageMap } from '../../services/masterdata/productImageHelper.js';
import { validateCalendarRentalRange } from '../../validations/sale&rental/rentalOrderValidation.js';
import { RENTAL_TURNAROUND_DAYS } from '../../services/warehouse/rentalScheduleRules.js';
import { performance } from 'node:perf_hooks';
import { homeSummaryCache, parseHomeSummaryLimit } from '../../services/masterdata/homeProductSummaryService.js';
import { loadCatalogProducts } from '../../services/masterdata/catalogProductsService.js';
import { catalogMetadataCache } from '../../services/masterdata/catalogMetadataService.js';

// Ảnh gửi cho khách: bỏ trường variantId cũ (dữ liệu chưa migrate) và ẩn ảnh của màu không còn biến thể đang bán.
const customerImageRecords = (records, variants) => visibleImageRecords(
  records.map(({ variantId, variant_id, ...record }) => record),
  variants.map((variant) => variant.color).filter(Boolean),
);

/**
 * Lấy danh sách sản phẩm theo bộ lọc, tìm kiếm, phân trang và sắp xếp
 * Endpoint: GET /api/products
 */
export const getProducts = async (req, res, next) => {
  const requestStarted = performance.now();
  if (req.query.view === 'summary') {
    const started = performance.now();
    try {
      const limit = parseHomeSummaryLimit(req.query);
      const { payload, cache, timings } = await homeSummaryCache.get(limit);
      res.set('Cache-Control', 'no-store');
      res.set('X-Home-Cache', cache);
      res.set('Server-Timing', [
        `home;dur=${(performance.now() - started).toFixed(1)}`,
        ...Object.entries(timings).map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`),
      ].join(', '));
      return res.json(payload);
    } catch (error) {
      return res.status(error.status === 400 ? 400 : 503).json({
        success: false,
        message: error.status === 400 ? error.message : 'Chưa tải được sản phẩm. Vui lòng thử lại.',
      });
    }
  }
  try {
    const {
      search,
      type, // 'all', 'rental', 'sale'
      category,
      minPrice,
      maxPrice,
      sizes,
      colors,
      condition,
      aiTryOn,
      startDate,
      dueDate,
      locationId,
      branchId,
      sort = 'newest',
      page = 1,
      limit = 8,
    } = req.query;

    const cleanStartDate = typeof startDate === 'string' ? startDate.trim() : '';
    const cleanDueDate = typeof dueDate === 'string' ? dueDate.trim() : '';
    const hasDateRange = Boolean(cleanStartDate || cleanDueDate);
    if (hasDateRange) {
      if (!cleanStartDate || !cleanDueDate) {
        return res.status(400).json({
          success: false,
          code: 'ERR_INVALID_DATES',
          message: 'Vui lòng cung cấp đầy đủ ngày nhận và ngày trả để lọc theo lịch thuê.',
        });
      }
      const range = validateCalendarRentalRange(cleanStartDate, cleanDueDate);
      if (!range.valid) {
        return res.status(400).json({
          success: false,
          code: range.code,
          message: range.message,
        });
      }
    }
    const targetLocationId = String(locationId || branchId || '').trim();
    if (targetLocationId && !mongoose.Types.ObjectId.isValid(targetLocationId)) {
      return res.status(400).json({
        success: false,
        code: 'ERR_INVALID_LOCATION',
        message: 'Mã chi nhánh lọc không hợp lệ.',
      });
    }

    // Khách chỉ thấy sản phẩm đang bán và đã được Shop Owner định giá (TASK-008).
    const query = customerVisibleProductFilter();

    // Tìm kiếm theo từ khóa
    if (search && search.trim()) {
      const searchRegex = new RegExp(search.trim(), 'i');
      query.$or = [
        { name: searchRegex },
        { brand: searchRegex },
        { description: searchRegex },
        { category: searchRegex },
        { sku: searchRegex },
        { productCode: searchRegex },
      ];
    }

    // Lọc theo hình thức: Cho thuê (rental) / Mua bán (sale) / Tất cả
    if (type && type !== 'all') {
      query.$and = query.$and || [];
      if (type === 'rental') {
        query.$and.push({
          tag: { $nin: ['sale', 'SALE'] },
          $or: [
            { tag: { $in: ['rental', 'both', 'RENTAL', 'BOTH'] } },
            { rentalPricePerDay: { $gt: 0 } },
            { rentalPricePer3Days: { $gt: 0 } },
          ],
        });
      } else if (type === 'sale') {
        query.$and.push({
          tag: { $nin: ['rental', 'RENTAL'] },
          $or: [
            { tag: { $in: ['sale', 'both', 'SALE', 'BOTH'] } },
            { salePrice: { $gt: 0 } },
          ],
        });
      }
    }

    // Lọc theo danh mục
    if (category && category !== 'all' && category !== 'Tất cả') {
      const categoryList = Array.isArray(category)
        ? category
        : category.split(',').map((c) => c.trim()).filter(Boolean);

      if (categoryList.length > 0) {
        const objectIdList = categoryList
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
          .map((id) => new mongoose.Types.ObjectId(id));

        // Tìm thêm danh mục theo tên trong bảng Category
        let matchedCategoryIds = [];
        try {
          const matchedCats = await Category.find({
            isDeleted: { $ne: true },
            name: { $in: categoryList.map((c) => new RegExp(`^${c}$`, 'i')) },
          }).select('_id').lean();
          matchedCategoryIds = matchedCats.map((c) => c._id);
        } catch (_) {}

        const allTargetCategoryIds = [...objectIdList, ...matchedCategoryIds];

        query.$and = query.$and || [];
        const catOrConditions = [
          { category: { $in: categoryList } },
          { category: { $in: categoryList.map((c) => new RegExp(c, 'i')) } },
          { name: { $in: categoryList.map((c) => new RegExp(c, 'i')) } },
        ];

        if (allTargetCategoryIds.length > 0) {
          catOrConditions.push({ categoryId: { $in: allTargetCategoryIds } });
        }

        query.$and.push({ $or: catOrConditions });
      }
    }

    // Lọc theo khoảng giá
    const parsedMinPrice = minPrice ? Number(minPrice) : null;
    const parsedMaxPrice = maxPrice ? Number(maxPrice) : null;
    if (parsedMinPrice !== null || parsedMaxPrice !== null) {
      const priceConditions = [];
      /**
       * Tạo điều kiện lọc MongoDB theo khoảng giá tối thiểu và tối đa cho trường chỉ định
       */
      const makeRange = (field) => {
        const cond = {};
        if (parsedMinPrice !== null) cond.$gte = parsedMinPrice;
        if (parsedMaxPrice !== null) cond.$lte = parsedMaxPrice;
        return { [field]: cond };
      };

      if (type === 'sale') {
        priceConditions.push(makeRange('salePrice'));
      } else if (type === 'rental') {
        priceConditions.push(makeRange('rentalPricePer3Days'));
        priceConditions.push(makeRange('rentalPricePerDay'));
      } else {
        priceConditions.push(makeRange('rentalPricePer3Days'));
        priceConditions.push(makeRange('rentalPricePerDay'));
        priceConditions.push(makeRange('salePrice'));
      }

      query.$and = query.$and || [];
      query.$and.push({ $or: priceConditions });
    }

    // Lọc theo kích cỡ (sizes)
    if (sizes) {
      const sizeList = Array.isArray(sizes)
        ? sizes
        : sizes.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      if (sizeList.length > 0) {
        query.sizes = { $in: sizeList };
      }
    }

    // Lọc theo màu sắc (colors)
    if (colors) {
      const colorList = Array.isArray(colors)
        ? colors
        : colors.split(',').map((c) => c.trim()).filter(Boolean);
      if (colorList.length > 0) {
        query.colors = { $in: colorList };
      }
    }

    // Lọc theo tình trạng (condition)
    if (condition) {
      const conditionList = Array.isArray(condition)
        ? condition
        : condition.split(',').map((c) => c.trim()).filter(Boolean);
      if (conditionList.length > 0) {
        query.condition = { $in: conditionList };
      }
    }

    // Lọc hỗ trợ thử đồ AI
    if (aiTryOn === 'true' || aiTryOn === true) {
      query.aiTryOn = true;
    }

    // Cấu hình sắp xếp
    let sortObj = { createdAt: -1 };
    if (sort === 'price_asc') {
      sortObj = { rentalPricePer3Days: 1, rentalPricePerDay: 1, salePrice: 1 };
    } else if (sort === 'price_desc') {
      sortObj = { rentalPricePer3Days: -1, rentalPricePerDay: -1, salePrice: -1 };
    } else if (sort === 'rating') {
      sortObj = { rating: -1, reviewsCount: -1 };
    } else if (sort === 'popular') {
      sortObj = { reviewsCount: -1, rating: -1 };
    } else if (sort === 'newest') {
      sortObj = { createdAt: -1 };
    }

    // Stable tie-breaker, including imported rows without createdAt.
    sortObj._id = 1;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 8);
    const skip = (pageNum - 1) * limitNum;
    const deferPagingForAvailability = true;

    if (req.query.view === 'catalog') {
      const payload = await loadCatalogProducts({
        query, sort: sortObj, page: pageNum, limit: Math.min(limitNum, 48),
        startDate: cleanStartDate, dueDate: cleanDueDate, locationId: targetLocationId, type,
      });
      res.set('Cache-Control', 'no-store');
      res.set('Server-Timing', `catalog;dur=${(performance.now() - requestStarted).toFixed(1)}`);
      return res.json(payload);
    }

    let products = [];
    let total = 0;

    try {
      const findQuery = Product.find(query)
        .select('-productType')
        .populate('categoryId')
        .populate('shopId')
        .sort(sortObj);
      if (!deferPagingForAvailability) {
        findQuery.skip(skip).limit(limitNum);
      }
      [products, total] = await Promise.all([
        findQuery.lean(),
        Product.countDocuments(query),
      ]);
    } catch (_) {
      // Fallback nếu populate gặp lỗi kết nối
      const fallbackQuery = Product.find(query)
        .select('-productType')
        .sort(sortObj);
      if (!deferPagingForAvailability) {
        fallbackQuery.skip(skip).limit(limitNum);
      }
      [products, total] = await Promise.all([
        fallbackQuery.lean(),
        Product.countDocuments(query),
      ]);
    }

    // Lấy variants từ database để làm giàu thông tin sản phẩm
    const productIds = products.map((p) => p._id);

    // Lấy thống kê đánh giá thật từ Review collection cho các sản phẩm trong danh sách
    const validProductIds = productIds
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    let reviewStats = [];
    try {
      if (validProductIds.length > 0) {
        reviewStats = await Review.aggregate([
          { $match: { productId: { $in: validProductIds }, isDeleted: { $ne: true } } },
          {
            $group: {
              _id: '$productId',
              avgRating: { $avg: '$rating' },
              totalCount: { $sum: 1 },
            },
          },
        ]);
      }
    } catch (revErr) {
      console.warn('Lỗi aggregate review stats:', revErr.message);
    }

    const reviewStatsMap = new Map();
    reviewStats.forEach((st) => {
      reviewStatsMap.set(String(st._id), {
        rating: Math.round(st.avgRating * 10) / 10,
        reviewsCount: st.totalCount,
      });
    });

    const productImages = await ProductImage.find({ productId: { $in: productIds } }).sort({ displayOrder: 1 }).lean();
    const imagesByProduct = {};
    productImages.forEach((image) => {
      const key = String(image.productId);
      if (!imagesByProduct[key]) imagesByProduct[key] = [];
      imagesByProduct[key].push(image);
    });
    let variants = [];
    try {
      variants = await ProductVariant.find({
        productId: { $in: productIds },
        status: { $nin: ['inactive', 'INACTIVE'] },
        isDeleted: { $ne: true },
      }).select('-variantName').lean();
    } catch (varErr) {
      console.warn('Lỗi lấy variants:', varErr.message);
    }

    const variantsByProduct = {};
    variants.forEach((v) => {
      const pid = String(v.productId);
      if (!variantsByProduct[pid]) variantsByProduct[pid] = [];
      variantsByProduct[pid].push(v);
    });

    // Làm giàu dữ liệu tồn kho và địa chỉ chi nhánh từ InventoryBalance / lịch thuê theo ngày
    let inventoryEnriched = [];
    try {
      inventoryEnriched = await enrichProductsWithInventory(
        products,
        variants,
        hasDateRange ? { startDate: cleanStartDate, dueDate: cleanDueDate } : {},
      );
    } catch (invErr) {
      console.warn('Lỗi enrichProductsWithInventory:', invErr.message);
      inventoryEnriched = products;
    }
    const invMap = new Map(inventoryEnriched.map((item) => [String(item._id), item]));

    // Chuẩn hóa dữ liệu 100% dựa trên database thật, tuyệt đối không dùng mock data
    const enrichedProducts = products.map((p) => {
      const pVariants = variantsByProduct[String(p._id)] || [];

      const inv = invMap.get(String(p._id)) || {};
      const inStockVariants = inv.variantAvailability
        ? pVariants.filter((v) => {
            const entry = inv.variantAvailability[String(v._id)];
            if (!entry) return false;
            if (targetLocationId) return (entry.byLocation?.[targetLocationId]?.available || 0) > 0;
            if (entry.total > 0) return true;
            if (!hasDateRange && type !== 'sale' && String(p.tag || '').toLowerCase() !== 'sale') {
              return Object.values(entry.byLocation || {}).some((cell) => (cell.renting || 0) > 0);
            }
            return false;
          })
        : pVariants;

      // Kích cỡ thực tế từ các biến thể còn hàng
      const sizesSet = new Set();
      inStockVariants.forEach((v) => {
        if (v.size) sizesSet.add(String(v.size));
      });
      const finalSizes = Array.from(sizesSet);

      // Màu sắc thực tế từ các biến thể còn hàng
      const colorsSet = new Set();
      inStockVariants.forEach((v) => {
        if (v.color) colorsSet.add(String(v.color));
      });
      const finalColors = Array.from(colorsSet);

      // Giá thuê thực tế
      let rentalPricePerDay = p.rentalPricePerDay || 0;
      let rentalPricePer3Days = p.rentalPricePer3Days || 0;
      if (!rentalPricePer3Days && rentalPricePerDay) {
        rentalPricePer3Days = rentalPricePerDay * 3;
      }

      // Giá bán thực tế
      let salePrice = p.salePrice || 0;

      // Tiền cọc thực tế
      let deposit = p.deposit || 0;

      // Hình ảnh thực tế từ database
      const imageRecords = customerImageRecords(imagesByProduct[String(p._id)] || [], pVariants);
      let images = imageRecords.length ? orderedImageUrls(imageRecords) : Array.isArray(p.images) ? p.images.filter(Boolean) : [];
      if (images.length === 0 && p.image) {
        images = [p.image];
      }

      // Tên danh mục thực tế
      const categoryName =
        (Array.isArray(p.categoryId) ? p.categoryId.map((item) => item?.name).filter(Boolean).join(', ') : p.categoryId?.name) ||
        (Array.isArray(p.category) && p.category.length > 0 ? p.category.join(', ') : null) ||
        '';

      const quantity = inv.quantity != null ? inv.quantity : 0;
      const quantityOnHand = inv.quantityOnHand != null ? inv.quantityOnHand : 0;
      const quantityAvailable = inv.quantityAvailable != null ? inv.quantityAvailable : 0;
      const rentalPoolQuantity = inv.rentalPoolQuantity != null ? inv.rentalPoolQuantity : quantityAvailable;
      const branchAddress = inv.branchAddress || '';
      const branchName = inv.branchName || '';
      const branches = inv.branches || [];

      return {
        ...p,
        variants: pVariants,
        sizes: finalSizes,
        colors: finalColors,
        rentalPricePerDay,
        rentalPricePer3Days,
        salePrice,
        deposit,
        image: images[0] || p.image || '',
        images,
        imageRecords,
        colorImages: colorImageMap(imageRecords),
        shopId: p.shopId || { name: p.brand || 'Vestora Fashion Store' },
        categoryName,
        quantity,
        quantityOnHand,
        quantityAvailable,
        rentalPoolQuantity,
        branchAddress,
        branchName,
        branches,
        variantAvailability: inv.variantAvailability,
        rating: reviewStatsMap.has(String(p._id))
          ? reviewStatsMap.get(String(p._id)).rating
          : (typeof p.rating === 'number' && p.reviewsCount > 0 ? p.rating : 0),
        reviewsCount: reviewStatsMap.has(String(p._id))
          ? reviewStatsMap.get(String(p._id)).reviewsCount
          : (typeof p.reviewsCount === 'number' && p.reviewsCount > 0 ? p.reviewsCount : 0),
        inStock: inv.inStock != null ? inv.inStock : (quantityAvailable > 0),
      };
    });

    // TASK-012: Phát hiện sản phẩm hết hàng ở tất cả chi nhánh (chỉ chạy khi kiểm tra tồn toàn cục, không chạy khi lọc theo ngày thuê)
    // Với sản phẩm có cho thuê: nếu còn hàng có thể lên lịch thuê (rentalPoolQuantity > 0, vd đang có đơn tương lai hoặc đang renting) thì KHÔNG đánh dấu hết hàng.
    if (!hasDateRange) {
      const outOfStockToMark = [];
      enrichedProducts.forEach((item) => {
        const isSaleOnly = String(item.tag || '').toLowerCase() === 'sale';
        const hasRentableStock = !isSaleOnly && Number(item.rentalPoolQuantity ?? 0) > 0;
        const isZeroStock = Number(item.quantityAvailable ?? 0) <= 0 && !hasRentableStock;
        const isRestockRequested = Boolean(item.restockRequestedAt);
        if (isZeroStock && !isRestockRequested && item.isOutOfStock !== true) {
          outOfStockToMark.push(item._id);
        }
      });
      if (outOfStockToMark.length) {
        Product.updateMany(
          { _id: { $in: outOfStockToMark } },
          { $set: { isOutOfStock: true, outOfStockAt: new Date() } }
        ).catch((err) => console.error('[TASK-012] Auto-update outOfStock error:', err.message));
      }
    }

    // TASK-012 + R3-03: Ẩn sản phẩm hết hàng (hoặc hết hàng trong khoảng ngày / chi nhánh đã chọn)
    const filteredVisibleProducts = enrichedProducts.filter((item) => {
      if (item.isOutOfStock === true) return false;
      if (targetLocationId) {
        const branchRow = (item.branches || []).find((b) => String(b.locationId) === targetLocationId);
        return Boolean(branchRow && Number(branchRow.quantityAvailable || 0) > 0);
      }
      const isSaleOnly = String(item.tag || '').toLowerCase() === 'sale';
      const allowRentableInTab = type !== 'sale' && !isSaleOnly && Number(item.rentalPoolQuantity ?? 0) > 0;
      const isZeroStock = Number(item.quantityAvailable ?? 0) <= 0;
      const isRestockRequested = Boolean(item.restockRequestedAt);
      if (hasDateRange) return !isZeroStock;
      if (isZeroStock && !allowRentableInTab) return false;
      return true;
    });

    const customerVisibleProducts = deferPagingForAvailability
      ? filteredVisibleProducts.slice(skip, skip + limitNum)
      : filteredVisibleProducts;
    const effectiveTotal = deferPagingForAvailability ? filteredVisibleProducts.length : total;

    res.json({
      success: true,
      data: customerVisibleProducts,
      pagination: {
        total: effectiveTotal,
        page: pageNum,
        totalPages: Math.ceil(effectiveTotal / limitNum) || 1,
        limit: limitNum,
      },
    });
  } catch (error) {
    console.error('Lỗi getProducts:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Lỗi khi lấy danh sách sản phẩm',
      data: [],
      pagination: {
        total: 0,
        page: 1,
        totalPages: 1,
        limit: 8,
      },
    });
  }
};

/**
 * Lấy chi tiết sản phẩm theo ID hoặc mã sản phẩm / sku
 * Endpoint: GET /api/products/:id
 */
export const getProductById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const cleanStartDate = typeof req.query?.startDate === 'string' ? req.query.startDate.trim() : '';
    const cleanDueDate = typeof req.query?.dueDate === 'string' ? req.query.dueDate.trim() : '';
    const hasDateRange = Boolean(cleanStartDate || cleanDueDate);
    if (hasDateRange) {
      if (!cleanStartDate || !cleanDueDate) {
        return res.status(400).json({
          success: false,
          code: 'ERR_INVALID_DATES',
          message: 'Vui lòng cung cấp đầy đủ ngày nhận và ngày trả để kiểm tra tồn theo lịch.',
        });
      }
      const range = validateCalendarRentalRange(cleanStartDate, cleanDueDate);
      if (!range.valid) {
        return res.status(400).json({
          success: false,
          code: range.code,
          message: range.message,
        });
      }
    }
    let product = null;

    if (mongoose.Types.ObjectId.isValid(id)) {
      try {
        product = await Product.findById(id)
          .select('-productType')
          .populate('categoryId')
          .populate('shopId')
          .lean();
      } catch (e) {
        product = await Product.findById(id).select('-productType').lean();
      }
    }

    if (!product) {
      try {
        product = await Product.findOne({
          $or: [{ productCode: id }, { sku: id }],
          isDeleted: { $ne: true },
        })
          .select('-productType')
          .populate('categoryId')
          .populate('shopId')
          .lean();
      } catch (e) {
        product = await Product.findOne({
          $or: [{ productCode: id }, { sku: id }],
          isDeleted: { $ne: true },
        }).select('-productType').lean();
      }
    }

    // Chưa định giá → 404 như sản phẩm không tồn tại (TASK-008).
    if (!isCustomerVisibleProduct(product)) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy sản phẩm.' });
    }

    let variants = [];
    try {
      variants = await ProductVariant.find({
        productId: product._id,
        status: { $nin: ['inactive', 'INACTIVE'] },
        isDeleted: { $ne: true },
      }).select('-variantName').lean();
    } catch (e) {
      console.warn('Lỗi lấy variants:', e.message);
    }

    let inventoryEnriched = [];
    try {
      inventoryEnriched = await enrichProductsWithInventory(
        [product],
        variants,
        hasDateRange ? { startDate: cleanStartDate, dueDate: cleanDueDate } : {},
      );
    } catch (invErr) {
      console.warn('Lỗi enrichProductsWithInventory in getProductById:', invErr.message);
      inventoryEnriched = [product];
    }
    const invData = inventoryEnriched[0] || {};
    const quantity = invData.quantity != null ? invData.quantity : 0;
    const quantityOnHand = invData.quantityOnHand != null ? invData.quantityOnHand : 0;
    const quantityAvailable = invData.quantityAvailable != null ? invData.quantityAvailable : 0;
    const rentalPoolQuantity = invData.rentalPoolQuantity != null ? invData.rentalPoolQuantity : quantityAvailable;
    const branchAddress = invData.branchAddress || '';
    const branchName = invData.branchName || '';
    const branches = invData.branches || [];
    const inv = invData;

    // TASK-012: Hết hàng ở tất cả chi nhánh và không có yêu cầu nhập hàng -> ẩn với khách hàng (404)
    // Khi khách tra theo khoảng ngày cụ thể (hasDateRange) hoặc sản phẩm cho thuê còn món có thể lên lịch (rentalPoolQuantity > 0), vẫn trả 200.
    const isSaleOnly = String(product.tag || '').toLowerCase() === 'sale';
    const hasRentableStock = !isSaleOnly && rentalPoolQuantity > 0;
    if (!hasDateRange && quantityAvailable <= 0 && !hasRentableStock) {
      Product.updateOne(
        { _id: product._id, isOutOfStock: { $ne: true } },
        { $set: { isOutOfStock: true, outOfStockAt: new Date() } }
      ).catch(() => {});
      return res.status(404).json({ success: false, message: 'Sản phẩm hiện đang hết hàng tại tất cả chi nhánh.' });
    }

    let imageRecords = [];
    try {
      imageRecords = await ProductImage.find({ productId: product._id }).sort({ displayOrder: 1 }).lean();
    } catch (e) {
      console.warn('Lỗi lấy imageRecords:', e.message);
    }

    imageRecords = customerImageRecords(imageRecords, variants);
    const images = imageRecords.length
      ? orderedImageUrls(imageRecords)
      : Array.isArray(product.images) && product.images.length
      ? product.images.filter(Boolean)
      : product.image
      ? [product.image]
      : [];

    // Kích cỡ và màu sắc từ các biến thể còn hàng
    const inStockVariants = inv.variantAvailability
      ? variants.filter((v) => (inv.variantAvailability[String(v._id)]?.total || 0) > 0)
      : variants;

    const sizesSet = new Set();
    inStockVariants.forEach((v) => {
      if (v.size) sizesSet.add(String(v.size));
    });
    const sizes = Array.from(sizesSet);

    const colorsSet = new Set();
    inStockVariants.forEach((v) => {
      if (v.color) colorsSet.add(String(v.color));
    });
    const colors = Array.from(colorsSet);

    /**
     * Tính mức giá dương nhỏ nhất của trường giá tương ứng trên các biến thể sản phẩm
     */
    const minVariantPrice = (field) => {
      const values = variants.map((v) => resolveProductPricing(product, v)[field]).filter((n) => Number.isFinite(n) && n > 0);
      return values.length > 0 ? Math.min(...values) : 0;
    };

    // Giá thuê thực tế
    const rentalPricePerDay = product.rentalPricePerDay || minVariantPrice('rentalPricePerDay');
    const rentalPricePer3Days =
      product.rentalPricePer3Days || (rentalPricePerDay ? rentalPricePerDay * 3 : 0);

    // Giá bán thực tế
    const salePrice = product.salePrice || minVariantPrice('salePrice');

    // Tiền cọc thực tế
    const deposit = product.deposit || minVariantPrice('deposit');

    // Tên danh mục thực tế
    const categoryName =
      (Array.isArray(product.categoryId)
        ? product.categoryId.map((item) => item?.name).filter(Boolean).join(', ')
        : product.categoryId?.name) ||
      (Array.isArray(product.category) && product.category.length > 0
        ? product.category.join(', ')
        : null) ||
      '';

    const shopId = product.shopId || { name: product.brand || 'Vestora Fashion Store' };

    let realRating = 0;
    let realReviewsCount = 0;
    try {
      const revAgg = await Review.aggregate([
        { $match: { productId: product._id, isDeleted: { $ne: true } } },
        {
          $group: {
            _id: '$productId',
            avgRating: { $avg: '$rating' },
            totalCount: { $sum: 1 },
          },
        },
      ]);
      if (revAgg.length > 0) {
        realRating = Math.round(revAgg[0].avgRating * 10) / 10;
        realReviewsCount = revAgg[0].totalCount;
      } else if (typeof product.rating === 'number' && product.reviewsCount > 0) {
        realRating = product.rating;
        realReviewsCount = product.reviewsCount;
      }
    } catch (e) {
      console.warn('Lỗi aggregate review for product detail:', e.message);
    }

    res.json({
      success: true,
      data: {
        ...product,
        shopId,
        variants: variants.map(v => ({ ...v, pricing: resolveProductPricing(product, v) })),
        inventoryKnown: invData.inventoryKnown === true,
        sizes,
        colors,
        rentalPricePerDay,
        rentalPricePer3Days,
        salePrice,
        deposit,
        image: images[0] || product.image || '',
        images,
        imageRecords,
        colorImages: colorImageMap(imageRecords),
        categoryName,
        quantity,
        quantityOnHand,
        quantityAvailable,
        rentalPoolQuantity,
        branchAddress,
        branchName,
        branches,
        variantAvailability: inv.variantAvailability,
        ...(hasDateRange ? { rentalSchedule: { startDate: cleanStartDate, dueDate: cleanDueDate, turnaroundDays: RENTAL_TURNAROUND_DAYS } } : {}),
        rating: realRating,
        reviewsCount: realReviewsCount,
        inStock: inv.inStock != null ? inv.inStock : (quantity > 0),
          // inStock
          // variants
      },
    });
  } catch (error) {
    console.error('Lỗi getProductById:', error);
    res.status(500).json({ success: false, message: error.message || 'Lỗi lấy chi tiết sản phẩm' });
  }
};

/**
 * Lấy danh sách danh mục và số lượng phục vụ bộ lọc sidebar
 * Endpoint: GET /api/products/meta/filters
 * 100% dữ liệu thực từ MongoDB Atlas.
 */
export const getFilterMeta = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await catalogMetadataCache.get());
  } catch (error) {
    console.error('Lỗi getFilterMeta:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Lỗi khi lấy thông tin bộ lọc',
      data: {
        categories: [],
        categoryCounts: {},
        sizeCounts: {},
        colorCounts: {},
        conditionCounts: {},
        totalProducts: 0,
      },
    });
  }
};

export const productController = createCrudController(productService);
