export const AI_CHAT_MAX_LENGTH = 1500;
export const CONVERSATION_CHAT_MAX_LENGTH = 4000;

const PROFANITY_TERMS = [
  // Tiếng Việt
  'địt',
  'đụ',
  'lồn',
  'buồi',
  'cặc',
  'đéo',
  'vãi lồn',
  'vcl',
  'vkl',
  'đcm',
  'đmm',
  'dcm',
  'clm',
  'cmm',
  'óc chó',
  'chó đẻ',
  'súc vật',
  'khốn nạn',
  'mất dạy',
  'con đĩ',
  'đĩ điếm',
  'bố láo',
  'mẹ mày',
  'dit me may',
  // Tiếng Anh
  'fuck',
  'fucking',
  'fucker',
  'motherfucker',
  'shit',
  'bullshit',
  'bitch',
  'asshole',
  'bastard',
  'dick',
  'pussy',
  'cock',
  'cunt',
  'whore',
  'slut',
  'faggot',
  'nigger',
];

/**
 * Escape các ký tự đặc biệt trong chuỗi trước khi ghép vào biểu thức chính quy
 */
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Loại bỏ dấu thanh và ký tự tiếng Việt có dấu khỏi chuỗi để chuẩn hóa kiểm tra từ khóa
 */
const stripVietnameseDiacritics = (str) =>
  str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');

/**
 * Tạo biểu thức chính quy khớp chính xác nguyên từ không phân biệt hoa thường hỗ trợ Unicode
 */
