// Hỏi khách có đồng ý chờ gom hàng từ nơi khác trước khi đặt đơn
import React from 'react';
import { Truck } from 'lucide-react';
import HauteCoutureModal from '../HauteCoutureModal';

const buttonBase = {
  padding: '10px 18px',
  borderRadius: 8,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
};

export default function ConsolidationConfirmModal({ isOpen, isRental, busy, onConfirm, onClose }) {
  return (
    <HauteCoutureModal isOpen={isOpen} onClose={onClose} size="sm" title="Cần gom hàng từ nơi khác">
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 20 }}>
        <Truck size={22} color="#C5A880" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 14, color: '#3F3F46', lineHeight: 1.6 }}>
          <p style={{ margin: '0 0 8px' }}>
            Chi nhánh bạn chọn chưa đủ hàng. Cửa hàng sẽ chuyển thêm hàng từ kho hoặc chi nhánh khác,
            đơn có thể giao muộn 1–2 ngày.
          </p>
          {isRental && (
            <p style={{ margin: 0 }}>Ngày nhận đồ phải cách hôm nay ít nhất 3 ngày.</p>
          )}
          <p style={{ margin: '8px 0 0' }}>
            Nếu cuối cùng không gom đủ, cửa hàng sẽ giao phần đang có và hoàn tiền phần thiếu, hoặc hủy đơn và
            hoàn tiền đầy đủ.
          </p>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          style={{ ...buttonBase, background: '#fff', color: '#171717', border: '1px solid #E5E0D8' }}
        >
          Quay lại
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          style={{ ...buttonBase, background: '#171717', color: '#fff', border: '1px solid #171717' }}
        >
          {busy ? 'Đang đặt...' : 'Đồng ý, tiếp tục đặt'}
        </button>
      </div>
    </HauteCoutureModal>
  );
}
