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

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Khớp nguyên từ có hỗ trợ chữ cái Unicode tiếng Việt, tránh bắt nhầm từ bình thường
const PROFANITY_REGEXES = PROFANITY_TERMS.map(
  (term) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(term)}(?![\\p{L}\\p{N}])`, 'iu')
);

// Chuỗi lặp >= 30 ký tự giống nhau liên tiếp (spam / gõ bậy)
const REPEATED_CHAR_SPAM_REGEX = /(.)\1{29,}/u;

// Ký tự ẩn (zero-width space, BOM, ...)
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF]/g;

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
  return PROFANITY_REGEXES.some((regex) => regex.test(text));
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
