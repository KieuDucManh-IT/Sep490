import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import '../styles/AdminDashboard.css';
import '../styles/AdminShops.css';

/**
 * Component hiển thị thanh điều hướng bên cho trang quản trị hệ thống và vận hành
 */
export default function AdminSidebar({ isCollapsed, onToggle }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const isOps = location.pathname.startsWith('/ops');

  /**
   * Xử lý đăng xuất tài khoản quản trị từ sidebar và chuyển hướng về trang đăng nhập
   */
  const handleLogout = async () => {
    try {
      await logout();
      navigate('/login');
    } catch (err) {
      console.error('Lỗi đăng xuất admin sidebar:', err);
      navigate('/login');
    }
  };

  /**
   * Kiểm tra đường dẫn hiện tại để xác định trạng thái đang chọn cho mục menu quản trị
   */
  const isActive = (path) => {
    if (path.includes('/shops')) {
      return (
        location.pathname === '/ops/shops' ||
        location.pathname === '/ops/manage-shops'
      ) ? 'active' : '';
    }
    if (path.includes('/moderation')) {
      return (location.pathname === '/ops/moderation' || location.pathname === '/admin/moderation') ? 'active' : '';
    }
    if (path.includes('/disputes')) {
      return (location.pathname === '/ops/disputes' || location.pathname === '/admin/disputes') ? 'active' : '';
    }
    return location.pathname === path ? 'active' : '';
  };

  return (
    <aside className={`admin-shops-sidebar admin-sidebar ${isCollapsed ? 'collapsed' : ''}`}>
      <div>
        <div className="admin-shops-sidebar__brand">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Link
              to={isOps ? "/ops/shops" : "/admin/accounts"}
              className="admin-shops-sidebar__logo"
              title={isOps ? "VESTORA Operations Staff" : "VESTORA Admin"}
            >
              {isCollapsed ? 'V' : 'VESTORA'}
            </Link>
            {onToggle && (
              <button
                type="button"
                onClick={onToggle}
                className="admin-sidebar-collapse-toggle"
                title={isCollapsed ? 'Mở rộng sidebar' : 'Thu gọn sidebar'}
                aria-label="Thu gọn / mở rộng menu"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {isCollapsed ? (
                    <polyline points="9 18 15 12 9 6" />
                  ) : (
                    <polyline points="15 18 9 12 15 6" />
                  )}
                </svg>
              </button>
            )}
          </div>
          {!isCollapsed && (
            <div
              className="admin-shops-sidebar__sub"
              style={{ color: isOps ? '#059669' : '#737373', letterSpacing: '1px' }}
            >
              {isOps ? 'BỘ PHẬN VẬN HÀNH (OPS)' : 'QUẢN TRỊ HỆ THỐNG'}
            </div>
          )}
        </div>

        <nav className="admin-shops-sidebar__nav">
          <Link
            to="/admin/accounts"
            className={`admin-shops-sidebar__link ${isActive('/admin/accounts')}`}
            title="Quản Lý Người Dùng"
          >
            <span className="admin-shops-sidebar__icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <circle cx="9" cy="7" r="4" />
                <path d="M17 11a3 3 0 0 0-3-3" />
                <path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
            {!isCollapsed && <span>Quản Lý Người Dùng</span>}
          </Link>
        </nav>
      </div>

      <div className="admin-shops-sidebar__bottom">
        <button
          type="button"
          onClick={handleLogout}
          className="admin-shops-sidebar__logout"
          title="Đăng xuất khỏi hệ thống"
          style={{
            background: 'none',
            border: 'none',
            width: '100%',
            cursor: 'pointer',
            textAlign: 'left',
            font: 'inherit',
            color: 'inherit',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 16px',
          }}
        >
          <span className="admin-shops-sidebar__icon">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </span>
          {!isCollapsed && <span>Đăng Xuất</span>}
        </button>
      </div>
    </aside>
  );
}


