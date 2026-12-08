import { Shop } from '../models/shop/Shop.js';
import { User } from '../models/system/User.js';

/**
 * Tổng hợp số liệu tài khoản và chi nhánh cho Admin Dashboard
 */
export async function fetchAdminMetrics() {
  const [userFacet, branchFacet] = await Promise.all([
    User.aggregate([
      {
        $facet: {
          total: [{ $count: 'count' }],
          byRole: [{ $group: { _id: { $toLower: '$Role' }, count: { $sum: 1 } } }],
        },
      },
    ]),
    Shop.aggregate([
      { $match: { isDeleted: { $ne: true } } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          byStatus: [{ $group: { _id: { $toLower: '$status' }, count: { $sum: 1 } } }],
        },
      },
    ]),
  ]);

  const userRoles = {};
  (userFacet?.[0]?.byRole || []).forEach((r) => {
    if (r._id) userRoles[r._id] = r.count;
  });

  const branchStatuses = {};
  (branchFacet?.[0]?.byStatus || []).forEach((s) => {
    if (s._id) branchStatuses[s._id] = s.count;
  });

  const totalUsers = userFacet?.[0]?.total?.[0]?.count || 0;
  const totalCustomers = userRoles.customer || 0;
  const totalStaff =
    (userRoles.shop_owner || 0) +
    (userRoles.operation_staff || 0) +
    (userRoles.branch_manager || 0) +
    (userRoles.warehouse_manager || 0) +
    (userRoles.warehouse_staff || 0) +
    (userRoles.owner || 0);

  const totalBranches = branchFacet?.[0]?.total?.[0]?.count || 0;
  const activeBranches = branchStatuses.active || 0;
  const suspendedBranches = branchStatuses.suspended || 0;

  return {
    users: {
      total: totalUsers,
      customers: totalCustomers,
      staff: totalStaff,
    },
    branches: {
      total: totalBranches,
      active: activeBranches,
      suspended: suspendedBranches,
    },
    systemRevenue: 125000000,
    depositHolding: 45000000,
  };
}
