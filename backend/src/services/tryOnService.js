import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Replicate from 'replicate';
import cloudinary, { uploadToCloudinary } from '../config/cloudinary.js';
import { Product } from '../models/masterdata/Product.js';
import ProductImage from '../models/masterdata/ProductImages.js';
import { pickRepresentativeImage, imageUrlForColor } from './masterdata/productImageHelper.js';
import { isCustomerVisibleProduct } from './masterdata/productPricing.js';

const SILHOUETTE_LENGTH_DICT = [
  [/maxi|chạm gót|cham got|dài thướt tha|floor-length|dạ hội|da hoi|evening gown|gown/, 'floor-length'],
  [/midi|qua gối|qua goi|dáng dài|dang dai|đầm dài|dam dai|váy dài|vay dai/, 'midi-length'],
  [/ngắn|ngan|mini|dáng lửng|dang lung|cropped|croptop/, 'short mini length'],
  [/xòe|xoe|chữ a|chu a|a-line|công chúa|cong chua/, 'flared A-line silhouette'],
  [/ôm|om|body|bút chì|but chi|pencil|fitted/, 'fitted silhouette'],
  [/suông|suong|oversize|rộng|rong|babydoll|loose/, 'relaxed loose silhouette'],
  [/xếp ly|xếp li|dập ly|dap ly|ly xếp|pleat|pleated/, 'sharp pleated'],
  [/xẻ tà|xe ta|slit/, 'side slit'],
  [/cạp cao|cap cao|high-waisted/, 'high-waisted'],
  [/ống rộng|ong rong|ống suông|ong suong|culottes|wide-leg/, 'wide-leg'],
];

const DETAILS_DICT = [
  [/cổ vuông|co vuong|square neck/, 'square neckline'],
  [/cổ chữ v|co chu v|\bcổ v\b|\bv-neck/, 'V-neckline'],
  [/cổ tròn|co tron|crew neck/, 'round neckline'],
  [/cổ trụ|co tru|cổ tàu|co tau|mandarin collar/, 'mandarin collar'],
  [/cổ đức|co duc|cổ sơ mi|shirt collar/, 'pointed shirt collar'],
  [/cổ yếm|co yem|halter/, 'halter neckline'],
  [/trễ vai|tre vai|off-shoulder/, 'off-shoulder'],
  [/hai dây|hai day|spaghetti strap/, 'spaghetti straps'],
  [/cúp ngực|cup nguc|strapless/, 'strapless sweetheart neckline'],
  [/tay dài|tay dai|dài tay|dai tay|long sleeve/, 'long sleeves'],
  [/tay lỡ|tay lo|three-quarter/, 'three-quarter sleeves'],
  [/tay ngắn|tay ngan|cộc tay|coc tay|short sleeve/, 'short sleeves'],
  [/tay bồng|tay bong|tay phồng|tay phong|puff sleeve/, 'puff sleeves'],
  [/sát nách|sat nach|không tay|khong tay|sleeveless/, 'sleeveless'],
  [/cúc ngọc|đính cúc|dinh cuc|button/, 'buttoned front'],
  [/thắt eo|that eo|chiết eo|chiet eo|belted|cinched/, 'cinched waist'],
  [/nơ|bow/, 'bow detail'],
  [/bèo nhún|beo nhun|ruffle/, 'ruffle trim'],
];

const MATERIAL_DICT = [
  [/nhung|velvet/, 'velvet fabric'],
  [/lụa|lua|satin|silk/, 'silk satin fabric'],
  [/ren|lace/, 'lace fabric'],
  [/tweed|dạ|da\b/, 'tweed wool fabric'],
  [/voan|chiffon/, 'sheer chiffon fabric'],
  [/linen|đũi|dui/, 'linen fabric'],
  [/cotton|thun/, 'soft cotton fabric'],
  [/jean|jeans|denim|bò/, 'denim fabric'],
  [/kaki|khaki|twill/, 'structured twill khaki fabric'],
  [/len|dệt kim|det kim|knit/, 'knitted fabric'],
  [/da\b|leather/, 'leather fabric'],
];

const PATTERN_DICT = [
  [/hoa nhí|hoa văn|hoa van|floral/, 'floral print'],
  [/kẻ sọc|ke soc|sọc|striped/, 'striped pattern'],
  [/caro|plaid|checkered/, 'plaid checkered pattern'],
  [/chấm bi|cham bi|polka/, 'polka dot pattern'],
  [/trơn|tron|solid/, 'solid color'],
];

const COLOR_DICT = [
  [/trắng|white/, 'white'],
  [/đen|black/, 'black'],
  [/be|beige|kem|cream/, 'beige cream'],
  [/xanh navy|navy/, 'navy blue'],
  [/xanh rêu|olive|xanh lá|green/, 'green'],
  [/xanh|blue/, 'blue'],
  [/đỏ đô|rượu vang|burgundy|wine/, 'burgundy'],
  [/đỏ|red/, 'red'],
  [/hồng|pink/, 'pink'],
  [/vàng|gold|yellow/, 'gold yellow'],
  [/nâu|brown/, 'brown'],
  [/tím|purple/, 'purple'],
  [/xám|ghi|grey|gray/, 'grey'],
];


let replicateClient = null;

// Bộ nhớ đệm lưu ảnh trang phục đã bóc tách để tránh gọi lại Replicate nhiều lần
const garmentIsolationCache = new Map();

/**
 * Khởi tạo và trả về singleton Replicate client từ biến môi trường REPLICATE_API_TOKEN
 */
function getReplicateClient() {
  if (!replicateClient) {
    const token = process.env.REPLICATE_API_TOKEN;
    if (!token) {
      throw new Error('Chưa cấu hình REPLICATE_API_TOKEN trong file môi trường .env');
    }
    replicateClient = new Replicate({ auth: token, useFileOutput: false });
  }
  return replicateClient;
}

/**
 * Wrapper gọi Replicate có cơ chế tự động chờ và thử lại (Auto-retry & Backoff)
 * khi gặp mã lỗi 429 Too Many Requests (Rate limit / Throttled).
 */
