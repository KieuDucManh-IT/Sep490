import { useState, useEffect, useCallback, useMemo, useDeferredValue } from 'react';
import productService from '../../../../services/productService';
import {
  calculateRentalPrice,
  calculateDeposit,
  clampPercent,
  validatePricingSubmission,
  matchesProductTagFilter,
  computePricingKpis,
} from '../utils/pricingHelpers';

const DEFAULT_PAGE_SIZE = 10;

/**
 * [UC-14] Custom hook quản lý toàn bộ dữ liệu bảng giá, lọc, phân trang và logic tự tính % thuê/tiền cọc cho OwnerPricingPage.
 * - Gọi API:
 *   + Nạp danh sách sản phẩm kèm tự động gộp trang (qua productService).
 *   + PATCH /api/products/:id/pricing (productService.updatePricing) khi Owner bấm Lưu cấu hình giá & cọc.
 * - Bước tiếp theo: Trả về danh sách đã lọc/phân trang, KPI và các hàm điều khiển modal cho OwnerPricingPage & các component con.
 */
export function usePricingData() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [search, setSearchState] = useState('');
  const [selectedCategory, setSelectedCategoryState] = useState('ALL');
  // Mặc định chọn "Tất cả" khi mới truy cập trang
  const [pricingFilter, setPricingFilterState] = useState('all');
  // Lọc theo hình thức: 'ALL' | 'rental' | 'sale' | 'both'
  const [tagFilter, setTagFilterState] = useState('ALL');
  // Phân trang
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(DEFAULT_PAGE_SIZE);

  // Giá trị tìm kiếm trì hoãn (useDeferredValue) để gõ từ khóa mượt mà, không bị khựng khi lọc danh sách lớn.
  const deferredSearch = useDeferredValue(search);

  // Trạng thái modal chỉnh sửa giá & tiền cọc
  const [editingItem, setEditingItem] = useState(null);
  const [editForm, setEditForm] = useState({
    salePrice: '',
    rentalPercent: 10,
    rentalPricePerDay: 0,
    depositPercent: 50,
    deposit: 0,
  });
  const [submitting, setSubmitting] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [modalError, setModalError] = useState('');

  /**
   * [UC-14] Tải danh sách sản phẩm từ máy chủ để hiển thị bảng cấu hình giá:
   * - Gọi trang 1 (tối đa 200 bản ghi), nếu tổng số trang > 1 thì gọi song song các trang còn lại bằng Promise.all
   *   để gộp đủ toàn bộ sản phẩm về client phục vụ tìm kiếm/lọc/KPI tức thì.
   * - Bước tiếp theo: Chuẩn hóa dữ liệu sang mảng items và tự chạy 1 lần khi mount thông qua useEffect.
   */
  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      // TASK-008: API riêng cho Owner, gồm cả sản phẩm chưa định giá (API public đã ẩn chúng).
      const firstRes = await productService.getOwnerPricingProducts({ pricingStatus: 'all', page: 1, limit: 200 });
      let rawList = [];
      if (firstRes && firstRes.data) {
        if (Array.isArray(firstRes.data.data)) {
          rawList = [...firstRes.data.data];
        } else if (Array.isArray(firstRes.data)) {
          rawList = [...firstRes.data];
        }
      }

      // Tự động gọi song song các trang tiếp theo (từ trang 2 trở đi) nếu danh mục có hơn 200 sản phẩm.
      const serverTotalPages = Number(
        firstRes?.pagination?.totalPages ?? firstRes?.data?.pagination?.totalPages ?? 1
      );
      if (serverTotalPages > 1) {
        const restResponses = await Promise.all(
          Array.from({ length: serverTotalPages - 1 }, (_, idx) =>
            productService.getOwnerPricingProducts({ pricingStatus: 'all', page: idx + 2, limit: 200 })
          )
        );
        restResponses.forEach((res) => {
          if (Array.isArray(res?.data?.data)) {
            rawList.push(...res.data.data);
          } else if (Array.isArray(res?.data)) {
            rawList.push(...res.data);
          }
        });
      }

      const mapped = rawList.map((p) => {
        const id = p._id || p.id;
        const code = p.productCode || p.sku || 'VESTORA';
        const name = p.name || 'Sản phẩm cao cấp';
        const category =
          p.categoryName ||
          (Array.isArray(p.category) ? p.category.join(', ') : 'Thời Trang Dạ Tiệc');
        const salePrice = Number(p.salePrice || 0);
        const rentalPricePerDay = Number(p.rentalPricePerDay || 0);
        const deposit = Number(p.deposit || 0);
        const image = (Array.isArray(p.images) && p.images[0]) || p.image || null;
        const variantsCount =
          p.variantsCount != null
            ? Number(p.variantsCount || 0)
            : (Array.isArray(p.variants) ? p.variants.length : 0);
        const updatedAt = p.updatedAt;
        const isSetPrice = p.isSetPrice === true;

        return {
          id,
          code,
          name,
          category,
          salePrice,
          rentalPricePerDay,
          deposit,
          image,
          variantsCount,
          updatedAt,
          brand: p.brand || '',
          tag: p.tag || '',
          isSetPrice,
          priceSetAt: p.priceSetAt || null,
          missingPrices: Array.isArray(p.missingPrices) ? p.missingPrices : [],
        };
      });

      setItems(mapped);
    } catch (err) {
      console.error('Lỗi tải danh sách sản phẩm:', err);
      setErrorMsg('Không thể kết nối đến máy chủ để tải bảng giá. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  /**
   * Cập nhật từ khóa tìm kiếm bảng giá và đặt lại phân trang về trang đầu tiên
   */
  const setSearch = useCallback((value) => {
    setSearchState(value);
    setPage(1);
  }, []);

  /**
   * Cập nhật danh mục sản phẩm được chọn trên bộ lọc giá và đưa về trang một
   */
  const setSelectedCategory = useCallback((value) => {
    setSelectedCategoryState(value);
    setPage(1);
  }, []);

  /**
   * Cập nhật bộ lọc trạng thái thiết lập giá và đặt lại chỉ số trang về một
   */
  const setPricingFilter = useCallback((value) => {
    setPricingFilterState(value);
    setPage(1);
  }, []);

  /**
   * Cập nhật bộ lọc loại hình thuê hoặc bán của sản phẩm và đưa về trang đầu
   */
  const setTagFilter = useCallback((value) => {
    setTagFilterState(value);
    setPage(1);
  }, []);

  /**
   * Thay đổi số lượng dòng hiển thị mỗi trang bảng giá và đặt lại về trang một
   */
  const setPageSize = useCallback((size) => {
    setPageSizeState(Number(size) || DEFAULT_PAGE_SIZE);
    setPage(1);
  }, []);

  /**
   * Khôi phục toàn bộ bộ lọc tìm kiếm, danh mục, giá và thẻ bảng giá về mặc định
   */
  const resetFilters = useCallback(() => {
    setSearchState('');
    setSelectedCategoryState('ALL');
    setPricingFilterState('all');
    setTagFilterState('ALL');
    setPage(1);
  }, []);

  const pricingCounts = useMemo(() => {
    const unset = items.filter((it) => !it.isSetPrice).length;
    return {
      unset,
      set: items.length - unset,
      all: items.length,
    };
  }, [items]);

  /**
   * [UC-14] Thống kê số lượng trang phục theo từng loại hình (cho thuê / bán / cả hai / chưa phân loại).
   */
  const tagCounts = useMemo(() => {
    const rental = items.filter((it) => matchesProductTagFilter(it.tag, 'rental')).length;
    const sale = items.filter((it) => matchesProductTagFilter(it.tag, 'sale')).length;
    const both = items.filter((it) => matchesProductTagFilter(it.tag, 'both')).length;
    return {
      all: items.length,
      rental,
      sale,
      both,
      unknown: items.length - rental - sale - both,
    };
  }, [items]);

  // Tổng hợp danh sách danh mục duy nhất từ dữ liệu sản phẩm thực tế kèm số lượng từng nhóm.
  const categoryOptions = useMemo(() => {
    const map = new Map();
    items.forEach((i) => {
      if (i.category) {
        map.set(i.category, (map.get(i.category) || 0) + 1);
      }
    });

    const list = [{ name: 'ALL', label: 'Tất cả danh mục', count: items.length }];
    map.forEach((count, name) => {
      list.push({ name, label: name, count });
    });
    return list;
  }, [items]);

  // Lọc danh sách sản phẩm tức thì trên client theo từ khóa (deferredSearch), danh mục, loại hình và trạng thái định giá.
  const filteredItems = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return items.filter((it) => {
      const matchSearch =
        !query ||
        it.name.toLowerCase().includes(query) ||
        it.code.toLowerCase().includes(query) ||
        it.brand.toLowerCase().includes(query);
      const matchCategory =
        selectedCategory === 'ALL' || it.category === selectedCategory;
      const matchTag = matchesProductTagFilter(it.tag, tagFilter);
      const matchPricing =
        pricingFilter === 'all' ||
        (pricingFilter === 'unset' ? !it.isSetPrice : it.isSetPrice);

      return matchSearch && matchCategory && matchTag && matchPricing;
    });
  }, [items, deferredSearch, selectedCategory, tagFilter, pricingFilter]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(filteredItems.length / pageSize)),
    [filteredItems.length, pageSize]
  );

  // Kẹp chỉ số trang hiện tại không vượt quá tổng số trang sau khi đổi bộ lọc.
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  // Tính toán KPI động (trung bình chỉ tính trên các mẫu có giá thuê / tiền cọc > 0)
  const kpiStats = useMemo(() => computePricingKpis(items), [items]);

  /**
   * [UC-14] Mở hộp thoại chỉnh sửa giá cho một sản phẩm:
   * - Suy ngược tỷ lệ % thuê và % tiền cọc từ giá hiện tại so với salePrice (mặc định 10% thuê và 50% cọc nếu chưa có);
   *   giới hạn % cọc khởi tạo tối đa 100% giá trị trang phục.
   * - Giữ nguyên mức rentalPricePerDay/deposit đang lưu nếu > 0, ngược lại tự tính theo công thức tỷ lệ %.
   */
  const handleOpenEdit = useCallback((it) => {
    setEditingItem(it);
    setModalError('');
    setSaveSuccess(false);

    const tagKey = String(it.tag || '').trim().toLowerCase();
    const isSaleOnly = tagKey === 'sale';
    const sale = Number(it.salePrice || 0);
    const currentRental = Number(it.rentalPricePerDay || 0);
    const currentDep = Number(it.deposit || 0);

    if (isSaleOnly) {
      setEditForm({
        salePrice: sale > 0 ? sale : '',
        rentalPercent: 0,
        rentalPricePerDay: 0,
        depositPercent: 0,
        deposit: 0,
      });
      return;
    }

    // Tính % ban đầu dựa trên giá trị mặt hàng, hoặc giữ mốc mặc định (10% thuê / 50% cọc) khi chưa thiết lập.
    let initRentalPct = 10;
    if (sale > 0) {
      if (currentRental > 0) {
        initRentalPct = Math.min(100, Math.round((currentRental / sale) * 100));
      } else if (it.isSetPrice) {
        initRentalPct = 0;
      }
    }

    let initDepositPct = 50;
    if (sale > 0) {
      if (currentDep > 0) {
        // Trần tiền cọc tối đa bằng 100% giá trị trang phục.
        initDepositPct = Math.min(100, Math.round((currentDep / sale) * 100));
      } else if (it.isSetPrice) {
        // Bảo lưu mức cọc 0% nếu sản phẩm đã định giá trước đó không thu cọc.
        initDepositPct = 0;
      }
    }

    const calculatedRental = calculateRentalPrice(sale, initRentalPct);
    const calculatedDeposit = calculateDeposit(sale, initDepositPct);
    const showZeroSalePrice = tagKey === 'rental' && (it.isSetPrice || currentRental > 0 || currentDep > 0);

    setEditForm({
      salePrice: sale > 0 ? sale : (showZeroSalePrice ? 0 : ''),
      rentalPercent: initRentalPct,
      rentalPricePerDay: currentRental > 0 ? currentRental : calculatedRental,
      depositPercent: initDepositPct,
      deposit: it.isSetPrice ? currentDep : (currentDep > 0 ? currentDep : calculatedDeposit),
    });
  }, []);

  /**
   * [UC-14] Đóng hộp thoại chỉnh sửa giá và xóa thông báo lỗi/thành công (chặn đóng khi đang gửi API).
   */
  const closeEditModal = useCallback(() => {
    if (!submitting) {
      setEditingItem(null);
      setModalError('');
      setSaveSuccess(false);
    }
  }, [submitting]);

  /**
   * [UC-14] Xử lý khi Owner thay đổi Giá trị trang phục / Giá bán trong modal:
   * - Đảm bảo giá trị không âm và tự động tính lại đồng thời cả Giá thuê/ngày và Tiền cọc theo % đang chọn.
   */
  const handleSalePriceChange = useCallback((val) => {
    const parsed = val === '' ? '' : Number(val);
    const newPrice = parsed === '' ? '' : (Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
    setEditForm((prev) => {
      const isSaleOnly = String(editingItem?.tag || '').trim().toLowerCase() === 'sale';
      if (isSaleOnly) {
        return {
          ...prev,
          salePrice: newPrice,
          rentalPricePerDay: 0,
          deposit: 0,
        };
      }
      const autoRental = calculateRentalPrice(newPrice, prev.rentalPercent);
      const autoDeposit = calculateDeposit(newPrice, prev.depositPercent);
      return {
        ...prev,
        salePrice: newPrice,
        rentalPricePerDay: autoRental,
        deposit: autoDeposit,
      };
    });
  }, [editingItem?.tag]);

  /**
   * [UC-14] Xử lý khi Shop Owner nhập % giá thuê mỗi ngày hoặc chọn mốc gợi ý nhanh (kẹp trong 0..100%)
   * và tính lại rentalPricePerDay theo Giá trị trang phục hiện tại.
   */
  const handleRentalPercentChange = useCallback((val) => {
    const p = clampPercent(val, 100);
    setEditForm((prev) => {
      const autoRental = calculateRentalPrice(prev.salePrice, p);
      return {
        ...prev,
        rentalPercent: p,
        rentalPricePerDay: autoRental,
      };
    });
  }, []);

  /**
   * [UC-14] Xử lý khi Shop Owner nhập % tiền cọc bảo đảm hoặc chọn mốc gợi ý nhanh (tối đa 100%)
   * và tính lại deposit theo Giá trị trang phục hiện tại.
   */
  const handleDepositPercentChange = useCallback((val) => {
    const p = clampPercent(val, 100);
    setEditForm((prev) => {
      const autoDeposit = calculateDeposit(prev.salePrice, p);
      return {
        ...prev,
        depositPercent: p,
        deposit: autoDeposit,
      };
    });
  }, []);

  /**
   * [UC-14] Nhập tay trực tiếp Giá thuê mỗi ngày (VND) khi sản phẩm thuần thuê có salePrice = 0.
   */
  const handleManualRentalPriceChange = useCallback((val) => {
    const parsed = val === '' ? '' : Number(val);
    const nextRent = parsed === '' ? '' : (Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
    setEditForm((prev) => ({
      ...prev,
      rentalPricePerDay: nextRent,
    }));
  }, []);

  /**
   * [UC-14] Nhập tay trực tiếp Tiền cọc (VND) khi sản phẩm thuần thuê có salePrice = 0.
   */
  const handleManualDepositChange = useCallback((val) => {
    const parsed = val === '' ? '' : Number(val);
    const nextDeposit = parsed === '' ? '' : (Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
    setEditForm((prev) => ({
      ...prev,
      deposit: nextDeposit,
    }));
  }, []);

  // Bí danh gắn vào nút gợi ý nhanh % thuê và % tiền cọc trên PricingEditModal.
  const handleQuickRentalPercent = handleRentalPercentChange;
  const handleQuickDepositPercent = handleDepositPercentChange;

  /**
   * [UC-14] Kiểm tra hợp lệ và gửi yêu cầu lưu Giá bán / Giá thuê/ngày / Tiền cọc lên máy chủ.
   * - Kiểm tra không âm, trần cọc <= 100% giá bán (nếu sale > 0), và đủ giá theo tag.
   * - Gọi API: PATCH /api/products/:id/pricing (productService.updatePricing).
   * - Bước tiếp theo: Cập nhật đồng bộ phần tử tương ứng trong danh sách items, hiện thông báo thành công
   *   và tự động đóng modal sau 700ms.
   */
  const handleSavePrice = async (e) => {
    e.preventDefault();
    if (!editingItem) return;

    setModalError('');
    const check = validatePricingSubmission({
      tag: editingItem.tag,
      salePrice: editForm.salePrice,
      rentalPricePerDay: editForm.rentalPricePerDay,
      deposit: editForm.deposit,
    });
    if (!check.valid) {
      setModalError(check.error);
      return;
    }

    const { salePrice: sale, rentalPricePerDay: rent, deposit: dep } = check.values;

    setSubmitting(true);
    try {
      await productService.updatePricing(editingItem.id, {
        salePrice: sale,
        rentalPricePerDay: rent,
        deposit: dep,
      });

      // Cập nhật state cục bộ ngay sau khi API thành công (không cần tải lại toàn bộ danh sách).
      setItems((prevItems) =>
        prevItems.map((it) => {
          if (it.id === editingItem.id) {
            return {
              ...it,
              salePrice: sale,
              rentalPricePerDay: rent,
              deposit: dep,
              updatedAt: new Date().toISOString(),
              isSetPrice: true,
              priceSetAt: new Date().toISOString(),
              missingPrices: [],
            };
          }
          return it;
        })
      );

      setSaveSuccess(true);
      // Hiển thị thông báo thành công 700ms trước khi đóng modal.
      setTimeout(() => {
        setEditingItem(null);
        setSaveSuccess(false);
      }, 700);
    } catch (err) {
      console.error('Lỗi cập nhật bảng giá:', err);
      const resMsg = err.response?.data?.message;
      setModalError(
        resMsg || 'Không thể lưu bảng giá. Vui lòng kiểm tra quyền Shop Owner và kết nối mạng.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return {
    items,
    loading,
    errorMsg,
    search,
    setSearch,
    selectedCategory,
    setSelectedCategory,
    categoryOptions,
    filteredItems,
    paginatedItems,
    page: safePage,
    setPage,
    pageSize,
    setPageSize,
    totalPages,
    kpiStats,
    pricingFilter,
    setPricingFilter,
    pricingCounts,
    tagFilter,
    setTagFilter,
    tagCounts,
    resetFilters,
    fetchProducts,
    // Modal
    editingItem,
    editForm,
    submitting,
    saveSuccess,
    modalError,
    handleOpenEdit,
    closeEditModal,
    handleSalePriceChange,
    handleRentalPercentChange,
    handleQuickRentalPercent,
    handleDepositPercentChange,
    handleQuickDepositPercent,
    handleManualRentalPriceChange,
    handleManualDepositChange,
    handleSavePrice,
  };
}
