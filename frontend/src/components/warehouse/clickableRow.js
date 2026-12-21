// Props cho dòng bảng bấm được: bấm chuột hoặc Enter để mở phiếu
export const clickableRow = (onOpen) => ({
  className: 'wm-clickable-row',
  tabIndex: 0,
  onClick: onOpen,
  /**
   * Xử lý sự kiện nhấn phím Enter trên dòng bảng để kích hoạt hàm mở chi tiết
   */
  onKeyDown: (event) => {
    if (event.key === 'Enter' && event.target === event.currentTarget) onOpen();
  },
});

// Nút trong dòng bấm được: chặn sự kiện để không mở hai lần
export const stopRowClick = (handler) => (event) => {
  event.stopPropagation();
  handler();
};
