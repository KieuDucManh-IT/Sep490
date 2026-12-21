import { fetchAdminMetrics } from '../services/adminService.js';

/**
 * Lấy và trả về các chỉ số thống kê tổng quan cho trang quản trị hệ thống
 */
export const getAdminMetrics = async (req, res) => {
  try {
    const data = await fetchAdminMetrics();
    res.json({
      success: true,
      data,
    });
  } catch (error) {
    console.error('Error in getAdminMetrics:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Trả về danh sách sản phẩm chờ kiểm duyệt mặc định rỗng cho quản trị viên
 */
export const getPendingModeration = async (req, res) => {
  try {
    res.json({
      success: true,
      count: 0,
      data: {
        products: [],
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
