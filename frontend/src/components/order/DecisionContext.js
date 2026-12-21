import React from 'react';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';

const warnings = {
  shortage: 'Thiếu toàn hệ thống', collection: 'Cần gom thêm', competition: 'Có đơn cùng cần mặt hàng này',
  dependency: 'Phụ thuộc lịch trả', deferred: 'Chưa khóa đủ hàng', lockShortfall: 'Thiếu khi khóa hàng',
};
const states = { available: 'Mã chưa gán', reserved: 'Mã đã giữ', renting: 'Đang cho thuê', in_transit: 'Đang vận chuyển',
  maintenance: 'Vệ sinh / bảo trì', unavailable: 'Chưa đạt', lost: 'Mất' };
const payments = { paid: 'Đã thu', unpaid: 'Chưa thu', partially_refunded: 'Đã hoàn một phần', partial: 'Thu một phần' };
/**
 * Định dạng ngày theo chuẩn tiếng Việt và múi giờ Hồ Chí Minh.
 */
const date = value => new Date(value).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
/**
 * Định dạng số lượng theo chuẩn tiếng Việt hoặc trả về dấu gạch ngang nếu giá trị không hợp lệ.
 */
const count = value => Number.isFinite(value) ? value.toLocaleString('vi-VN') : '—';

/**
 * Component hiển thị một cặp nhãn và số lượng đã định dạng, có thể tô nổi bật khi có thiếu hụt.
 */
function Quantity({ label, value, highlight }) {
  return <div className={highlight ? 'rf-panel__gap' : undefined}><dt>{label}</dt><dd>{count(value)}</dd></div>;
}

/**
 * Tổng hợp thông điệp giải thích nguyên nhân chênh lệch hoặc giới hạn tồn kho tại chi nhánh trước khi duyệt đơn.
 */
function stockExplanation(line, pending) {
  const { balance, periodAvailable, protectedRental, itemStates, branchAvailable } = line;
  if (balance === null) return 'Chưa có số liệu tồn tại chi nhánh để đối chiếu với mã hiện vật. Hãy kiểm tra lại với Kho.';
  if (!balance || !pending) return null;
  const reasons = [];
  if (balance.reserved > 0) reasons.push(`${count(balance.reserved)} món đã được giữ theo số lượng, có thể chưa gán mã.`);
  if (balance.unavailable > 0) reasons.push(`${count(balance.unavailable)} món chưa thể sử dụng.`);
  if (Number.isFinite(periodAvailable) && periodAvailable < balance.free) reasons.push(`Lịch thuê chỉ còn trống ${count(periodAvailable)} món trong kỳ này.`);
  if (protectedRental > 0) reasons.push(`${count(protectedRental)} món được bảo vệ cho đơn thuê.`);
  const expected = Number.isFinite(periodAvailable) ? Math.min(periodAvailable, balance.free)
    : Math.max(0, balance.free - (protectedRental ?? 0));
  if (itemStates?.available > balance.onHand || expected !== branchAvailable) {
    reasons.push('Số liệu tồn và khả năng cấp hàng chưa khớp. Hãy đối chiếu với Kho trước khi duyệt.');
  }
  return reasons.join(' ');
}

/**
 * Component hiển thị chi tiết nguồn cung, lượng giữ dự kiến, tồn kho sổ sách và tình trạng mã hiện vật từng biến thể.
 */