async function safeReplicateRun(modelVersion, options, maxRetries = 2) {
  const replicate = getReplicateClient();
  let attempt = 0;

  while (attempt <= maxRetries) {
    try {
      return await replicate.run(modelVersion, options);
    } catch (err) {
      const errText = String(err?.message || err || '');
      const isRateLimit =
        err?.status === 429 ||
        /429|throttled|rate limit|too many requests/i.test(errText);

      if (isRateLimit && attempt < maxRetries) {
        attempt++;
        let waitSeconds = 9;
        const retryMatch =
          errText.match(/retry_after["':\s]*(\d+)/i) ||
          errText.match(/resets in ~?(\d+)s/i);
        if (retryMatch && retryMatch[1]) {
          waitSeconds = Math.min(Math.max(parseInt(retryMatch[1], 10), 3), 15);
        }

        console.warn(
          `[TryOnService] Replicate bị 429 Rate Limit (Lần ${attempt}/${maxRetries}). Đang tự động đợi ${waitSeconds}s rồi thử lại...`
        );
        await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000 + 800));
        continue;
      }

      if (isRateLimit) {
        throw new Error(
          'Hệ thống AI đang tạm thời đạt giới hạn (Rate limit 6 lượt/phút do tài khoản Replicate dưới $5 credit). Vui lòng đợi khoảng 10 giây và thử lại, hoặc nạp thêm credit Replicate để mở khóa tốc độ cao.'
        );
      }

      throw err;
    }
  }
}

/**
 * Trích xuất URL ảnh từ các dạng output khác nhau của Replicate SDK.
 */
function extractReplicateOutputUrl(output) {
  if (!output) return '';
  if (typeof output === 'string') return output;
  if (typeof output.url === 'function') {
    const resolvedUrl = output.url();
    return typeof resolvedUrl === 'string' ? resolvedUrl : resolvedUrl?.href || String(resolvedUrl);
  }
  if (Array.isArray(output) && output.length > 0) {
    const item = output[0];
    return typeof item === 'string' ? item : item?.url ? String(item.url()) : String(item);
  }
  if (typeof output.toString === 'function') {
    return output.toString();
  }
  return '';
}

/**
 * Phân biệt chi tiết nhóm trang phục bên trong category 'dresses'
 * để tách riêng Đầm/Váy liền (không ống quần) với Bộ Suit/Jumpsuit (có ống quần).
 */
export function detectGarmentSubType(rawName = '', categoryStr = '') {
  const combined = `${rawName} ${categoryStr}`.toLowerCase();

  // Kiểm tra Áo dài trước (tránh bị từ khóa chung lấn át)
  if (/áo dài|ao dai/.test(combined)) {
    return 'traditional_ao_dai';
  }

  // Kiểm tra Jumpsuit trước (tránh bị tính từ như "cổ điển" hoặc "dài" kéo sang đầm)
  if (/jumpsuit/.test(combined)) {
    return 'jumpsuit_or_set';
  }

  // Kiểm tra Đầm/Váy liền trước khi bắt "combo/set" (vd: "Combo đầm dạ hội" vẫn là đầm)
  // if (
  //   !/chân váy|chan vay/.test(combined) &&
  //   /đầm|dam|váy liền|vay lien|váy ngắn|vay ngan|váy mini|vay mini|dạ hội|da hoi|evening gown|gown|maxi|midi|mini dress|dress|váy xòe|vay xoe|váy suông|vay suong|váy body|váy cưới|vay cuoi|sườn xám|suon xam|cheongsam|babydoll/.test(
  //     combined
  //   )
  // ) {
  //   return 'full_dress';
  // }
  if (
    !/chân váy|chan vay/.test(combined) &&
    /đầm|dam|váy liền|vay lien|dạ hội|da hoi|evening gown|gown|maxi|midi|mini dress|dress|váy xòe|vay xoe|váy suông|vay suong|váy body|váy cưới|vay cuoi|sườn xám|suon xam|cheongsam|babydoll/.test(
      combined
    )
  ) {
    return 'full_dress';
  }

  if (
    /jumpsuit|bộ vest|bộ suit|bo vest|bo suit|set vest|cả bộ|ca bo|nguyên bộ|nguyen bo|bộ quần áo|set đồ|combo|two-piece|suit set/.test(
      combined
    )
  ) {
    return 'jumpsuit_or_set';
  }

  return 'other';
}

/**
 * Helper khớp từ điển: trả về token đầu tiên (single) hoặc tất cả token khớp (multi).
 */
function matchDictionary(text, entries, multiple = false) {
  const matched = [];
  for (const [regex, token] of entries) {
    if (regex.test(text)) {
      if (!multiple) return token;
      if (!matched.includes(token)) matched.push(token);
    }
  }
  return multiple ? matched : null;
}

/**
 * Ghép thông tin từ Product (name + material + description + selectedColor)
 * để bộ từ điển 4 trục trích xuất đầy đủ phom dáng, độ dài, cổ/tay và chất liệu.
 */
function buildProductPromptSource(product, selectedColor = '', existingDescription = '') {
  if (!product) return existingDescription || '';
  const baseName = existingDescription || product.name || '';
  const cleanDesc =
    typeof product.description === 'string'
      ? product.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 350)
      : '';
  const material = typeof product.material === 'string' ? product.material.trim() : '';

  const parts = [baseName];
  if (material && !baseName.toLowerCase().includes(material.toLowerCase())) {
    parts.push(material);
  }
  if (cleanDesc) {
    parts.push(cleanDesc);
  }
  let combined = parts.filter(Boolean).join('. ');
  if (selectedColor && !combined.toLowerCase().includes(`màu ${selectedColor.toLowerCase()}`)) {
    combined = `${combined} màu ${selectedColor}`;
  }
  return combined;
}


/**
 * Bộ từ điển 4 trục chuyển đổi mô tả sản phẩm sang prompt tiếng Anh chuẩn thời trang:
 * Trục 1: Loại trang phục | Trục 2: Phom dáng & Độ dài | Trục 3: Cổ/Tay/Chi tiết | Trục 4: Chất liệu, Họa tiết & Màu sắc
 */
