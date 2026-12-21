/**
 * [UC-15 / UC-71] Phân tích văn bản chính sách dạng thuần thành danh sách khối có cấu trúc
 * dùng chung cho cả trình xem trước của Shop Owner và Cổng Khách Hàng.
 */
export function parsePolicyContentBlocks(text) {
  if (!text || typeof text !== 'string') return [];

  const lines = text.split('\n');
  const blocks = [];
  let currentList = [];

  /**
   * Đẩy nhóm mục danh sách hiện tại thành một khối list vào mảng kết quả chính sách
   */
  const flushList = () => {
    if (currentList.length > 0) {
      blocks.push({ type: 'list', items: currentList });
      currentList = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^\d+\./.test(trimmed) || /^[IVXLCDM]+\./.test(trimmed)) {
      flushList();
      blocks.push({ type: 'heading', text: trimmed });
    } else if (trimmed.startsWith('-') || trimmed.startsWith('*')) {
      currentList.push(trimmed.substring(1).trim());
    } else {
      flushList();
      blocks.push({ type: 'paragraph', text: trimmed });
    }
  }

  flushList();
  return blocks;
}

