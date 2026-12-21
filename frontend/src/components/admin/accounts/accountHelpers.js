export const ROLE_LABELS = {
  customer: 'Khách hàng',
  SHOP_OWNER: 'Chủ cửa hàng',
  shopOwner: 'Chủ cửa hàng',
  branch_manager: 'Quản lý chi nhánh',
  warehouse_manager: 'Quản lý kho',
  warehouse_staff: 'Nhân viên kho',
  shipper: 'Nhân viên giao hàng (Shipper)',
  admin: 'Quản trị viên'
};

/**
 * Chuẩn hóa chuỗi vai trò người dùng về các mã vai trò chuẩn dùng trong quản trị tài khoản
 */
export const normalizeRole = (raw) => {
  const r = (raw || 'customer').toString().trim().toLowerCase().replace(/[_\s-]/g, '');
  if (r === 'admin') return 'admin';
  if (r === 'shopowner' || r === 'owner') return 'SHOP_OWNER';
  if (r === 'branchmanager') return 'branch_manager';
  if (r === 'warehousemanager') return 'warehouse_manager';
  if (r === 'warehousestaff') return 'warehouse_staff';
  if (r === 'shipper') return 'shipper';
  return 'customer';
};

/**
 * Trả về mã màu hiển thị tương ứng với từng vai trò tài khoản trong giao diện quản trị
 */
export const roleColor = (role) => {
  if (role === 'admin') return '#4338CA';
  if (role === 'SHOP_OWNER' || role === 'shopOwner') return '#C2410C';
  if (role === 'branch_manager') return '#7E22CE';
  if (role === 'warehouse_manager' || role === 'warehouseManager') return '#0E7490';
  if (role === 'warehouse_staff' || role === 'warehousestaff') return '#047857';
  if (role === 'shipper') return '#2563EB';
  return '#0369A1';
};

/**
 * Kiểm tra tài khoản người dùng có thuộc vai trò quản trị viên hệ thống hay không
 */
export const isUserAdmin = (u) => {
  if (!u) return false;
  const r = (u.role || u.Role || '').toLowerCase().replace(/[_\s-]/g, '');
  return r === 'admin';
};

/**
 * Kiểm tra tài khoản người dùng có thuộc vai trò khách hàng hay không
 */
export const isCustomer = (u) => {
  if (!u) return false;
  const r = (u.role || u.Role || '').toLowerCase().replace(/[_\s-]/g, '');
  return r === 'customer';
};

/**
 * Kiểm tra tài khoản người dùng có thuộc vai trò nhân viên giao hàng hay không
 */
export const isShipperUser = (u) => {
  if (!u) return false;
  const r = (u.role || u.Role || '').toLowerCase().replace(/[_\s-]/g, '');
  return r === 'shipper';
};

/**
 * Kiểm tra tài khoản mục tiêu có trùng ID hoặc email với người dùng đang đăng nhập hay không
 */
export const isSelf = (u, currentUser) => {
  if (!u || !currentUser) return false;
  const currentId = currentUser.id || currentUser._id;
  const currentEmail = (currentUser.email || currentUser.Email || '').toLowerCase();
  return (
    (currentId && (u.id === currentId || u._id === currentId)) ||
    (currentEmail && u.email && u.email.toLowerCase() === currentEmail)
  );
};

/**
 * Xác định tài khoản có bị cấm khóa hay không khi là quản trị viên hoặc chính mình
 */
export const cannotLock = (u, currentUser) => isUserAdmin(u) || isSelf(u, currentUser);

/**
 * Kiểm tra tài khoản có đăng nhập bằng nhà cung cấp Google hay không
 */
export const isGoogleUser = (u) => {
  if (!u) return false;
  const provider = (u.authProvider || u.AuthProvider || '').toLowerCase();
  return provider === 'google' || Boolean(u.googleId || u.GoogleId);
};