export function enhanceGarmentDescription(rawName = '', category = 'upper_body', subType = null) {
  const lower = (rawName || '').toLowerCase();
  const resolvedSubType = subType || detectGarmentSubType(rawName, category);
  const tokens = [];

  // Trục 1: Loại trang phục (Garment Type)
  if (category === 'accessories') {
    const accToken = matchDictionary(lower, [
      [/túi|tui|bag|clutch|handbag|tote/, 'luxury designer leather handbag accessory carried by model'],
      [/kính|kinh|glasses|sunglasses|eyewear/, 'stylish designer fashion sunglasses eyewear on face'],
      [/mũ|nón|hat|cap|beret/, 'fashion elegant hat headwear'],
      [/khuyên|vòng|dây chuyền|jewelry|necklace|earrings/, 'luxury sparkling jewelry fashion accessory'],
      [/giày|giay|shoes|heels|sneakers|boots/, 'designer high-end footwear shoes'],
      [/khăn|scarf/, 'silk luxury scarf wrapped around neck'],
    ]);
    tokens.push(accToken || 'luxury fashion accessory');
  } else if (category === 'lower_body' || /chân váy|chan vay/.test(lower)) {
    const lowerToken = matchDictionary(lower, [
      [/chân váy|chan vay|skirt/, 'fashion skirt'],
      [/quần âu|quan au|quần tây|quan tay|trousers|slacks/, 'tailored formal trousers'],
      [/quần đùi|quần short|shorts/, 'stylish shorts'],
      [/jean|jeans|quần bò/, 'denim jeans'],
      [/legging/, 'fitted leggings'],
      [/quần|quan|pants/, 'tailored pants'],
    ]);
    if (lowerToken) tokens.push(lowerToken);
  } else if (resolvedSubType === 'jumpsuit_or_set') {
    if (/jumpsuit/.test(lower)) {
      tokens.push('one-piece tailored jumpsuit with separated trouser legs');
    } else {
      tokens.push('complete matching tailored two-piece suit with blazer jacket and trousers');
    }
  } else if (resolvedSubType === 'traditional_ao_dai') {
    tokens.push(
      'traditional Vietnamese Ao Dai with long flowing front and back tunic panels extending down to the ankles over wide-leg silk trousers'
    );
  } else if (resolvedSubType === 'full_dress' || category === 'dresses') {
    const dressBase = matchDictionary(lower, [
      [/sườn xám|suon xam|cheongsam/, 'traditional fitted cheongsam dress'],
      [/dạ hội|da hoi|evening gown|gown|cưới|cuoi/, 'evening gown dress'],
      [/babydoll/, 'babydoll dress'],
      [/yếm|yem/, 'pinafore overall dress'],
    ]);
    tokens.push(dressBase || 'one-piece dress');
    tokens.push('continuous skirt hem covering legs, single-piece dress, no trousers, no jumpsuit');
  } else {
    const upperToken = matchDictionary(lower, [
      [/vest|blazer/, 'tailored blazer suit jacket'],
      [/măng tô|mang to|trench coat|coat/, 'long tailored trench coat outerwear'],
      [/áo khoác|ao khoac|jacket|cardigan/, 'tailored fashion jacket outerwear'],
      [/gile|gilet/, 'tailored vest waistcoat'],
      [/sơ mi|so mi|shirt/, 'formal buttoned shirt'],
      [/áo len|ao len|sweater|knit/, 'knitted sweater'],
      [/áo polo|polo/, 'polo collared shirt'],
      [/áo thun|t-shirt|tee/, 'cotton t-shirt'],
      [/croptop|crop top/, 'cropped top'],
      [/áo kiểu|blouse/, 'fashion blouse'],
    ]);
    if (upperToken) tokens.push(upperToken);
  }

  // Trục 2 & Trục 3 & Trục 4 (không áp dụng vào phụ kiện)
  if (category !== 'accessories') {
    tokens.push(...matchDictionary(lower, SILHOUETTE_LENGTH_DICT, true));
    tokens.push(...matchDictionary(lower, DETAILS_DICT, true));
    tokens.push(...matchDictionary(lower, MATERIAL_DICT, true));
    tokens.push(...matchDictionary(lower, PATTERN_DICT, true));

    // Ưu tiên màu người dùng chọn (hậu tố "màu <tên màu>") trước màu nằm trong tên gốc sản phẩm
    const explicitColorMatch = lower.match(/\bmàu\s+([^\n,]+)/);
    const colorTarget = explicitColorMatch ? explicitColorMatch[1] : lower;
    let matchedColor = matchDictionary(colorTarget, COLOR_DICT);
    if (!matchedColor && explicitColorMatch) {
      matchedColor = matchDictionary(lower, COLOR_DICT);
    }
    if (matchedColor) tokens.push(matchedColor);
  }

  if (tokens.length === 0) {
    if (category === 'lower_body') return 'skirt, trousers, lower body garment';
    if (category === 'dresses') return 'full body dress outfit, continuous skirt hem, no trousers';
    return 'upper body clothing';
  }

  return tokens.join(', ');
}

/**
 * Tự động phân loại danh mục quần áo cho AI IDM-VTON:
 * Hỗ trợ 4 categories: 'dresses', 'upper_body', 'lower_body', 'accessories'
 */
export function detectGarmentCategory(name = '', categoryStr = '') {
  const combined = `${name} ${categoryStr}`.toLowerCase();

  // Phụ kiện: túi, kính, nón, khăn, trang sức, giày
  if (
    /túi|tui|bag|kính|kinh|glasses|mũ|nón|hat|khuyên|vòng|jewelry|giày|giay|shoes|phụ kiện|accessory|accessories/.test(
      combined
    )
  ) {
    return 'accessories';
  }

  // Quần dài, quần short, chân váy -> 'lower_body' (kiểm tra trước 'dresses' để "chân váy" không bị dính từ "váy")
  if (
    /chân váy|chan vay|quần|quan|pants|trouser|trousers|skirt|short|shorts|jean|jeans/.test(
      combined
    ) &&
    !/đầm|dam|váy liền|vay lien|áo dài|ao dai|jumpsuit|bộ vest|bo vest|bộ suit|bo suit|cả bộ|ca bo|nguyên bộ|nguyen bo/.test(
      combined
    )
  ) {
    return 'lower_body';
  }

  // Đầm, váy liền thân, áo dài, jumpsuit, cả bộ vest/suit nguyên bộ -> 'dresses'
  if (
    /đầm|dam|váy|vay|áo dài|ao dai|dress|gown|jumpsuit|maxi|cả bộ|ca bo|nguyên bộ|nguyen bo|bộ vest|bo vest|bộ suit|bo suit|set vest|combo|outfit|sườn xám|suon xam|cheongsam|babydoll/.test(
      combined
    )
  ) {
    return 'dresses';
  }

  // Mặc định: vest, suit, áo sơ mi, blazer, áo khoác -> 'upper_body'
  return 'upper_body';
}

