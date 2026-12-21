// Kiểm tra vai trò người dùng
// Role trong DB ghi nhiều kiểu khác nhau nên phải đưa về một dạng trước khi so
import { appError } from './errors.js';

export const ROLES = {
  ADMIN: 'admin',
  WAREHOUSE_MANAGER: 'warehousemanager',
  WAREHOUSE_STAFF: 'warehousestaff',
  BRANCH_MANAGER: 'branchmanager',
  SHIPPER: 'shipper',
};

// Dùng để tìm nhân viên kho trong DB
export const WAREHOUSE_STAFF_ROLE_PATTERN = /^warehouse[\s_-]?staff$/i;

// Đưa role về cùng một dạng
export const normalizeRole = (userOrRole) => {
  const raw = typeof userOrRole === 'string' ? userOrRole : (userOrRole?.Role || userOrRole?.role);
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '');
};

// Người dùng có thuộc một trong các vai trò này không
export const hasRole = (user, roles) => roles.map(normalizeRole).includes(normalizeRole(user));

/**
 * Kiểm tra người dùng có vai trò quản trị viên hệ thống hay không
 */
export const isAdmin = (user) => normalizeRole(user) === ROLES.ADMIN;
/**
 * Kiểm tra người dùng có vai trò quản lý kho tổng hay không
 */
export const isWarehouseManager = (user) => normalizeRole(user) === ROLES.WAREHOUSE_MANAGER;
/**
 * Kiểm tra người dùng có vai trò nhân viên kho hay không
 */
export const isWarehouseStaff = (user) => normalizeRole(user) === ROLES.WAREHOUSE_STAFF;
/**
 * Kiểm tra người dùng có vai trò quản lý chi nhánh hay không
 */
export const isBranchManager = (user) => normalizeRole(user) === ROLES.BRANCH_MANAGER;
/**
 * Kiểm tra người dùng có vai trò nhân viên giao hàng hay không
 */
export const isShipper = (user) => normalizeRole(user) === ROLES.SHIPPER;

// Quản lý kho hoặc admin
export const isWarehouseManagerOrAdmin = (user) => isWarehouseManager(user) || isAdmin(user);

// Quản lý chi nhánh hoặc admin
export const isBranchManagerOrAdmin = (user) => isBranchManager(user) || isAdmin(user);

// Không đúng vai trò thì báo lỗi
export const requireRole = (user, roles, message) => {
  if (!hasRole(user, roles)) throw appError(message, 403);
};

// So sánh người dùng, dùng được cả khi đã populate
export const isSameUser = (value, user) => String(value?._id || value || '') === String(user?._id || '');
