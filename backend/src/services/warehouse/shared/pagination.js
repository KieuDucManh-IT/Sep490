// Các hàm phân trang và tìm kiếm

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

/**
 * Kiểm tra giá trị đầu vào có khác undefined và null hay không
 */
const hasValue = (value) => value !== undefined && value !== null;

/**
 * Phân tích chuỗi thành số nguyên dương hợp lệ hoặc trả về giá trị mặc định
 */
const toPositiveInteger = (value, fallback) => {
  const number = Number.parseInt(value, 10);
  if (!Number.isInteger(number) || number < 1) return fallback;
  return number;
};

// Đọc page và limit, không gửi thì coi như không phân trang
export const parsePaging = (query = {}) => {
  const enabled = hasValue(query?.page) || hasValue(query?.limit);
  const page = toPositiveInteger(query?.page, 1);
  const limit = Math.min(toPositiveInteger(query?.limit, DEFAULT_PAGE_LIMIT), MAX_PAGE_LIMIT);
  return { enabled, page, limit, skip: (page - 1) * limit };
};

// Dữ liệu trả về khi có phân trang
export const pagedResult = (items, total, paging) => ({
  items,
  total,
  page: paging.page,
  limit: paging.limit,
});

// Xử lý ký tự đặc biệt để tìm kiếm không bị lỗi
export const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Tạo regex tìm kiếm, không có từ khóa thì trả null
export const searchRegex = (search) => {
  const text = String(search ?? '').trim().slice(0, 100);
  if (!text) return null;
  return new RegExp(escapeRegex(text), 'i');
};

// Gom các bản ghi theo một trường
export const groupByField = (rows, field) => {
  const groups = new Map();
  for (const row of rows) {
    const key = String(row?.[field]?._id || row?.[field] || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
};
