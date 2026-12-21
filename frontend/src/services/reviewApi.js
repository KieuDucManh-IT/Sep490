import { apiClient } from './api';

/**
 * Gửi một đánh giá sản phẩm mới lên máy chủ
 */
export const submitReview = async (payload) => {
  return apiClient.post('/reviews', payload);
};

/**
 * Gửi hàng loạt nhiều đánh giá sản phẩm trong cùng một yêu cầu
 */
export const submitBatchReviews = async (payload) => {
  return apiClient.post('/reviews/batch', payload);
};

/**
 * Lấy danh sách đánh giá của một sản phẩm theo mã sản phẩm và tham số phân trang
 */
export const getProductReviews = async (productId, params = {}) => {
  return apiClient.get(`/reviews/product/${productId}`, { params });
};

/**
 * Lấy danh sách đánh giá gắn với một đơn hàng cụ thể
 */
export const getOrderReviews = async (orderId) => {
  return apiClient.get(`/reviews/order/${orderId}`);
};

/**
 * Lấy danh sách đánh giá từ các đơn hàng của người dùng đang đăng nhập
 */
export const getMyOrderReviews = async () => {
  return apiClient.get('/reviews/my-orders');
};

/**
 * Kiểm tra điều kiện được phép đánh giá của người dùng đối với một sản phẩm
 */
export const checkReviewEligibility = async (productId) => {
  return apiClient.get(`/reviews/check-eligibility/${productId}`);
};

/**
 * Gửi nội dung phản hồi của cửa hàng cho một đánh giá sản phẩm
 */
export const replyToReview = async (reviewId, replyText) => {
  return apiClient.post(`/reviews/${reviewId}/reply`, { replyText });
};