/**
 * Tách trang phục ra khỏi ảnh người mẫu cũ bằng AI BiRefNet (High-resolution background/subject matting)
 * Sau đó đưa trang phục lên nền trắng chuẩn (RGB 255, 255, 255) qua Cloudinary
 * để mô hình IDM-VTON nhận diện ve áo, cổ áo và nếp gấp hoàn hảo nhất.
 *
 * @param {string} imageUrl - URL ảnh trang phục (ảnh mẫu hoặc ảnh sản phẩm)
 * @param {string} category - Danh mục trang phục ('upper_body', 'lower_body', 'dresses')
 * @returns {Promise<string>} URL ảnh trang phục trên nền trắng
 */
export async function isolateGarmentImage(imageUrl, category = 'upper_body') {
  if (process.env.ENABLE_GARMENT_EXTRACTION === 'false') {
    return imageUrl;
  }
  if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.startsWith('http')) {
    return imageUrl;
  }

  // 1. Kiểm tra cache: nếu ảnh sản phẩm này đã được tách trước đó, lấy luôn từ cache
  // Giúp tiết kiệm 100% quota Replicate và không bị dính giới hạn burst of 1 request
  if (garmentIsolationCache.has(imageUrl)) {
    console.log('[TryOnService] [isolateGarmentImage] Lấy ảnh đã tách từ Cache (tiết kiệm quota):', imageUrl);
    return garmentIsolationCache.get(imageUrl);
  }

  try {
    console.log('[TryOnService] [isolateGarmentImage] Bóc tách trang phục bằng AI BiRefNet:', imageUrl);
    const birefnetVersion =
      'men1scus/birefnet:f74986db0355b58403ed20963af156525e2891ea3c2d499bfbfb2a28cd87c5d7';

    const output = await safeReplicateRun(birefnetVersion, {
      input: {
        image: imageUrl,
      },
    });

    const extractedUrl = extractReplicateOutputUrl(output);

    if (!extractedUrl || !extractedUrl.startsWith('http')) {
      console.warn('[TryOnService] Không lấy được URL sau khi tách trang phục, dùng lại ảnh gốc');
      return imageUrl;
    }

    // Đặt trang phục đã tách lên nền trắng chuẩn để IDM-VTON nhận diện phom dáng chuẩn nhất
    let whiteBgUrl = extractedUrl;
    try {
      const uploadRes = await cloudinary.uploader.upload(extractedUrl, {
        folder: 'vestora/tryon/isolated_garments',
        resource_type: 'image',
        background: 'white',
        format: 'jpg',
      });
      if (uploadRes?.secure_url) {
        whiteBgUrl = uploadRes.secure_url;
      }
    } catch (cloudErr) {
      console.warn('[TryOnService] Lỗi khi upload ảnh tách nền sang Cloudinary:', cloudErr.message);
      if (extractedUrl.includes('cloudinary.com')) {
        whiteBgUrl = extractedUrl.replace('/upload/', '/upload/b_white,c_pad,w_768,h_1024/');
      }
    }

    // Lưu vào cache để những lần thử đồ sau (đổi size/đổi mẫu/combo) không phải tách lại
    garmentIsolationCache.set(imageUrl, whiteBgUrl);

    console.log('[TryOnService] Tách trang phục thành công ->', whiteBgUrl);
    return whiteBgUrl;
  } catch (err) {
    console.warn(
      '[TryOnService] Tách trang phục gặp sự cố hoặc đạt giới hạn gọi Replicate, tự động fallback dùng ảnh gốc:',
      err.message
    );
    return imageUrl;
  }
}

/**
 * Gọi Replicate AI IDM-VTON để ghép trang phục lên người mẫu/khách hàng
 *
 * @param {Object} params
 * @param {string} params.humanImageUrl - Link ảnh người mẫu/khách hàng
 * @param {string} params.garmentImageUrl - Link ảnh trang phục (sản phẩm)
 * @param {string} [params.category] - 'upper_body' | 'lower_body' | 'dresses' | 'accessories'
 * @param {string} [params.garmentDescription] - Mô tả trang phục
 * @param {boolean} [params.crop=false] - Cắt tự động theo tỷ lệ 3:4 nếu ảnh không chuẩn
 * @param {number} [params.steps=30] - Số bước inference (20 - 40)
 * @param {boolean} [params.autoIsolate=true] - Tự động tách trang phục ra khỏi ảnh mẫu nếu bật
 * @returns {Promise<Object>}
 */
