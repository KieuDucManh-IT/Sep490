import { fetchAdminMetrics } from '../services/adminService.js';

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
