import {
  listUsers,
  findUserDetailById,
  toggleUserLockStatus,
  fetchUserStats,
  createStaffUser,
  updateStaffUser,
  resetStaffPassword,
} from '../../services/system/userService.js';

/**
 * Xử lý lỗi tập trung cho controller người dùng và trả thông báo lỗi theo mã trạng thái
 */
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
}

// Lấy danh sách tài khoản
export const getUsers = async (req, res) => {
  try {
    const result = await listUsers(req.query);
    return res.json({
      success: true,
      count: result.data.length,
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
      data: result.data,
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
    const result = await createStaffUser(req.body);
    return res.status(201).json({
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
    const result = await updateStaffUser(req.params.id, req.body);
    return res.json({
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