export async function generateTryOn({
  humanImageUrl,
  garmentImageUrl,
  category = 'upper_body',
  garmentDescription = 'garment clothing',
  crop = false,
  steps = 30,
  autoIsolate = true,
}) {
  const replicate = getReplicateClient();
  const startTime = Date.now();

  const validCategories = ['upper_body', 'lower_body', 'dresses'];
  let normalizedCategory = category;
  if (!validCategories.includes(category)) {
    if (category === 'accessories') {
      normalizedCategory = /giày|giay|shoes|sneaker|boots/.test((garmentDescription || '').toLowerCase())
        ? 'lower_body'
        : 'upper_body';
    } else {
      normalizedCategory = 'upper_body';
    }
  }

  // Tiền xử lý: Tách trang phục ra khỏi ảnh người mẫu cũ để tránh lem da/mặt/nền cũ
  let processedGarmentUrl = garmentImageUrl;
  if (autoIsolate && process.env.ENABLE_GARMENT_EXTRACTION !== 'false') {
    processedGarmentUrl = await isolateGarmentImage(garmentImageUrl, normalizedCategory);
  }

  // Phân tích trang phục theo bộ từ điển 4 trục (không gọi thêm AI ngoài)
  const garmentSubType = detectGarmentSubType(garmentDescription, normalizedCategory);
  const promptDescription = enhanceGarmentDescription(
    garmentDescription,
    normalizedCategory,
    garmentSubType
  );

  // Với Đầm/Váy liền ('full_dress'), Áo dài ('traditional_ao_dai'), và Áo khoác/Blazer ('upper_body' outerwear),
  // IDM-VTON dễ bị cắt cụt tà váy hoặc nhét gấu áo blazer vào trong quần.
  // Ưu tiên dùng model mask-free 'prunaai/p-image-try-on' trên Replicate và tự fallback về IDM-VTON nếu lỗi.
  const isOuterwear =
    normalizedCategory === 'upper_body' &&
    /blazer|vest|áo khoác|ao khoac|jacket|coat|cardigan|măng tô|mang to|outerwear/.test(
      `${garmentDescription} ${promptDescription}`.toLowerCase()
    );

  const useMaskFreeModel =
    ((normalizedCategory === 'dresses' &&
      (garmentSubType === 'full_dress' || garmentSubType === 'traditional_ao_dai')) ||
      isOuterwear) &&
    process.env.TRYON_DRESS_MODEL !== 'idm-vton';

  let rawOutput;
  let modelUsed = 'cuuupid/idm-vton';

  if (useMaskFreeModel) {
    const dressModel = process.env.TRYON_DRESS_MODEL || 'prunaai/p-image-try-on';
    const maskFreePrompt = isOuterwear
      ? `Dress the person's upper body in ${promptDescription}, worn naturally open or buttoned over the waist and hips (do not tuck the jacket into the pants), while preserving the person's exact face, pose, lower body pants/skirt, footwear, and background.`
      : `Dress the person in ${promptDescription}, replacing the entire previous outfit while preserving the person's face, pose, body proportions, footwear, and background.`;

    const dressInput = {
      person_image: humanImageUrl,
      garment_images: [processedGarmentUrl],
      prompt: maskFreePrompt,
      preserve_input_size: true,
      turbo: false,
    };

    console.log(`[TryOnService] Starting mask-free try-on (${dressModel}):`, {
      normalizedCategory,
      garmentSubType,
      isOuterwear,
      promptDescription,
      person_image: humanImageUrl,
      garment_image: processedGarmentUrl,
    });

    try {
      rawOutput = await safeReplicateRun(dressModel, { input: dressInput });
      modelUsed = dressModel;
    } catch (dressErr) {
      console.warn(
        `[TryOnService] Model ${dressModel} gặp lỗi, tự động fallback về IDM-VTON:`,
        dressErr.message
      );
    }
  }

  if (!rawOutput) {
    // IDM-VTON: với lower_body (chân váy, quần) và dresses BẮT BUỘC dùng DressCode (force_dc: true)
    // để mô hình nạp đúng trọng số giải phẫu học thân dưới thay vì VITON-HD (chỉ có áo thân trên)
    const isDressCode = normalizedCategory === 'lower_body' || normalizedCategory === 'dresses';

    const input = {
      human_img: humanImageUrl,
      garm_img: processedGarmentUrl,
      garment_des: promptDescription,
      category: normalizedCategory,
      crop: crop === false ? false : true, // Mặc định auto-crop 3:4 để tránh méo xệch thân người
      force_dc: isDressCode,
      steps: Math.min(Math.max(Number(steps) || 35, 20), 40),
    };

    console.log('[TryOnService] Starting AI IDM-VTON generation with params:', {
      category: input.category,
      garmentSubType,
      garment_des: input.garment_des,
      crop: input.crop,
      force_dc: input.force_dc,
      steps: input.steps,
      human_img: input.human_img,
      garm_img: input.garm_img,
      original_garm_img: garmentImageUrl,
    });

    const modelVersion =
      'cuuupid/idm-vton:0513734a452173b8173e907e3a59d19a36266e55b48528559432bd21c7d7e985';

    try {
      rawOutput = await safeReplicateRun(modelVersion, { input });
    } catch (runErr) {
      const errText = String(runErr?.message || runErr || '');
      console.warn('[TryOnService] Replicate run lần 1 gặp lỗi:', errText);

      // Nếu lỗi "list index out of range", thường do tính năng crop=true cắt sai khung người
      // hoặc OpenPose không nhận diện được. Thử tự động retry 1 lần với crop = false
      if (/list index out of range/i.test(errText) && input.crop) {
        console.log('[TryOnService] Thử lại tự động với crop = false...');
        try {
          rawOutput = await safeReplicateRun(modelVersion, {
            input: { ...input, crop: false },
          });
        } catch (retryErr) {
          throw new Error(
            'Mô hình AI không nhận diện được vóc dáng người mẫu trong ảnh (OpenPose pose detection failed). Vui lòng chọn hoặc tải ảnh chụp đứng thẳng người, rõ toàn thân, không bị che khuất ngực/eo.'
          );
        }
      } else if (/list index out of range/i.test(errText)) {
        throw new Error(
          'Mô hình AI không nhận diện được vóc dáng người mẫu trong ảnh (OpenPose pose detection failed). Vui lòng chọn hoặc tải ảnh chụp đứng thẳng người, rõ toàn thân, không bị che khuất ngực/eo.'
        );
      } else {
        throw runErr;
      }
    }
  }

  const rawUrl = extractReplicateOutputUrl(rawOutput);

  if (!rawUrl || !rawUrl.startsWith('http')) {
    throw new Error('Mô hình AI không trả về liên kết ảnh hợp lệ');
  }

  // Lưu trữ vĩnh viễn trên Cloudinary của hệ thống để tránh URL Replicate hết hạn sau 24h
  let finalImageUrl = rawUrl;
  try {
    const uploadedToCloudinary = await cloudinary.uploader.upload(rawUrl, {
      folder: 'vestora/tryon/results',
      resource_type: 'image',
    });
    if (uploadedToCloudinary?.secure_url) {
      finalImageUrl = uploadedToCloudinary.secure_url;
    }
  } catch (cloudErr) {
    console.warn(
      '[TryOnService] Không thể lưu lại ảnh sang Cloudinary, tiếp tục dùng Replicate URL:',
      cloudErr.message
    );
  }

  const durationMs = Date.now() - startTime;
  console.log(`[TryOnService] Thành công sau ${(durationMs / 1000).toFixed(1)}s ->`, finalImageUrl);

  return {
    resultImageUrl: finalImageUrl,
    replicateUrl: rawUrl,
    humanImageUrl,
    garmentImageUrl,
    isolatedGarmentUrl: processedGarmentUrl,
    category: normalizedCategory,
    garmentSubType,
    modelUsed,
    processingTimeMs: durationMs,
  };
}

