import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  UserPlus,
  ShoppingBag,
  AlertTriangle,
  Info,
  CheckCircle,
  X,
} from 'lucide-react';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import './NotificationBell.css';

/**
 * Tính toán và hiển thị thời gian tương đối của thông báo như vừa xong, phút trước hoặc ngày cụ thể.
 */
function formatRelativeTime(dateString) {
  if (!dateString) return '';
  const now = new Date();
  const past = new Date(dateString);
  const diffMs = now - past;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin} phút trước`;
  if (diffHour < 24) return `${diffHour} giờ trước`;
  if (diffDay === 1) return 'Hôm qua';
  if (diffDay < 7) return `${diffDay} ngày trước`;

  return past.toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Trả về lớp CSS và biểu tượng Lucide tương ứng với từng loại thông báo hệ thống.
 */
function getIconForType(type) {
  const t = String(type || '').toLowerCase();
  if (t.includes('account') || t.includes('user')) {
    return {
      circleClass: 'account',
      icon: <UserPlus size={16} />,
    };
  }
  if (t.includes('order')) {
    return {
      circleClass: 'order',
      icon: <ShoppingBag size={16} />,
    };
  }
  if (t.includes('stock') || t.includes('warning') || t.includes('alert')) {
    return {
      circleClass: 'stock',
      icon: <AlertTriangle size={16} />,
    };
  }
  if (t.includes('success')) {
    return {
      circleClass: 'order',
      icon: <CheckCircle size={16} />,
    };
  }
  return {
    circleClass: 'system',
    icon: <Info size={16} />,
  };
}

/**
 * Chuẩn hóa chuỗi vai trò người dùng về các mã chuẩn như SHOP_OWNER hoặc WAREHOUSE_STAFF.
 */
function normalizeUserRole(user) {
  const clean = String(user?.Role || user?.role || '').trim().toUpperCase();
  if (clean === 'SHOPOWNER' || clean === 'SHOP-OWNER') return 'SHOP_OWNER';
  if (clean === 'BRANCHMANAGER' || clean === 'BRANCH-MANAGER') return 'BRANCH_MANAGER';
  if (/^WAREHOUSE[\s_-]?MANAGER$/.test(clean)) return 'WAREHOUSE_MANAGER';
  if (/^WAREHOUSE[\s_-]?STAFF$/.test(clean)) return 'WAREHOUSE_STAFF';
  return clean;
}

// Trang nhân viên kho có cùng tên với trang quản lý kho
const STAFF_PAGES = ['inbound-receipts', 'outbound', 'branch-returns', 'maintenance', 'relocations', 'stocktakes', 'reports'];

// Người dùng kho mở đúng đường dẫn của kho, không đổi sang trang đơn hàng
// Nhân viên kho nhận link của quản lý thì đổi sang trang nhân viên cùng tên, không có thì không điều hướng (tránh 403)
function warehouseLink(rawLink, userRole) {
  if (userRole !== 'WAREHOUSE_STAFF' || !rawLink.startsWith('/warehousemanager')) return rawLink;
  const rest = rawLink.slice('/warehousemanager'.length);
  const page = rest.replace(/^\//, '').split(/[/?]/)[0];
  if (!page) return '/warehousestaff';
  return STAFF_PAGES.includes(page) ? `/warehousestaff${rest}` : '';
}

/**
 * Phân giải đường dẫn điều hướng phù hợp theo vai trò người dùng và loại đơn hàng của thông báo.
 */
function resolveNotificationLink(notif, userRole = '') {
  const rawLink = String(notif?.link || '').trim();
  if (userRole === 'WAREHOUSE_MANAGER' || userRole === 'WAREHOUSE_STAFF') return warehouseLink(rawLink, userRole);
  const refType = String(notif?.referenceType || '');
  const isRentalOrder =
    refType === 'RentalOrder' ||
    (!refType && rawLink.includes('rental-orders') && !rawLink.includes('tab=sale'));
  const isSaleOrder =
    refType === 'SalesOrder' ||
    (!refType && (rawLink.includes('sale-orders') || rawLink.includes('tab=sale')));
  const isOrderNotif =
    isRentalOrder ||
    isSaleOrder ||
    String(notif?.type || '').toLowerCase().includes('order');

  if (isOrderNotif && notif?.referenceId) {
    const [, query = ''] = rawLink.split('?');
    const params = new URLSearchParams(query);
    let basePath = rawLink.split('?')[0];

    if (userRole === 'CUSTOMER') {
      basePath = '/rental-orders';
      if (isSaleOrder) params.set('tab', 'sale');
    } else if (userRole === 'BRANCH_MANAGER') {
      basePath = isSaleOrder ? '/branch/sale-orders' : '/branch/rental-orders';
    } else if (userRole === 'SHOP_OWNER' || userRole === 'OWNER') {
      basePath = isSaleOrder ? '/owner/sale-orders' : '/owner/rental-orders';
    } else if (userRole === 'ADMIN') {
      return rawLink;
    }

    if (basePath) {
      if (!params.has('orderId')) {
        params.set('orderId', String(notif.referenceId));
      }
      if (notif?.metadata?.orderCode && !params.has('code')) {
        params.set('code', String(notif.metadata.orderCode));
      }
      const qs = params.toString();
      return qs ? `${basePath}?${qs}` : basePath;
    }
  }

  return rawLink;
}

/**
 * Component chuông thông báo hiển thị số lượng chưa đọc, danh sách thông báo và toast cảnh báo mới.
 */
export default function NotificationBell({
  buttonClassName = '',
  align = 'right',
  badgePosition = 'top-right',
  onCustomNavigate,
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const userRole = normalizeUserRole(user);
  const {
    notifications,
    unreadCount,
    loading,
    hasMore,
    page,
    newToast,
    dismissToast,
    fetchNotifications,
    refreshUnreadCount,
    markAsRead,
    markAllAsRead,
  } = useNotification();

  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  /**
   * Đóng mở dropdown thông báo và tải lại danh sách cùng số thông báo chưa đọc khi mở.
   */
  const toggleDropdown = () => {
    setIsOpen((prev) => {
      const next = !prev;
      if (next) {
        fetchNotifications({ pageNum: 1, limit: 15 });
        if (typeof refreshUnreadCount === 'function') {
          refreshUnreadCount();
        }
      }
      return next;
    });
  };

  // Click outside listener
  useEffect(() => {
    /**
     * Đóng bảng danh sách thông báo khi người dùng nhấn chuột ra ngoài vùng dropdown.
     */
    function handleClickOutside(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Handle clicking on an individual notification
  const handleItemClick = (notif) => {
    if (!notif.isRead) {
      markAsRead(notif._id);
    }
    setIsOpen(false);

    const targetLink = resolveNotificationLink(notif, userRole);
    if (targetLink) {
      if (typeof onCustomNavigate === 'function') {
        onCustomNavigate(targetLink);
      } else {
        navigate(targetLink);
      }
    }
  };

  /**
   * Đánh dấu đã đọc thông báo toast mới, điều hướng đến liên kết đích và ẩn thông báo nổi.
   */
  const handleToastClick = () => {
    if (newToast) {
      if (!newToast.isRead && newToast._id) {
        markAsRead(newToast._id);
      }
      const targetLink = resolveNotificationLink(newToast, userRole);
      if (targetLink) {
        if (typeof onCustomNavigate === 'function') {
          onCustomNavigate(targetLink);
        } else {
          navigate(targetLink);
        }
      }
      dismissToast();
    }
  };

  return (
    <div className="vestora-notif-wrapper" ref={dropdownRef}>
      {/* Bell Button */}
      <button
        type="button"
        className={`vestora-notif-btn ${buttonClassName} ${isOpen ? 'active' : ''}`}
        onClick={toggleDropdown}
        aria-label="Thông báo hệ thống"
        aria-expanded={isOpen}
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="vestora-notif-badge">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown Card */}
      {isOpen && (
        <div className={`vestora-notif-dropdown ${align === 'left' ? 'align-left' : ''}`}>
          {/* Header */}
          <div className="vestora-notif-header">
            <div className="vestora-notif-title-group">
              <h4 className="vestora-notif-title">Thông Báo</h4>
              {unreadCount > 0 && (
                <span className="vestora-notif-chip">{unreadCount} mới</span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                className="vestora-notif-markall-btn"
                onClick={markAllAsRead}
              >
                Đã đọc tất cả
              </button>
            )}
          </div>

          {/* List */}
          <div className="vestora-notif-list">
            {notifications.length === 0 ? (
              <div className="vestora-notif-empty">
                <div className="vestora-notif-empty-icon">
                  <Bell size={28} />
                </div>
                <p className="vestora-notif-empty-text">Chưa có thông báo nào</p>
              </div>
            ) : (
              notifications.map((item) => {
                const { circleClass, icon } = getIconForType(item.type);
                return (
                  <div
                    key={item._id}
                    className={`vestora-notif-item ${!item.isRead ? 'unread' : ''}`}
                    onClick={() => handleItemClick(item)}
                    role="button"
                    tabIndex={0}
                  >
                    <div className={`vestora-notif-icon-circle ${circleClass}`}>
                      {icon}
                    </div>
                    <div className="vestora-notif-content">
                      <div className="vestora-notif-item-title">
                        <span>{item.title}</span>
                        {!item.isRead && <span className="vestora-notif-item-unread-dot" />}
                      </div>
                      <div className="vestora-notif-item-msg">{item.message}</div>
                      <span className="vestora-notif-item-time">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          {hasMore && (
            <div className="vestora-notif-footer">
              <button
                type="button"
                className="vestora-notif-more-btn"
                disabled={loading}
                onClick={() => fetchNotifications({ pageNum: page + 1, limit: 15, append: true })}
              >
                {loading ? 'Đang tải...' : 'Xem thông báo cũ hơn'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Real-time Toast alert */}
      {newToast && (
        <div className="vestora-notif-toast" onClick={handleToastClick} role="alert">
          <div className="vestora-notif-icon-circle system" style={{ width: 30, height: 30 }}>
            <Bell size={16} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="vestora-notif-toast-title">{newToast.title}</div>
            <p className="vestora-notif-toast-desc">{newToast.message}</p>
          </div>
          <button
            type="button"
            className="vestora-notif-toast-close"
            onClick={(e) => {
              e.stopPropagation();
              dismissToast();
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
