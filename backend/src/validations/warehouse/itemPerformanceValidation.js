// Kiểm kỳ xem của tab lịch sử thuê một mã hàng (UC-58)
const badRequest = (message) => Object.assign(new Error(message), { status: 400, statusCode: 400 });

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_PERIOD_DAYS = 366;
// Ngày nghiệp vụ theo giờ Việt Nam
const VN_OFFSET = '+07:00';

/**
 * Chuyển giá trị đầu vào sang chuỗi đã cắt khoảng trắng hai đầu hoặc chuỗi rỗng nếu null
 */
const text = (value) => (value == null ? '' : String(value).trim());

// Ngày dạng YYYY-MM-DD → mốc 0 giờ (giờ Việt Nam); ngày không có thật như 2026-02-30 thì lỗi
const parseDay = (value, label) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(value));
  const [year, month, day] = match ? match.slice(1).map(Number) : [];
  const check = match ? new Date(Date.UTC(year, month - 1, day)) : null;
  if (!check || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw badRequest(`${label} không hợp lệ.`);
  }
  return new Date(`${match[0]}T00:00:00${VN_OFFSET}`);
};

// Không gửi from / to thì xem cả đời món (trả null); chọn kỳ thì phải đủ hai ngày, from ≤ to, tối đa 366 ngày
// Trả về [from, to) theo ms
export const validateRentalPeriod = (query = {}) => {
  if (!text(query.from) && !text(query.to)) return null;
  if (!text(query.from) || !text(query.to)) throw badRequest('Chọn đủ ngày bắt đầu và ngày kết thúc.');
  const from = parseDay(query.from, 'Ngày bắt đầu');
  const to = parseDay(query.to, 'Ngày kết thúc');
  if (from > to) throw badRequest('Ngày bắt đầu không được sau ngày kết thúc.');
  const end = to.getTime() + DAY_MS;
  if ((end - from.getTime()) / DAY_MS > MAX_PERIOD_DAYS) {
    throw badRequest(`Khoảng thời gian tối đa ${MAX_PERIOD_DAYS} ngày.`);
  }
  return { from: from.getTime(), to: end };
};
