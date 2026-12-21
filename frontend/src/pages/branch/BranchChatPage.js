import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import BranchSidebar from '../../components/BranchSidebar';
import OwnerTopHeader from '../../components/OwnerTopHeader';
import ConversationList from '../../components/chat/ConversationList';
import ChatWindow from '../../components/chat/ChatWindow';
import chatApi from '../../services/chatApi';
import socketService from '../../services/socket';
import { MessageSquare } from 'lucide-react';
import '../../styles/Chat.css';

/**
 * Trang tư vấn khách hàng cho quản lý chi nhánh hiển thị danh sách hội thoại, trạng thái trực tuyến và khung chat thời gian thực.
 */
export default function BranchChatPage() {
  const { conversationId: paramConvId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [activeConversation, setActiveConversation] = useState(null);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [onlineUserIds, setOnlineUserIds] = useState([]);

  const currentUserId = user?._id || user?.id;
  const activeConversationIdRef = useRef(null);
  activeConversationIdRef.current = activeConversation?._id || null;
  const currentUserIdRef = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;

  // 1. Tải danh sách cuộc trò chuyện dành cho Quản lý cửa hàng
  const fetchConversations = useCallback(async () => {
    try {
      setIsLoadingList(true);
      const data = await chatApi.getConversations();
      const list = data.conversations || [];
      setConversations(list);

      if (paramConvId) {
        const found = list.find((c) => String(c._id) === String(paramConvId));
        if (found) {
          setActiveConversation(found);
        } else {
          try {
            const detailRes = await chatApi.getConversationDetail(paramConvId);
            if (detailRes.conversation) {
              setActiveConversation(detailRes.conversation);
              setConversations((prev) => [detailRes.conversation, ...prev]);
            }
          } catch (_) {}
        }
      } else if (list.length > 0 && window.innerWidth > 868) {
        setActiveConversation(list[0]);
      }
    } catch (err) {
      console.error('Lỗi tải danh sách hội thoại shop:', err);
    } finally {
      setIsLoadingList(false);
    }
  }, [paramConvId]);

  useEffect(() => {
    fetchConversations();
  }, [fetchConversations]);

  // 2. Lắng nghe Socket.IO
  useEffect(() => {
    const socket = socketService.getSocket();

    /**
     * Cập nhật danh sách mã người dùng đang trực tuyến khi nhận sự kiện thay đổi trạng thái từ socket.
     */
    const handlePresence = ({ userId, isOnline }) => {
      setOnlineUserIds((prev) => {
        const strId = String(userId);
        if (isOnline) {
          return prev.includes(strId) ? prev : [...prev, strId];
        } else {
          return prev.filter((id) => id !== strId);
        }
      });
    };

    /**
     * Ghi đè danh sách id người dùng trực tuyến khi nhận danh sách tổng hợp qua Socket.IO.
     */
    const handleOnlineList = ({ onlineUserIds: list }) => {
      if (Array.isArray(list)) {
        setOnlineUserIds(list.map((id) => String(id)));
      }
    };

    /**
     * Đưa hội thoại vừa có tin nhắn mới lên đầu danh sách, cập nhật số chưa đọc hoặc tải chi tiết nếu là hội thoại mới.
     */
    const handleConversationUpdated = async ({ conversationId, lastMessage }) => {
      const existsInList = conversationsRef.current.some(
        (c) => String(c._id) === String(conversationId)
      );
      const isActive = String(activeConversationIdRef.current) === String(conversationId);
      const senderId = lastMessage?.senderId?._id || lastMessage?.senderId;
      const isFromOther = Boolean(senderId) && String(senderId) !== String(currentUserIdRef.current);

      setConversations((prev) => {
        const index = prev.findIndex((c) => String(c._id) === String(conversationId));
        if (index !== -1) {
          const prevUnread = prev[index].unreadCount || 0;
          const updated = {
            ...prev[index],
            lastMessage: {
              content: lastMessage.content,
              messageType: lastMessage.messageType,
              createdAt: lastMessage.createdAt,
            },
            lastMessageAt: lastMessage.createdAt,
            unreadCount: isActive ? 0 : isFromOther ? prevUnread + 1 : prevUnread,
          };
          const nextList = [...prev];
          nextList.splice(index, 1);
          return [updated, ...nextList];
        }
        return prev;
      });

      if (!existsInList && conversationId) {
        try {
          const detailRes = await chatApi.getConversationDetail(conversationId);
          if (detailRes?.conversation) {
            setConversations((prev) => {
              if (prev.some((c) => String(c._id) === String(conversationId))) return prev;
              return [detailRes.conversation, ...prev];
            });
          }
        } catch (_) {}
      }

      if (!isActive && isFromOther) {
        window.dispatchEvent(new CustomEvent('vestora:chat:unread_changed'));
      }
    };

    /**
     * Đặt lại số tin nhắn chưa đọc về không cho hội thoại chỉ định và phát sự kiện cập nhật huy hiệu.
     */
    const handleUnreadUpdate = ({ conversationId }) => {
      if (!conversationId) return;
      setConversations((prev) =>
        prev.map((c) =>
          String(c._id) === String(conversationId) ? { ...c, unreadCount: 0 } : c
        )
      );
      window.dispatchEvent(new CustomEvent('vestora:chat:unread_changed'));
    };

    socket.on('user:presence', handlePresence);
    socket.on('users:online:list', handleOnlineList);
    socket.on('conversation:updated', handleConversationUpdated);
    socket.on('unread:update', handleUnreadUpdate);

    // Xin lại danh sách đang online vì socket có thể đã kết nối trước khi vào trang chat
    socket.emit('users:online:get');

    return () => {
      socket.off('user:presence', handlePresence);
      socket.off('users:online:list', handleOnlineList);
      socket.off('conversation:updated', handleConversationUpdated);
      socket.off('unread:update', handleUnreadUpdate);
    };
  }, []);

  /**
   * Chọn hội thoại đang xem, xóa bộ đếm tin chưa đọc cục bộ và cập nhật đường dẫn URL.
   */
  const handleSelectConversation = (conv) => {
    setActiveConversation(conv);
    setConversations((prev) =>
      prev.map((c) =>
        String(c._id) === String(conv._id) ? { ...c, unreadCount: 0 } : c
      )
    );
    navigate(`/branch/chat/${conv._id}`, { replace: true });
  };

  /**
   * Bỏ chọn hội thoại hiện tại trên màn hình nhỏ và điều hướng quay lại danh sách hội thoại chi nhánh.
   */
  const handleBackToList = () => {
    setActiveConversation(null);
    navigate('/branch/chat', { replace: true });
  };

  /**
   * Cập nhật tin nhắn cuối cùng và đưa cuộc trò chuyện vừa gửi tin lên đầu danh sách hội thoại.
   */
  const handleConversationUpdated = useCallback((convId, msg) => {
    setConversations((prev) => {
      const idx = prev.findIndex((c) => String(c._id) === String(convId));
      if (idx !== -1) {
        const updated = {
          ...prev[idx],
          lastMessage: {
            content: msg.content,
            messageType: msg.messageType,
            createdAt: msg.createdAt,
          },
          lastMessageAt: msg.createdAt,
          unreadCount: 0,
        };
        const nextList = [...prev];
        nextList.splice(idx, 1);
        return [updated, ...nextList];
      }
      return prev;
    });
  }, []);

  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 868;

  return (
    <div className="shop-dashboard-layout">
      {/* Sidebar của Quản lý chi nhánh */}
      <BranchSidebar
        isCollapsed={isSidebarCollapsed}
        onToggle={() => setIsSidebarCollapsed((prev) => !prev)}
      />

      {/* Main Viewport */}
      <div className="admin-main-viewport" style={{ height: '100vh', overflow: 'hidden' }}>
        <OwnerTopHeader
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={() => setIsSidebarCollapsed((prev) => !prev)}
          breadcrumb="Tư Vấn Khách Hàng"
        />

        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <div className="vestora-chat-page embedded">
            {/* Cột trái: Danh sách cuộc trò chuyện */}
            <div className={`chat-sidebar-wrapper ${isMobile && activeConversation ? 'd-none' : ''}`}>
              <ConversationList
                conversations={conversations}
                activeId={activeConversation?._id}
                isCustomerView={false}
                onlineUserIds={onlineUserIds}
                onSelectConversation={handleSelectConversation}
                isLoading={isLoadingList}
              />
            </div>

            {/* Cột phải: Khung chat */}
            {activeConversation ? (
              <ChatWindow
                conversation={activeConversation}
                currentUserId={currentUserId}
                isCustomerView={false}
                onlineUserIds={onlineUserIds}
                onBack={isMobile ? handleBackToList : null}
                onConversationUpdated={handleConversationUpdated}
              />
            ) : (
              <div
                className="chat-main-area"
                style={{
                  display: isMobile ? 'none' : 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#64748b',
                  flexDirection: 'column',
                  padding: 24,
                  textAlign: 'center',
                }}
              >
                <div
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: '50%',
                    background: '#f1f5f9',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginBottom: 16,
                    color: '#435339',
                  }}
                >
                  <MessageSquare size={36} />
                </div>
                <h3 style={{ fontSize: 18, fontWeight: 700, color: '#1e293b', marginBottom: 6 }}>
                  Chọn khách hàng để bắt đầu tư vấn
                </h3>
                <p style={{ maxWidth: 420, fontSize: 13.5, color: '#64748b' }}>
                  Hộp thư tư vấn trực tiếp của chi nhánh bạn. Nhận và trả lời thắc mắc của khách hàng về trang phục theo thời gian thực.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