function SupplyLine({ line, title, pending, deferred }) {
  const { balance, externalAvailable, itemStates, projectedShortageAfterAccept, missingSystemWide } = line;
  const reason = stockExplanation(line, pending);
  const gap = pending ? missingSystemWide : projectedShortageAfterAccept;
  return <li>
    <strong className="rf-panel__item-name">{title}</strong>
    <dl className="rf-panel__quantities rf-panel__supply">
      <Quantity label="Khách cần" value={line.requiredQuantity} />
      <Quantity label={pending ? 'Dự kiến giữ tại đây' : 'Đã giữ cho đơn'} value={line.projectedHoldAtDestination} />
      {pending && externalAvailable && <>
        <Quantity label="Kho tổng" value={externalAvailable.warehouse} />
        <Quantity label="Chi nhánh khác" value={externalAvailable.stores} />
      </>}
      {deferred && <Quantity label={pending ? 'Cam kết theo lịch' : 'Cam kết chưa khóa'} value={line.projectedCommitment} />}
      <Quantity label="Dự kiến về cho đơn" value={line.outstandingInbound} />
      {!pending && <Quantity label="Cần gom thêm" value={line.collectQuantity} />}
      <Quantity label={pending ? 'Còn thiếu toàn hệ thống' : 'Còn thiếu tại chi nhánh'} value={gap} highlight={gap > 0} />
    </dl>
    {reason && <p className="rf-panel__reason">{reason}</p>}
    {!pending && gap > 0 && line.collectQuantity === 0 && line.outstandingInbound >= gap &&
      <p className="rf-panel__reason">Hàng dự kiến về đủ bù phần thiếu. Chỉ chuẩn bị khi đã nhận và giữ đủ hàng đạt yêu cầu.</p>}
    <details className="rf-panel__inventory"><summary>Chi tiết tồn kho</summary>
      <dl className="rf-panel__quantities">
        <Quantity label={pending ? "Có thể cấp tại đây" : "Còn trống tại đây"} value={line.branchAvailable} />
        <Quantity label="Khả dụng toàn hệ thống" value={line.systemAvailable} />
        {pending && <>
          <Quantity label="Còn trống sau duyệt" value={line.projectedRemainingAtDestination} />
          <Quantity label="Cần gom thêm" value={line.collectQuantity} />
          <Quantity label="Chưa giữ tại đây" value={projectedShortageAfterAccept} />
        </>}
        {!pending && <Quantity label="Còn thiếu toàn hệ thống" value={missingSystemWide} />}
        {line.periodAvailable != null && <Quantity label="Trống theo lịch thuê" value={line.periodAvailable} />}
        {line.protectedRental != null && <Quantity label="Bảo vệ cho thuê" value={line.protectedRental} />}
      </dl>
      {balance && <>
        <p className="rf-panel__subhead">Sổ tồn tại chi nhánh</p>
        <dl className="rf-panel__quantities">
          <Quantity label="Có tại chỗ" value={balance.onHand} />
          <Quantity label="Đã giữ số lượng" value={balance.reserved} />
          <Quantity label="Không thể dùng" value={balance.unavailable} />
          <Quantity label="Còn tự do" value={balance.free} />
        </dl>
      </>}
      <p className="rf-panel__subhead">Tình trạng từng mã hiện vật</p>
      {itemStates ? <>
        <dl className="rf-panel__quantities">{Object.entries(states).map(([key, text]) =>
          <Quantity key={key} label={text} value={itemStates[key] ?? 0} />)}</dl>
        <p>Mã chưa gán là món đang có trạng thái khả dụng. Đơn khác có thể đã giữ số lượng mà chưa chọn mã cụ thể.</p>
      </> : <p>Chưa có dữ liệu từng món.</p>}
    </details>
  </li>;
}

/**
 * Component bảng liệt kê các đơn hàng liên quan đang cùng cạnh tranh mặt hàng tại chi nhánh.
 */
