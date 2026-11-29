import { activeVariants, matchVariant, variantStock, variantPricing, selectionImages, variantSelectable } from '../../services/cart/productSelection';
import { formatLocalDate, parseDateOnly, calculateRentalDays } from '../../services/cart/cartCalculations';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import {
  Loader2,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Home,
  Heart,
  Star,
  ShieldCheck,
  Info,
  Award,
  Ruler,
  Calendar,
  Truck,
  MapPin,
  Navigation,
  ChevronDown,
  Check,
  ShoppingBag,
  ShoppingCart,
  Camera,
  MessageCircle,
  FileText,
  Sparkles,
  Calculator,
  X,
  Package,
  Image as ImageIcon,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import productService from '../../services/productService';
import chatApi from '../../services/chatApi';
import { useAuth } from '../../context/AuthContext';
import { useCartStore, isValidObjectId } from '../../stores/useCartStore';
import { ORDER_TYPES } from '../../services/cart/cartTypes';
import { getUserLocation } from '../../utils/userLocation';
import { calculateHaversineDistanceKm, formatDistanceLabel } from '../../utils/geoUtils';
import { PROVINCE_DEFAULT_COORDS } from '../owner/branches/utils/branchConstants';
import { getProductReviews, checkReviewEligibility } from '../../services/reviewApi';
import ProductReviewModal from '../../components/customer/ProductReviewModal';
import '../../styles/ProductDetail.css';

export default function ProductDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  // State Management
  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [similarProducts, setSimilarProducts] = useState([]);

  // User Interactive Choices
  const [selectedImgIndex, setSelectedImgIndex] = useState(0);
  const [selectedSize, setSelectedSize] = useState('');
  const [selectedColor, setSelectedColor] = useState('');
  const [rentalDuration, setRentalDuration] = useState(1); // 3, 5, 7 days
  const [quantity, setQuantity] = useState(1);
  const [startDate, setStartDate] = useState(() => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    return formatLocalDate(tomorrow);
  });
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 2);
    return formatLocalDate(d);
  });
  const [activeTab, setActiveTab] = useState('desc'); // 'desc' | 'size' | 'policy' | 'reviews'
  const [showAiModal, setShowAiModal] = useState(false);
  const [toast, setToast] = useState(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [userLoc, setUserLoc] = useState(() => getUserLocation());

  useEffect(() => {
    const onLocChange = () => setUserLoc(getUserLocation());
    window.addEventListener('userLocationChanged', onLocChange);
    return () => window.removeEventListener('userLocationChanged', onLocChange);
  }, []);

  // AI Measurements Form
  const [aiChest, setAiChest] = useState('');
  const [aiWaist, setAiWaist] = useState('');
  const [aiHips, setAiHips] = useState('');
  const [aiSuggestedSize, setAiSuggestedSize] = useState(null);

  // Favorites state
  const [reviewsList, setReviewsList] = useState([]);
  const [reviewStats, setReviewStats] = useState({ averageRating: 0, totalReviews: 0, starCounts: {} });
  const [selectedStarFilter, setSelectedStarFilter] = useState(0);
  const [isReviewsLoading, setIsReviewsLoading] = useState(false);
  const [eligibleReviewOrders, setEligibleReviewOrders] = useState([]);
  const [isDetailReviewModalOpen, setIsDetailReviewModalOpen] = useState(false);

  const fetchReviewsData = useCallback(async () => {
    if (!id) return;
    setIsReviewsLoading(true);
    try {
      const res = await getProductReviews(id, selectedStarFilter ? { star: selectedStarFilter } : {});
      if (res?.data) {
        setReviewsList(res.data);
      }
      if (res?.stats) {
        setReviewStats(res.stats);
      }
    } catch (err) {
      console.error('Failed to load reviews:', err);
    } finally {
      setIsReviewsLoading(false);
    }
  }, [id, selectedStarFilter]);

  useEffect(() => {
    fetchReviewsData();
  }, [fetchReviewsData]);

  useEffect(() => {
    if (user && id) {
      checkReviewEligibility(id)
        .then((res) => {
          if (res?.canReview && res?.eligibleOrders?.length > 0) {
            setEligibleReviewOrders(res.eligibleOrders);
          } else {
            setEligibleReviewOrders([]);
          }
        })
        .catch(() => setEligibleReviewOrders([]));
    }
  }, [user, id]);
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = localStorage.getItem('vestora_favorites');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const showToast = (message) => {
    setToast(message);
    setTimeout(() => setToast(null), 3000);
  };

  // 1. Fetch Product Detail from Backend
  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setErrorMsg(null);
    setProduct(null);

    const loadProduct = async () => {
      try {
        let currentItem = null;

        if (id) {
          const res = await productService.getProductById(id);
          if (res && res.success && res.data) {
            currentItem = res.data;
          } else if (res && res.data) {
            currentItem = res.data;
          }
        }

        if (isMounted) {
          if (currentItem) {
            setProduct(currentItem);
            const firstVariant = activeVariants(currentItem)[0];
            setSelectedSize(firstVariant?.size || '');
            setSelectedColor(firstVariant?.color || '');
            setSelectedBranchId('');
            setQuantity(1);
            setSelectedImgIndex(0);
          } else {
            setErrorMsg('Không tìm thấy thông tin sản phẩm trên máy chủ.');
          }
        }
      } catch (err) {
        if (isMounted) {
          console.error('Lỗi tải sản phẩm chi tiết:', err);
          setErrorMsg(err.message || 'Lỗi kết nối máy chủ.');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadProduct();

    return () => {
      isMounted = false;
    };
  }, [id]);

  // 2. Fetch Similar Products
  useEffect(() => {
    let isMounted = true;
    productService
      .getProducts({ limit: 5 })
      .then((res) => {
        if (isMounted && res?.data) {
          // Lọc bỏ sản phẩm hiện tại nếu trùng
          const filtered = res.data.filter((p) => String(p._id) !== String(id));
          setSimilarProducts(filtered.slice(0, 5));
        }
      })
      .catch((err) => console.warn('Lỗi tải sản phẩm tương tự:', err));

    return () => {
      isMounted = false;
    };
  }, [id]);

  // Format currency
  const formatVND = (amount) => {
    if (!amount) return '0đ';
    return new Intl.NumberFormat('vi-VN').format(amount) + 'đ';
  };

  // Toggle Favorite
  const isFavorited = product ? favorites.includes(product._id || product.productCode) : false;
  const toggleFavorite = (e) => {
    e.preventDefault();
    if (!product) return;
    const targetId = product._id || product.productCode;
    const updated = isFavorited
      ? favorites.filter((fid) => fid !== targetId)
      : [...favorites, targetId];
    setFavorites(updated);
    try {
      localStorage.setItem('vestora_favorites', JSON.stringify(updated));
      window.dispatchEvent(new Event('favoritesUpdated'));
    } catch { }
    showToast(isFavorited ? 'Đã xóa khỏi danh sách yêu thích' : 'Đã thêm vào yêu thích!');
  };

  // Normalized product details
  const images = useMemo(() => {
    return selectionImages(product, selectedSize, selectedColor);
  }, [product, selectedSize, selectedColor]);

  // Thư viện ảnh đổi theo màu: không để chỉ số ảnh vượt độ dài thư viện mới (TASK-007).
  useEffect(() => {
    if (selectedImgIndex >= images.length && selectedImgIndex !== 0) setSelectedImgIndex(0);
  }, [images, selectedImgIndex]);

  // Phân loại tag sản phẩm: 'sale' | 'rental' | 'both'
  const productTag = useMemo(() => {
    if (!product) return 'rental';
    if (product.tag === 'both') return 'both';
    if (product.tag === 'sale') return 'sale';
    if (product.tag === 'rental') return 'rental';
    const hasRental = Boolean(
      Number(product.rentalPricePerDay) > 0 ||
      Number(product.rentalPricePer3Days) > 0 ||
      Boolean(product.rentalPricing)
    );
    const hasSale = Boolean(Number(product.salePrice) > 0);
    if (hasRental && hasSale) return 'both';
    if (hasSale && !hasRental) return 'sale';
    return 'rental';
  }, [product]);

  const canRent = productTag === 'rental' || productTag === 'both';
  const canBuy = productTag === 'sale' || productTag === 'both';

  // Mode giao dịch được chọn: 'rental' hoặc 'sale'
  const [selectedMode, setSelectedMode] = useState('rental');

  useEffect(() => {
    if (!product) return;
    if (productTag === 'sale' || (!canRent && canBuy)) {
      setSelectedMode('sale');
    } else {
      setSelectedMode('rental');
    }
  }, [product, productTag, canRent, canBuy]);

  const isRental = selectedMode === 'rental';

  const matchedVariant = useMemo(() => matchVariant(product, selectedSize, selectedColor), [product, selectedSize, selectedColor]);
  const pricing = variantPricing(product, matchedVariant);
  const rentalPricePerDay = pricing.rentalPricePerDay;
  const currentPrice = isRental ? rentalPricePerDay : pricing.salePrice;
  const depositAmount = isRental ? pricing.deposit : 0;
  const hasValidPrice = Number.isFinite(currentPrice) && currentPrice > 0 && Number.isFinite(depositAmount) && depositAmount >= 0;

  // Giới hạn ngày nhận đồ: Chặn ngày quá khứ, tối đa trước 60 ngày
  const todayStr = useMemo(() => {
    const today = new Date();
    return formatLocalDate(today);
  }, []);

  const maxDateStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 60);
    return formatLocalDate(d);
  }, []);

  // Format ngày nhận đồ
  const startDateFormatted = useMemo(() => {
    if (!startDate) return '';
    const date = parseDateOnly(startDate);
    return date.toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }, [startDate]);

  // Calculate End Date
  const endDateFormatted = useMemo(() => {
    const target = dueDate || (() => {
      if (!startDate) return '';
      const date = parseDateOnly(startDate);
      date.setDate(date.getDate() + (rentalDuration || 1));
      return formatLocalDate(date);
    })();
    if (!target) return '';
    const date = new Date(target);
    return date.toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }, [dueDate, startDate, rentalDuration]);

  // Đổi ngày nhận đồ: tự động dời ngày trả đồ tương ứng
  const handleStartDateChange = (newStart) => {
    setStartDate(newStart);
    if (newStart) {
      const d = parseDateOnly(newStart);
      d.setDate(d.getDate() + (rentalDuration || 1));
      setDueDate(formatLocalDate(d));
    }
  };

  // Đổi ngày trả đồ (Thuê đến ngày bao nhiêu): tự động tính số ngày thuê
  const handleDueDateChange = (newDue) => {
    setDueDate(newDue);
    if (startDate && newDue) {
      const diffDays = calculateRentalDays(startDate, newDue);
      setRentalDuration(diffDays);
    }
  };

  // Phím tắt chọn thời hạn thuê
  const handleSelectDuration = (days) => {
    setRentalDuration(days);
    if (startDate) {
      const d = parseDateOnly(startDate);
      d.setDate(d.getDate() + days);
      setDueDate(formatLocalDate(d));
    }
  };

  // Phím tắt chọn nhanh ngày nhận
  const setQuickDate = (daysAhead) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    const newStart = formatLocalDate(d);
    setStartDate(newStart);
    const end = parseDateOnly(newStart);
    end.setDate(end.getDate() + (rentalDuration || 1));
    setDueDate(formatLocalDate(end));
  };

  // Sắp xếp chi nhánh ưu tiên theo khoảng cách gần vị trí người dùng nhất (bỏ kho tổng)
  const sortedBranches = useMemo(() => {
    let rawBranches = Array.isArray(product?.branches) ? product.branches : [];

    // Bỏ kho tổng, chỉ lấy ở các chi nhánh (store / showroom)
    rawBranches = rawBranches.filter((b) => {
      const name = String(b.name || '').toLowerCase();
      const type = String(b.type || '').toLowerCase();
      return (
        type !== 'warehouse' &&
        !name.includes('kho tổng') &&
        !name.includes('kho tong') &&
        !name.includes('kho trung tâm')
      );
    });

    if (rawBranches.length === 0) return [];

    const resolveCoords = (address = '', city = '') => {
      const text = `${city} ${address}`.toLowerCase();
      if (
        text.includes('hồ chí minh') ||
        text.includes('ho chi minh') ||
        text.includes('tphcm') ||
        text.includes('tp.hcm') ||
        text.includes('sài gòn') ||
        text.includes('quận 1') ||
        text.includes('quan 1')
      ) {
        return { lat: 10.776889, lng: 106.700806 };
      }
      if (text.includes('hà nội') || text.includes('ha noi')) {
        return { lat: 21.028511, lng: 105.854167 };
      }
      if (text.includes('đà nẵng') || text.includes('da nang')) {
        return { lat: 16.054407, lng: 108.202167 };
      }
      if (text.includes('hải phòng') || text.includes('hai phong')) {
        return { lat: 20.844912, lng: 106.688084 };
      }
      if (text.includes('cần thơ') || text.includes('can tho')) {
        return { lat: 10.045162, lng: 105.746857 };
      }
      if (PROVINCE_DEFAULT_COORDS) {
        for (const [prov, coords] of Object.entries(PROVINCE_DEFAULT_COORDS)) {
          if (text.includes(prov.toLowerCase())) {
            return { lat: coords.lat, lng: coords.lng };
          }
        }
      }
      return null;
    };

    const withDistance = rawBranches.map((b) => {
      let lat = b.latitude;
      let lng = b.longitude;
      if (lat == null || lng == null) {
        const resolved = resolveCoords(b.address, b.city);
        if (resolved) {
          lat = resolved.lat;
          lng = resolved.lng;
        }
      }

      let distanceKm = null;
      if (userLoc?.latitude != null && userLoc?.longitude != null && lat != null && lng != null) {
        distanceKm = calculateHaversineDistanceKm(userLoc.latitude, userLoc.longitude, lat, lng);
      }

      return {
        ...b,
        distanceKm,
      };
    });

    // Ưu tiên chi nhánh gần với vị trí của người dùng nhất
    return withDistance.sort((a, b) => {
      if (a.distanceKm == null && b.distanceKm == null) return 0;
      if (a.distanceKm == null) return 1;
      if (b.distanceKm == null) return -1;
      return a.distanceKm - b.distanceKm;
    });
  }, [
    product?.branches,
    product?.branchAddress,
    product?.branchName,
    product?.quantity,
    product?.shopId,
    userLoc,
  ]);

  // Tự động chọn chi nhánh gần nhất khi danh sách chi nhánh sẵn sàng
  useEffect(() => {
    if (sortedBranches.length > 0 && !selectedBranchId) {
      setSelectedBranchId(String(sortedBranches[0].locationId || sortedBranches[0].name));
    }
  }, [sortedBranches, selectedBranchId]);

  const currentSelectedBranch = useMemo(() => {
    if (!sortedBranches.length) return null;
    return (
      sortedBranches.find((b) => String(b.locationId || b.name) === String(selectedBranchId)) ||
      sortedBranches[0]
    );
  }, [sortedBranches, selectedBranchId]);

  // TASK-011: nút màu/size mờ khi biến thể có nhưng khả dụng = 0 tại chi nhánh đang chọn (số từ InventoryBalance).
  const branchLocationId = currentSelectedBranch?.locationId || '';
  const colorOptions = [...new Set(activeVariants(product).map(v => v.color || ''))].map(name => ({
    name,
    available: activeVariants(product).some(v => String(v.color || '').trim().toLowerCase() === String(name).trim().toLowerCase() && variantSelectable(product, v, branchLocationId)),
  }));
  const sizeOptions = [...new Set(activeVariants(product).filter(v => String(v.color || '').trim().toLowerCase() === String(selectedColor).trim().toLowerCase()).map(v => v.size || ''))].map(name => ({
    name, available: variantSelectable(product, matchVariant(product, name, selectedColor), branchLocationId),
  }));
  const availableStock = variantStock(currentSelectedBranch, matchedVariant?._id);
  const isOutOfStock = availableStock === null || availableStock <= 0;
  const canAdd = Boolean(matchedVariant && currentSelectedBranch?.locationId && !isOutOfStock && hasValidPrice);

  // Handle Add to Cart
  const handleAddToCart = () => {
    if (!product) return false;
    try {
      if (!canAdd) {
        showToast('Vui lòng chọn biến thể, chi nhánh có hàng và giá hợp lệ.', 'warning');
        return false;
      }

      if (!matchedVariant || !matchedVariant._id || !isValidObjectId(matchedVariant._id)) {
        showToast('Vui lòng chọn đầy đủ kích thước và màu sắc khả dụng.', 'warning');
        return false;
      }

      const qtyToAdd = Math.max(1, Number(quantity) || 1);
      if (qtyToAdd > availableStock) {
        showToast(`Số lượng chọn vượt quá số lượng còn lại trong kho (${availableStock} sản phẩm).`, 'warning');
        return false;
      }

      const isRentalItem = Boolean(isRental);
      let calculatedDueDate = '';
      if (isRentalItem && startDate) {
        const d = parseDateOnly(startDate);
        d.setDate(d.getDate() + (rentalDuration || 1));
        calculatedDueDate = formatLocalDate(d);
      }

      const resolvedVariantId = String(matchedVariant._id);
      const resolvedSku = matchedVariant?.sku || product.productCode || product.sku || '';

      const validBranchLocationId =
        currentSelectedBranch?.locationId && isValidObjectId(currentSelectedBranch.locationId)
          ? String(currentSelectedBranch.locationId)
          : currentSelectedBranch?._id && isValidObjectId(currentSelectedBranch._id)
            ? String(currentSelectedBranch._id)
            : null;

      const cartItem = {
        productId: String(product._id || product.productCode || 'prod-default'),
        variantId: resolvedVariantId,
        sku: resolvedSku,
        name: String(product.name || 'Sản phẩm thời trang'),
        size: matchedVariant?.size || selectedSize || 'F',
        color: matchedVariant?.color || (Array.isArray(product.colors) && product.colors[0]) || 'Mặc định',
        thumbnailImage: images[0] || product.image || '',
        orderType: isRentalItem ? ORDER_TYPES.RENTAL : ORDER_TYPES.SALE,
        quantity: qtyToAdd,
        availableStock,
        rentalPricePerDay: isRentalItem ? rentalPricePerDay : 0,
        depositAmount: isRentalItem ? depositAmount : 0,
        startDate: isRentalItem ? startDate : '',
        dueDate: isRentalItem ? (dueDate || calculatedDueDate) : '',
        rentalDays: isRentalItem ? (rentalDuration || 1) : 0,
        salePrice: !isRentalItem ? currentPrice : 0,
        selectedBranch: validBranchLocationId
          ? {
            locationId: validBranchLocationId,
            name: currentSelectedBranch?.name || 'Chi nhánh',
            address: currentSelectedBranch?.address || '',
          }
          : null,
      };

      const result = useCartStore.getState().addItem(cartItem);
      if (result && !result.success) {
        showToast(result.errorMessage || result.error || 'Không thể thêm sản phẩm vào giỏ hàng.', 'error');
        return false;
      }

      useCartStore.getState().openCart();
      showToast('Đã thêm sản phẩm vào giỏ hàng thành công!', 'success');
      return true;
    } catch {
      showToast('Đã xảy ra lỗi khi thêm vào giỏ hàng!', 'error');
      return false;
    }
  };

  // Handle Rent / Buy Now
  const handleRentNow = () => {
    const success = handleAddToCart();
    if (success) {
      navigate('/cart');
    }
  };

  // Handle Chat with Shop (Brand Manager)
  const handleChatWithShop = async () => {
    if (!user) {
      showToast('Vui lòng đăng nhập để nhắn tin tư vấn với Shop!', 'info');
      navigate(`/login?returnUrl=${encodeURIComponent(window.location.pathname)}`);
      return;
    }

    try {
      const branchLabel = currentSelectedBranch?.name
        ? `cơ sở ${currentSelectedBranch.name}`
        : 'Shop';
      showToast(`Đang kết nối với ${branchLabel}...`, 'info');
      let targetShopId = null;
      if (currentSelectedBranch?.shopId) {
        targetShopId =
          typeof currentSelectedBranch.shopId === 'object'
            ? currentSelectedBranch.shopId._id
            : currentSelectedBranch.shopId;
      }
      if (!targetShopId && product?.shopId) {
        if (typeof product.shopId === 'object' && product.shopId._id) {
          targetShopId = product.shopId._id;
        } else if (typeof product.shopId === 'string' && product.shopId.length === 24) {
          targetShopId = product.shopId;
        }
      }
      const res = await chatApi.getOrCreateConversation({
        productId: product?._id,
        shopId: targetShopId,
        branchId: currentSelectedBranch?.locationId,
        branchName: currentSelectedBranch?.name,
      });

      if (res?.conversation?._id) {
        navigate(`/chat/${res.conversation._id}`);
      } else {
        showToast('Không thể tạo cuộc trò chuyện với Shop. Vui lòng thử lại sau!', 'error');
      }
    } catch (err) {
      console.error('Lỗi mở chat tư vấn:', err);
      if (err.response?.status === 401 || err.status === 401) {
        showToast('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại!', 'error');
        navigate(`/login?returnUrl=${encodeURIComponent(window.location.pathname)}`);
        return;
      }
      showToast(err.message || 'Không thể kết nối tư vấn với Shop', 'error');
    }
  };

  // AI Size Calculation
  const handleCalculateAiSize = (e) => {
    e.preventDefault();
    const c = Number(aiChest);
    const w = Number(aiWaist);
    const h = Number(aiHips);

    if (!c || !w || !h) {
      showToast('Vui lòng nhập đầy đủ số đo Ngực, Eo, Mông!');
      return;
    }

    let recommended = 'M';
    if (w < 64 && c < 84) recommended = 'XS';
    else if (w <= 68 && c <= 88) recommended = 'S';
    else if (w <= 74 && c <= 94) recommended = 'M';
    else if (w <= 80 && c <= 100) recommended = 'L';
    else recommended = 'XL';

    setAiSuggestedSize(recommended);
    setSelectedSize(recommended);
  };

  if (loading) {
    return (
      <div className="product-detail-page-container">
        <Navbar />
        <div style={{ maxWidth: '1280px', margin: '60px auto', padding: '0 32px', textAlign: 'center' }}>
          <Loader2 size={36} color="#C5A880" style={{ animation: 'spin 1s linear infinite', margin: '0 auto 16px auto', display: 'block' }} />
          <p style={{ color: '#71717a' }}>Đang nạp thông tin chi tiết sản phẩm từ máy chủ...</p>
        </div>
        <Footer />
      </div>
    );
  }

  if (errorMsg || !product) {
    return (
      <div className="product-detail-page-container">
        <Navbar />
        <div style={{ maxWidth: '600px', margin: '60px auto', padding: '40px 24px', textAlign: 'center', background: '#fafafa', borderRadius: '16px' }}>
          <AlertTriangle size={40} color="#dc2626" style={{ margin: '0 auto 16px auto', display: 'block' }} />
          <h2 style={{ fontSize: '20px', fontWeight: 700, marginBottom: '8px' }}>Không tìm thấy sản phẩm</h2>
          <p style={{ color: '#71717a', marginBottom: '24px' }}>{errorMsg || 'Sản phẩm có thể đã ngừng cung cấp hoặc không tồn tại.'}</p>
          <Link to="/catalog" className="pdetail-btn-rent-now" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 8, padding: '0 28px' }}>
            <ArrowLeft size={16} /> Quay lại bộ sưu tập
          </Link>
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div className="product-detail-page-container">
      <Navbar />

      {/* Toast Alert */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: '24px',
            right: '24px',
            background: '#18181b',
            color: '#ffffff',
            padding: '12px 22px',
            borderRadius: '999px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
            zIndex: 10000,
            fontSize: '13.5px',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <CheckCircle2 size={16} color="#22c55e" />
          {toast}
        </div>
      )}

      {/* 1. Breadcrumb Bar */}
      <div className="pdetail-breadcrumb-bar">
        <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Home size={14} /> Trang chủ
        </Link>
        <span className="pdetail-breadcrumb-separator">&gt;</span>
        <Link to={`/catalog?type=${productTag === 'sale' ? 'sale' : 'rental'}`}>
          {productTag === 'sale' ? 'Mua sản phẩm' : productTag === 'both' ? 'Thuê & Mua' : 'Cho thuê'}
        </Link>
        <span className="pdetail-breadcrumb-separator">&gt;</span>
        <span className="pdetail-breadcrumb-current">
          {product.categoryName || (Array.isArray(product.category) ? product.category[0] : 'Đầm dạ hội')}
        </span>
      </div>

      {/* 2. Main 2-Column Product Layout */}
      <div className="pdetail-main-layout">
        {/* LEFT COLUMN: Gallery */}
        <div className="pdetail-gallery-column">
          <div className="pdetail-main-stage">
            {/* Top-Left Badge */}
            <div className={`pdetail-badge-top-left badge-${productTag === 'sale' ? 'sale' : productTag === 'both' ? 'both' : 'rental'}`}>
              {productTag === 'sale' ? (
                <ShoppingBag size={13} color="#b45309" />
              ) : (
                <Sparkles size={13} color={productTag === 'both' ? '#6d28d9' : '#C5A880'} />
              )}
              <span>
                {productTag === 'sale'
                  ? 'Mua sản phẩm'
                  : productTag === 'both'
                    ? 'Thuê & Mua'
                    : 'Cho thuê'}
              </span>
            </div>

            {/* Top-Right Favorite Button */}
            <button
              className={`pdetail-heart-top-right ${isFavorited ? 'favorited' : ''}`}
              onClick={toggleFavorite}
              title={isFavorited ? 'Bỏ thích' : 'Yêu thích'}
              aria-label="Thêm vào yêu thích"
            >
              <Heart size={18} fill={isFavorited ? '#e11d48' : 'none'} color={isFavorited ? '#e11d48' : '#171717'} />
            </button>

            {/* Bottom-Right Counter */}
            <div className="pdetail-counter-bottom-right">
              {images.length > 0 ? `${selectedImgIndex + 1}/${images.length}` : '1/1'}
            </div>

            {/* Main Stage Image */}
            {images.length > 0 && images[selectedImgIndex] ? (
              <img
                src={images[selectedImgIndex]}
                alt={product.name}
                className="pdetail-main-image"
                onError={(e) => {
                  e.target.style.display = 'none';
                  const fallback = e.target.parentElement.querySelector('.pdetail-no-image-box');
                  if (fallback) fallback.style.display = 'flex';
                }}
              />
            ) : null}

            <div
              className="pdetail-no-image-box"
              style={{ display: images.length > 0 && images[selectedImgIndex] ? 'none' : 'flex' }}
            >
              <Sparkles size={24} color="#C5A880" />
              <span>Hình ảnh trang phục đang cập nhật</span>
            </div>
          </div>

          {/* Thumbnails Reel (4 thumbnails) */}
          <div className="pdetail-thumbnails-row">
            {images.slice(0, 4).map((imgUrl, idx) => (
              <div
                key={idx}
                className={`pdetail-thumb-item ${selectedImgIndex === idx ? 'active' : ''}`}
                onClick={() => setSelectedImgIndex(idx)}
              >
                {imgUrl ? (
                  <img src={imgUrl} alt={`Góc nhìn ${idx + 1}`} />
                ) : (
                  <div className="pdetail-thumb-placeholder">
                    <Sparkles size={14} color="#C5A880" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* RIGHT COLUMN: Info & Booking Modules */}
        <div className="pdetail-info-column">
          {/* Product Title */}
          <h1 className="pdetail-title">{product.name}</h1>

          {/* Meta Line */}
          <div className="pdetail-meta-row">
            <span>SKU: {product.sku || product.productCode || 'VST-DH-001'}</span>
            <span className="pdetail-meta-divider">|</span>
            <div className="pdetail-meta-rating">
              <Star
                size={14}
                fill={(reviewStats.totalReviews > 0 ? reviewStats.averageRating : 0) > 0 ? '#F59E0B' : 'transparent'}
                color="#F59E0B"
              />
              <span>{reviewStats.totalReviews > 0 ? reviewStats.averageRating : 0}</span>
              <span style={{ color: '#71717a', fontWeight: 400 }}>
                ({reviewStats.totalReviews || 0} đánh giá)
              </span>
            </div>
          </div>

          {/* Transaction Mode Switcher when product supports both Renting & Buying */}
          {canRent && canBuy && (
            <div
              className="pdetail-mode-switch"
              style={{
                display: 'flex',
                gap: '8px',
                background: '#F4F4F5',
                padding: '4px',
                borderRadius: '10px',
                marginBottom: '16px',
                border: '1px solid #E4E4E7',
              }}
            >
              <button
                type="button"
                onClick={() => setSelectedMode('rental')}
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  border: 'none',
                  borderRadius: '7px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  background: selectedMode === 'rental' ? '#171717' : 'transparent',
                  color: selectedMode === 'rental' ? '#FAF9F6' : '#71717A',
                  boxShadow: selectedMode === 'rental' ? '0 2px 6px rgba(0,0,0,0.1)' : 'none',
                  transition: 'all 0.2s ease',
                }}
              >
                <Sparkles size={14} color={selectedMode === 'rental' ? '#C5A880' : 'currentColor'} />
                <span>Cho thuê</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedMode('sale')}
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  border: 'none',
                  borderRadius: '7px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  background: selectedMode === 'sale' ? '#171717' : 'transparent',
                  color: selectedMode === 'sale' ? '#FAF9F6' : '#71717A',
                  boxShadow: selectedMode === 'sale' ? '0 2px 6px rgba(0,0,0,0.1)' : 'none',
                  transition: 'all 0.2s ease',
                }}
              >
                <ShoppingBag size={14} color={selectedMode === 'sale' ? '#C5A880' : 'currentColor'} />
                <span>Mua sản phẩm</span>
              </button>
            </div>
          )}

          {/* Pricing Box - Tuyệt đối không còn hiển thị số 0 dư thừa */}
          <div className="pdetail-pricing-box">
            <div className="pdetail-pricing-main-row">
              <div className="pdetail-price-left">
                <span className="pdetail-price-main">{formatVND(currentPrice)}</span>
                {isRental ? (
                  <span className="pdetail-price-unit">/ ngày</span>
                ) : (
                  <span className="pdetail-price-unit" style={{ color: '#059669', fontWeight: 600 }}>
                    (Giá sở hữu)
                  </span>
                )}
              </div>

              {isRental && depositAmount > 0 ? (
                <div className="pdetail-deposit-right">
                  <ShieldCheck size={14} color="#C5A880" />
                  <span>Đặt cọc hoàn trả:</span>
                  <span className="pdetail-deposit-amount">{formatVND(depositAmount)}</span>
                </div>
              ) : null}
            </div>

            <div className="pdetail-pricing-note">
              {isRental ? (
                <Info size={14} color="#a1a1aa" style={{ flexShrink: 0 }} />
              ) : (
                <Award size={14} color="#059669" style={{ flexShrink: 0 }} />
              )}
              <span>
                {isRental
                  ? 'Tiền cọc được hoàn trả 100% sau khi bạn trả đồ và hệ thống kiểm tra tình trạng sản phẩm.'
                  : 'Sản phẩm mua bán chính hãng, kiểm định IFAB, bảo vệ quyền lợi người mua 100%.'}
              </span>
            </div>
          </div>

          <div className="pdetail-section-group">
            <span className="pdetail-section-title">Chọn màu sắc</span>
            <div className="pdetail-size-buttons-row">
              {colorOptions.map(({ name: color, available }) => <button key={color} type="button"
                disabled={!available}
                title={available ? `Chọn màu ${color || 'Mặc định'}` : 'Hết hàng'}
                className={`pdetail-size-btn ${selectedColor === color ? 'active' : ''}`}
                onClick={() => { setSelectedColor(color); setSelectedSize(''); setQuantity(1); setSelectedImgIndex(0); }}>{color || 'Mặc định'}</button>)}
            </div>
          </div>
          {/* Size Selection */}
          <div className="pdetail-section-group">
            <div className="pdetail-section-header">
              <span className="pdetail-section-title">
                <Sparkles size={14} color="#C5A880" /> Chọn kích thước (Size)
              </span>
              <button className="pdetail-ai-size-btn" onClick={() => setShowAiModal(true)}>
                <Ruler size={13} /> Gợi ý chọn size theo số đo &gt;
              </button>
            </div>

            <div className="pdetail-size-buttons-row">
              {sizeOptions.map((sz) => (
                <button
                  key={sz.name}
                  disabled={!sz.available}
                  className={`pdetail-size-btn ${selectedSize === sz.name ? 'active' : ''}`}
                  onClick={() => { setSelectedSize(sz.name); setQuantity(1); setSelectedImgIndex(0); }}
                  title={sz.available ? `Chọn size ${sz.name}` : 'Hết hàng'}
                >
                  {sz.name}
                </button>
              ))}
            </div>
          </div>

          {/* Quantity & Delivery */}
          <div className="pdetail-qty-date-container">
            <div className="pdetail-qty-date-row">
              {/* Stepper */}
              <div className="pdetail-stepper">
                <button
                  className="pdetail-stepper-btn"
                  disabled={quantity <= 1 || isOutOfStock}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  aria-label="Giảm số lượng"
                >
                  -
                </button>
                <span className="pdetail-stepper-value">{isOutOfStock ? 0 : quantity}</span>
                <button
                  className="pdetail-stepper-btn"
                  disabled={quantity >= Math.min(99, availableStock ?? 0) || isOutOfStock}
                  onClick={() => setQuantity((q) => Math.min(99, availableStock, q + 1))}
                  aria-label="Tăng số lượng"
                >
                  +
                </button>
              </div>

              {/* Delivery / Date Picker Input */}
              {isRental ? (
                <div className="pdetail-shipping-badge" style={{ color: '#9c7148', borderColor: '#E5E0D8' }}>
                  <Calendar size={14} color="#9c7148" />
                  <span>Chọn ngày thuê ở lịch bên dưới</span>
                </div>
              ) : (
                <div className="pdetail-shipping-badge">
                  <Truck size={14} />
                  <span>Giao hàng toàn quốc (1 - 3 ngày)</span>
                </div>
              )}

              {/* Stock Indicator */}
              <div className="pdetail-stock-indicator">
                <span className={`pdetail-stock-dot ${isOutOfStock ? 'out-of-stock' : ''}`}></span>
                <span>
                  {availableStock === null ? 'Chưa xác định tồn kho' : !isOutOfStock
                    ? `Còn hàng (${availableStock} sản phẩm)`
                    : 'Hết hàng'}
                </span>
              </div>
            </div>

            {/* Quick date select chips (Chỉ cho thuê) */}
            {/* Chi nhánh có sẵn hàng (Dạng Select dropdown, ưu tiên gần nhất) */}
            {sortedBranches.length > 0 && (
              <div
                className="pdetail-branch-select-box"
                style={{
                  marginTop: '14px',
                  marginBottom: '16px',
                  padding: '14px 16px',
                  background: '#f8fafc',
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: '8px',
                    gap: '8px',
                  }}
                >
                  <label
                    htmlFor="pdetail-branch-select"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontWeight: '600',
                      color: '#1e293b',
                      fontSize: '13.5px',
                    }}
                  >
                    <MapPin size={15} color="#e11d48" />
                    <span>Chi nhánh có sẵn hàng ({sortedBranches.length}):</span>
                  </label>
                  {userLoc?.shortCity && sortedBranches.length > 1 && (
                    <span
                      style={{
                        fontSize: '11.5px',
                        color: '#0284c7',
                        background: '#e0f2fe',
                        padding: '2px 8px',
                        borderRadius: '999px',
                        fontWeight: '500',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <Navigation size={12} style={{ marginRight: '4px' }} />
                      Ưu tiên theo khoảng cách ({userLoc.shortCity})
                    </span>
                  )}
                </div>

                {/* Dropdown Select */}
                <div style={{ position: 'relative', marginBottom: '10px' }}>
                  <select
                    id="pdetail-branch-select"
                    value={selectedBranchId || ''}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 36px 10px 12px',
                      borderRadius: '8px',
                      border: '1.5px solid #cbd5e1',
                      background: '#ffffff',
                      fontSize: '13.5px',
                      fontWeight: '500',
                      color: '#0f172a',
                      appearance: 'none',
                      cursor: 'pointer',
                      outline: 'none',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                    }}
                  >
                    {sortedBranches.map((b) => {
                      const distText =
                        b.distanceKm != null
                          ? ` (~${formatDistanceLabel(b.distanceKm)})`
                          : '';
                      return (
                        <option
                          key={b.locationId || b.name}
                          value={String(b.locationId || b.name)}
                        >
                          {b.name} — Còn {variantStock(b, matchedVariant?._id) ?? 'chưa xác định'} cái{distText}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown
                    size={14}
                    style={{
                      position: 'absolute',
                      right: '14px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      pointerEvents: 'none',
                      color: '#64748b',
                    }}
                  />
                </div>

                {/* Chi tiết chi nhánh đang chọn */}
                {currentSelectedBranch && (
                  <div
                    style={{
                      background: '#ffffff',
                      borderRadius: '8px',
                      padding: '10px 12px',
                      border: '1px solid #e2e8f0',
                      fontSize: '12.5px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: '4px',
                      }}
                    >
                      <strong style={{ color: '#0f172a', fontSize: '13px' }}>
                        {currentSelectedBranch.name}
                      </strong>
                      <span
                        style={{
                          color: '#059669',
                          fontWeight: '700',
                          background: '#ecfdf5',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          fontSize: '11.5px',
                        }}
                      >
                        Sẵn có {availableStock ?? 'chưa xác định'} cái
                      </span>
                    </div>
                    <div
                      style={{
                        color: '#64748b',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '6px',
                        lineHeight: 1.4,
                      }}
                    >
                      <MapPin
                        size={13}
                        style={{ color: '#94a3b8', marginTop: '2px', flexShrink: 0 }}
                      />
                      <span>{currentSelectedBranch.address || 'Địa chỉ đang cập nhật'}</span>
                    </div>
                    {currentSelectedBranch.distanceKm != null && (
                      <div
                        style={{
                          marginTop: '6px',
                          color: '#0369a1',
                          fontSize: '11.5px',
                          fontWeight: '500',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                        }}
                      >
                        <Navigation size={12} />
                        <span>
                          Khoảng cách: <strong>{formatDistanceLabel(currentSelectedBranch.distanceKm)}</strong>
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {isRental ? (
              <div
                className="pdetail-rental-dates-wrapper"
                style={{
                  marginTop: '16px',
                  marginBottom: '16px',
                  background: '#FBF9F5',
                  border: '1px solid #E5E0D8',
                  borderRadius: '12px',
                  padding: '16px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '14px',
                  }}
                >
                  <div
                    style={{
                      fontWeight: 700,
                      fontSize: '13.5px',
                      color: '#171717',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <Calendar size={15} color="#C5A880" />
                    <span>Thời gian thuê trang phục</span>
                  </div>
                  <span
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: '#C5A880',
                      background: 'rgba(197, 168, 128, 0.15)',
                      padding: '3px 10px',
                      borderRadius: '12px',
                    }}
                  >
                    {rentalDuration} ngày thuê
                  </span>
                </div>

                {/* 2 Ô chọn ngày: Ngày nhận đồ & Thuê đến ngày (Ngày trả) */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '12px',
                    marginBottom: '14px',
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        color: '#64748B',
                        marginBottom: '5px',
                      }}
                    >
                      Ngày nhận trang phục:
                    </label>
                    <input
                      type="date"
                      className="pdetail-date-picker-input"
                      value={startDate}
                      min={todayStr}
                      max={maxDateStr}
                      onChange={(e) => handleStartDateChange(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        border: '1px solid #CBD5E1',
                        borderRadius: '8px',
                        fontSize: '13px',
                        fontWeight: 600,
                        color: '#1E293B',
                        background: '#FFFFFF',
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '11.5px',
                        fontWeight: 700,
                        color: '#C5A880',
                        marginBottom: '5px',
                      }}
                    >
                      Thuê đến ngày (Ngày trả đồ):
                    </label>
                    <input
                      type="date"
                      className="pdetail-date-picker-input"
                      value={dueDate}
                      min={startDate || todayStr}
                      onChange={(e) => handleDueDateChange(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        border: '1.5px solid #C5A880',
                        borderRadius: '8px',
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#171717',
                        background: '#FFFFFF',
                        outline: 'none',
                        boxShadow: '0 1px 3px rgba(197, 168, 128, 0.2)',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                {/* Chọn nhanh thời gian thuê */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    marginBottom: '14px',
                  }}
                >
                  <span style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 500 }}>
                    Chọn nhanh:
                  </span>
                  {[
                    { label: '1 Ngày', days: 1 },
                    { label: '3 Ngày (Ưa chuộng)', days: 3 },
                    { label: '5 Ngày', days: 5 },
                    { label: '7 Ngày (Tuần lễ)', days: 7 },
                  ].map((chip) => (
                    <button
                      key={chip.days}
                      type="button"
                      onClick={() => handleSelectDuration(chip.days)}
                      style={{
                        padding: '4px 11px',
                        borderRadius: '16px',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        border:
                          rentalDuration === chip.days
                            ? '1.5px solid #C5A880'
                            : '1px solid #CBD5E1',
                        background: rentalDuration === chip.days ? '#171717' : '#FFFFFF',
                        color: rentalDuration === chip.days ? '#C5A880' : '#475569',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                {/* Gợi ý ngày nhận */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    marginBottom: '14px',
                    fontSize: '11.5px',
                  }}
                >
                  <span style={{ color: '#64748B', fontWeight: 500 }}>Gợi ý nhận đồ:</span>
                  <button
                    type="button"
                    onClick={() => setQuickDate(0)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: startDate === todayStr ? '#C5A880' : '#64748B',
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      padding: 0,
                      fontWeight: startDate === todayStr ? 700 : 500,
                    }}
                  >
                    Hôm nay (Giao gấp 2h)
                  </button>
                  <span style={{ color: '#CBD5E1' }}>•</span>
                  <button
                    type="button"
                    onClick={() => setQuickDate(1)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#64748B',
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    Ngày mai
                  </button>
                  <span style={{ color: '#CBD5E1' }}>•</span>
                  <button
                    type="button"
                    onClick={() => setQuickDate(3)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#64748B',
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    Cuối tuần này
                  </button>
                </div>

                {/* Rental Timeline hiển thị ngày nhận & ngày trả */}
                <div className="pdetail-rental-timeline">
                  <div className="pdetail-timeline-item">
                    <Truck size={16} color="#C5A880" />
                    <div>
                      <span className="timeline-title">Ngày nhận đồ:</span>
                      <strong>{startDateFormatted}</strong>
                    </div>
                  </div>
                  <div className="pdetail-timeline-divider">
                    <span>{rentalDuration} ngày</span>
                    <ArrowRight size={13} />
                  </div>
                  <div className="pdetail-timeline-item">
                    <Package size={16} color="#171717" />
                    <div>
                      <span className="timeline-title">Ngày trả đồ:</span>
                      <strong>{endDateFormatted}</strong>
                    </div>
                  </div>
                  <div className="pdetail-timeline-status">
                    <CheckCircle2 size={13} color="#059669" />
                    <span>Lịch trống sẵn sàng</span>
                  </div>
                </div>

                {/* Tạm tính chi phí */}
                <div
                  style={{
                    marginTop: '12px',
                    paddingTop: '10px',
                    borderTop: '1px dashed #E2E8F0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: '12px',
                    color: '#64748B',
                  }}
                >
                  <span>Tạm tính phí thuê ({rentalDuration} ngày):</span>
                  <strong style={{ fontSize: '14px', color: '#171717', fontWeight: 700 }}>
                    {formatVND(rentalPricePerDay * rentalDuration)}
                  </strong>
                </div>
              </div>
            ) : null}
          </div>

          {/* AI Virtual Try-On Dual Buttons: Ảnh & Video - Chỉ hiển thị khi sản phẩm hỗ trợ thử đồ AI */}
          {product.aiTryOn !== false && (
            <div className="pdetail-tryon-dual-row">
              <button
                type="button"
                className="pdetail-btn-tryon-photo"
                onClick={() =>
                  navigate(
                    `/try-on/photo?productId=${encodeURIComponent(
                      product._id || product.productCode
                    )}`
                  )
                }
                title="Ướm thử trang phục lên ảnh cá nhân hoặc người mẫu chuẩn"
              >
                <ImageIcon size={16} />
                <span>Thử đồ bằng ảnh (AI)</span>
              </button>

              <button
                type="button"
                className="pdetail-btn-tryon-video"
                onClick={() =>
                  navigate(
                    `/try-on/webcam?${new URLSearchParams({
                      product: product._id || product.productCode,
                      image: images[selectedImgIndex] || images[0] || '',
                      color: selectedColor,
                    }).toString()}`
                  )
                }
                title="Thử đồ thời gian thực trực tiếp qua Webcam"
              >
                <Camera size={16} />
                <span>Thử đồ qua video</span>
              </button>
            </div>
          )}

          {/* Commercial Action Buttons Row: Thuê ngay & Giỏ hàng */}
          <div className="pdetail-actions-row-dual">
            <button
              className="pdetail-btn-rent-now"
              onClick={handleRentNow}
              disabled={!canAdd}
              style={{
                opacity: !canAdd ? 0.55 : 1,
                cursor: !canAdd ? 'not-allowed' : 'pointer',
              }}
              title={
                isOutOfStock
                  ? 'Sản phẩm hiện đang tạm hết hàng tại chi nhánh này'
                  : !matchedVariant
                    ? 'Vui lòng chọn kích thước và màu sắc khả dụng'
                    : ''
              }
            >
              {isRental ? <Sparkles size={16} /> : <ShoppingBag size={16} />}
              <span>{isOutOfStock ? 'Hết hàng' : isRental ? 'Thuê ngay' : 'Mua ngay'}</span>
              <ArrowRight size={14} />
            </button>

            <button
              className="pdetail-btn-add-cart"
              onClick={handleAddToCart}
              disabled={!canAdd}
              style={{
                opacity: !canAdd ? 0.55 : 1,
                cursor: !canAdd ? 'not-allowed' : 'pointer',
              }}
              title={
                isOutOfStock
                  ? 'Sản phẩm hiện đang tạm hết hàng tại chi nhánh này'
                  : !matchedVariant
                    ? 'Vui lòng chọn kích thước và màu sắc khả dụng'
                    : ''
              }
            >
              <ShoppingCart size={16} />
              <span>Thêm vào giỏ hàng</span>
            </button>
          </div>

          {/* Full-width Chat with Shop Button */}
          <button
            type="button"
            className="pdetail-btn-chat-shop"
            onClick={handleChatWithShop}
            title={
              currentSelectedBranch?.name
                ? `Nhắn tin tư vấn với cơ sở ${currentSelectedBranch.name}`
                : 'Nhắn tin tư vấn với Shop'
            }
          >
            <MessageCircle size={16} />
            <span>
              {currentSelectedBranch?.name
                ? `Nhắn tin tư vấn (${currentSelectedBranch.name})`
                : 'Nhắn tin tư vấn với Shop'}
            </span>
          </button>
        </div>
      </div>

      {/* 3. Lower Section: Tabs & Content Grid */}
      <div className="pdetail-tabs-section">
        {/* Tab Headers */}
        <div className="pdetail-tabs-header-bar">
          <button
            className={`pdetail-tab-btn ${activeTab === 'desc' ? 'active' : ''}`}
            onClick={() => setActiveTab('desc')}
          >
            <FileText size={14} /> Mô tả sản phẩm
          </button>
          <button
            className={`pdetail-tab-btn ${activeTab === 'size' ? 'active' : ''}`}
            onClick={() => setActiveTab('size')}
          >
            <Ruler size={14} /> Bảng size
          </button>
          <button
            className={`pdetail-tab-btn ${activeTab === 'policy' ? 'active' : ''}`}
            onClick={() => setActiveTab('policy')}
          >
            <ShieldCheck size={14} /> {isRental ? 'Chính sách thuê' : 'Chính sách mua hàng'}
          </button>
          <button
            className={`pdetail-tab-btn ${activeTab === 'reviews' ? 'active' : ''}`}
            onClick={() => setActiveTab('reviews')}
          >
            <Star size={14} /> Đánh giá
          </button>
        </div>

        {/* Tab 1 Content: 3 Columns matching mockup */}
        {activeTab === 'desc' && (
          <div className="pdetail-tabs-content-grid">
            {/* Col 1: Mô tả chi tiết */}
            <div className="pdetail-desc-box">
              <p className="pdetail-desc-paragraph">
                {product.description ||
                  'Chiếc đầm dạ hội lụa satin cao cấp với thiết kế xếp nếp tinh tế, tôn lên bờ vai và vòng eo quyến rũ, phù hợp cho các buổi tiệc sang trọng, sự kiện quan trọng.'}
              </p>

              <ul className="pdetail-desc-bullets">
                <li className="pdetail-bullet-item">
                  <span className="pdetail-bullet-check">
                    <Check size={13} color="#059669" />
                  </span>
                  <span><strong>Chất liệu:</strong> {product.material || 'Lụa Satin cao cấp'}</span>
                </li>
                <li className="pdetail-bullet-item">
                  <span className="pdetail-bullet-check">
                    <Check size={13} color="#059669" />
                  </span>
                  <span><strong>Màu sắc:</strong> {product.colors && product.colors.length > 0 ? product.colors.join(', ') : 'Đỏ mận sang trọng'}</span>
                </li>
                <li className="pdetail-bullet-item">
                  <span className="pdetail-bullet-check">
                    <Check size={13} color="#059669" />
                  </span>
                  <span><strong>Thiết kế:</strong> Xếp nếp vai, form ôm tôn dáng</span>
                </li>
              </ul>
            </div>

            {/* Col 2: Chính sách thuê / mua hàng */}
            <div className="pdetail-policy-box">
              <div className="pdetail-policy-title">
                <ShieldCheck size={15} color="#C5A880" /> {isRental ? 'Chính sách thuê' : 'Chính sách mua hàng'}
              </div>
              <ul className="pdetail-policy-bullets">
                {isRental ? (
                  <>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Tiền cọc sẽ được hoàn trả sau khi trả đồ và kiểm tra tình trạng.</span>
                    </li>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Vui lòng giữ gìn trang phục, tránh làm rách hoặc bám bẩn vĩnh viễn.</span>
                    </li>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Phí bồi thường nếu làm hỏng hoặc mất đồ theo quy định niêm yết.</span>
                    </li>
                  </>
                ) : (
                  <>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Cam kết 100% trang phục chính hãng, đã qua kiểm định IFAB.</span>
                    </li>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Được đồng kiểm trang phục khi nhận hàng trước khi thanh toán.</span>
                    </li>
                    <li className="pdetail-policy-item">
                      <Check size={13} className="pdetail-policy-check" color="#059669" />
                      <span>Bảo vệ quyền lợi người mua, hoàn tiền 100% nếu sản phẩm không đúng mô tả.</span>
                    </li>
                  </>
                )}
              </ul>
            </div>

            {/* Col 3: Promo Card */}
            <div className="pdetail-promo-card">
              <div className="pdetail-promo-content">
                <div className="pdetail-promo-badge">
                  <Sparkles size={13} />
                  <span>Thuê đồ thời trang</span>
                </div>
                <h4 className="pdetail-promo-title">Dễ dàng hơn với VESTORA</h4>
                <p className="pdetail-promo-subtext">Thử ngay hôm nay, tỏa sáng theo cách của bạn!</p>
                <Link to="/catalog" className="pdetail-promo-link-btn">
                  Khám phá thêm <ArrowRight size={13} />
                </Link>
              </div>

              {/* Decorative Mannequin SVG */}
              <svg
                className="pdetail-promo-mannequin-decor"
                viewBox="0 0 100 150"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M50 15 C45 25 35 30 35 45 C35 60 42 70 42 90 L38 120 L62 120 L58 90 C58 70 65 60 65 45 C65 30 55 25 50 15 Z"
                  stroke="#c084fc"
                  strokeWidth="2.5"
                  fill="none"
                />
                <circle cx="50" cy="12" r="5" stroke="#c084fc" strokeWidth="2" />
                <line x1="50" y1="120" x2="50" y2="145" stroke="#c084fc" strokeWidth="3" />
                <line x1="35" y1="145" x2="65" y2="145" stroke="#c084fc" strokeWidth="3" />
                <circle cx="48" cy="38" r="1.5" fill="#c084fc" />
                <circle cx="52" cy="46" r="1.5" fill="#c084fc" />
                <circle cx="50" cy="54" r="1.5" fill="#c084fc" />
              </svg>
            </div>
          </div>
        )}

        {/* Tab 2: Size Chart */}
        {activeTab === 'size' && (
          <div style={{ background: '#faf9f7', borderRadius: '14px', padding: '24px', border: '1px solid #ebe8e1' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '16px' }}>Bảng số đo tiêu chuẩn (cm)</h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13.5px', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid #e4e4e7', color: '#71717a' }}>
                    <th style={{ padding: '10px 14px' }}>Size</th>
                    <th style={{ padding: '10px 14px' }}>Vòng Ngực</th>
                    <th style={{ padding: '10px 14px' }}>Vòng Eo</th>
                    <th style={{ padding: '10px 14px' }}>Vòng Mông</th>
                    <th style={{ padding: '10px 14px' }}>Chiều cao gợi ý</th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ borderBottom: '1px solid #e4e4e7' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>XS</td>
                    <td style={{ padding: '10px 14px' }}>78 - 82</td>
                    <td style={{ padding: '10px 14px' }}>58 - 62</td>
                    <td style={{ padding: '10px 14px' }}>84 - 88</td>
                    <td style={{ padding: '10px 14px' }}>1m50 - 1m58</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid #e4e4e7' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>S</td>
                    <td style={{ padding: '10px 14px' }}>82 - 86</td>
                    <td style={{ padding: '10px 14px' }}>62 - 66</td>
                    <td style={{ padding: '10px 14px' }}>88 - 92</td>
                    <td style={{ padding: '10px 14px' }}>1m55 - 1m62</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid #e4e4e7' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>M</td>
                    <td style={{ padding: '10px 14px' }}>86 - 90</td>
                    <td style={{ padding: '10px 14px' }}>66 - 70</td>
                    <td style={{ padding: '10px 14px' }}>92 - 96</td>
                    <td style={{ padding: '10px 14px' }}>1m58 - 1m68</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid #e4e4e7' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>L</td>
                    <td style={{ padding: '10px 14px' }}>90 - 94</td>
                    <td style={{ padding: '10px 14px' }}>70 - 76</td>
                    <td style={{ padding: '10px 14px' }}>96 - 100</td>
                    <td style={{ padding: '10px 14px' }}>1m62 - 1m72</td>
                  </tr>
                  <tr>
                    <td style={{ padding: '10px 14px', fontWeight: 700 }}>XL</td>
                    <td style={{ padding: '10px 14px' }}>94 - 100</td>
                    <td style={{ padding: '10px 14px' }}>76 - 82</td>
                    <td style={{ padding: '10px 14px' }}>100 - 106</td>
                    <td style={{ padding: '10px 14px' }}>1m65 - 1m75</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 3: Policy */}
        {activeTab === 'policy' && (
          <div style={{ background: '#faf9f7', borderRadius: '14px', padding: '24px', border: '1px solid #ebe8e1', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 700, margin: 0 }}>
              {isRental ? 'Quy chuẩn giặt hấp & Hoàn trả tiền cọc' : 'Chính sách mua bán & Bảo vệ người mua'}
            </h3>
            {isRental ? (
              <>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  1. <strong>Kiểm duyệt chất lượng:</strong> Mọi trang phục trước khi giao đều được giặt hấp theo tiêu chuẩn y tế, khử trùng bằng tia UV và kiểm tra từng đường kim mũi chỉ.
                </p>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  2. <strong>Hoàn cọc tự động:</strong> Khi bạn trả đồ về showroom hoặc cho shipper, bộ phận kiểm định sẽ kiểm tra và hoàn lại 100% tiền cọc vào tài khoản của bạn trong vòng 2-4 giờ làm việc.
                </p>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  3. <strong>Bảo hiểm rủi ro nhỏ:</strong> VESTORA hỗ trợ xử lý miễn phí các vết bẩn sinh hoạt thông thường (vết nước ngọt, bụi đường). Quý khách không cần tự giặt trang phục trước khi trả.
                </p>
              </>
            ) : (
              <>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  1. <strong>Kiểm định chính hãng 100%:</strong> Sản phẩm được thẩm định nguồn gốc xuất xứ, độ bền vải và đường may bởi chuyên viên thời trang VESTORA.
                </p>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  2. <strong>Thanh toán tiện lợi & an toàn:</strong> Giao dịch thanh toán trực tuyến nhanh chóng, bảo mật qua cổng PayOS hoặc trừ trực tiếp từ Ví thời trang VESTORA.
                </p>
                <p style={{ fontSize: '14px', color: '#52525b', lineHeight: 1.6, margin: 0 }}>
                  3. <strong>Đồng kiểm & Đổi trả trong 48h:</strong> Quý khách được quyền kiểm tra hàng trước khi nhận, đổi trả hoặc hoàn tiền 100% nếu sản phẩm có lỗi sai khác so với hình ảnh mô tả.
                </p>
              </>
            )}
          </div>
        )}

        {/* Tab 4: Reviews (Đánh giá thực tế từ khách hàng đã thuê/mua) */}
        {activeTab === 'reviews' && (
          <div style={{ background: '#faf9f7', borderRadius: '14px', padding: '24px', border: '1px solid #ebe8e1' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px', marginBottom: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                <div style={{ fontSize: '36px', fontWeight: 700, color: '#18181b' }}>
                  {reviewStats.totalReviews > 0 ? reviewStats.averageRating : 0}
                </div>
                <div>
                  <div style={{ color: '#f59e0b', fontSize: '16px', display: 'flex', gap: '2px' }}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <Star
                        key={s}
                        size={16}
                        fill={reviewStats.totalReviews > 0 && Math.round(reviewStats.averageRating) >= s ? '#f59e0b' : 'transparent'}
                        color="#f59e0b"
                      />
                    ))}
                  </div>
                  <div style={{ fontSize: '12.5px', color: '#71717a', marginTop: '2px' }}>
                    Dựa trên {reviewStats.totalReviews || 0} lượt đánh giá thực tế
                  </div>
                </div>
              </div>

              {/* Nút viết đánh giá nếu khách hàng đã từng mua hoặc thuê sản phẩm này */}
              {eligibleReviewOrders.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsDetailReviewModalOpen(true)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: '#0f172a',
                    color: '#ffffff',
                    border: 'none',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <Star size={14} fill="#f59e0b" color="#f59e0b" />
                  <span>Đánh giá từ đơn hàng của bạn</span>
                </button>
              )}
            </div>

            {/* Bộ lọc theo số sao */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '18px' }}>
              {[0, 5, 4, 3, 2, 1].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSelectedStarFilter(s)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: '20px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: selectedStarFilter === s ? '1px solid #0f172a' : '1px solid #e4e4e7',
                    background: selectedStarFilter === s ? '#0f172a' : '#ffffff',
                    color: selectedStarFilter === s ? '#ffffff' : '#3f3f46',
                    transition: 'all 0.15s',
                  }}
                >
                  {s === 0 ? 'Tất cả' : `${s} sao (${reviewStats.starCounts?.[s] || 0})`}
                </button>
              ))}
            </div>

            {/* Danh sách Đánh giá */}
            {isReviewsLoading ? (
              <div style={{ textAlign: 'center', padding: '24px', color: '#71717a', fontSize: '13px' }}>
                <Loader2 className="animate-spin" size={20} style={{ margin: '0 auto 8px' }} />
                Đang tải đánh giá sản phẩm...
              </div>
            ) : reviewsList.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {reviewsList.map((rev) => {
                  const custName =
                    rev.customerId?.FullName ||
                    rev.customerId?.fullName ||
                    rev.customerId?.name ||
                    rev.customerId?.Name ||
                    (rev.customerId?.Email ? rev.customerId.Email.split('@')[0] : null) ||
                    'Khách hàng VESTORA';
                  const dateStr = rev.createdAt ? new Date(rev.createdAt).toLocaleDateString('vi-VN') : '';

                  return (
                    <div key={rev._id} style={{ borderTop: '1px solid #e4e4e7', paddingTop: '14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontWeight: 700, fontSize: '13.5px', color: '#18181b' }}>{custName}</span>
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#059669',
                              background: '#ecfdf5',
                              padding: '2px 7px',
                              borderRadius: '4px',
                            }}
                          >
                            ✓ {rev.orderType === 'rental' ? 'Đã thuê trang phục' : 'Đã mua hàng'}
                          </span>
                        </div>
                        <span style={{ fontSize: '12px', color: '#a1a1aa' }}>{dateStr}</span>
                      </div>

                      <div style={{ color: '#f59e0b', fontSize: '12px', marginBottom: '6px', display: 'flex', gap: '2px' }}>
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            size={13}
                            fill={rev.rating >= s ? '#f59e0b' : 'transparent'}
                            color="#f59e0b"
                          />
                        ))}
                      </div>

                      <p style={{ fontSize: '13.5px', color: '#3f3f46', margin: 0, lineHeight: 1.5 }}>
                        {rev.comment}
                      </p>

                      {/* Phản hồi từ Showroom */}
                      {rev.reply?.content && (
                        <div
                          style={{
                            marginTop: '10px',
                            padding: '10px 14px',
                            background: '#f4f4f5',
                            borderRadius: '8px',
                            borderLeft: '3px solid #c59b27',
                            fontSize: '12.5px',
                            color: '#27272a',
                          }}
                        >
                          <div style={{ fontWeight: 700, marginBottom: '2px', color: '#96723d' }}>
                            Phản hồi từ VESTORA:
                          </div>
                          <div>{rev.reply.content}</div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: '30px 20px', color: '#71717a' }}>
                <Package size={28} color="#a1a1aa" style={{ margin: '0 auto 8px', display: 'block' }} />
                <div style={{ fontSize: '14px', fontWeight: 600, color: '#27272a', marginBottom: '4px' }}>
                  Chưa có đánh giá nào cho sản phẩm này
                </div>
                <div style={{ fontSize: '12.5px' }}>
                  Chỉ những khách hàng đã thuê hoặc mua sản phẩm thành công mới có thể gửi đánh giá.
                </div>
              </div>
            )}

            {/* Modal đánh giá tại trang chi tiết sản phẩm nếu khách có đơn đủ điều kiện */}
            {isDetailReviewModalOpen && eligibleReviewOrders.length > 0 && (
              <ProductReviewModal
                isOpen={isDetailReviewModalOpen}
                onClose={() => setIsDetailReviewModalOpen(false)}
                order={{ _id: eligibleReviewOrders[0].orderId, orderCode: eligibleReviewOrders[0].orderCode }}
                orderType={eligibleReviewOrders[0].orderType}
                initialProduct={product}
                allProducts={[product]}
                onSuccess={() => {
                  fetchReviewsData();
                  setEligibleReviewOrders((prev) => prev.slice(1));
                }}
              />
            )}
          </div>
        )}
      </div>

      {/* 4. Bottom Section: Similar Products */}
      {similarProducts.length > 0 && (
        <div className="pdetail-similar-section">
          <div className="pdetail-similar-header">
            <h3 className="pdetail-similar-title">
              <Sparkles size={16} color="#C5A880" /> Sản phẩm tương tự
            </h3>
            <Link to="/catalog" className="pdetail-similar-more-link">
              Xem thêm <ArrowRight size={13} />
            </Link>
          </div>

          <div className="pdetail-similar-grid-5cols">
            {similarProducts.map((item) => {
              const itemPrice = item.rentalPricePer3Days || (item.rentalPricePerDay ? item.rentalPricePerDay * 3 : item.salePrice || 0);
              const itemImg = item.images && item.images.length > 0 ? item.images[0] : item.image || '';

              return (
                <Link
                  key={item._id || item.productCode}
                  to={`/product/${item._id || item.productCode}`}
                  className="modern-product-card"
                  onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                >
                  <div className="card-media-box">
                    <span
                      className={`product-type-badge ${item.tag === 'sale'
                        ? 'badge-sale'
                        : item.tag === 'both'
                          ? 'badge-both'
                          : 'badge-rental'
                        }`}
                      style={{ position: 'absolute', top: 8, left: 8, zIndex: 2 }}
                    >
                      {item.tag === 'sale'
                        ? 'Mua sản phẩm'
                        : item.tag === 'both'
                          ? 'Thuê & Mua'
                          : 'Cho thuê'}
                    </span>

                    {itemImg ? (
                      <img src={itemImg} alt={item.name} className="product-card-img" />
                    ) : (
                      <div className="product-card-placeholder-box">
                        <Sparkles size={24} color="#CBD5E1" />
                      </div>
                    )}
                  </div>

                  <div className="card-info-box">
                    <h4 className="card-product-name" title={item.name}>
                      {item.name}
                    </h4>

                    <div className="card-pricing-line">
                      <span className="price-main">{formatVND(itemPrice)}</span>
                      {item.tag !== 'sale' && <span className="price-unit">/ 3 ngày</span>}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. AI Size Consultant Modal */}
      {showAiModal && (
        <div className="pdetail-modal-overlay" onClick={() => setShowAiModal(false)}>
          <div className="pdetail-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="pdetail-modal-header">
              <h3 className="pdetail-modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Ruler size={18} color="#6e3eb3" /> Gợi ý kích cỡ chuẩn theo số đo
              </h3>
              <button className="pdetail-modal-close-btn" onClick={() => setShowAiModal(false)} aria-label="Đóng">
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: '13.5px', color: '#71717a', margin: 0, lineHeight: 1.5 }}>
              Nhập 3 chỉ số cơ thể của bạn (cm) để hệ thống tự động đối chiếu bảng size chuẩn và gợi ý kích cỡ vừa vặn nhất:
            </p>

            <form onSubmit={handleCalculateAiSize} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="pdetail-input-group">
                <label>Vòng 1 - Ngực (cm)</label>
                <input
                  type="number"
                  placeholder="Ví dụ: 86"
                  value={aiChest}
                  onChange={(e) => setAiChest(e.target.value)}
                  required
                />
              </div>

              <div className="pdetail-input-group">
                <label>Vòng 2 - Eo (cm)</label>
                <input
                  type="number"
                  placeholder="Ví dụ: 66"
                  value={aiWaist}
                  onChange={(e) => setAiWaist(e.target.value)}
                  required
                />
              </div>

              <div className="pdetail-input-group">
                <label>Vòng 3 - Mông (cm)</label>
                <input
                  type="number"
                  placeholder="Ví dụ: 92"
                  value={aiHips}
                  onChange={(e) => setAiHips(e.target.value)}
                  required
                />
              </div>

              {aiSuggestedSize && (
                <div
                  style={{
                    background: '#f5f0fb',
                    border: '1.5px solid #dfd1ef',
                    borderRadius: '12px',
                    padding: '12px',
                    textAlign: 'center',
                    marginTop: '6px',
                  }}
                >
                  <span style={{ fontSize: '12px', color: '#6e3eb3', fontWeight: 600 }}>KÍCH CỠ GỢI Ý HOÀN HẢO CHO BẠN:</span>
                  <div style={{ fontSize: '24px', fontWeight: 800, color: '#4a1d96', margin: '4px 0' }}>
                    SIZE {aiSuggestedSize}
                  </div>
                  <span style={{ fontSize: '11.5px', color: '#71717a' }}>
                    Đã tự động chọn Size {aiSuggestedSize} vào đơn thuê của bạn.
                  </span>
                </div>
              )}

              <button
                type="submit"
                className="pdetail-btn-rent-now"
                style={{ width: '100%', marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                <Calculator size={16} /> Tính kích cỡ phù hợp
              </button>
            </form>
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}
