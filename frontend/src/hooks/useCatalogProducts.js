import { useEffect, useState } from 'react';
import { catalogProductsResource, catalogQueryKey } from '../services/catalogProducts';

export default function useCatalogProducts(params) {
  const key = catalogQueryKey(params);
  const [snapshot, setSnapshot] = useState(() => ({ key, response: catalogProductsResource.peek(params), error: null, pending: true }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const cached = catalogProductsResource.peek(params);
      setSnapshot({ key, response: cached, error: null, pending: true });
      try {
        const response = await catalogProductsResource.get(params);
        if (active) setSnapshot({ key, response, error: null, pending: false });
      } catch (error) {
        if (active) setSnapshot({ key, response: null, error: error.message, pending: false });
      }
    };
    const onFocus = () => { if (document.visibilityState !== 'hidden') refresh(); };
    refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      // A previous filter/page request may finish later; it must never replace this selection.
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [key, params, attempt]);
  const current = snapshot.key === key ? snapshot : { response: catalogProductsResource.peek(params), error: null, pending: true };
  return {
    products: current.response?.data || [],
    pagination: current.response?.pagination || { total: 0, page: Number(params.page) || 1, totalPages: 1, limit: 8 },
    initialLoading: !current.response && current.pending,
    isFiltering: Boolean(current.response && current.pending),
    errorMsg: current.error,
    retry: () => setAttempt(value => value + 1),
  };
}
