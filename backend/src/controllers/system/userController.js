import {
  listUsers,
  findUserDetailById,
  toggleUserLockStatus,
  fetchUserStats,
  createStaffUser,
  updateStaffUser,
  resetStaffPassword,
} from '../../services/system/userService.js';

function handleControllerError(res, error, fallbackMessage, logLabel) {
  if (error?.status) {
    return res.status(error.status).json({
      success: false,
      message: error.message,
      ...(error.errors ? { errors: error.errors } : {}),
    });
  }
  if (logLabel) console.error(logLabel, error);
  return res.status(500).json({
    success: false,
    message: error?.message || fallbackMessage,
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
    '© VESTORA. All rights reserved.'
  ].join('\n');
}

// Mẫu email gửi thông tin tài khoản và mật khẩu khởi tạo cho nhân viên mới
function buildNewStaffEmailText(user, rawPassword) {
  const name = user.FullName || user.Email;
  const roleDisplayNames = {
    SHOP_OWNER: 'Chủ cửa hàng (Shop Owner)',
    shop_owner: 'Chủ cửa hàng (Shop Owner)',
    shopOwner: 'Chủ cửa hàng (Shop Owner)',
    branch_manager: 'Quản lý chi nhánh (Branch Manager)',
    warehouse_manager: 'Quản lý kho (Warehouse Manager)',
    warehouse_staff: 'Nhân viên kho (Warehouse Staff)',
    shipper: 'Nhân viên giao hàng (Shipper)'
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
    '© VESTORA. All rights reserved.'
  ].join('\n');
}

// Mẫu email thông báo đặt lại mật khẩu cho người dùng và yêu cầu đổi mật khẩu
function buildResetPasswordEmailText(user, newPassword) {
  const name = user.FullName || user.Email;
  const resetTime = new Date().toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour12: false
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
    '© VESTORA. All rights reserved.'
  ].join('\n');
}

// Lấy danh sách tài khoản
export const getUsers = async (req, res) => {
  try {
    const data = await listUsers(req.query);
    return res.json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống', 'Error in getUsers:');
  }
};

// Chi tiết tài khoản
export const getUserById = async (req, res) => {
  try {
    const data = await findUserDetailById(req.params.id);
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống');
  }
};

// Khóa / Mở khóa tài khoản người dùng
export const toggleLockUser = async (req, res) => {
  try {
    const result = await toggleUserLockStatus({
      id: req.params.id,
      body: req.body,
      actor: req.user,
    });
    return res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống');
  }
};

// Thống kê người dùng cho Admin Dashboard
export const getUserStats = async (req, res) => {
  try {
    const data = await fetchUserStats();
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống');
  }
};

