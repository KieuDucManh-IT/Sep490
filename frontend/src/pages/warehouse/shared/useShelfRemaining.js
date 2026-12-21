import { useEffect, useState } from 'react';
import inventoryInsightService from '../../../services/warehouse/inventoryInsightService';

// Sức chứa còn lại của một nút, null là không đặt sức chứa tối đa (không giới hạn)
const leftOf = (node) => (node.maxCapacity == null ? null : Math.max(0, node.maxCapacity - (node.used || 0)));
/**
 * Tính sức chứa còn lại nhỏ nhất giữa vị trí cha và vị trí con
 */
const minLeft = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));

// Duyệt cây Khu → Dãy → Kệ: chỗ trống của kệ bị giới hạn bởi cả dãy và khu chứa nó
const collect = (nodes, parentLeft, result) => {
  for (const node of nodes || []) {
    const left = minLeft(parentLeft, leftOf(node));
    result.left.set(String(node._id), left);
    result.used.set(String(node._id), node.used || 0);
    collect(node.children, left, result);
  }
  return result;
};

/**
 * Sức chứa của từng vị trí kho tổng, tính như backend kiểm khi xếp hàng (kệ, dãy, khu đều phải còn chỗ).
 * Trả { left, used }: left là Map id vị trí → số món còn xếp được (null là không giới hạn),
 * used là Map id vị trí → số món đang có. Lỗi tải thì trả null để màn hình quay về hiện sức chứa tối đa.
 */
export default function useShelfRemaining() {
  const [capacity, setCapacity] = useState(null);
  useEffect(() => {
    let alive = true;
    inventoryInsightService.getCapacity()
      .then((data) => { if (alive) setCapacity(collect(data?.tree, null, { left: new Map(), used: new Map() })); })
      .catch(() => { if (alive) setCapacity(null); });
    return () => { alive = false; };
  }, []);
  return capacity;
}

/** Kệ đã đầy theo số liệu sức chứa (không có số liệu thì coi như chưa đầy). */
export const shelfIsFull = (shelf, left) => left?.has(String(shelf._id)) && left.get(String(shelf._id)) === 0;

/**
 * Chữ trong ô chọn kệ, không kèm tên kệ:
 * "A-01-03 · đang có 8 · còn trống 12", kệ không giới hạn "A-01-03 · đang có 8", kệ đầy "A-01-03 · đang có 20 · đã đầy".
 * Không có số liệu thì hiện sức chứa tối đa.
 * @param {object} shelf kệ
 * @param {Map|null} left chỗ trống theo id kệ (có thể đã trừ phần đang chọn trong form)
 * @param {Map|null} used số món đang có theo id kệ
 */
export const shelfOptionText = (shelf, left, used) => {
  const id = String(shelf._id);
  if (!left?.has(id)) {
    return shelf.maxCapacity != null ? `${shelf.code} · tối đa ${shelf.maxCapacity} món` : shelf.code;
  }
  const parts = [shelf.code, `đang có ${used?.get(id) ?? 0}`];
  const free = left.get(id);
  if (free != null) parts.push(free > 0 ? `còn trống ${free}` : 'đã đầy');
  return parts.join(' · ');
};
