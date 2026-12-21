import React from 'react';
import { Check } from 'lucide-react';

const flows = {
  inbound: { labels: ['Tạo phiếu', 'Tiếp nhận', 'Duyệt', 'Xếp kệ'], states: ['created', 'awaiting_receiving', 'received', 'approved'] },
  transfer: { labels: ['Yêu cầu', 'Duyệt', 'Soạn hàng', 'Điều chuyển', 'Nhận hàng'], states: ['requested', 'approved', 'preparing', 'shipped', 'completed'] },
  // Yêu cầu bổ sung (phiếu cha): kho tổng điều phối thành các phiếu con, xong hết thì hoàn tất
  request: { labels: ['Yêu cầu', 'Điều phối', 'Hoàn tất'], states: ['requested', 'dispatched', 'completed'] },
  branchReturn: { labels: ['Yêu cầu', 'Duyệt & khóa hàng', 'Gửi hàng', 'Kiểm nhận', 'Xếp kệ', 'Hoàn tất'], states: ['requested', 'approved', 'shipped', 'receipt_submitted', 'receipt_approved', 'completed'] },
  // Duyệt kiểm kê sinh phiếu điều chỉnh; tồn đổi khi áp dụng phiếu điều chỉnh (người dùng chốt 28/11).
  stocktake: { labels: ['Tạo phiếu', 'Kiểm đếm', 'Chờ duyệt', 'Đã duyệt, tạo điều chỉnh'], states: ['draft', 'in_progress', 'counted', 'approved'] },
  adjustment: { labels: ['Chờ duyệt', 'Đã duyệt', 'Cập nhật tồn'], states: ['requested', 'approved', 'applied'] },
};

/**
 * Component hiển thị thanh tiến trình các bước xử lý của phiếu nghiệp vụ kho
 */
export default function WarehouseWorkflowProgress({ flow, status }) {
  const definition = flows[flow];
  if (!definition) return null;
  const terminal = ['rejected', 'cancelled'].includes(status);
  let current = definition.states.indexOf(status);
  // TASK-016 D: điều chuyển hai chiều cùng kết thúc ở `completed`.
  if (['completed', 'applied'].includes(status) || (flow === 'stocktake' && status === 'approved')) current = definition.states.length;
  if (terminal) current = -1;
  return <nav className={`wm-workflow ${terminal ? 'is-terminal' : ''}`} aria-label="Tiến độ phiếu">
    {definition.labels.map((label, index) => <div key={label} className={`wm-workflow-step ${index < current ? 'is-done' : ''} ${index === current ? 'is-current' : ''}`} aria-current={index === current ? 'step' : undefined}>
      <span className="wm-workflow-marker">{index < current ? <Check size={13} /> : index + 1}</span><span>{label}</span>
    </div>)}
    {terminal && <strong className="wm-workflow-terminal">{status === 'rejected' ? 'Phiếu bị từ chối' : 'Phiếu đã hủy'}</strong>}
  </nav>;
}
