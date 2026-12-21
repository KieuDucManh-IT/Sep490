import { useEffect, useMemo, useState } from 'react';
import { homeProductsResource, toHomeProductCards } from '../services/homeProducts';

/**
 * Hook tải và chuyển đổi danh sách thẻ sản phẩm trang chủ từ cache hoặc API, tự làm mới khi người dùng quay lại tab.
 */
export default function useHomeProducts() {
  const [response, setResponse] = useState(() => homeProductsResource.peek());
  const [loading, setLoading] = useState(() => !homeProductsResource.peek());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let mounted = true;
    /**
     * Kiểm tra tab đang hiển thị rồi gọi API lấy dữ liệu sản phẩm trang chủ và cập nhật trạng thái tải hoặc lỗi.
     */
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      setRefreshing(true);
      setError(false);
      setLoading(!homeProductsResource.peek());
      try {
        const result = await homeProductsResource.get();
        if (mounted) setResponse(result);
      } catch {
        if (mounted) setError(true);
      } finally {
        if (mounted) { setLoading(false); setRefreshing(false); }
      }
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      mounted = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [attempt]);
  return {
    products: useMemo(() => toHomeProductCards(response?.data || []), [response]),
    loading,
    refreshing,
    error,
    /**
     * Tăng bộ đếm attempt để thử tải lại dữ liệu sản phẩm trang chủ.
     */
    retry: () => setAttempt(value => value + 1),
  };
}
