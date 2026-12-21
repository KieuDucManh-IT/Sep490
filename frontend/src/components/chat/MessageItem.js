import React from 'react';
import { Check, CheckCheck, AlertCircle } from 'lucide-react';
import ProductReferenceCard from './ProductReferenceCard';

/**
 * Định dạng chuỗi thời gian thành giờ và phút theo chuẩn tiếng Việt.
 */
const formatTime = (dateStr) => {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
};

/**
 * Component hiển thị từng tin nhắn chat gồm văn bản, ảnh đính kèm, thẻ sản phẩm và trạng thái đã xem.
 */
export default function MessageItem({
  message,
  currentUserId,
  isCustomerView,
  onImageClick,
}) {
  const senderId = message.senderId?._id || message.senderId;
  const hasSenderRole = typeof message.senderRole === 'string' && message.senderRole !== 'system';
  const isMine =
    typeof isCustomerView === 'boolean' && hasSenderRole
      ? isCustomerView
        ? message.senderRole === 'customer'
        : message.senderRole !== 'customer'
      : Boolean(senderId && currentUserId) && String(senderId) === String(currentUserId);
  const isSystem = message.messageType === 'SYSTEM' || message.senderRole === 'system';

  const senderName = message.senderId?.FullName || 'Người dùng';
  const senderAvatar = message.senderId?.Avatar || '';

  const isFailed = message.status === 'FAILED';

  // Kiểm tra trạng thái đã xem
  const isRead =
    message.status === 'READ' ||
    (Array.isArray(message.readBy) &&
      message.readBy.some((r) => String(r.userId) !== String(currentUserId)));

  if (isSystem) {
    return (
      <div className="chat-date-divider">
        <span className="chat-date-text system-text">
          {message.content}
        </span>
      </div>
    );
  }

  const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
  const hasContent = Boolean(message.content && message.content.trim());
  const hasProduct = Boolean(message.productCard);
  const isOnlyImages = hasAttachments && !hasContent && !hasProduct;

  const gridClass =
    message.attachments?.length === 1
      ? 'grid-1'
      : message.attachments?.length === 2
      ? 'grid-2'
      : 'grid-3';

  return (
    <div className={`chat-msg-row ${isMine ? 'mine' : 'theirs'}`}>
      {!isMine && (
        <div className="chat-avatar-wrapper" style={{ marginBottom: 2 }}>
          {senderAvatar ? (
            <img
              src={senderAvatar}
              alt={senderName}
              className="chat-avatar-img chat-avatar-sm"
            />
          ) : (
            <div className="chat-avatar-fallback chat-avatar-sm">
              {senderName.charAt(0).toUpperCase()}
            </div>
          )}
        </div>
      )}

      <div
        className={`chat-msg-bubble ${isOnlyImages ? 'bubble-only-images' : ''}`}
        style={isFailed ? { opacity: 0.85, border: '1px solid #ef4444' } : undefined}
      >
        {/* Thẻ sản phẩm nếu có */}
        {hasProduct && (
          <ProductReferenceCard
            variant="bubble"
            isMine={isMine}
            product={{
              productId: message.productCard.productId,
              productName: message.productCard.name,
              productImage: message.productCard.image,
              rentalPrice: message.productCard.rentalPrice,
              salePrice: message.productCard.salePrice,
              productCode: message.productCard.productCode,
              productUrl: message.productCard.url,
            }}
          />
        )}

        {/* Nội dung tin nhắn văn bản (ẩn nội dung gốc nếu gửi thất bại do vi phạm) */}
        {hasContent && !isFailed && (
          <div className="chat-msg-text">{message.content}</div>
        )}

        {/* Danh sách ảnh đính kèm */}
        {hasAttachments && (
          <div className={`chat-images-grid ${gridClass} ${isOnlyImages ? 'standalone-images' : ''}`}>
            {message.attachments.map((att, idx) => (
              <div key={att.publicId || att.url || idx} className="chat-image-wrap">
                <img
                  src={att.url}
                  alt={att.originalName || 'Ảnh đính kèm'}
                  className="chat-image-item"
                  onClick={() => onImageClick?.(att.url)}
                  loading="lazy"
                />
              </div>
            ))}
          </div>
        )}

        {/* Thời gian và trạng thái gửi / đã xem */}
        <div className={`chat-msg-time-status ${isOnlyImages ? 'overlay-status' : ''}`}>
          <span>{formatTime(message.createdAt)}</span>
          {isMine && (
            <span
              title={isFailed ? 'Không gửi được' : isRead ? 'Đã xem' : 'Đã gửi'}
              className="chat-status-icon"
            >
              {isFailed ? (
                <AlertCircle size={14} color="#fca5a5" />
              ) : isRead ? (
                <CheckCheck size={14} className="status-read" />
              ) : (
                <Check size={14} className="status-sent" />
              )}
            </span>
          )}
        </div>
        {isFailed && (
          <div style={{ fontSize: '11px', color: '#fecaca', marginTop: '4px' }}>
            Không gửi được{message.errorMessage ? `: ${message.errorMessage}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}
