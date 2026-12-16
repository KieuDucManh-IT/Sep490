import React from 'react';

/**
 * Các dòng giữ chỗ khi bảng đang tải, để bảng không co lại rồi giãn ra.
 * @param {{ colSpan: number, rows?: number }} props
 */
export default function TableLoadingRows({ colSpan, rows = 5 }) {
  return Array.from({ length: rows }, (_, index) => <tr key={index} className="wm-skeleton-row" aria-hidden={index > 0}>
    <td colSpan={colSpan}>
      <span className="wm-skeleton" style={{ width: `${90 - (index % 3) * 15}%` }} />
      {index === 0 && <span className="visually-hidden">Đang tải...</span>}
    </td>
  </tr>);
}