const buildWholeWordRegex = (term) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(term)}(?![\\p{L}\\p{N}])`, 'iu');

// Các từ đơn khi bỏ dấu trùng với từ tiếng Việt thông dụng (các, lớn, đeo, du/đủ, buổi)
const AMBIGUOUS_UNACCENTED_TERMS = new Set(['cac', 'lon', 'deo', 'du', 'buoi']);

// Các từ đơn ngắn dễ trùng khi match substring (vd: "cocktail" chứa "cock", "edit/credit" chứa "dit") -> chỉ khớp nguyên từ
const WHOLE_WORD_ONLY_TERMS = new Set([
  'vcl',
  'vkl',
  'đcm',
  'đmm',
  'dcm',
  'clm',
  'cmm',
  'dit',
  'cock',
  'dick',
  'pussy',
  'bastard',
]);

// Cụm từ không dấu ghép liền không trùng từ thông dụng (loại trừ "condi" vì trùng "condition")
const COMPACT_UNACCENTED_EXCLUDED = new Set(['condi']);

// Khớp nguyên từ cho các từ viết tắt / từ đơn ngắn
const PROFANITY_REGEXES = PROFANITY_TERMS.filter((term) =>
  WHOLE_WORD_ONLY_TERMS.has(term.toLowerCase())
).map(buildWholeWordRegex);

// Khớp substring (includes) cho từ có dấu rõ nghĩa & từ tiếng Anh dài (vd: "thefuck", "ohshit")
const SUBSTRING_TERMS = PROFANITY_TERMS.filter(
  (term) => !WHOLE_WORD_ONLY_TERMS.has(term.toLowerCase())
).map((term) => term.toLowerCase());

// Khớp không dấu: nguyên từ cho các từ đơn an toàn + substring cho cụm nhiều từ (cả có dấu cách và viết liền như "ditmemay", "vailon")
const UNACCENTED_WHOLE_WORD_REGEXES = Array.from(
  new Set(
    PROFANITY_TERMS.map((term) => stripVietnameseDiacritics(term).toLowerCase().trim()).filter(
      (term) => !term.includes(' ') && !AMBIGUOUS_UNACCENTED_TERMS.has(term)
    )
  )
).map(buildWholeWordRegex);

const UNACCENTED_SUBSTRING_TERMS = Array.from(
  new Set(
    PROFANITY_TERMS.flatMap((term) => {
      const clean = stripVietnameseDiacritics(term).toLowerCase().trim();
      if (clean.includes(' ')) {
        const compact = clean.replace(/\s+/g, '');
        return COMPACT_UNACCENTED_EXCLUDED.has(compact) ? [clean] : [clean, compact];
      }
      if (!WHOLE_WORD_ONLY_TERMS.has(clean) && !AMBIGUOUS_UNACCENTED_TERMS.has(clean)) {
        return [clean];
      }
      return [];
    })
  )
);

// Chuỗi lặp >= 30 ký tự giống nhau liên tiếp (spam / gõ bậy)
const REPEATED_CHAR_SPAM_REGEX = /(.)\1{29,}/u;

// Ký tự ẩn (zero-width space, BOM, ...)
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF]/g;

/**
 * Tạo đối tượng lỗi HTTP 400 cho bước kiểm tra hợp lệ nội dung tin nhắn chat
 */
const createValidationError = (message) => {
  const err = new Error(message);
  err.status = 400;
  return err;
};

/**
 * Kiểm tra chuỗi có chứa từ ngữ thô tục / không phù hợp hay không.
 */
export const containsProfanity = (text) => {
  if (typeof text !== 'string' || !text) return false;
  const lower = text.toLowerCase();

  if (SUBSTRING_TERMS.some((term) => lower.includes(term))) {
    return true;
  }
  if (PROFANITY_REGEXES.some((regex) => regex.test(text))) {
    return true;
  }

  const unaccented = stripVietnameseDiacritics(lower).replace(/\s+/g, ' ');
  if (UNACCENTED_SUBSTRING_TERMS.some((term) => unaccented.includes(term))) {
    return true;
  }
  return UNACCENTED_WHOLE_WORD_REGEXES.some((regex) => regex.test(unaccented));
};

/**
 * Chuẩn hóa và validate nội dung tin nhắn dùng chung cho cả Chat AI và Chat thường.
 *
 * @param {unknown} content - Nội dung tin nhắn đầu vào
 * @param {object} [options]
 * @param {number} [options.maxLength=4000] - Độ dài tối đa cho phép
 * @param {boolean} [options.allowEmpty=false] - Cho phép rỗng (khi có ảnh hoặc thẻ sản phẩm)
 * @param {string} [options.emptyMessage] - Thông báo lỗi khi rỗng
 * @param {string} [options.maxLengthMessage] - Thông báo lỗi khi vượt quá độ dài
 * @param {string} [options.profanityMessage] - Thông báo lỗi khi chứa từ ngữ thô tục
 * @param {string} [options.spamMessage] - Thông báo lỗi khi spam ký tự lặp
 * @returns {string} Nội dung đã được chuẩn hóa (trimmed)
 */
export const validateChatMessage = (
  content,
  {
    maxLength = CONVERSATION_CHAT_MAX_LENGTH,
    allowEmpty = false,
    emptyMessage = 'Nội dung tin nhắn không được để trống.',
    maxLengthMessage,
    profanityMessage = 'Tin nhắn chứa từ ngữ không phù hợp. Vui lòng sử dụng ngôn từ lịch sự.',
    spamMessage = 'Tin nhắn chứa ký tự lặp lại bất thường. Vui lòng nhập nội dung hợp lệ.',
  } = {}
) => {
  const raw = typeof content === 'string' ? content : content == null ? '' : String(content);
  const trimmed = raw.replace(ZERO_WIDTH_REGEX, '').trim();

  if (!trimmed) {
    if (allowEmpty) return '';
    throw createValidationError(emptyMessage);
  }

  if (trimmed.length > maxLength) {
    const formattedMax = new Intl.NumberFormat('vi-VN').format(maxLength);
    throw createValidationError(maxLengthMessage || `Tin nhắn tối đa ${formattedMax} ký tự.`);
  }

  if (containsProfanity(trimmed)) {
    throw createValidationError(profanityMessage);
  }

  if (REPEATED_CHAR_SPAM_REGEX.test(trimmed)) {
    throw createValidationError(spamMessage);
  }

  return trimmed;
};
