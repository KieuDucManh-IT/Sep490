import apiClient from './api';

export const productService = {
  /**
   * Gọi API lấy danh sách sản phẩm theo tham số lọc và phân trang
   */
  getProducts: async (params = {}) => {
    try {
      const response = await apiClient.get('/products', { params });
      return response;
    } catch (error) {
      console.error('Lỗi khi gọi API /api/products:', error);
      throw error;
    }
  },

  /**
   * Gọi API lấy siêu dữ liệu phục vụ bộ lọc sản phẩm như danh mục và thuộc tính
   */
  getFilterMeta: async () => {
    try {
      const response = await apiClient.get('/products/meta/filters');
      return response;
    } catch (error) {
      console.error('Lỗi khi gọi API /api/products/meta/filters:', error);
      throw error;
    }
  },

  /**
   * Gọi API lấy chi tiết sản phẩm theo mã định danh kèm tham số truy vấn nếu có
   */
  getProductById: async (id, params = null) => {
    try {
      const hasParams = params && Object.values(params).some((v) => v !== undefined && v !== null && v !== '');
      const response = await apiClient.get(`/products/${id}`, hasParams ? { params } : undefined);
      return response;
    } catch (error) {
      console.error('Lỗi khi gọi API chi tiết sản phẩm /api/products/:id:', error);
      throw error;
    }
  },

  // TASK-008: danh sách định giá cho Shop Owner, gồm cả sản phẩm chưa định giá.
  // params: { pricingStatus: 'unset' | 'set' | 'all', search, page, limit }
  getOwnerPricingProducts: async (params = {}) => {
    try {
      const response = await apiClient.get('/products/owner/pricing', { params });
      return response;
    } catch (error) {
      console.error('Lỗi khi gọi API /api/products/owner/pricing:', error);
      throw error;
    }
  },

  /**
   * [UC-14] Cập nhật giá bán/giá trị trang phục, giá thuê theo ngày và tiền cọc cho một sản phẩm (Shop Owner).
   * - Gọi API: PATCH /api/products/:id/pricing (truyền { salePrice, rentalPricePerDay, deposit }).
   * - Bước tiếp theo: Trả về response chứa sản phẩm sau khi cập nhật cho handleSavePrice() trong usePricingData().
   */
  updatePricing: async (id, pricingData) => {
    try {
      const response = await apiClient.patch(`/products/${id}/pricing`, pricingData);
      return response;
    } catch (error) {
      console.error('Lỗi khi gọi API cập nhật bảng giá /api/products/:id/pricing:', error);
      throw error;
    }
  },
};

export default productService;
