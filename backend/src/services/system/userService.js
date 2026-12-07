import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { User } from '../../models/system/User.js';
import { Shop } from '../../models/shop/Shop.js';
import { sendEmail } from '../../utils/sendEmail.js';
import { validateUserUpdate, validateUserCreate } from '../../utils/userValidation.js';
import { notifyRoles } from './notificationService.js';

function createServiceError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function cleanRoleStr(role) {
  return (role || '').toString().trim().toLowerCase().replace(/[_\s-]/g, '');
}

function normalizeStaffRole(r) {
  const clean = cleanRoleStr(r);
  if (clean === 'shopowner' || clean === 'owner') return 'SHOP_OWNER';
  if (clean === 'branchmanager') return 'branch_manager';
  if (clean === 'warehousemanager') return 'warehouse_manager';
  if (clean === 'warehousestaff') return 'warehouse_staff';
  return clean || 'warehouse_staff';
}

// Mẫu email thông báo khóa tài khoản dạng văn bản thuần (plain text)
export function buildLockEmailText(user, reason) {
  const name = user.FullName || user.Email;
  const lockTime = new Date().toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
  });

  return [
    'VESTORA',
    '--------------------------------------------------',
    `Xin chào ${name},`,
    '',
    `Tài khoản VESTORA của bạn vừa bị tạm khóa bởi Ban Quản trị vào lúc ${lockTime}.`,
    '',
    `Lý do khóa: ${reason}`,
    '',
    'Trong thời gian này, bạn sẽ tạm thời không thể đăng nhập hoặc thực hiện các hoạt động trên hệ thống VESTORA.',
    '',
    'Nếu cần hỗ trợ, vui lòng liên hệ CSKH:',
    '- Email: support@vestora.vn',
    '- Hotline: 1800-VESTORA',
    '',
    'Đây là thư tự động, vui lòng không trả lời.',
    '',
    'Trân trọng,',
    'Ban Quản trị VESTORA',
    '',
    '© VESTORA. All rights reserved.',
  ].join('\n');
}

// Mẫu email gửi thông tin tài khoản và mật khẩu khởi tạo cho nhân viên mới
export function buildNewStaffEmailText(user, rawPassword) {
  const name = user.FullName || user.Email;
  const roleDisplayNames = {
    SHOP_OWNER: 'Chủ cửa hàng (Shop Owner)',
    shop_owner: 'Chủ cửa hàng (Shop Owner)',
    shopOwner: 'Chủ cửa hàng (Shop Owner)',
    branch_manager: 'Quản lý chi nhánh (Branch Manager)',
    warehouse_manager: 'Quản lý kho (Warehouse Manager)',
    warehouse_staff: 'Nhân viên kho (Warehouse Staff)',
  };
  const roleName = roleDisplayNames[user.Role] || user.Role;

  return [
    'VESTORA',
    '--------------------------------------------------',
    `Xin chào ${name},`,
    '',
    'Tài khoản nhân viên của bạn đã được khởi tạo thành công trên hệ thống quản trị VESTORA.',
    '',
    'THÔNG TIN ĐĂNG NHẬP:',
    `- Địa chỉ Email: ${user.Email}`,
    `- Mật khẩu khởi tạo: ${rawPassword}`,
    `- Vai trò hệ thống: ${roleName}`,
    '',
    'LƯU Ý QUAN TRỌNG VỀ BẢO MẬT:',
    '• Vì lý do an toàn bảo mật thông tin, vui lòng đăng nhập và ĐỔI LẠI MẬT KHẨU ngay trong lần đầu tiên truy cập hệ thống.',
    '• Tuyệt đối không chia sẻ mật khẩu khởi tạo này cho bất kỳ ai khác.',
    '',
    'Nếu bạn cần hỗ trợ kỹ thuật hoặc có bất kỳ thắc mắc nào, vui lòng liên hệ:',
    '- Email hỗ trợ: support@vestora.vn',
    '- Hotline: 1800-VESTORA',
    '',
    'Đây là thư tự động, vui lòng không trả lời trực tiếp email này.',
    '',
    'Trân trọng,',
    'Ban Quản trị VESTORA',
    '',
    '© VESTORA. All rights reserved.',
  ].join('\n');
}

