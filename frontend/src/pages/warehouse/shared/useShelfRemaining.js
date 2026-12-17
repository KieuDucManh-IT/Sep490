import { useEffect, useState } from 'react';
import inventoryInsightService from '../../../services/warehouse/inventoryInsightService';

// Sức chứa còn lại của một nút, null là không đặt sức chứa tối đa (không giới hạn)
const leftOf = (node) => (node.maxCapacity == null ? null : Math.max(0, node.maxCapacity - (node.used || 0)));
const minLeft = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));

// Duyệt cây Khu → Dãy → Kệ: chỗ trống của kệ bị giới hạn bởi cả dãy và khu chứa nó
const collect = (nodes, parentLeft, result) => {
  for (const node of nodes || []) {
    const left = minLeft(parentLeft, leftOf(node));
    result.set(String(node._id), left);
    collect(node.children, left, result);
  }
  return result;
};

/**
 * Sức chứa còn lại của từng vị trí kho tổng, tính như backend kiểm khi xếp hàng
 * (kệ, dãy, khu đều phải còn chỗ). Trả Map id vị trí → số món còn xếp được, null là không giới hạn.
 * Lỗi tải thì trả null để màn hình quay về hiện sức chứa tối đa.
 */
export default function useShelfRemaining() {
  const [remaining, setRemaining] = useState(null);
  useEffect(() => {
    let alive = true;
    inventoryInsightService.getCapacity()
      .then((data) => { if (alive) setRemaining(collect(data?.tree, null, new Map())); })
      .catch(() => { if (alive) setRemaining(null); });
    return () => { alive = false; };
  }, []);
  return remaining;
}

/** Nhãn sức chứa trong ô chọn kệ: còn trống nếu có số liệu, không thì sức chứa tối đa. */
export const shelfCapacityText = (shelf, remaining) => {
  if (remaining?.has(String(shelf._id))) {
    const left = remaining.get(String(shelf._id));
    if (left == null) return 'không giới hạn';
    return left > 0 ? `còn trống ${left} món` : 'đã đầy';
  }
  return shelf.maxCapacity != null ? `tối đa ${shelf.maxCapacity} món` : 'không giới hạn';
};