export const SAMPLE_MODELS = [
  {
    id: 'female-s',
    label: 'Nữ - Size S (1m65, 48kg)',
    gender: 'female',
    size: 'S',
    imageUrl:
      'https://images.unsplash.com/photo-1515886657613-9f3515b0c78f?auto=format&fit=crop&w=800&q=80',
  },
];

const DEFAULT_GARMENT_FALLBACK =
  'https://images.unsplash.com/photo-1515886657613-9f3515b0c78f?auto=format&fit=crop&w=600&q=80';

const WEBCAM_PROVIDERS = ['decart', 'ikawn'];
const IKAWN_API_BASE = 'https://api.ikawn.com/v1';
const IKAWN_SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Che giấu chuỗi bí mật của nhà cung cấp khỏi nội dung thông báo lỗi
 */
function sanitizeProviderSecret(text, secret) {
  const safeText = String(text || 'Không có thông tin lỗi');
  const trimmedSecret = typeof secret === 'string' ? secret.trim() : '';
  return trimmedSecret ? safeText.split(trimmedSecret).join('[HIDDEN]') : safeText;
}

/**
 * Lấy danh sách các nhà cung cấp thử đồ webcam đã cấu hình API key
 */
function getConfiguredWebcamProviders() {
  const configured = [];
  if (process.env.DECART_API_KEY?.trim()) configured.push('decart');
  if (process.env.IKAWN_API_KEY?.trim()) configured.push('ikawn');
  return configured;
}

/**
 * Trả về trạng thái cấu hình nhà cung cấp thử đồ webcam và chế độ dự phòng ảnh
 */
export function getWebcamProviderStatus() {
  const configured = getConfiguredWebcamProviders();
  const envDefault = (process.env.WEBCAM_TRYON_PROVIDER || 'auto').trim().toLowerCase();
  const primary =
    envDefault === 'ikawn' && configured.includes('ikawn')
      ? 'ikawn'
      : configured[0] || null;

  return {
    primary,
    configured,
    decartConfigured: configured.includes('decart'),
    ikawnConfigured: configured.includes('ikawn'),
    photoFallbackConfigured: Boolean(process.env.REPLICATE_API_TOKEN?.trim()),
  };
}

/**
 * Tạo ephemeral token cho phiên Decart Video Try-On
 */
export async function createDecartToken() {
  const apiKey = process.env.DECART_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('Backend chưa có DECART_API_KEY.');
    err.status = 503;
    err.code = 'DECART_NOT_CONFIGURED';
    throw err;
  }

  let createDecartClient;
  try {
    const decartModule = await import('@decartai/sdk');
    createDecartClient = decartModule.createDecartClient || decartModule.default?.createDecartClient;
  } catch (sdkErr) {
    console.warn('Chưa cài package @decartai/sdk trong backend:', sdkErr.message);
    const err = new Error(
      "Chưa cài đặt thư viện '@decartai/sdk' trong backend. Vui lòng chạy 'npm install' trong thư mục backend."
    );
    err.status = 503;
    err.code = 'DECART_SDK_MISSING';
    throw err;
  }

  if (!createDecartClient) {
    const err = new Error('Không khởi tạo được Decart client từ thư viện @decartai/sdk.');
    err.status = 503;
    err.code = 'DECART_CLIENT_UNAVAILABLE';
    throw err;
  }

  try {
    const client = createDecartClient({ apiKey });
    const token = await client.tokens.create({
      expiresIn: 120,
      allowedModels: ['lucy-vton-3.6'],
      allowedOrigins: (process.env.DECART_ALLOWED_ORIGINS || 'http://localhost:3000')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      constraints: {
        realtime: { maxSessionDuration: 30 },
      },
    });

    return {
      apiKey: token.apiKey,
      expiresAt: token.expiresAt,
    };
  } catch (error) {
    const status = Number(error?.data?.status ?? error?.status) || 502;
    const safeMsg = sanitizeProviderSecret(error?.message, apiKey);
    const wrapped = new Error(`Decart từ chối tạo phiên (${status}): ${safeMsg.slice(0, 300)}`);
    wrapped.status = status;
    wrapped.code = error?.code || 'DECART_TOKEN_ERROR';
    throw wrapped;
  }
}

/**
 * Tạo phiên thử đồ AI thời gian thực qua iKawn Mirror (Backup cho Decart AI)
 */