// Mẫu email thông báo đặt lại mật khẩu cho người dùng và yêu cầu đổi mật khẩu
export function buildResetPasswordEmailText(user, newPassword) {
  const name = user.FullName || user.Email;
  const resetTime = new Date().toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false,
  });

  return [
    'VESTORA',
    '--------------------------------------------------',
    `Xin chào ${name},`,
    '',
    `Mật khẩu tài khoản VESTORA của bạn vừa được Quản trị viên đặt lại vào lúc ${resetTime}.`,
    '',
    'THÔNG TIN ĐĂNG NHẬP MỚI:',
    `- Địa chỉ Email: ${user.Email}`,
    `- Mật khẩu mới (tạm thời): ${newPassword}`,
    '',
    'LƯU Ý QUAN TRỌNG VỀ BẢO MẬT (BẮT BUỘC):',
    '• Đây là mật khẩu tạm thời do Quản trị viên hệ thống cấp.',
    '• Vì lý do an toàn bảo mật, bạn BẮT BUỘC phải đăng nhập và ĐỔI LẠI MẬT KHẨU ngay khi truy cập hệ thống.',
    '• Tuyệt đối không chia sẻ mật khẩu tạm thời này cho bất kỳ ai khác.',
    '',
    'Nếu bạn không yêu cầu hoặc có thắc mắc, vui lòng liên hệ ngay với Ban Quản trị VESTORA:',
    '- Email hỗ trợ: support@vestora.vn',
    '- Hotline: 1800-VESTORA',
    '',
    'Đây là thư tự động, vui lòng không trả lời trực tiếp email này.',
    '',
    'Trân trọng,',
    'Ban Quản trị VESTORA',
    '',
    '© VESTORA. All rights reserved.',
  ].join('\n');
}

export async function listUsers({ role, status, search, page, limit } = {}) {
  const filter = {};

  if (role && role !== 'ALL') {
    const clean = cleanRoleStr(role);
    if (clean === 'warehousemanager') {
      filter.Role = { $regex: /^(warehouse_manager|warehouseManager)$/i };
    } else if (clean === 'warehousestaff') {
      filter.Role = { $regex: /^(warehouse_staff|warehousestaff)$/i };
    } else if (clean === 'shopowner' || clean === 'owner') {
      filter.Role = { $regex: /^(shop_owner|shopOwner|SHOP_OWNER|owner)$/i };
    } else if (clean === 'branchmanager') {
      filter.Role = { $regex: /^branch_manager$/i };
    } else {
      filter.Role = { $regex: new RegExp(`^${role}$`, 'i') };
    }
  }

  if (status && status !== 'ALL') {
    filter.Status = { $regex: new RegExp(`^${status}$`, 'i') };
  }

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    filter.$or = [
      { FullName: { $regex: trimmedSearch, $options: 'i' } },
      { Email: { $regex: trimmedSearch, $options: 'i' } },
      { 'Information.Phone': { $regex: trimmedSearch, $options: 'i' } },
    ];
  }

  const hasPagination = page !== undefined || limit !== undefined;
  const safePage = hasPagination ? Math.max(1, parseInt(page, 10) || 1) : 1;
  const safeLimit = hasPagination ? Math.min(100, Math.max(1, parseInt(limit, 10) || 10)) : 0;

  let users;
  let totalCount;

  if (hasPagination) {
    const skip = (safePage - 1) * safeLimit;
    const [pagedUsers, count] = await Promise.all([
      User.find(filter)
        .select('-PasswordHash')
        .populate('ShopId', 'name address city')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      User.countDocuments(filter),
    ]);
    users = pagedUsers;
    totalCount = count;
  } else {
    users = await User.find(filter)
      .select('-PasswordHash')
      .populate('ShopId', 'name address city')
      .sort({ createdAt: -1 })
      .lean();
    totalCount = users.length;
  }

  const userIds = users.map((u) => u._id);
  const managedShops = await Shop.find({
    $or: [{ ownerId: { $in: userIds } }, { managerId: { $in: userIds } }],
    isDeleted: { $ne: true },
  })
    .select('_id name address city ownerId managerId')
    .lean();

  const shopByUserId = new Map();
  managedShops.forEach((s) => {
    if (s.ownerId) shopByUserId.set(String(s.ownerId), s);
    if (s.managerId) shopByUserId.set(String(s.managerId), s);
  });

  const enriched = users.map((u) => {
    const cleanRole = cleanRoleStr(u.Role);
    const isOwner = cleanRole === 'shopowner' || cleanRole === 'owner';

    if (isOwner) {
      return {
        ...u,
        shopId: null,
        shopName: 'Tất cả chi nhánh',
        shopAddress: 'Toàn hệ thống',
        shopCity: null,
        isAllBranches: true,
      };
    }

    const isBranchManager = cleanRole === 'branchmanager';
    if (!isBranchManager) {
      return {
        ...u,
        shopId: null,
        shopName: null,
        shopAddress: null,
        shopCity: null,
      };
    }

    const shop = u.ShopId || shopByUserId.get(String(u._id)) || null;
    return {
      ...u,
      shopId: shop?._id || null,
      shopName: shop?.name || null,
      shopAddress: shop?.address || null,
      shopCity: shop?.city || null,
    };
  });

  const effectiveLimit = hasPagination ? safeLimit : Math.max(1, totalCount);
  return {
    data: enriched,
    total: totalCount,
    page: safePage,
    limit: effectiveLimit,
    totalPages: Math.max(1, Math.ceil(totalCount / effectiveLimit)),
  };
}