function RelatedOrders({ orders, name, pending }) {
  if (!orders.length) return null;
  const impact = pending ? 'Trước → sau' : 'Có thể cấp thêm';
  const approved = orders.filter(row => row.approvalDecision === 'accepted').length;
  return <details className="rf-panel__related">
    <summary>Đơn liên quan tại chi nhánh · {approved} đã duyệt, {orders.length - approved} chờ duyệt</summary>
    <p>Đơn chờ chưa trừ tồn. Mức có thể cấp thêm tính riêng từng đơn, không phải lượng đã phân bổ.</p>
    <table aria-label="Đơn cùng cần mặt hàng này">
      <thead><tr><th>Đơn và kỳ thuê</th><th>Biến thể</th><th>Cần</th><th>Đã giữ</th><th>Cam kết</th><th>Đang về</th><th>Thiếu tại đây</th><th>{impact}</th></tr></thead>
      <tbody>{orders.map(row => row.lines.map(line => <tr key={`${row.orderId}-${line.variantId}`}>
        <td><strong>{row.orderCode}</strong>
          <span>{row.orderType === 'sale' ? 'Mua' : 'Thuê'} · {row.approvalDecision === 'pending' ? 'Chờ duyệt' : 'Đã duyệt'}</span>
          {row.startDate && <span>{date(row.startDate)} – {date(row.dueDate)}</span>}
          <span>{formatCurrencyVND(row.value)} · {payments[row.paymentStatus] || 'Chưa rõ thanh toán'}</span>
        </td>
        <td data-label="Biến thể">{name(line.variantId)}</td>
        <td data-label="Cần">{count(line.quantity)}</td>
        <td data-label="Đã giữ">{count(line.heldQuantity)}</td>
        <td data-label="Cam kết">{count(line.commitment)}</td>
        <td data-label="Đang về">{count(line.inTransit)}</td>
        <td data-label="Thiếu tại đây">{count(line.missing)}</td>
        <td data-label={impact}>{pending ? `${count(line.before)} → ${count(line.after)}` : count(line.before)}</td>
      </tr>))}</tbody>
    </table>
  </details>;
}

/**
 * Component hiển thị bức tranh khả năng đáp ứng tồn kho, đơn liên quan và lịch sử xem đánh giá trước khi duyệt.
 */
export default function DecisionContext({ context, history, label, fingerprint }) {
  const { pending, deferred, projectedAccept: { lines }, sameBranchOrders, otherBranchAggregate } = context;
  const names = new Map(lines.map((line, index) => [line.variantId, label(line, index)]));
  /**
   * Tra cứu tên biến thể từ bản đồ ánh xạ hoặc trả về nhãn mặc định Biến thể liên quan.
   */
  const name = id => names.get(id) || 'Biến thể liên quan';
  return <section className="rf-panel__decision-context" aria-label="Khả năng đáp ứng theo biến thể">
    <h4>{pending ? 'Khả năng đáp ứng nếu duyệt' : 'Tình hình giữ hàng'}</h4>
    {pending && <p>Số lượng tại Kho tổng và các chi nhánh khác là nguồn có thể gom, chưa giữ cho đơn này.</p>}
    {pending && deferred && <p>Đơn thuê xa ngày nhận: chỉ ghi cam kết theo lịch, chưa giữ hàng ngay.</p>}
    <ul className="rf-panel__items">{lines.map(line => <SupplyLine key={line.variantId} title={name(line.variantId)}
      line={line} pending={pending} deferred={deferred} />)}</ul>
    <RelatedOrders orders={sameBranchOrders} name={name} pending={pending} />
    {otherBranchAggregate.length > 0 && <details><summary>Tổng hợp nhu cầu nơi khác</summary>
      {otherBranchAggregate.map(row => <p key={row.variantId}>{name(row.variantId)}: cần {row.requestedQuantity}, chờ duyệt {row.pendingQuantity}, đã giữ {row.heldQuantity}, cam kết {row.commitment}, đang về {row.inTransit}, chưa có nguồn {row.uncovered}.</p>)}
    </details>}
    {history == null ? <p role="alert">Chưa lưu hoặc tải được lịch sử xem. Vui lòng kiểm tra lại.</p> :
      <details className="rf-panel__view-history"><summary>Lịch sử xem đánh giá ({history.length} lượt gần nhất)</summary>
        <ol>{history.map((row, index) => <li key={`${row.viewedAt}-${index}`}>
          {row.viewerName} · {new Date(row.viewedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
          {row.assessmentFingerprint === fingerprint ? ' · Cùng phiên bản' : ' · Phiên bản trước'}
          <p>{(row.warnings || []).map(code => warnings[code]).filter(Boolean).join(' · ') || 'Không có cảnh báo'}</p>
        </li>)}</ol>
      </details>}
  </section>;
}
