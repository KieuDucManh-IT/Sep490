const DAY_MS = 86_400_000;
const VN_OFFSET_MS = 7 * 3_600_000;

// Chênh lệch hai chỉ số là số lần qua 00:00 Việt Nam, bất kể múi giờ máy chủ.
export function vietnamDayIndex(value) {
  if (value == null || value === '') return NaN;
  return Math.floor((new Date(value).getTime() + VN_OFFSET_MS) / DAY_MS);
}

export function startOfVietnamDay(value) {
  return new Date(vietnamDayIndex(value) * DAY_MS - VN_OFFSET_MS);
}