export async function findUserDetailById(id) {
  const user = await User.findById(id)
    .select('-PasswordHash')
    .populate('ShopId', 'name address city')
    .lean();
  if (!user) {
    throw createServiceError(404, 'Không tìm thấy người dùng');
  }

  const managedShop = await Shop.findOne({
    $or: [{ ownerId: user._id }, { managerId: user._id }],
    isDeleted: { $ne: true },
  })
    .select('_id name address city')
    .lean();

  const cleanRole = cleanRoleStr(user.Role);
  const isOwner = cleanRole === 'shopowner' || cleanRole === 'owner';
  const isBranchManager = cleanRole === 'branchmanager';
  const shop = isBranchManager ? user.ShopId || managedShop || null : null;

  return {
    ...user,
    shopId: isOwner ? null : shop?._id || null,
    shopName: isOwner ? 'Tất cả chi nhánh' : shop?.name || null,
    shopAddress: isOwner ? 'Toàn hệ thống' : shop?.address || null,
    shopCity: isOwner ? null : shop?.city || null,
    isAllBranches: isOwner,
  };
}

export async function toggleUserLockStatus({ id, body = {}, actor = {} }) {
  const user = await User.findById(id);
  if (!user) {
    throw createServiceError(404, 'Không tìm thấy người dùng');
  }

  if (user.Role && user.Role.toLowerCase() === 'admin') {
    throw createServiceError(
      400,
      'Không thể khóa tài khoản Quản trị viên (Admin) để bảo vệ quyền truy cập hệ thống!'
    );
  }

  const isCurrentlyLocked = user.Status?.toLowerCase() === 'locked';
  const newStatus = isCurrentlyLocked ? 'active' : 'locked';

  const rawAdminId = body?.adminId || actor?._id || actor?.id || null;
  const adminId = rawAdminId && mongoose.Types.ObjectId.isValid(rawAdminId) ? rawAdminId : null;
  const adminName = body?.adminName || actor?.FullName || 'Quản trị viên';
  const adminEmail = body?.adminEmail || actor?.Email || '';

  if (!isCurrentlyLocked) {
    const reason = body?.reason?.trim();
    if (!reason || reason.length < 5) {
      throw createServiceError(400, 'Vui lòng cung cấp lý do khóa tài khoản (tối thiểu 5 ký tự).');
    }

    const lockRecord = {
      action: 'LOCK',
      reason,
      performedBy: adminId,
      performedByName: adminName,
      performedByEmail: adminEmail,
      createdAt: new Date(),
    };

    const updatedUser = await User.findByIdAndUpdate(
      id,
      {
        $set: { Status: newStatus, LastWarning: new Date() },
        $inc: { WarningsCount: 1 },
        $push: { LockHistory: lockRecord },
      },
      { new: true }
    );

    const toEmail = user.Email;
    try {
      await sendEmail(
        toEmail,
        '[VESTORA] Thông báo: Tài khoản của bạn đã bị khóa',
        buildLockEmailText(user, reason)
      );
    } catch (emailErr) {
      console.error('Gửi email khóa tài khoản thất bại:', emailErr.message);
    }

    return {
      message: `Đã khóa tài khoản và gửi email thông báo tới ${toEmail}`,
      data: {
        id: user._id,
        Status: newStatus,
        Email: user.Email,
        FullName: user.FullName,
        WarningsCount: updatedUser ? updatedUser.WarningsCount : (user.WarningsCount || 0) + 1,
        LockHistory: updatedUser?.LockHistory || [lockRecord],
      },
    };
  }

  const unlockReason = body?.reason?.trim() || 'Quản trị viên mở khóa tài khoản';
  const unlockRecord = {
    action: 'UNLOCK',
    reason: unlockReason,
    performedBy: adminId,
    performedByName: adminName,
    performedByEmail: adminEmail,
    createdAt: new Date(),
  };

  const updatedUser = await User.findByIdAndUpdate(
    id,
    {
      $set: { Status: newStatus },
      $push: { LockHistory: unlockRecord },
    },
    { new: true }
  );

  return {
    message: 'Đã mở khóa tài khoản thành công',
    data: {
      id: updatedUser?._id || user._id,
      Status: updatedUser?.Status || newStatus,
      Email: updatedUser?.Email || user.Email,
      FullName: updatedUser?.FullName || user.FullName,
      LockHistory: updatedUser?.LockHistory || [unlockRecord],
    },
  };
}

