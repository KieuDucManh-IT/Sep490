/**
 * Customer Orders History Page (Rental & Sale)
 * Trang lịch sử đơn thuê và đơn mua trang phục của khách hàng
 * Quản lý chu kỳ thuê, hạn trả đồ, theo dõi đơn mua đứt và vận chuyển
 * Zero-Alert, Zero-Emoji, Haute Couture Design
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import OrderTrackingDetailModal from '../../components/customer/OrderTrackingDetailModal';
import { resolveOrderDisplayStatus, customerSalePhase, customerSalePayment } from '../orders/orderUtils';
import { getRentalOrders, submitRentalDispute } from '../../services/rentalOrderApi';
import { getMyRentalRequestsApi } from '../../services/rentalRequestApi';
import RentalRequestCard from '../../components/customer/RentalRequestCard';
import OrderHistoryItems from '../../components/customer/order-history-items';
import { getMySalesOrders } from '../../services/salesOrderApi';
import { formatCurrencyVND } from '../../services/cart/cartCalculations';
import {
  Calendar,
  Package,
  ShoppingBag,
  Loader2,
  ChevronRight,
  AlertCircle,
  Truck,
  Wallet,
  Banknote,
  Star,
} from 'lucide-react';
import ProductReviewModal from '../../components/customer/ProductReviewModal';
import { getMyOrderReviews } from '../../services/reviewApi';
import '../../styles/RentalOrdersHistory.css';

const RENTAL_TABS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'pending_requests', label: 'Đang chờ cửa hàng xác nhận' },
  { id: 'awaiting_receipt', label: 'Chờ nhận đồ' },
  { id: 'in_use', label: 'Đang thuê' },
  { id: 'returns', label: 'Trả đồ' },
  { id: 'completed', label: 'Hoàn tất' },
  { id: 'cancelled', label: 'Đã hủy' },
];

const SALE_TABS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'awaiting_processing', label: 'Chờ xử lý' },
  { id: 'awaiting_receipt', label: 'Chờ nhận hàng' },
  { id: 'returns', label: 'Trả hàng' },
  { id: 'completed', label: 'Hoàn tất' },
  { id: 'cancelled', label: 'Đã hủy' },
];

/**
 * Xác định nhãn trạng thái hiển thị, màu sắc và cảnh báo cho đơn thuê hoặc đơn mua của khách
 */
function getOrderSmartStatus(order, type = 'rental') {
  const resolved = order.customerStatus || resolveOrderDisplayStatus(order, type, false);
  const warning = type === 'rental' ? {
    overdue: { text: 'Quá hạn trả', status: { text: 'Đang thuê', chipClass: 'renting' } },
    delivery_failed: { text: 'Giao hàng chưa thành công', status: { text: 'Chờ nhận đồ', chipClass: 'confirmed' } },
  }[resolved.id || resolved.chipClass] : {
    delivery_failed: { text: 'Giao hàng chưa thành công', status: { text: 'Chờ nhận hàng', chipClass: 'confirmed' } },
  }[resolved.id || resolved.chipClass];
  const displayed = warning?.status || resolved;
  const colorMap = {
    renting: { color: '#0284C7', bg: '#F0F9FF' },
    awaiting_stock: { color: '#B45309', bg: '#FFF7ED' },
    confirmed: { color: '#2563EB', bg: '#EFF6FF' },
    processing: { color: '#7C3AED', bg: '#F5F3FF' },
    warning: { color: '#D97706', bg: '#FFFBEB' },
    returned: { color: '#16A34A', bg: '#F0FDF4' },
    completed: { color: '#16A34A', bg: '#F0FDF4' },
    overdue: { color: '#DC2626', bg: '#FEF2F2' },
    cancelled: { color: '#6B7280', bg: '#F3F4F6' },
    partially_returned: { color: '#B45309', bg: '#FFF7ED' },
  };
  const theme = colorMap[displayed.chipClass] || { color: '#4B5563', bg: '#F3F4F6' };
  return {
    label: type === 'sale' ? customerSalePhase(order) || displayed.text : displayed.text,
    color: theme.color,
    bg: theme.bg,
    chipClass: displayed.chipClass,
    warning: warning?.text,
  };
}

/**
 * Trích xuất chuỗi ID sản phẩm từ một dòng sản phẩm thuộc đơn hàng
 */
function extractOrderItemProductId(item) {
  if (!item) return '';
  return String(
    item.productId?._id ||
    (typeof item.productId === 'string' ? item.productId : null) ||
    item.variantId?.productId?._id ||
    (typeof item.variantId?.productId === 'string' ? item.variantId?.productId : null) ||
    (item._id && !item.variantId ? item._id : null) ||
    item.variantId?._id ||
    item._id ||
    ''
  );
}

