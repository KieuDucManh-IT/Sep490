// Lấy số còn ở chi nhánh và trên toàn hệ thống của một biến thể, dùng API xem trước gom hàng
// Chỉ gọi khi đã đăng nhập vì API cần token; lỗi thì trả null để trang dùng tồn chi nhánh như cũ
import { useEffect, useState } from 'react';
import { previewConsolidationApi } from '../services/orderApi';

const isObjectId = (value) => /^[a-fA-F0-9]{24}$/.test(String(value || ''));

export default function useSystemStock({ enabled, orderType, variantId, locationId, startDate, dueDate, refreshKey }) {
  const [stock, setStock] = useState(null);

  useEffect(() => {
    const ready = enabled && isObjectId(variantId) && isObjectId(locationId)
      && (orderType !== 'rental' || (startDate && dueDate));
    if (!ready) {
      setStock(null);
      return undefined;
    }
    let cancelled = false;
    // Xóa số cũ để không hiện tồn của biến thể hoặc chi nhánh trước đó
    setStock(null);
    previewConsolidationApi({
      orderType,
      locationId: String(locationId),
      items: [{ variantId: String(variantId), quantity: 1 }],
      ...(orderType === 'rental' ? { startDate: String(startDate), dueDate: String(dueDate) } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        const line = res?.data?.lines?.[0];
        setStock(line ? {
          branchAvailable: Number(line.branchAvailable) || 0,
          systemAvailable: Number(line.systemAvailable) || 0,
          earliestRentalStartDate: res.data.earliestRentalStartDate || null,
        } : null);
      })
      .catch(() => { if (!cancelled) setStock(null); });
    return () => { cancelled = true; };
  }, [enabled, orderType, variantId, locationId, startDate, dueDate, refreshKey]);

  return stock;
}