export async function fetchUserStats() {
  const [total, customers, shopOwners, warehouseManagers, admins, active, locked] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ Role: { $regex: /^customer$/i } }),
    User.countDocuments({ Role: { $regex: /^(shop_owner|shopOwner|SHOP_OWNER|owner)$/i } }),
    User.countDocuments({ Role: { $regex: /^(warehouse_manager|warehouseManager)$/i } }),
    User.countDocuments({ Role: { $regex: /^admin$/i } }),
    User.countDocuments({ Status: { $regex: /^active$/i } }),
    User.countDocuments({ Status: { $regex: /^locked$/i } }),
  ]);

  const staff = Math.max(0, total - customers);
  return { total, customers, staff, shopOwners, warehouseManagers, admins, active, locked };
}

export async function createStaffUser(body) {
  const { Email, FullName, Role, Password, Phone, Status, Avatar, DateOfBirth, Gender, shopId } = body;

  const validation = validateUserCreate(body);
  if (!validation.isValid) {
    const firstError = Object.values(validation.errors)[0];
    throw createServiceError(400, firstError, { errors: validation.errors });
  }

  if (Role && Role.toLowerCase() === 'admin') {
    throw createServiceError(
      400,
      'Hệ thống chỉ duy trì 1 tài khoản Quản trị viên (Admin) duy nhất, không thể tạo thêm vai trò Admin!'
    );
  }

  const cleanRole = cleanRoleStr(Role);
  if (cleanRole === 'customer') {
    throw createServiceError(
      400,
      'Chức năng này chỉ áp dụng tạo tài khoản cho nhân viên/quản lý, không tạo tài khoản khách hàng (customer)!'
    );
  }

  const existing = await User.findOne({ Email: Email.toLowerCase().trim() });
  if (existing) {
    throw createServiceError(400, 'Email này đã tồn tại trong hệ thống');
  }

  const rawPassword = Password || 'Vestora@2026';
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(rawPassword, salt);
  const normalizedRole = normalizeStaffRole(Role);

  if (normalizedRole === 'SHOP_OWNER') {
    const existingOwner = await User.findOne({
      Role: { $regex: /^(shop_owner|shopOwner|SHOP_OWNER)$/i },
    });
    if (existingOwner) {
      throw createServiceError(
        400,
        'Hệ thống đã có tài khoản Chủ cửa hàng (Shop Owner). Mỗi hệ thống chỉ cho phép duy nhất 1 tài khoản Chủ cửa hàng!'
      );
    }
  }

  if (normalizedRole === 'warehouse_manager') {
    const existingWhManager = await User.findOne({
      Role: { $regex: /^(warehouse_manager|warehouseManager)$/i },
    });
    if (existingWhManager) {
      throw createServiceError(
        400,
        'Hệ thống đã có tài khoản Quản lý kho (Warehouse Manager). Mỗi hệ thống chỉ cho phép duy nhất 1 tài khoản Quản lý kho!'
      );
    }
  }

  const isOwner = normalizedRole === 'SHOP_OWNER';
  const isBranchManager = normalizedRole === 'branch_manager';
  const assignedShopId =
    isBranchManager && shopId && mongoose.Types.ObjectId.isValid(shopId) ? shopId : null;

  const newUser = new User({
    Email: Email.toLowerCase().trim(),
    FullName: FullName.trim(),
    Role: normalizedRole,
    Status: (Status || 'active').toLowerCase(),
    PasswordHash: passwordHash,
    MustChangePassword: true,
    AuthProvider: 'local',
    Avatar: Avatar ? Avatar.trim() : '',
    DateOfBirth: DateOfBirth ? DateOfBirth.trim() : '',
    Gender: Gender ? Gender.trim() : '',
    ShopId: assignedShopId,
    Information: [
      {
        Phone: Phone ? Phone.trim() : '',
        DateOfBirth: DateOfBirth ? DateOfBirth.trim() : '',
        Gender: Gender ? Gender.trim() : '',
      },
    ],
  });

  await newUser.save();

  notifyRoles(['admin', 'shopOwner'], {
    type: 'account_created',
    title: 'Tài khoản nhân viên mới',
    message: `Tài khoản ${newUser.FullName} (${newUser.Role}) vừa được khởi tạo thành công trên hệ thống.`,
    link: '/admin/accounts',
    referenceType: 'User',
    referenceId: newUser._id,
  }).catch((err) => console.error('[Notification] Lỗi bắn thông báo nhân viên mới:', err.message));

  if (isOwner) {
    await Shop.updateMany({ isDeleted: { $ne: true } }, { $set: { ownerId: newUser._id } });
  } else if (assignedShopId && isBranchManager) {
    await Shop.findByIdAndUpdate(assignedShopId, { managerId: newUser._id });
  }

  try {
    await sendEmail(
      newUser.Email,
      '[VESTORA] Thông tin tài khoản nhân viên và mật khẩu đăng nhập',
      buildNewStaffEmailText(newUser, rawPassword)
    );
  } catch (emailErr) {
    console.error('Gửi email thông tin tài khoản nhân viên thất bại:', emailErr.message);
  }

  return {
    message: `Đã tạo tài khoản nhân viên thành công và gửi mật khẩu tới ${newUser.Email}!`,
    data: {
      id: newUser._id,
      Email: newUser.Email,
      FullName: newUser.FullName,
      Role: newUser.Role,
      Status: newUser.Status,
      Avatar: newUser.Avatar,
    },
  };
}