// Tạo tài khoản mới từ Admin Console
export const createUser = async (req, res) => {
  try {
    const { Email, FullName, Role, Password, Phone, Status, Avatar, DateOfBirth, Gender, shopId } = req.body;

    const validation = validateUserCreate(req.body);
    if (!validation.isValid) {
      const firstError = Object.values(validation.errors)[0];
      return res.status(400).json({ success: false, message: firstError, errors: validation.errors });
    }

    // Không cho phép tạo tài khoản có vai trò admin vì chỉ có 1 tài khoản admin duy nhất
    if (Role && Role.toLowerCase() === 'admin') {
      return res.status(400).json({
        success: false,
        message: 'Hệ thống chỉ duy trì 1 tài khoản Quản trị viên (Admin) duy nhất, không thể tạo thêm vai trò Admin!'
      });
    }

    // Chức năng này chỉ tạo tài khoản cho nhân viên / quản lý, không áp dụng cho khách hàng (customer)
    const cleanRole = (Role || '').toString().trim().toLowerCase().replace(/[_\s-]/g, '');
    if (cleanRole === 'customer') {
      return res.status(400).json({
        success: false,
        message: 'Chức năng này chỉ áp dụng tạo tài khoản cho nhân viên/quản lý, không tạo tài khoản khách hàng (customer)!'
      });
    }

    const existing = await User.findOne({ Email: Email.toLowerCase().trim() });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Email này đã tồn tại trong hệ thống' });
    }

    const rawPassword = Password || 'Vestora@2026';
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(rawPassword, salt);

    const normalizeRole = (r) => {
      const clean = (r || '').toString().trim().toLowerCase().replace(/[_\s-]/g, '');
      if (clean === 'shopowner' || clean === 'owner') return 'SHOP_OWNER';
      if (clean === 'branchmanager') return 'branch_manager';
      if (clean === 'warehousemanager') return 'warehouse_manager';
      if (clean === 'warehousestaff') return 'warehouse_staff';
      if (clean === 'shipper') return 'shipper';
      return clean || 'warehouse_staff';
    };

    const normalizedRole = normalizeRole(Role);

    // Ràng buộc số lượng tài khoản theo vai trò:
    // 1. Chỉ cho phép tối đa 1 tài khoản Chủ cửa hàng (Shop Owner). Nếu đã có thì không cho tạo thêm.
    if (normalizedRole === 'SHOP_OWNER') {
      const existingOwner = await User.findOne({
        Role: { $regex: /^(shop_owner|shopOwner|SHOP_OWNER)$/i }
      });
      if (existingOwner) {
        return res.status(400).json({
          success: false,
          message: 'Hệ thống đã có tài khoản Chủ cửa hàng (Shop Owner). Mỗi hệ thống chỉ cho phép duy nhất 1 tài khoản Chủ cửa hàng!'
        });
      }
    }

    // 2. Chỉ cho phép tối đa 1 tài khoản Quản lý kho (Warehouse Manager). Nếu đã có thì không cho tạo thêm.
    if (normalizedRole === 'warehouse_manager') {
      const existingWhManager = await User.findOne({
        Role: { $regex: /^(warehouse_manager|warehouseManager)$/i }
      });
      if (existingWhManager) {
        return res.status(400).json({
          success: false,
          message: 'Hệ thống đã có tài khoản Quản lý kho (Warehouse Manager). Mỗi hệ thống chỉ cho phép duy nhất 1 tài khoản Quản lý kho!'
        });
      }
    }

    const isOwner = normalizedRole === 'SHOP_OWNER';
    const isBranchManager = normalizedRole === 'branch_manager';

    // Chỉ branch_manager mới phân công chi nhánh, các vai trò khác không gán
    const assignedShopId = (isBranchManager && shopId && mongoose.Types.ObjectId.isValid(shopId)) ? shopId : null;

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
      Information: [{
        Phone: Phone ? Phone.trim() : '',
        DateOfBirth: DateOfBirth ? DateOfBirth.trim() : '',
        Gender: Gender ? Gender.trim() : ''
      }]
    });

    await newUser.save();

    // Bắn thông báo tài khoản mới tới Dashboard Quản trị viên & Chủ shop
    notifyRoles(['admin', 'shopOwner'], {
      type: 'account_created',
      title: 'Tài khoản nhân viên mới',
      message: `Tài khoản ${newUser.FullName} (${newUser.Role}) vừa được khởi tạo thành công trên hệ thống.`,
      link: '/admin/accounts',
      referenceType: 'User',
      referenceId: newUser._id
    }).catch(err => console.error('[Notification] Lỗi bắn thông báo nhân viên mới:', err.message));

    if (isOwner) {
      // Shop Owner làm chủ toàn bộ các chi nhánh trong hệ thống
      await Shop.updateMany({ isDeleted: { $ne: true } }, { $set: { ownerId: newUser._id } });
    } else if (assignedShopId && isBranchManager) {
      await Shop.findByIdAndUpdate(assignedShopId, { managerId: newUser._id });
    }

    // Gửi email chứa thông tin tài khoản và mật khẩu khởi tạo cho nhân viên
    try {
      await sendEmail(
        newUser.Email,
        '[VESTORA] Thông tin tài khoản nhân viên và mật khẩu đăng nhập',
        buildNewStaffEmailText(newUser, rawPassword)
      );
    } catch (emailErr) {
      console.error('Gửi email thông tin tài khoản nhân viên thất bại:', emailErr.message);
    }

    res.status(201).json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống', 'Error in createUser:');
  }
};

