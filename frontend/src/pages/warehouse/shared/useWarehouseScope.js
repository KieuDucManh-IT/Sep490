import { useEffect } from 'react';

// Gắn class wh-body lên body khi đang ở trang kho, để modal (render ra ngoài trang) cũng dùng kiểu nút của kho
export default function useWarehouseScope() {
  useEffect(() => {
    document.body.classList.add('wh-body');
    return () => document.body.classList.remove('wh-body');
  }, []);
}