export async function updateStaffUser(id, body) {
  const { FullName, Role, Status, Phone, Address, DateOfBirth, Gender, Avatar, shopId } = body;

  const existingUser = await User.findById(id);
  if (!existingUser) {
    throw createServiceError(404, 'Không tìm thấy người dùng');
  }

  if (existingUser.Role && existingUser.Role.toLowerCase() === 'admin') {
    throw createServiceError(
      400,
      'Hệ thống chỉ có 1 tài khoản Quản trị viên (Admin) duy nhất, không thể chỉnh sửa tài khoản này!'
    );
  }

  if (existingUser.Role && existingUser.Role.toLowerCase() === 'customer') {
    throw createServiceError(
      400,
      'Tài khoản khách hàng (Customer) không hỗ trợ chỉnh sửa thông tin qua chức năng này!'
    );
  }

  if (Role) {
    const cleanRole = cleanRoleStr(Role);
    if (cleanRole === 'admin') {
      throw createServiceError(
        400,
        'Hệ thống chỉ duy trì 1 tài khoản Quản trị viên (Admin) duy nhất, không thể phân quyền vai trò này!'
      );
    }
    if (cleanRole === 'customer') {
      throw createServiceError(
        400,
        'Không thể chuyển vai trò của nhân viên thành Khách hàng (Customer)!'
      );
    }
  }

  const validation = validateUserUpdate(body);
  if (!validation.isValid) {
    const firstError = Object.values(validation.errors)[0];
    throw createServiceError(400, firstError, { errors: validation.errors });
  }

  const updateData = {};
  if (FullName !== undefined) updateData.FullName = FullName.trim();

  if (Role !== undefined) {
    const clean = cleanRoleStr(Role);
    if (clean === 'shopowner' || clean === 'owner') {
      const existingOwner = await User.findOne({
        _id: { $ne: id },
        Role: { $regex: /^(shop_owner|shopOwner|SHOP_OWNER|owner)$/i },
      });
      if (existingOwner) {
        throw createServiceError(
          400,
          'Hệ thống đã có 1 tài khoản Chủ cửa hàng (Shop Owner), không thể gán thêm vai trò này!'
        );
      }
      updateData.Role = 'SHOP_OWNER';
    } else if (clean === 'warehousemanager') {
      const existingWhManager = await User.findOne({
        _id: { $ne: id },
        Role: { $regex: /^(warehouse_manager|warehouseManager)$/i },
      });
      if (existingWhManager) {
        throw createServiceError(
          400,
          'Hệ thống đã có 1 tài khoản Quản lý kho (Warehouse Manager), không thể gán thêm vai trò này!'
        );
      }
      updateData.Role = 'warehouse_manager';
    } else if (clean === 'branchmanager') {
      updateData.Role = 'branch_manager';
    } else if (clean === 'warehousestaff') {
      updateData.Role = 'warehouse_staff';
    }
  }

  if (Status !== undefined) updateData.Status = Status.toLowerCase();
  if (Avatar !== undefined) updateData.Avatar = Avatar.trim();
  if (DateOfBirth !== undefined) updateData.DateOfBirth = DateOfBirth.trim();
  if (Gender !== undefined) updateData.Gender = Gender.trim();

  if (Phone !== undefined || Address !== undefined || DateOfBirth !== undefined || Gender !== undefined) {
    const prevInfo = existingUser.Information?.[0] || {};
    updateData.Information = [
      {
        Phone: Phone !== undefined ? Phone.trim() : prevInfo.Phone || '',
        Address: Address !== undefined ? Address.trim() : prevInfo.Address || '',
        DateOfBirth: DateOfBirth !== undefined ? DateOfBirth.trim() : prevInfo.DateOfBirth || '',
        Gender: Gender !== undefined ? Gender.trim() : prevInfo.Gender || '',
      },
    ];
  }

  const targetRole = updateData.Role || existingUser.Role;
  const cleanTargetRole = cleanRoleStr(targetRole);
  const isTargetOwner = cleanTargetRole === 'shopowner' || cleanTargetRole === 'owner';
  const isTargetBranchMgr = cleanTargetRole === 'branchmanager';

  if (isTargetOwner) {
    updateData.ShopId = null;
    await Shop.updateMany({ isDeleted: { $ne: true } }, { $set: { ownerId: existingUser._id } });
    await Shop.updateMany({ managerId: existingUser._id }, { $set: { managerId: null } });
  } else if (isTargetBranchMgr) {
    if (shopId && mongoose.Types.ObjectId.isValid(shopId)) {
      updateData.ShopId = shopId;
      await Shop.findByIdAndUpdate(shopId, { managerId: existingUser._id });
    } else {
      updateData.ShopId = null;
      await Shop.updateMany({ managerId: existingUser._id }, { $set: { managerId: null } });
    }
  } else {
    updateData.ShopId = null;
    await Shop.updateMany({ managerId: existingUser._id }, { $set: { managerId: null } });
  }

  const user = await User.findByIdAndUpdate(
    id,
    { $set: updateData },
    { new: true, runValidators: true }
  )
    .select('-PasswordHash')
    .populate('ShopId', 'name address city');

  const managedShop = isTargetBranchMgr
    ? await Shop.findOne({ managerId: user._id, isDeleted: { $ne: true } })
        .select('_id name address city')
        .lean()
    : null;

  const currentShop = isTargetBranchMgr ? user.ShopId || managedShop || null : null;

  return {
    message: 'Cập nhật thông tin tài khoản thành công',
    data: {
      ...user.toObject(),
      shopId: isTargetBranchMgr ? currentShop?._id || null : null,
      shopName: isTargetOwner
        ? 'Tất cả chi nhánh'
        : isTargetBranchMgr
          ? currentShop?.name || null
          : null,
      shopAddress: isTargetOwner
        ? 'Toàn hệ thống'
        : isTargetBranchMgr
          ? currentShop?.address || null
          : null,
      shopCity: isTargetOwner ? null : isTargetBranchMgr ? currentShop?.city || null : null,
      isAllBranches: isTargetOwner,
    },
  };
}