/**
 * Lọc ra danh sách sản phẩm duy nhất trong đơn hàng chưa được khách hàng đánh giá
 */
function getUnreviewedOrderItems(order, orderReviews = []) {
  const items = order?.items || order?.orderDetails || [];
  const reviewedIds = new Set(
    (orderReviews || []).map((r) => String(r.productId?._id || r.productId || ''))
  );
  const seenUnreviewedIds = new Set();
  const result = [];
  for (const it of items) {
    const pid = extractOrderItemProductId(it);
    if (!pid || reviewedIds.has(pid) || seenUnreviewedIds.has(pid)) continue;
    seenUnreviewedIds.add(pid);
    result.push(it);
  }
  return result;
}

/**
 * Định dạng chuỗi ngày tháng sang dạng ngày/tháng/năm theo chuẩn Việt Nam
 */
function formatDate(dateStr) {
  if (!dateStr) return '—';

  try {
    return new Date(dateStr).toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

/**
 * Trang lịch sử đơn hàng quản lý danh sách đơn thuê, đơn mua, đánh giá và khiếu nại của khách hàng
 */
export default function RentalOrdersHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const initialCategory =
    searchParams.get('tab') === 'sale' ? 'sales' : 'rentals';

  const [category, setCategory] = useState(initialCategory);
  const [activeRentalTab, setActiveRentalTab] = useState(() => searchParams.get('status') === 'pending' ? 'pending_requests' : 'all');
  const [activeSaleTab, setActiveSaleTab] = useState('all');
  const [rentalPage, setRentalPage] = useState(1);
  const [salePage, setSalePage] = useState(1);
  const [rentalPagination, setRentalPagination] = useState(null);
  const [salePagination, setSalePagination] = useState(null);
  const rentalRequestId = useRef(0);
  const saleRequestId = useRef(0);

  // Dữ liệu đơn thuê
  const [rentalOrders, setRentalOrders] = useState([]);
  const [isRentalLoading, setIsRentalLoading] = useState(false);
  const [rentalError, setRentalError] = useState('');
  const [selectedRentalOrder, setSelectedRentalOrder] = useState(null);

  // UC-41: State modal khiếu nại / báo cáo vấn đề
  const [disputeOrder, setDisputeOrder] = useState(null);
  const [disputeReason, setDisputeReason] = useState('wrong_item');
  const [disputeDescription, setDisputeDescription] = useState('');
  const [isSubmittingDispute, setIsSubmittingDispute] = useState(false);
  const [disputeResult, setDisputeResult] = useState(null);

  // Dữ liệu đơn mua
  const [saleOrders, setSaleOrders] = useState([]);
  const [isSaleLoading, setIsSaleLoading] = useState(false);
  const [saleError, setSaleError] = useState('');
  const [selectedSaleOrder, setSelectedSaleOrder] = useState(null);

  // UC-41: State modal đánh giá sản phẩm sau khi thuê/mua hoàn thành
  const [reviewOrder, setReviewOrder] = useState(null);
  const [reviewOrderType, setReviewOrderType] = useState('rental');
  const [reviewInitialProduct, setReviewInitialProduct] = useState(null);
  const [reviewAllProducts, setReviewAllProducts] = useState([]);
  const [orderReviewsMap, setOrderReviewsMap] = useState({});

  /**
   * Tải danh sách đánh giá đã gửi của người dùng và gom nhóm theo mã đơn hàng
   */
  const fetchMyReviews = useCallback(async () => {
    try {
      const res = await getMyOrderReviews();
      const list = Array.isArray(res?.data) ? res.data : [];
      const grouped = {};
      for (const rev of list) {
        const oid = String(rev.orderId || '');
        if (!oid) continue;
        if (!grouped[oid]) grouped[oid] = [];
        grouped[oid].push(rev);
      }
      setOrderReviewsMap(grouped);
    } catch {
      // Giữ nguyên state hiện tại nếu lỗi mạng
    }
  }, []);

  /**
   * Lấy các sản phẩm chưa đánh giá trong đơn và mở modal viết đánh giá sản phẩm
   */
  const openReviewModal = (order, orderType, specificProduct = null) => {
    const existingReviews = orderReviewsMap[String(order._id)] || [];
    const unreviewedItems = getUnreviewedOrderItems(order, existingReviews);
    if (unreviewedItems.length === 0) return;
    setReviewOrder(order);
    setReviewOrderType(orderType);
    setReviewAllProducts(unreviewedItems);
    setReviewInitialProduct(specificProduct || unreviewedItems[0]);
  };

  // Đổi category tab
  const handleCategoryChange = (newCat) => {
    setCategory(newCat);

    setSearchParams(
      newCat === 'sales' ? { tab: 'sale' } : { tab: 'rental' }
    );
  };

  // Nạp đơn thuê
  const fetchRentalOrders = useCallback(async () => {
    const requestId = ++rentalRequestId.current;
    setIsRentalLoading(true);
    setRentalError('');

    try {
      const res = activeRentalTab === 'pending_requests'
        ? await getMyRentalRequestsApi({ page: rentalPage, limit: 5 })
        : await getRentalOrders({ historyStatus: activeRentalTab, page: rentalPage, limit: 5 });
      if (requestId !== rentalRequestId.current) return;
      const orders = res.data || [];
      setRentalOrders(orders);
      setRentalPagination(res.pagination || null);
      setSelectedRentalOrder((previous) =>
        previous
          ? orders.find((item) => item._id === previous._id) || previous
          : previous
      );
    } catch (err) {
      if (requestId !== rentalRequestId.current) return;
      setRentalError(
        err.message || 'Không thể tải lịch sử đơn thuê.'
      );
    } finally {
      if (requestId === rentalRequestId.current) setIsRentalLoading(false);
    }
  }, [activeRentalTab, rentalPage]);

  // Nạp đơn mua
  const fetchSaleOrders = useCallback(async () => {
    const requestId = ++saleRequestId.current;
    setIsSaleLoading(true);
    setSaleError('');

    try {
      const res = await getMySalesOrders({ historyStatus: activeSaleTab, page: salePage, limit: 5 });
      if (requestId !== saleRequestId.current) return;
      const orders = res.data || [];

      setSaleOrders(orders);
      setSalePagination(res.pagination || null);

      setSelectedSaleOrder((previous) =>
        previous
          ? orders.find((item) => item._id === previous._id) ||
          previous
          : null
      );
    } catch (err) {
      if (requestId !== saleRequestId.current) return;
      setSaleError(
        err.message || 'Không thể tải lịch sử đơn mua.'
      );
    } finally {
      if (requestId === saleRequestId.current) setIsSaleLoading(false);
    }
  }, [activeSaleTab, salePage]);

  useEffect(() => {
    fetchMyReviews();
  }, [fetchMyReviews]);

  useEffect(() => {
    if (category === 'rentals') {
      fetchRentalOrders();
    } else {
      fetchSaleOrders();
    }
    return () => {
      rentalRequestId.current += 1;
      saleRequestId.current += 1;
    };
  }, [category, fetchRentalOrders, fetchSaleOrders]);

  // Tự động mở modal nếu có orderId / code / orderCode / trackingCode trên URL.
  const targetCode =
    searchParams.get('orderId') ||
    searchParams.get('code') ||
    searchParams.get('orderCode') ||
    searchParams.get('trackingCode');

  useEffect(() => {
    if (!targetCode) return;

    if (category === 'rentals' && rentalOrders.length > 0) {
      const match = rentalOrders.find(
        (o) =>
          o.orderCode === targetCode ||
          o.shipment?.trackingCode === targetCode ||
          o._id === targetCode
      );

      if (match) setSelectedRentalOrder(match);
    } else if (category === 'sales' && saleOrders.length > 0) {
      const match = saleOrders.find(
        (o) =>
          o.orderCode === targetCode ||
          o.shipment?.trackingCode === targetCode ||
          o._id === targetCode
      );

      if (match) setSelectedSaleOrder(match);
    }
  }, [targetCode, category, rentalOrders, saleOrders]);

  const displayedRentalOrders = activeRentalTab === 'pending_requests'
    ? rentalOrders
    : rentalOrders.filter((o) => o.rentalStatus !== 'draft');

  const displayedSaleOrders = saleOrders.filter(
    (o) => o.orderStatus !== 'draft'
  );

  // UC-41: Submit khiếu nại (trong vòng 24h kể từ bàn giao)
  const handleSubmitDispute = async () => {
    if (!disputeOrder) return;
    if (!disputeDescription.trim()) {
      alert('Vui lòng mô tả chi tiết vấn đề bạn gặp phải.');
      return;
    }
    setIsSubmittingDispute(true);
    try {
      const res = await submitRentalDispute(disputeOrder._id, {
        reason: disputeReason,
        description: disputeDescription.trim(),
      });
      setDisputeResult({
        success: true, message: res?.data?.disputeCode
          ? `Khiếu nại ${res.data.disputeCode} đã được ghi nhận. Chúng tôi sẽ phản hồi trong 72 giờ.`
          : 'Khiếu nại đã được ghi nhận thành công. Vui lòng chờ CSKH liên hệ.'
      });
    } catch (err) {
      setDisputeResult({ success: false, message: err.message || 'Không gửi được khiếu nại, vui lòng thử lại.' });
    } finally {
      setIsSubmittingDispute(false);
    }
  };

  /**
   * Đóng modal khiếu nại và đặt lại lý do, mô tả cùng kết quả xử lý về mặc định
   */
  const closeDisputeModal = () => {
    setDisputeOrder(null);
    setDisputeReason('wrong_item');
    setDisputeDescription('');
    setDisputeResult(null);
  };

  const pagination = category === 'rentals' ? rentalPagination : salePagination;
  const currentPage = category === 'rentals' ? rentalPage : salePage;
  const changePage = category === 'rentals' ? setRentalPage : setSalePage;
  const isLoading = category === 'rentals' ? isRentalLoading : isSaleLoading;
  const listError = category === 'rentals' ? rentalError : saleError;

  return (
    <div className="rental-history-page">
      <Navbar />

      <main className="rental-history-main">
        {/* Header */}
        <header className="rental-history-header">
          <h1 className="rental-history-title">
            {category === 'rentals'
              ? 'Lịch Sử Thuê Trang Phục'
              : 'Lịch Sử Mua Sắm'}
          </h1>

          <p className="rental-history-subtitle">
            {category === 'rentals'
              ? 'Theo dõi hành trình trang phục Haute Couture bạn đang thuê từ Vestora.'
              : 'Theo dõi các sản phẩm thời trang bạn đã sở hữu từ Vestora.'}
          </p>

          {/* Bộ chuyển đổi danh mục Rentals / Sales */}
          <div className="rental-category-switcher">
            <button
              type="button"
              onClick={() => handleCategoryChange('rentals')}
              className={`rental-category-tab ${category === 'rentals'
                  ? 'rental-category-tab--active'
                  : ''
                }`}
            >
              <Calendar size={16} />
              <span>Đơn Thuê Trang Phục</span>
            </button>

            <button
              type="button"
              onClick={() => handleCategoryChange('sales')}
              className={`rental-category-tab ${category === 'sales'
                  ? 'rental-category-tab--active'
                  : ''
                }`}
            >
              <ShoppingBag size={16} />
              <span>Đơn Mua Sắm</span>
            </button>
          </div>
        </header>

        {/* TAB 1: ĐƠN THUÊ TRANG PHỤC */}
        {category === 'rentals' && (
          <>
            {/* Bộ lọc */}
            <div className="rental-history-tabs" role="group" aria-label="Lọc đơn thuê">
              {RENTAL_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => { setActiveRentalTab(tab.id); setRentalPage(1); }}
                  aria-pressed={activeRentalTab === tab.id}
                  className={`rental-history-tab${activeRentalTab === tab.id
                      ? ' rental-history-tab--active'
                      : ''
                    }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Lỗi */}
            {rentalError && (
              <div className="rental-history-error">
                <AlertCircle size={16} />
                <span>{rentalError}</span>
              </div>
            )}

            {/* Đang tải / danh sách */}
            {isRentalLoading ? (
              <div className="rental-history-loading">
                <Loader2 size={32} className="roh-spin" />
                <p>
                  Đang nạp danh sách đơn thuê của quý khách...
                </p>
              </div>
            ) : displayedRentalOrders.length === 0 ? (
              <div className="rental-history-empty">
                <Package
                  size={42}
                  className="rental-history-empty__icon"
                />

                <h3>Chưa có đơn thuê nào</h3>

                <p>
                  Khám phá bộ sưu tập đầm dạ hội và áo dài Haute
                  Couture để trải nghiệm ngay hôm nay.
                </p>

                <Link
                  to="/catalog"
                  className="rental-history-empty__link"
                >
                  Khám Phá Bộ Sưu Tập Thuê
                </Link>
              </div>
            ) : (
              <div className="rental-history-list">
                {displayedRentalOrders.map((o) => {
                  if (activeRentalTab === 'pending_requests' || o.rentalStatus === 'requested') {
                    return (
                      <RentalRequestCard
                        key={o._id}
                        request={o}
                        onOpenDetail={() => setSelectedRentalOrder({ ...o, orderCode: o.orderCode || o.requestCode })}
                      />
                    );
                  }
                  const statusInfo = getOrderSmartStatus(o, 'rental');

                  const items = o.items || o.orderDetails || [];

                  const orderLabel =
                    o.orderCode || o._id?.slice(-6).toUpperCase();

                  return (
                    <div
                      key={o._id}
                      className="rental-order-card"
                      onClick={() => setSelectedRentalOrder(o)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) =>
                        e.key === 'Enter' &&
                        setSelectedRentalOrder(o)
                      }
                      aria-label={`Xem chi tiết đơn thuê ${orderLabel}`}
                    >
                      <div className="rental-order-card__header">
                        <div>
                          <div className="rental-order-card__code">
                            #{orderLabel}
                          </div>

                          <div className="rental-order-card__date">
                            Ngày đặt: {formatDate(o.createdAt)}
                          </div>
                        </div>

                        <span
                          className="rental-order-status-badge"
                          style={{
                            color: statusInfo.color,
                            backgroundColor: statusInfo.bg,
                          }}
                        >
                          {statusInfo.label}
                        </span>
                      </div>


                      {statusInfo.warning && (
                        <div className="rental-order-card__warning">
                          <AlertCircle size={15} aria-hidden="true" />
                          <span>{statusInfo.warning}</span>
                        </div>
                      )}

                      <div className="rental-order-card__meta">
                        <OrderHistoryItems items={items} />

                        <div className="rental-order-card__meta-item">
                          <Calendar
                            size={14}
                            color="#C5A880"
                          />

                          <span>
                            {formatDate(o.startDate)} →{' '}
                            {formatDate(o.dueDate)}
                          </span>
                        </div>

                        {o.shipment?.trackingCode && (
                          <div className="rental-order-card__meta-item rental-order-card__meta-item--tracking">
                            <Truck
                              size={14}
                              color="#D97706"
                            />

                            <span>
                              Vận đơn: {o.shipment.trackingCode}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="rental-order-card__footer">
                        <div className="rental-order-card__price-block">
                          <span className="rental-order-card__price-label">
                            Tiền thuê
                          </span>

                          <span className="rental-order-card__price-value">
                            {formatCurrencyVND(o.rentalFee)}
                          </span>

                          <span className="rental-order-card__price-deposit">
                            Cọc: {formatCurrencyVND(o.depositAmount)}
                          </span>
                        </div>

                        <button
                          type="button"
                          className="rental-order-card__view-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedRentalOrder(o);
                          }}
                        >
                          <span>Xem Chi Tiết</span>
                          <ChevronRight size={15} />
                        </button>

                        {/* UC-41: Đánh giá trang phục đơn thuê — chỉ khi chưa đánh giá hết; đã đánh giá thì hiển thị kết quả */}
                        {['renting', 'returned', 'partially_returned'].includes(o.rentalStatus) && (() => {
                          const existingReviews = orderReviewsMap[String(o._id)] || [];
                          const unreviewedItems = getUnreviewedOrderItems(o, existingReviews);
                          if (existingReviews.length > 0 && unreviewedItems.length === 0) {
                            const latestRev = existingReviews[0];
                            return (
                              <div
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedRentalOrder(o);
                                }}
                                style={{
                                  padding: '6px 10px',
                                  borderRadius: '7px',
                                  border: '1px solid #fde68a',
                                  background: '#fffbeb',
                                  color: '#92400e',
                                  fontSize: '11.5px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  maxWidth: '280px',
                                  cursor: 'pointer',
                                }}
                                title="Bấm xem chi tiết đánh giá"
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                                  {[1, 2, 3, 4, 5].map((s) => (
                                    <Star
                                      key={s}
                                      size={11}
                                      fill={latestRev.rating >= s ? '#f59e0b' : 'transparent'}
                                      color="#f59e0b"
                                    />
                                  ))}
                                </span>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {latestRev.comment}
                                </span>
                              </div>
                            );
                          }
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openReviewModal(o, 'rental');
                              }}
                              style={{
                                padding: '7px 12px',
                                borderRadius: '7px',
                                border: '1px solid #c59b27',
                                background: '#fffdf5',
                                color: '#b45309',
                                fontSize: '11.5px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                              title="Đánh giá chất lượng trang phục sau khi nhận hoặc trả đồ"
                            >
                              <Star size={12} fill="#f59e0b" color="#f59e0b" />
                              <span>Đánh giá</span>
                            </button>
                          );
                        })()}

                        {/* UC-41: Nút khiếu nại — chỉ hiển thị khi đơn đang ở trạng thái renting */}
                        {o.rentalStatus === 'renting' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDisputeOrder(o);
                            }}
                            style={{
                              padding: '7px 12px', borderRadius: '7px',
                              border: '1px solid #dc2626', background: '#fff',
                              color: '#dc2626', fontSize: '11.5px', fontWeight: 600,
                              cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                            }}
                            title="Báo cáo vấn đề với đơn thuê này (trong 24h kể từ nhận hàng)"
                          >
                            <AlertCircle size={12} />
                            Khiếu nại
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* TAB 2: ĐƠN MUA SẮM */}
        {category === 'sales' && (
          <>
            {/* Bộ lọc */}
            <div className="rental-history-tabs" role="group" aria-label="Lọc đơn mua">
              {SALE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => { setActiveSaleTab(tab.id); setSalePage(1); }}
                  aria-pressed={activeSaleTab === tab.id}
                  className={`rental-history-tab${activeSaleTab === tab.id
                      ? ' rental-history-tab--active'
                      : ''
                    }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Lỗi */}
            {saleError && (
              <div className="rental-history-error">
                <AlertCircle size={16} />
                <span>{saleError}</span>
              </div>
            )}

            {/* Đang tải / danh sách */}
            {isSaleLoading ? (
              <div className="rental-history-loading">
                <Loader2 size={32} className="roh-spin" />
                <p>
                  Đang nạp danh sách đơn mua của quý khách...
                </p>
              </div>
            ) : displayedSaleOrders.length === 0 ? (
              <div className="rental-history-empty">
                <ShoppingBag
                  size={42}
                  className="rental-history-empty__icon"
                />

                <h3>Chưa có đơn mua sắm nào</h3>

                <p>
                  Khám phá các thiết kế thanh lý & mua đứt độc quyền
                  từ Vestora để bổ sung vào tủ đồ của bạn.
                </p>

                <Link
                  to="/catalog"
                  className="rental-history-empty__link"
                >
                  Khám Phá Bộ Sưu Tập Mua
                </Link>
              </div>
            ) : (
              <div className="rental-history-list">
                {displayedSaleOrders.map((o) => {
                  const statusInfo = getOrderSmartStatus(o, 'sale');

                  const items = o.items || [];

                  return (
                    <div
                      key={o._id}
                      className="rental-order-card"
                      onClick={() => setSelectedSaleOrder(o)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) =>
                        e.key === 'Enter' &&
                        setSelectedSaleOrder(o)
                      }
                      aria-label={`Xem chi tiết đơn mua ${o.orderCode}`}
                    >
                      <div className="rental-order-card__header">
                        <div>
                          <div className="rental-order-card__code">
                            #{o.orderCode}
                          </div>

                          <div className="rental-order-card__date">
                            Ngày đặt: {formatDate(o.createdAt)}
                          </div>
                        </div>

                        <span
                          className="rental-order-status-badge"
                          style={{
                            color: statusInfo.color,
                            backgroundColor: statusInfo.bg,
                          }}
                        >
                          {statusInfo.label}
                        </span>
                      </div>

                      {statusInfo.warning && (
                        <div className="rental-order-card__warning">
                          <AlertCircle size={15} aria-hidden="true" />
                          <span>{statusInfo.warning}</span>
                        </div>
                      )}

                      <div className="rental-order-card__meta">
                        <OrderHistoryItems items={items} />

                        <div className="rental-order-card__meta-item">
                          {o.paymentMethod === 'wallet' ? (
                            <>
                              <Wallet
                                size={14}
                                color="#15803D"
                              />

                              <span className="rental-order-card__payment--wallet">
                                {customerSalePayment(o)}
                              </span>
                            </>
                          ) : (
                            <>
                              <Banknote
                                size={14}
                                color="#B45309"
                              />

                              <span className="rental-order-card__payment--cod">
                                {customerSalePayment(o)}
                              </span>
                            </>
                          )}
                        </div>

                        {o.shipment?.trackingCode && (
                          <div className="rental-order-card__meta-item rental-order-card__meta-item--tracking">
                            <Truck
                              size={14}
                              color="#D97706"
                            />

                            <span>
                              Vận đơn: {o.shipment.trackingCode}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="rental-order-card__footer">
                        <div className="rental-order-card__price-block">
                          <span className="rental-order-card__price-label">
                            {o.consolidation?.shortageResolution === 'partial' ? 'Tổng sau điều chỉnh' : 'Tổng thanh toán'}
                          </span>

                          <span className="rental-order-card__price-value rental-order-card__price-value--gold">
                            {formatCurrencyVND(o.totalAmount)}
                          </span>
                          {o.refundedAmount > 0 && <span className="rental-order-card__price-deposit">
                            Đã hoàn {formatCurrencyVND(o.refundedAmount)}
                          </span>}

                          <span className="rental-order-card__price-deposit rental-order-card__price-deposit--free">
                            Miễn phí giao hàng
                          </span>
                        </div>

                        <button
                          type="button"
                          className="rental-order-card__view-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedSaleOrder(o);
                          }}
                        >
                          <span>Xem Chi Tiết</span>
                          <ChevronRight size={15} />
                        </button>

                        {/* UC-41: Đánh giá sản phẩm đơn mua — chỉ khi chưa đánh giá hết; đã đánh giá thì hiển thị kết quả */}
                        {o.orderStatus === 'completed' && (() => {
                          const existingReviews = orderReviewsMap[String(o._id)] || [];
                          const unreviewedItems = getUnreviewedOrderItems(o, existingReviews);
                          if (existingReviews.length > 0 && unreviewedItems.length === 0) {
                            const latestRev = existingReviews[0];
                            return (
                              <div
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedSaleOrder(o);
                                }}
                                style={{
                                  padding: '6px 10px',
                                  borderRadius: '7px',
                                  border: '1px solid #fde68a',
                                  background: '#fffbeb',
                                  color: '#92400e',
                                  fontSize: '11.5px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  maxWidth: '280px',
                                  cursor: 'pointer',
                                }}
                                title="Bấm xem chi tiết đánh giá"
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0 }}>
                                  {[1, 2, 3, 4, 5].map((s) => (
                                    <Star
                                      key={s}
                                      size={11}
                                      fill={latestRev.rating >= s ? '#f59e0b' : 'transparent'}
                                      color="#f59e0b"
                                    />
                                  ))}
                                </span>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {latestRev.comment}
                                </span>
                              </div>
                            );
                          }
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openReviewModal(o, 'sale');
                              }}
                              style={{
                                padding: '7px 12px',
                                borderRadius: '7px',
                                border: '1px solid #c59b27',
                                background: '#fffdf5',
                                color: '#b45309',
                                fontSize: '11.5px',
                                fontWeight: 600,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                              title="Đánh giá sản phẩm sau khi nhận hàng thành công"
                            >
                              <Star size={12} fill="#f59e0b" color="#f59e0b" />
                              <span>Đánh giá</span>
                            </button>
                          );
                        })()}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
        {pagination && !listError && (
          <nav className="rental-history-pagination" aria-label="Phân trang đơn hàng">
            <button type="button" disabled={isLoading || currentPage <= 1}
              onClick={() => changePage(currentPage - 1)}>Trang trước</button>
            <span aria-live="polite">
              Trang {currentPage} / {Math.max(1, pagination.totalPages)} · {pagination.total} đơn
            </span>
            <button type="button" disabled={isLoading || currentPage >= pagination.totalPages}
              onClick={() => changePage(currentPage + 1)}>Trang sau</button>
          </nav>
        )}
      </main>

      <Footer />

      {/* Modal chi tiết đơn thuê */}
      <OrderTrackingDetailModal
        isOpen={Boolean(selectedRentalOrder)}
        onClose={() => {
          setSelectedRentalOrder(null);
          if (targetCode) {
            const next = new URLSearchParams(searchParams);
            next.delete('orderId');
            next.delete('code');
            next.delete('orderCode');
            next.delete('trackingCode');
            setSearchParams(next, { replace: true });
          }
        }}
        order={selectedRentalOrder}
        orderType="rental"
        onOrderUpdated={() => {
          fetchMyReviews();
          fetchRentalOrders();
        }}
      />

      {/* Modal chi tiết đơn mua */}
      <OrderTrackingDetailModal
        isOpen={Boolean(selectedSaleOrder)}
        onClose={() => {
          setSelectedSaleOrder(null);
          if (targetCode) {
            const next = new URLSearchParams(searchParams);
            next.delete('orderId');
            next.delete('code');
            next.delete('orderCode');
            next.delete('trackingCode');
            setSearchParams(next, { replace: true });
          }
        }}
        order={selectedSaleOrder}
        orderType="sale"
        onOrderUpdated={() => {
          fetchMyReviews();
          fetchSaleOrders();
        }}
      />

      {/* UC-41: Modal gửi khiếu nại / báo cáo vấn đề đơn thuê (trong 24h) */}
      {disputeOrder && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 10000,
            background: 'rgba(0,0,0,0.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '16px',
          }}
          onClick={closeDisputeModal}
        >
          <div
            style={{
              background: '#fff', borderRadius: '14px',
              padding: '28px 32px', maxWidth: '480px', width: '100%',
              boxShadow: '0 20px 60px rgba(0,0,0,0.18)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ fontSize: '17px', fontWeight: 700, margin: '0 0 4px 0', color: '#1f2421' }}>
              Báo cáo vấn đề — Đơn thuê #{disputeOrder.orderCode}
            </h3>
            <p style={{ fontSize: '12px', color: '#6e7569', margin: '0 0 20px 0' }}>
              Chỉ áp dụng trong vòng 24 giờ kể từ khi nhận trang phục. Vui lòng mô tả rõ vấn đề để CSKH xử lý nhanh nhất.
            </p>

            {disputeResult ? (
              <div style={{
                padding: '14px 18px', borderRadius: '8px',
                background: disputeResult.success ? '#f0fdf4' : '#fef2f2',
                border: `1px solid ${disputeResult.success ? '#16a34a' : '#dc2626'}`,
                color: disputeResult.success ? '#15803d' : '#dc2626',
                fontSize: '13px', marginBottom: '20px',
              }}>
                {disputeResult.message}
              </div>
            ) : (
              <>
                <label style={{ fontSize: '12px', fontWeight: 600, color: '#374151', display: 'block', marginBottom: '6px' }}>
                  Loại vấn đề *
                </label>
                <select
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  style={{
                    width: '100%', padding: '9px 12px', borderRadius: '7px',
                    border: '1px solid #d1d5db', fontSize: '13px',
                    marginBottom: '14px', background: '#fff',
                  }}
                >
                  <option value="wrong_item">Nhận sai sản phẩm / size / màu</option>
                  <option value="damaged_item">Sản phẩm bị hư hỏng khi nhận</option>
                  <option value="missing_item">Thiếu món đồ trong đơn</option>
                  <option value="quality_issue">Chất lượng không như mô tả</option>
                  <option value="late_delivery">Giao hàng trễ hơn cam kết</option>
                  <option value="other">Vấn đề khác</option>
                </select>

                <label style={{ fontSize: '12px', fontWeight: 600, color: '#374151', display: 'block', marginBottom: '6px' }}>
                  Mô tả chi tiết *
                </label>
                <textarea
                  value={disputeDescription}
                  onChange={(e) => setDisputeDescription(e.target.value)}
                  placeholder="Mô tả rõ vấn đề bạn gặp phải để CSKH có thể hỗ trợ nhanh nhất..."
                  rows={4}
                  style={{
                    width: '100%', padding: '9px 12px', borderRadius: '7px',
                    border: '1px solid #d1d5db', fontSize: '13px',
                    resize: 'vertical', boxSizing: 'border-box',
                    marginBottom: '20px', fontFamily: 'inherit',
                  }}
                />
              </>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={closeDisputeModal}
                style={{
                  padding: '9px 18px', borderRadius: '7px',
                  border: '1px solid #d1d5db', background: '#fff',
                  fontSize: '13px', cursor: 'pointer', color: '#374151',
                }}
              >
                {disputeResult ? 'Đóng' : 'Hủy bỏ'}
              </button>
              {!disputeResult && (
                <button
                  type="button"
                  onClick={handleSubmitDispute}
                  disabled={isSubmittingDispute}
                  style={{
                    padding: '9px 20px', borderRadius: '7px',
                    border: 'none', background: '#dc2626',
                    color: '#fff', fontSize: '13px', fontWeight: 600,
                    cursor: isSubmittingDispute ? 'not-allowed' : 'pointer',
                    opacity: isSubmittingDispute ? 0.7 : 1,
                  }}
                >
                  {isSubmittingDispute ? 'Đang gửi...' : 'Gửi khiếu nại'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* UC-41: Modal đánh giá sản phẩm sau khi đơn thuê hoặc đơn mua hoàn thành */}
      {reviewOrder && (
        <ProductReviewModal
          isOpen={Boolean(reviewOrder)}
          onClose={() => setReviewOrder(null)}
          order={reviewOrder}
          orderType={reviewOrderType}
          initialProduct={reviewInitialProduct}
          allProducts={reviewAllProducts}
          onSuccess={() => {
            fetchMyReviews();
            if (reviewOrderType === 'rental') {
              fetchRentalOrders();
            } else {
              fetchSaleOrders();
            }
          }}
        />
      )}
    </div>
  );
}