// Cập nhật tài khoản từ Admin Console
export const updateUser = async (req, res) => {
  try {
    const { FullName, Role, Status, Phone, Address, DateOfBirth, Gender, Avatar, shopId } = req.body;

    const existingUser = await User.findById(req.params.id);
    if (!existingUser) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    // Bảo vệ tài khoản Quản trị viên: Không cho phép chỉnh sửa tài khoản Admin
    const isTargetAdmin = existingUser.Role && existingUser.Role.toLowerCase() === 'admin';
    if (isTargetAdmin) {
      return res.status(400).json({
        success: false,
        message: 'Hệ thống chỉ có 1 tài khoản Quản trị viên (Admin) duy nhất, không thể chỉnh sửa tài khoản này!'
      });
    }

    // Bảo vệ tài khoản Khách hàng: Không hỗ trợ chỉnh sửa tài khoản Customer qua trang quản lý này
    const isTargetCustomer = existingUser.Role && existingUser.Role.toLowerCase() === 'customer';
    if (isTargetCustomer) {
      return res.status(400).json({
        success: false,
        message: 'Tài khoản khách hàng (Customer) không hỗ trợ chỉnh sửa thông tin qua chức năng này!'
      });
    }

    // Không cho phép nâng cấp bất kỳ ai thành Admin hoặc chuyển thành Customer
    if (Role) {
      const cleanRole = Role.toString().trim().toLowerCase().replace(/[_\s-]/g, '');
      if (cleanRole === 'admin') {
        return res.status(400).json({
          success: false,
          message: 'Hệ thống chỉ duy trì 1 tài khoản Quản trị viên (Admin) duy nhất, không thể phân quyền vai trò này!'
        });
      }
      if (cleanRole === 'customer') {
        return res.status(400).json({
          success: false,
          message: 'Không thể chuyển vai trò của nhân viên thành Khách hàng (Customer)!'
        });
      }
    }

    // Validate dữ liệu đầu vào bằng reusable userValidation module
    const validation = validateUserUpdate(req.body);
    if (!validation.isValid) {
      const firstError = Object.values(validation.errors)[0];
      return res.status(400).json({
        success: false,
        message: firstError,
        errors: validation.errors
      });
    }

    const updateData = {};
    if (FullName !== undefined) {
      updateData.FullName = FullName.trim();
    }

    if (Role !== undefined) {
      const clean = Role.toString().trim().toLowerCase().replace(/[_\s-]/g, '');
      if (clean === 'shopowner' || clean === 'owner') {
        const existingOwner = await User.findOne({
          _id: { $ne: req.params.id },
          Role: { $regex: /^(shop_owner|shopOwner|SHOP_OWNER|owner)$/i }
        });
        if (existingOwner) {
          return res.status(400).json({
            success: false,
            message: 'Hệ thống đã có 1 tài khoản Chủ cửa hàng (Shop Owner), không thể gán thêm vai trò này!'
          });
        }
        updateData.Role = 'SHOP_OWNER';
      } else if (clean === 'warehousemanager') {
        const existingWhManager = await User.findOne({
          _id: { $ne: req.params.id },
          Role: { $regex: /^(warehouse_manager|warehouseManager)$/i }
        });
        if (existingWhManager) {
          return res.status(400).json({
            success: false,
            message: 'Hệ thống đã có 1 tài khoản Quản lý kho (Warehouse Manager), không thể gán thêm vai trò này!'
          });
        }
        updateData.Role = 'warehouse_manager';
      } else if (clean === 'branchmanager') updateData.Role = 'branch_manager';
      else if (clean === 'warehousestaff') updateData.Role = 'warehouse_staff';
      else if (clean === 'shipper') updateData.Role = 'shipper';
    }

    if (Status !== undefined) {
      updateData.Status = Status.toLowerCase();
    }

    if (Avatar !== undefined) {
      updateData.Avatar = Avatar.trim();
    }

    if (DateOfBirth !== undefined) {
      updateData.DateOfBirth = DateOfBirth.trim();
    }

    if (Gender !== undefined) {
      updateData.Gender = Gender.trim();
    }

    if (Phone !== undefined || Address !== undefined || DateOfBirth !== undefined || Gender !== undefined) {
      const prevInfo = existingUser.Information?.[0] || {};
      updateData.Information = [{
        Phone: Phone !== undefined ? Phone.trim() : (prevInfo.Phone || ''),
        Address: Address !== undefined ? Address.trim() : (prevInfo.Address || ''),
        DateOfBirth: DateOfBirth !== undefined ? DateOfBirth.trim() : (prevInfo.DateOfBirth || ''),
        Gender: Gender !== undefined ? Gender.trim() : (prevInfo.Gender || '')
      }];
    }

    const targetRole = updateData.Role || existingUser.Role;
    const cleanTargetRole = (targetRole || '').toString().trim().toLowerCase().replace(/[_\s-]/g, '');
    const isTargetOwner = cleanTargetRole === 'shopowner' || cleanTargetRole === 'owner';
    const isTargetBranchMgr = cleanTargetRole === 'branchmanager';

    if (isTargetOwner) {
      // Shop Owner làm chủ tất cả chi nhánh, không gắn riêng cho 1 cơ sở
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
      // Các vai trò khác (quản lý kho, nhân viên kho, v.v.) không gán chi nhánh
      updateData.ShopId = null;
      await Shop.updateMany({ managerId: existingUser._id }, { $set: { managerId: null } });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: updateData },
      { new: true, runValidators: true }
    )
      .select('-PasswordHash')
      .populate('ShopId', 'name address city');

    const managedShop = isTargetBranchMgr ? await Shop.findOne({
      managerId: user._id,
      isDeleted: { $ne: true }
    }).select('_id name address city').lean() : null;

    const currentShop = isTargetBranchMgr ? (user.ShopId || managedShop || null) : null;

    res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống khi cập nhật tài khoản', 'Error in updateUser:');
  }
};

// Đặt lại mật khẩu từ Admin Console, gửi email và yêu cầu đổi mật khẩu
export const resetUserPassword = async (req, res) => {
  try {
    const result = await resetStaffPassword(req.params.id, req.body?.password);
    return res.json({
      success: true,
      message: result.message,
      data: result.data,
    });
  } catch (error) {
    return handleControllerError(res, error, 'Lỗi hệ thống khi đặt lại mật khẩu', 'Error in resetUserPassword:');
  }
};