export async function createIkawnSession({
  capability = 'tryon',
  queue = true,
  idempotencyKey,
} = {}) {
  const apiKey = process.env.IKAWN_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('Backend chưa có IKAWN_API_KEY.');
    err.status = 503;
    err.code = 'IKAWN_NOT_CONFIGURED';
    throw err;
  }

  const safeCapability = ['tryon', 'video_edit'].includes(capability) ? capability : 'tryon';
  const safeIdempotencyKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim().length > 0
      ? idempotencyKey.trim().slice(0, 128)
      : randomUUID();
  const model = process.env.IKAWN_MODEL?.trim() || 'mirror-1';
  const resolution = process.env.IKAWN_RESOLUTION?.trim() || '720p';

  let response;
  try {
    response = await fetch(`${IKAWN_API_BASE}/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': safeIdempotencyKey,
      },
      body: JSON.stringify({
        capability: safeCapability,
        model,
        resolution,
        queue: Boolean(queue),
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (networkErr) {
    const safeMsg = sanitizeProviderSecret(networkErr?.message, apiKey);
    const err = new Error(`Không kết nối được tới iKawn Mirror: ${safeMsg.slice(0, 250)}`);
    err.status = networkErr?.name === 'TimeoutError' ? 504 : 502;
    err.code = 'IKAWN_NETWORK_ERROR';
    throw err;
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const rawDetail =
      payload?.error?.message ||
      payload?.message ||
      `HTTP ${response.status}`;
    const safeDetail = sanitizeProviderSecret(rawDetail, apiKey);
    let friendly = `Không tạo được phiên iKawn Mirror (${response.status}): ${safeDetail}`;
    if (response.status === 401 || response.status === 403) {
      friendly = 'IKAWN_API_KEY không hợp lệ hoặc đã bị thu hồi.';
    } else if (response.status === 402) {
      friendly = 'Tài khoản iKawn Mirror đã hết credit hoặc không đủ tối thiểu 20 giây.';
    } else if (response.status === 429) {
      friendly = 'iKawn Mirror đang quá tải hoặc hàng đợi đã đầy.';
    }

    const err = new Error(friendly);
    err.status = response.status >= 400 ? response.status : 502;
    err.code = payload?.error?.code || `IKAWN_HTTP_${response.status}`;
    throw err;
  }

  return {
    httpStatus: response.status,
    session: payload,
    model,
    resolution,
  };
}

/**
 * Chủ động kết thúc phiên iKawn Mirror để tránh phát sinh thời lượng chờ
 */
export async function endIkawnSession(sessionId) {
  if (typeof sessionId !== 'string' || !IKAWN_SESSION_ID_REGEX.test(sessionId.trim())) {
    const err = new Error('Mã phiên iKawn không hợp lệ.');
    err.status = 400;
    throw err;
  }

  const apiKey = process.env.IKAWN_API_KEY?.trim();
  if (!apiKey) {
    return { ended: false, reason: 'IKAWN_NOT_CONFIGURED' };
  }

  try {
    const res = await fetch(
      `${IKAWN_API_BASE}/sessions/${encodeURIComponent(sessionId.trim())}/end`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    return { ended: res.ok, status: res.status };
  } catch (err) {
    console.warn('[TryOnService] Không thể đóng phiên iKawn trên server:', err.message);
    return { ended: false, reason: 'NETWORK_ERROR' };
  }
}

/**
 * Khởi tạo phiên thử đồ webcam với cơ chế tự động chuyển sang dịch vụ dự phòng
 * (Decart AI -> iKawn Mirror) khi dịch vụ chính lỗi, thiếu key hoặc hết token/credit.
 */
export async function createWebcamTryOnSession({
  preferredProvider,
  excludeProviders = [],
  capability = 'tryon',
  queue = true,
  idempotencyKey,
} = {}) {
  const configured = getConfiguredWebcamProviders();
  const excluded = new Set(
    (Array.isArray(excludeProviders) ? excludeProviders : [])
      .map((p) => String(p || '').trim().toLowerCase())
      .filter((p) => WEBCAM_PROVIDERS.includes(p))
  );

  const envPrimary = (process.env.WEBCAM_TRYON_PROVIDER || 'auto').trim().toLowerCase();
  const requested = typeof preferredProvider === 'string' ? preferredProvider.trim().toLowerCase() : 'auto';

  let orderedProviders;
  if (WEBCAM_PROVIDERS.includes(requested)) {
    orderedProviders = [requested, ...WEBCAM_PROVIDERS.filter((p) => p !== requested)];
  } else if (envPrimary === 'ikawn') {
    orderedProviders = ['ikawn', 'decart'];
  } else {
    orderedProviders = ['decart', 'ikawn'];
  }

  const candidates = orderedProviders.filter((p) => !excluded.has(p));
  const failedProviders = [];

  for (const provider of candidates) {
    try {
      if (provider === 'decart') {
        const token = await createDecartToken();
        const remainingBackup = configured.filter((p) => p !== 'decart' && !excluded.has(p));
        return {
          provider: 'decart',
          httpStatus: 200,
          session: token,
          fallbackUsed: failedProviders.length > 0,
          failedProviders,
          availableProviders: remainingBackup,
          fallbackAvailable: remainingBackup.length > 0,
        };
      }

      if (provider === 'ikawn') {
        const ikawn = await createIkawnSession({ capability, queue, idempotencyKey });
        const remainingBackup = configured.filter((p) => p !== 'ikawn' && !excluded.has(p));
        return {
          provider: 'ikawn',
          httpStatus: ikawn.httpStatus,
          session: ikawn.session,
          model: ikawn.model,
          resolution: ikawn.resolution,
          fallbackUsed: failedProviders.length > 0,
          failedProviders,
          availableProviders: remainingBackup,
          fallbackAvailable: remainingBackup.length > 0,
        };
      }
    } catch (err) {
      const failure = {
        provider,
        status: err.status || 502,
        code: err.code || null,
        message: err.message || 'Lỗi khởi tạo phiên thử đồ',
      };
      failedProviders.push(failure);
      console.warn(
        `[TryOnService] Webcam provider "${provider}" thất bại (${failure.status}): ${failure.message}`
      );
    }
  }

  const allUnconfigured =
    candidates.length === 0 ||
    failedProviders.every((f) => f.code === 'DECART_NOT_CONFIGURED' || f.code === 'IKAWN_NOT_CONFIGURED');

  const lastFailure = failedProviders[failedProviders.length - 1];
  const err = new Error(
    allUnconfigured
      ? 'Chưa có dịch vụ thử đồ webcam AI nào khả dụng (DECART_API_KEY / IKAWN_API_KEY). Bạn vẫn có thể dùng chế độ chụp khung hình để thử đồ bằng Replicate AI.'
      : `Không thể kết nối dịch vụ thử đồ webcam (${failedProviders.map((f) => f.provider).join(', ')}): ${lastFailure?.message || 'Vui lòng thử lại sau.'}`
  );
  err.status = allUnconfigured ? 503 : lastFailure?.status || 502;
  err.code = 'WEBCAM_TRYON_UNAVAILABLE';
  err.failedProviders = failedProviders;
  throw err;
}

/**
 * Nghiệp vụ đầy đủ cho Photo Try-On (upload ảnh người dùng, tra cứu sản phẩm chính/phối, chạy AI 1 hoặc 2 bước)
 */
export async function executePhotoTryOn({ file, body }) {
  let humanImageUrl = body.humanImageUrl;

  if (file) {
    console.log('[TryOnService] Đang tải ảnh người dùng lên Cloudinary...');
    const uploadResult = await uploadToCloudinary(
      file.buffer,
      { folder: 'vestora/tryon/customers' },
      file.mimetype
    );
    humanImageUrl = uploadResult.secure_url;
  }

  if (!humanImageUrl) {
    const err = new Error('Vui lòng tải ảnh toàn thân của bạn hoặc chọn ảnh mẫu có sẵn.');
    err.status = 400;
    throw err;
  }

  let garmentImageUrl = body.garmentImageUrl;
  let garmentDescription = body.garmentDescription || '';
  let category = body.category;
  const selectedColor = body.color || body.selectedColor || '';

  if (body.productId) {
    try {
      let product = null;
      if (mongoose.Types.ObjectId.isValid(body.productId)) {
        product = await Product.findById(body.productId).lean();
      }
      if (!product) {
        product = await Product.findOne({ productCode: body.productId }).lean();
      }
      if (product && !isCustomerVisibleProduct(product)) {
        const err = new Error(`Sản phẩm [${product.name}] chưa được mở bán.`);
        err.status = 422;
        throw err;
      }
      if (product) {
        garmentDescription = buildProductPromptSource(product, selectedColor, garmentDescription);
        if (!category) {
          const catStr = Array.isArray(product.category) ? product.category.join(' ') : '';
          category = detectGarmentCategory(product.name, catStr);
        }
        const records = await ProductImage.find({ productId: product._id }).lean();
        if (selectedColor) {
          const colorImg = imageUrlForColor(records, selectedColor);
          if (colorImg) garmentImageUrl = colorImg;
        }
        if (!garmentImageUrl) {
          garmentImageUrl =
            product.primaryImageUrl ||
            product.imageUrl ||
            pickRepresentativeImage(records)?.imageUrl ||
            (Array.isArray(product.images) && product.images[0]) ||
            product.image;
        }
      }
    } catch (prodErr) {
      if (prodErr.status) throw prodErr;
      console.warn('[TryOnService] Lỗi tra cứu product:', prodErr.message);
    }
  }

  if (!garmentImageUrl) {
    garmentImageUrl = DEFAULT_GARMENT_FALLBACK;
  }
  if (!category) {
    category = detectGarmentCategory(garmentDescription, '');
  }

  const crop =
    body.crop === undefined || body.crop === ''
      ? true
      : body.crop === 'true' || body.crop === true;

  const additionalClothing = [];
  let pairedGarmentImageUrl = body.pairedGarmentImageUrl || body.bottomGarmentImageUrl;
  let pairedGarmentDescription = body.pairedGarmentDescription || body.bottomGarmentDescription || '';
  const pairedGarmentCategory =
    body.pairedGarmentCategory ||
    (category === 'upper_body' ? 'lower_body' : category === 'lower_body' ? 'upper_body' : 'upper_body');
  const pairedGarmentColor = body.pairedGarmentColor || body.bottomGarmentColor || '';

  const pairedId = body.pairedGarmentId || body.bottomProductId;
  if (pairedId) {
    try {
      let pairedProd = null;
      if (mongoose.Types.ObjectId.isValid(pairedId)) {
        pairedProd = await Product.findById(pairedId).lean();
      }
      if (!pairedProd) {
        pairedProd = await Product.findOne({ productCode: pairedId }).lean();
      }
      if (pairedProd) {
        pairedGarmentDescription = buildProductPromptSource(
          pairedProd,
          pairedGarmentColor,
          pairedGarmentDescription
        );
        const pairedRecords = await ProductImage.find({ productId: pairedProd._id }).lean();
        if (pairedGarmentColor) {
          const colorImg = imageUrlForColor(pairedRecords, pairedGarmentColor);
          if (colorImg) pairedGarmentImageUrl = colorImg;
        }
        if (!pairedGarmentImageUrl) {
          pairedGarmentImageUrl =
            pairedProd.primaryImageUrl ||
            pickRepresentativeImage(pairedRecords)?.imageUrl ||
            (Array.isArray(pairedProd.images) && pairedProd.images[0]) ||
            pairedProd.image;
        }
      }
    } catch (err) {
      console.warn('[TryOnService] Lỗi tra cứu pairedGarment:', err.message);
    }
  }

  if (pairedGarmentImageUrl && pairedGarmentCategory !== 'accessories') {
    additionalClothing.push({
      garmentImageUrl: pairedGarmentImageUrl,
      category: pairedGarmentCategory,
      garmentDescription: pairedGarmentDescription || 'trang phục phối cùng',
    });
  }

  if (category === 'accessories') {
    const err = new Error(
      'Túi xách và phụ kiện là món phối kèm tham khảo trong Lookbook. Vui lòng chọn trang phục chính (Đầm, Áo, hoặc Chân váy/Quần) để AI ướm thử phom dáng lên người mẫu!'
    );
    err.status = 400;
    throw err;
  }

  if (additionalClothing.length > 0) {
    console.log(
      `[TryOnService] Ghép set trang phục 2 bước bằng IDM-VTON: Món chính (${garmentDescription}) + ${additionalClothing
        .map((g) => g.garmentDescription)
        .join(' + ')}`
    );

    const step1Result = await generateTryOn({
      humanImageUrl,
      garmentImageUrl,
      category,
      garmentDescription,
      crop,
      steps: 30,
    });

    let currentModelImage = step1Result.resultImageUrl;
    const intermediateImages = [step1Result.resultImageUrl];

    for (let i = 0; i < additionalClothing.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const item = additionalClothing[i];
      console.log(
        `[TryOnService] Đang ghép trang phục phối thứ ${i + 2}: ${item.garmentDescription} (${item.category})...`
      );
      const nextResult = await generateTryOn({
        humanImageUrl: currentModelImage,
        garmentImageUrl: item.garmentImageUrl,
        category: item.category,
        garmentDescription: item.garmentDescription,
        crop: false,
        steps: 30,
      });
      currentModelImage = nextResult.resultImageUrl;
      intermediateImages.push(currentModelImage);
    }

    return {
      resultImageUrl: currentModelImage,
      intermediateImages,
      category: 'combo_set',
      totalItems: 1 + additionalClothing.length,
      selectedColor: selectedColor || null,
      pairedGarmentColor: pairedGarmentColor || null,
      message: `Ghép thành công cả set bộ ${1 + additionalClothing.length} món!`,
    };
  }

  const tryOnResult = await generateTryOn({
    humanImageUrl,
    garmentImageUrl,
    category,
    garmentDescription,
    crop,
    steps: 30,
  });

  return {
    ...tryOnResult,
    selectedColor: selectedColor || null,
    pairedGarmentColor: pairedGarmentColor || null,
  };
}

