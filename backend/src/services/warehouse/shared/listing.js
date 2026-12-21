// Dùng chung cho các danh sách phiếu: tìm kiếm, phân trang, lấy chi tiết
// Lấy chi tiết một lần cho cả trang để không phải truy vấn từng phiếu
import { InventoryLocation } from '../../../models/warehouse/location/InventoryLocation.js';
import { Shop } from '../../../models/shop/Shop.js';
import User from '../../../models/system/User.js';
import { groupByField, pagedResult, searchRegex } from './pagination.js';

/**
 * Chuyển đổi tài liệu Mongoose thành đối tượng JavaScript thuần nếu có phương thức toObject
 */
const toPlain = (row) => (typeof row?.toObject === 'function' ? row.toObject() : row);

// Thêm điều kiện mà không làm mất điều kiện đang có
export const andFilter = (filter, extra) => {
  if (!extra) return filter;
  return { ...filter, $and: [...(filter.$and || []), extra] };
};

// Tìm theo mã phiếu, tên kho, chi nhánh hoặc tên người
export const buildSearchFilter = async (search, { codeField, locationFields = [], userFields = [] }) => {
  const regex = searchRegex(search);
  if (!regex) return null;
  const shopIds = await Shop.find({ name: regex }).distinct('_id');
  const locationConditions = [{ code: regex }, { name: regex }];
  if (shopIds.length) locationConditions.push({ shopId: { $in: shopIds } });
  const [locationIds, userIds] = await Promise.all([
    InventoryLocation.find({ $or: locationConditions }).distinct('_id'),
    User.find({ FullName: regex }).distinct('_id'),
  ]);
  const conditions = [{ [codeField]: regex }];
  for (const field of locationFields) conditions.push({ [field]: { $in: locationIds } });
  for (const field of userFields) conditions.push({ [field]: { $in: userIds } });
  return { $or: conditions };
};

// Đếm số dòng và tổng số lượng của từng phiếu
export const summarizeDetailLines = async ({ DetailModel, parentField, parentIds, quantityField }) => {
  if (!parentIds.length) return new Map();
  const rows = await DetailModel.aggregate([
    { $match: { [parentField]: { $in: parentIds } } },
    {
      $group: {
        _id: `$${parentField}`,
        lineCount: { $sum: 1 },
        totalQuantity: { $sum: `$${quantityField}` },
      },
    },
  ]);
  return new Map(
    rows.map((row) => [String(row._id), { lineCount: row.lineCount, totalQuantity: row.totalQuantity }]),
  );
};

// Lấy chi tiết cho nhiều phiếu một lần rồi chia về từng phiếu
export const attachAllDetails = async (rows, { findDetails, parentField }) => {
  if (!rows.length) return [];
  const details = await findDetails(rows.map((row) => row._id));
  const byParent = groupByField(details, parentField);
  return rows.map((row) => ({ ...toPlain(row), items: byParent.get(String(row._id)) || [] }));
};

// Gắn số dòng và tổng số lượng vào phiếu
const attachSummary = async (rows, summary) => {
  if (!summary) return rows.map(toPlain);
  const byParent = await summarizeDetailLines({ ...summary, parentIds: rows.map((row) => row._id) });
  return rows.map((row) => ({
    ...toPlain(row),
    ...(byParent.get(String(row._id)) || { lineCount: 0, totalQuantity: 0 }),
  }));
};

// Lấy danh sách phiếu
// Không phân trang thì trả mảng kèm chi tiết, có phân trang thì chỉ kèm số tổng
export const listSlips = async ({
  Model,
  filter,
  decorate,
  paging,
  sort = { createdAt: -1 },
  attachDetails,
  summary,
}) => {
  if (!paging.enabled) {
    const rows = await decorate(Model.find(filter).sort(sort));
    if (!attachDetails) return rows;
    return attachAllDetails(rows, attachDetails);
  }
  const [rows, total] = await Promise.all([
    decorate(Model.find(filter).sort(sort).skip(paging.skip).limit(paging.limit)),
    Model.countDocuments(filter),
  ]);
  const items = await attachSummary(rows, summary);
  return pagedResult(items, total, paging);
};