export async function resetStaffPassword(id, password) {
  const user = await User.findById(id);
  if (!user) {
    throw createServiceError(404, 'Không tìm thấy người dùng');
  }

  if (user.Role && user.Role.toLowerCase() === 'admin') {
    throw createServiceError(
      400,
      'Không thể đặt lại mật khẩu cho tài khoản Quản trị viên (Admin) qua tính năng này!'
    );
  }

  const isGoogleAccount =
    (user.AuthProvider && user.AuthProvider.toLowerCase() === 'google') || Boolean(user.GoogleId);
  if (isGoogleAccount) {
    throw createServiceError(
      400,
      'Tài khoản đăng nhập bằng Google không hỗ trợ đặt lại mật khẩu qua hệ thống VESTORA!'
    );
  }

  if (cleanRoleStr(user.Role) === 'customer') {
    throw createServiceError(
      400,
      'Chức năng đặt lại mật khẩu từ Quản trị viên chỉ áp dụng cho tài khoản nhân viên/quản trị, không áp dụng cho khách hàng (Customer)!'
    );
  }

  const rawPassword =
    (password || '').trim() || `Vestora@${Math.floor(1000 + Math.random() * 9000)}`;

  if (rawPassword.length < 6) {
    throw createServiceError(400, 'Mật khẩu mới phải có tối thiểu 6 ký tự');
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(rawPassword, salt);

  user.PasswordHash = passwordHash;
  user.MustChangePassword = true;
  await user.save();

  let emailSent = false;
  try {
    await sendEmail(
      user.Email,
      '[VESTORA] Thông báo đặt lại mật khẩu và yêu cầu đổi mật khẩu mới',
      buildResetPasswordEmailText(user, rawPassword)
    );
    emailSent = true;
  } catch (emailErr) {
    console.error('Gửi email đặt lại mật khẩu thất bại:', emailErr.message);
  }

  return {
    message: emailSent
      ? `Đã đặt lại mật khẩu và gửi email thành công tới ${user.Email}!`
      : `Đã đặt lại mật khẩu cho ${user.Email} (nhưng gửi email thông báo thất bại: hệ thống chưa kết nối SMTP)!`,
    data: {
      id: user._id,
      email: user.Email,
      mustChangePassword: true,
      emailSent,
    },
  };
}
