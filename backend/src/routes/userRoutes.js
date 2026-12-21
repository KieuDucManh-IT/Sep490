import express from 'express';
import {
  getUsers,
  getUserById,
  toggleLockUser,
  getUserStats,
  createUser,
  updateUser,
  resetUserPassword,
} from '../controllers/system/userController.js';
import { authMiddleware, requireExactRole } from '../middlewares/errorMiddleware.js';

const router = express.Router();

/**
 * Cho phép quản trị viên xem mọi người dùng hoặc quản lý kho lọc danh sách nhân viên kho
 */
const allowAdminOrWarehouseList = (req, res, next) => {
  const role = String(req.user?.Role || req.user?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
  const queryRole = String(req.query?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
  if (role === 'admin' || (role === 'warehousemanager' && queryRole === 'warehousemanager')) {
    return next();
  }
  return res.status(403).json({
    success: false,
    message: 'Bạn không có quyền thực hiện thao tác này.',
  });
};

router.use(authMiddleware);

router.get('/', allowAdminOrWarehouseList, getUsers);
router.get('/stats', requireExactRole('admin'), getUserStats);
router.post('/', requireExactRole('admin'), createUser);
router.get('/:id', requireExactRole('admin'), getUserById);
router.put('/:id', requireExactRole('admin'), updateUser);
router.patch('/:id/toggle-lock', requireExactRole('admin'), toggleLockUser);
router.patch('/:id/reset-password', requireExactRole('admin'), resetUserPassword);
router.post('/:id/reset-password', requireExactRole('admin'), resetUserPassword);

export default router;
