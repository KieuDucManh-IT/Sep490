import { useWishlistStore } from '../../stores/useWishlistStore';
import {
  activeVariants,
  matchVariant,
  variantStock,
  variantPricing,
  selectionImages,
  variantSelectable,
} from '../../services/cart/productSelection';
import {
  formatLocalDate,
  parseDateOnly,
  calculateRentalDays,
  validateRentalDates,
  calculateRentalLineTotals,
  calculateSaleLineTotals,
} from '../../services/cart/cartCalculations';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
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
  ChevronUp,
  Check,
  ShoppingBag,
  ShoppingCart,
  Camera,
  MessageCircle,
  FileText,
  Sparkles,
  Calculator,
  Package,
  X,
  Image as ImageIcon,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import productService from '../../services/productService';
import chatApi from '../../services/chatApi';
import { useAuth } from '../../context/AuthContext';
import useSystemStock from '../../hooks/useSystemStock';
import { useCartStore, isValidObjectId } from '../../stores/useCartStore';
import { ORDER_TYPES } from '../../services/cart/cartTypes';
import { getUserLocation } from '../../utils/userLocation';
import { calculateHaversineDistanceKm, formatDistanceLabel } from '../../utils/geoUtils';
import { PROVINCE_DEFAULT_COORDS } from '../owner/branches/utils/branchConstants';
import { getProductReviews, checkReviewEligibility } from '../../services/reviewApi';
import ProductReviewModal from '../../components/customer/ProductReviewModal';
import { isJewelry } from '../../components/stylist/stylistUtils';
import '../../styles/ProductDetail.css';

const SIZE_CHART_ROWS = [
  { size: 'XS', chest: '78 - 82', waist: '58 - 62', hips: '84 - 88', height: '1m50 - 1m58' },
  { size: 'S', chest: '82 - 86', waist: '62 - 66', hips: '88 - 92', height: '1m55 - 1m62' },
  { size: 'M', chest: '86 - 90', waist: '66 - 70', hips: '92 - 96', height: '1m58 - 1m68' },
  { size: 'L', chest: '90 - 94', waist: '70 - 76', hips: '96 - 100', height: '1m62 - 1m72' },
  { size: 'XL', chest: '94 - 100', waist: '76 - 82', hips: '100 - 106', height: '1m65 - 1m75' },
];

const DURATION_OPTIONS = [
  { label: '1 ngày', days: 1 },
  { label: '3 ngày', days: 3 },
  { label: '5 ngày', days: 5 },
  { label: '7 ngày', days: 7 },
];

export default function ProductDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  // Core product & fetch states
  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [similarProducts, setSimilarProducts] = useState([]);

  // Date-aware availability synchronization (Rule 2: never show stale stock while checking)
  const [loadedProductId, setLoadedProductId] = useState('');
  const [loadedScheduleKey, setLoadedScheduleKey] = useState('');
  const [stockRefreshTick, setStockRefreshTick] = useState(0);
  const [availabilityError, setAvailabilityError] = useState(null);
  const checkSeqRef = useRef(0);

  // User selections (Rule 1: never silently mutate user's explicit selections)
  const [selectedImgIndex, setSelectedImgIndex] = useState(0);
  const [selectedSize, setSelectedSize] = useState('');
  const [selectedColor, setSelectedColor] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedMode, setSelectedMode] = useState('rental');
  const [quantity, setQuantity] = useState(1);
  const [quantityDraft, setQuantityDraft] = useState('1');
  const [quantityError, setQuantityError] = useState('');
  useEffect(() => { if (Number.isSafeInteger(quantity)) setQuantityDraft(String(quantity)); }, [quantity]);
  const [rentalDuration, setRentalDuration] = useState(1);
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

  // UI toggles
  const [showBranchPicker, setShowBranchPicker] = useState(false);
  const [showBufferHelp, setShowBufferHelp] = useState(false);
  const [activeTab, setActiveTab] = useState('desc'); // 'desc' | 'policy' | 'reviews'
  const [showSizeModal, setShowSizeModal] = useState(false);
  const [sizeModalTab, setSizeModalTab] = useState('chart'); // 'chart' | 'ai'
  const [toast, setToast] = useState(null);
  const [userLoc, setUserLoc] = useState(() => getUserLocation());
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [useContainMainImage, setUseContainMainImage] = useState(false);

  // AI Measurements Form
  const [aiChest, setAiChest] = useState('');
  const [aiWaist, setAiWaist] = useState('');
  const [aiHips, setAiHips] = useState('');
  const [aiSuggestedSize, setAiSuggestedSize] = useState(null);

  // Review data uses the resolved product ID, including routes opened by product code.
  const reviewProductId = loadedProductId === id ? product?._id : null;
  const reviewRequestRef = useRef(0);
  const [reviewsList, setReviewsList] = useState([]);
  const [reviewStats, setReviewStats] = useState({ averageRating: 0, totalReviews: 0, starCounts: {} });
  const [reviewsLoaded, setReviewsLoaded] = useState(false);
  const [reviewsError, setReviewsError] = useState(false);
  const [selectedStarFilter, setSelectedStarFilter] = useState(0);
  const [isReviewsLoading, setIsReviewsLoading] = useState(false);
  const [eligibleReviewOrders, setEligibleReviewOrders] = useState([]);
  const [isDetailReviewModalOpen, setIsDetailReviewModalOpen] = useState(false);
  const reviewProducts = useMemo(() => product ? [product] : [], [product]);

  const fetchReviewsData = useCallback(async () => {
    const request = ++reviewRequestRef.current;
    setReviewsList([]);
    setReviewsLoaded(false);
    setReviewsError(false);
    if (!reviewProductId) {
      setIsReviewsLoading(false);
      return;
    }
    setIsReviewsLoading(true);
    try {
      const res = await getProductReviews(reviewProductId, selectedStarFilter ? { star: selectedStarFilter } : {});
      if (request !== reviewRequestRef.current) return;
      setReviewsList(Array.isArray(res?.data) ? res.data : []);
      if (res?.stats) {
        setReviewStats(res.stats);
        setReviewsLoaded(true);
      }
    } catch (err) {
      if (request === reviewRequestRef.current) setReviewsError(true);
    } finally {
      if (request === reviewRequestRef.current) setIsReviewsLoading(false);
    }
  }, [reviewProductId, selectedStarFilter]);

  useEffect(() => {
    fetchReviewsData();
    return () => { reviewRequestRef.current += 1; };
  }, [fetchReviewsData]);

  useEffect(() => {
    let active = true;
    setEligibleReviewOrders([]);
    setIsDetailReviewModalOpen(false);
    if (user && reviewProductId) {
      checkReviewEligibility(reviewProductId)
        .then((res) => {
          if (!active) return;
          if (res?.canReview && res?.eligibleOrders?.length > 0) {
            setEligibleReviewOrders(res.eligibleOrders);
          } else {
            setEligibleReviewOrders([]);
          }
        })
        .catch(() => { if (active) setEligibleReviewOrders([]); });
    }
    return () => { active = false; };
  }, [user, reviewProductId]);
  const favorites = useWishlistStore((state) => state.wishlistedIds);

  useEffect(() => {
    const onLocChange = () => setUserLoc(getUserLocation());
    window.addEventListener('userLocationChanged', onLocChange);
    return () => window.removeEventListener('userLocationChanged', onLocChange);
  }, []);

  // Hide mobile sticky bar when input/select is focused or virtual keyboard shrinks viewport
  useEffect(() => {
    const isFormEl = (el) => {
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    const handleFocusIn = (e) => {
      if (isFormEl(e.target)) {
        setIsKeyboardOpen(true);
      }
    };

    const handleFocusOut = () => {
      setTimeout(() => {
        if (!isFormEl(document.activeElement)) {
          setIsKeyboardOpen(false);
        }
      }, 60);
    };

    const handleViewportResize = () => {
      if (window.visualViewport && window.innerHeight) {
        const diff = window.innerHeight - window.visualViewport.height;
        if (diff > 150) {
          setIsKeyboardOpen(true);
        } else if (!isFormEl(document.activeElement)) {
          setIsKeyboardOpen(false);
        }
      }
    };

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportResize);
    }

    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', handleViewportResize);
      }
    };
  }, []);

  const toastTimerRef = useRef(null);
  const showToast = (message) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 1. Fetch Product Detail from Backend
  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setErrorMsg(null);
    setProduct(null);
    setLoadedProductId('');
    setLoadedScheduleKey('');
    setAvailabilityError(null);

    const loadProduct = async () => {
      try {
        let currentItem = null;
        if (id) {
          const res = await productService.getProductById(id);
          if (res && res.data) {
            currentItem = res.data;
          }
        }

        if (isMounted) {
          if (currentItem) {
            setProduct(currentItem);
            setLoadedProductId(id);
            const firstVariant = activeVariants(currentItem)[0];
            setSelectedSize(firstVariant?.size || '');
            setSelectedColor(firstVariant?.color || '');
            setSelectedBranchId('');
            setQuantity(1);
            setSelectedImgIndex(0);
            setShowBranchPicker(false);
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
    if (amount === null || !Number.isSafeInteger(Number(amount)) || Number(amount) < 0) return 'Không hợp lệ';
    return new Intl.NumberFormat('vi-VN').format(Number(amount)) + 'đ';
  };

  // Toggle Favorite
  const isFavorited = product ? favorites.includes(product._id || product.productCode) : false;
  const toggleFavorite = async (e) => {
    e.preventDefault();
    if (!product) return;
    try {
      const saved = await useWishlistStore.getState().toggleWishlist(product);
      showToast(saved ? '?? th?m v?o y?u th?ch!' : '?? x?a kh?i danh s?ch y?u th?ch');
    } catch (error) { showToast(error.message); }
  };

  // Gallery images for selected color
  const images = useMemo(() => {
    return selectionImages(product, selectedSize, selectedColor);
  }, [product, selectedSize, selectedColor]);

  useEffect(() => {
    if (selectedImgIndex >= images.length && selectedImgIndex !== 0) {
      setSelectedImgIndex(0);
    }
    setUseContainMainImage(false);
  }, [images, selectedImgIndex]);

  // Product transaction tag: 'sale' | 'rental' | 'both'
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

  const canRent =
    productTag === 'rental' || productTag === 'both';

  const canBuy =
    productTag === 'sale' || productTag === 'both';

  useEffect(() => {
    if (!product?._id) return;
    if (productTag === 'sale' || (!canRent && canBuy)) {
      setSelectedMode('sale');
    } else {
      setSelectedMode('rental');
    }
  }, [product?._id, productTag, canRent, canBuy]);

  const isRental = selectedMode === 'rental';

  // Rental date validation & schedule key
  const dateRangeStatus = useMemo(() => {
    if (!isRental) return { isValid: true, rentalDays: 0 };
    return validateRentalDates(startDate, dueDate);
  }, [isRental, startDate, dueDate]);

  const currentScheduleKey = id
    ? isRental
      ? `${id}|rental|${startDate}|${dueDate}`
      : `${id}|sale`
    : '';

  const isCheckingAvailability = Boolean(
    product &&
    dateRangeStatus.isValid &&
    loadedScheduleKey !== currentScheduleKey &&
    !availabilityError
  );

  useEffect(() => {
    if (
      !id ||
      !product?._id ||
      loadedProductId !== id ||
      !dateRangeStatus.isValid
    ) {
      return;
    }

    let cancelled = false;
    let running = false;

    const seq = ++checkSeqRef.current;
    const targetKey = currentScheduleKey;

    setAvailabilityError(null);

    const refreshStock = async () => {
      if (
        cancelled ||
        running ||
        document.visibilityState === 'hidden'
      ) {
        return;
      }

      running = true;

      try {
        const response = await productService.getProductById(
          id,
          isRental ? { startDate, dueDate } : null
        );

        if (cancelled || seq !== checkSeqRef.current) return;

        const fresh = response?.data;

        if (!fresh) {
          throw new Error('Không nhận được dữ liệu tồn kho.');
        }

        setProduct(previous => {
          if (!previous || String(previous._id) !== String(fresh._id)) {
            return previous;
          }

          return {
            ...previous,
            branches: fresh.branches,
            variantAvailability: fresh.variantAvailability,
            quantity: fresh.quantity,
            quantityAvailable: fresh.quantityAvailable,
            quantityOnHand: fresh.quantityOnHand,
            inStock: fresh.inStock,
            rentalPoolQuantity: fresh.rentalPoolQuantity,
            rentalSchedule: fresh.rentalSchedule,
          };
        });

        setLoadedScheduleKey(targetKey);
        setAvailabilityError(null);
      } catch {
        if (!cancelled && seq === checkSeqRef.current) {
          setAvailabilityError(
            'Không thể cập nhật tồn kho. Vui lòng thử lại.'
          );
        }
      } finally {
        running = false;
      }
    };

    refreshStock();

    const timer = window.setInterval(refreshStock, 15000);

    window.addEventListener('focus', refreshStock);
    document.addEventListener('visibilitychange', refreshStock);

    return () => {
      cancelled = true;

      window.clearInterval(timer);
      window.removeEventListener('focus', refreshStock);
      document.removeEventListener('visibilitychange', refreshStock);
    };
  }, [
    id,
    isRental,
    startDate,
    dueDate,
    product?._id,
    loadedProductId,
    dateRangeStatus.isValid,
    currentScheduleKey,
    stockRefreshTick,
  ]);

  // Matched variant & pricing
  const matchedVariant = useMemo(
    () => matchVariant(product, selectedSize, selectedColor),
    [product, selectedSize, selectedColor]
  );
  const pricing = variantPricing(product, matchedVariant);
  const rentalPricePerDay = pricing.rentalPricePerDay;
  const currentPrice = isRental ? rentalPricePerDay : pricing.salePrice;
  const depositAmount = isRental ? pricing.deposit : 0;
  const hasValidPrice =
    Number.isFinite(currentPrice) &&
    currentPrice > 0 &&
    Number.isFinite(depositAmount) &&
    depositAmount >= 0;

  // Kiểm tra sản phẩm có hỗ trợ thử đồ AI không (aiTryOn !== false và không phải trang sức)
  const canTryOn = Boolean(
    product &&
    product.aiTryOn !== false &&
    product.aiTryOn !== 'false' &&
    !isJewelry(product)
  );

  // Date boundaries (today .. +60 days)
  const todayStr = useMemo(() => formatLocalDate(new Date()), []);
  const tomorrowStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return formatLocalDate(d);
  }, []);
  const maxDateStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 60);
    return formatLocalDate(d);
  }, []);

  const startDateFormatted = useMemo(() => {
    const date = parseDateOnly(startDate);
    if (!date) return '';
    return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }, [startDate]);

  const endDateFormatted = useMemo(() => {
    const date = parseDateOnly(dueDate);
    if (!date) return '';
    return date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }, [dueDate]);

  const handleStartDateChange = (newStart) => {
    if (isRental && newStart !== startDate) {
      setAvailabilityError(null);
    }
    setStartDate(newStart);
    if (newStart) {
      const d = parseDateOnly(newStart);
      if (d) {
        d.setDate(d.getDate() + (rentalDuration || 1));
        setDueDate(formatLocalDate(d));
      }
    }
  };

  const handleDueDateChange = (newDue) => {
    if (isRental && newDue !== dueDate) {
      setAvailabilityError(null);
    }
    setDueDate(newDue);
    if (startDate && newDue) {
      const diffDays = calculateRentalDays(startDate, newDue);
      if (diffDays > 0) setRentalDuration(diffDays);
    }
  };

  const handleSelectDuration = (days) => {
    setRentalDuration(days);
    if (startDate) {
      const d = parseDateOnly(startDate);
      if (d) {
        d.setDate(d.getDate() + days);
        const nextDue = formatLocalDate(d);
        if (isRental && nextDue !== dueDate) {
          setAvailabilityError(null);
        }
        setDueDate(nextDue);
      }
    }
  };

  const setQuickStartDate = (daysAhead) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    const newStart = formatLocalDate(d);
    handleStartDateChange(newStart);
  };

  // Sorted branches by distance (excluding central warehouses)
  const sortedBranches = useMemo(() => {
    let rawBranches = Array.isArray(product?.branches) ? product.branches : [];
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

      return { ...b, distanceKm };
    });

    return withDistance.sort((a, b) => {
      if (a.distanceKm == null && b.distanceKm == null) return 0;
      if (a.distanceKm == null) return 1;
      if (b.distanceKm == null) return -1;
      return a.distanceKm - b.distanceKm;
    });
  }, [product?.branches, userLoc]);

  // Initial branch selection ONLY when nothing selected yet (Rule 1: never overwrite user's choice)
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

  // Color & Size options
  const branchLocationId = currentSelectedBranch?.locationId || '';
  const colorOptions = useMemo(() => {
    const variants = activeVariants(product);
    return [...new Set(variants.map((v) => v.color || ''))].map((name) => ({
      name,
      available: variants.some(
        (v) =>
          String(v.color || '').trim().toLowerCase() === String(name).trim().toLowerCase() &&
          (isRental || variantSelectable(product, v, branchLocationId))
      ),
    }));
  }, [product, branchLocationId, isRental]);


  const sizeOptions = useMemo(() => {
    const variants = activeVariants(product);
    const matchingColor = variants.filter(
      (v) => String(v.color || '').trim().toLowerCase() === String(selectedColor).trim().toLowerCase()
    );
    return [...new Set(matchingColor.map((v) => v.size || ''))].map((name) => ({
      name,
      available: isRental || variantSelectable(product, matchVariant(product, name, selectedColor), branchLocationId),
    }));
  }, [product, selectedColor, branchLocationId, isRental]);

  // Rule 1: Keep selectedSize when changing color if possible; never silently switch to a different size
  const handleSelectColor = (color) => {
    setSelectedColor(color);
    setSelectedImgIndex(0);
  };

  const handleSelectSize = (sizeName) => {
    setSelectedSize(sizeName);
    setSelectedImgIndex(0);
  };

  // Rental availability never gates variant selection, quantity or CTA. Sale keeps stock checks.
  const rawBranchStock = variantStock(currentSelectedBranch, matchedVariant?._id);
  const branchStock = isCheckingAvailability ? null : rawBranchStock;
  const systemStock = useSystemStock({
    enabled: Boolean(user) && !isRental && !isCheckingAvailability,
    orderType: 'sale',
    variantId: matchedVariant?._id,
    locationId: branchLocationId,
    refreshKey: stockRefreshTick,
  });
  const availableStock = branchStock === null && !systemStock
    ? null
    : Math.max(branchStock || 0, systemStock?.systemAvailable ?? 0);
  const needsConsolidation = !isRental && availableStock !== null && quantity > (branchStock || 0);
  const isOutOfStock = !isRental && !isCheckingAvailability && (availableStock === null || availableStock <= 0);
  const isQtyExceedingStock = !isRental && !isCheckingAvailability
    && availableStock !== null && availableStock > 0 && quantity > availableStock;

  const alternativeBranches = useMemo(() => {
    if (isRental || isCheckingAvailability || !matchedVariant?._id || !sortedBranches.length) return [];
    const currentKey = String(currentSelectedBranch?.locationId || currentSelectedBranch?.name || '');
    return sortedBranches.filter((b) => {
      const bKey = String(b.locationId || b.name);
      if (bKey === currentKey) return false;
      const qty = variantStock(b, matchedVariant._id);
      return qty !== null && qty > 0;
    });
  }, [isRental, isCheckingAvailability, matchedVariant?._id, sortedBranches, currentSelectedBranch]);

  // Rule 5: Authoritative line totals multiplied by quantity using matched variant pricing
  const rentalTotals = useMemo(() => {
    if (!matchedVariant || !hasValidPrice) {
      return { lineRentalFee: null, lineDeposit: null, lineTotal: null, ok: false, errorMessage: 'Vui lòng chọn biến thể có giá hợp lệ.' };
    }
    if (!isRental) return { lineRentalFee: 0, lineDeposit: 0, lineTotal: 0, ok: true };
    return calculateRentalLineTotals(rentalPricePerDay, depositAmount, rentalDuration, quantity);
  }, [isRental, matchedVariant, hasValidPrice, rentalPricePerDay, depositAmount, rentalDuration, quantity]);

  const saleTotals = useMemo(() => {
    if (isRental || !matchedVariant || !hasValidPrice) {
      return { lineTotal: 0, lineRentalFee: 0, lineDeposit: 0, ok: true, errorCode: null, errorMessage: null };
    }
    return calculateSaleLineTotals(currentPrice, quantity);
  }, [isRental, matchedVariant, hasValidPrice, currentPrice, quantity]);

  const selectedTotals = isRental ? rentalTotals : saleTotals;
  const calculationError = selectedTotals.ok === false ? selectedTotals.errorMessage : '';
  const subtotalAmount = selectedTotals.ok !== true ? null : isRental
    ? rentalTotals.lineRentalFee + rentalTotals.lineDeposit
    : saleTotals.lineTotal;

  /** @ears .sdd/features/shopping-cart/SPEC.md#REQ-CART-025 */
  const canAdd = Boolean(
    matchedVariant && hasValidPrice && selectedTotals.ok === true &&
    Number.isSafeInteger(quantity) && quantity >= 1 &&
    (isRental ? dateRangeStatus.isValid :
      (!availabilityError && currentSelectedBranch?.locationId && !isOutOfStock && !isQtyExceedingStock))
  );
  // Retry handler if availability fetch failed
  const handleRetryAvailability = () => {
    setAvailabilityError(null);
    setLoadedScheduleKey('');
    setStockRefreshTick(value => value + 1);
  };
  // Add to cart
  const handleAddToCart = () => {
    if (!product) return false;
    try {
      if (!isRental && isCheckingAvailability) {
        showToast('Đang kiểm tra lịch trống, vui lòng đợi trong giây lát.');
        return false;
      }

      if (!canAdd) {
        showToast('Vui lòng kiểm tra biến thể, chi nhánh còn hàng và lịch thuê hợp lệ.');
        return false;
      }

      if (!matchedVariant || !matchedVariant._id || !isValidObjectId(matchedVariant._id)) {
        showToast('Vui lòng chọn đầy đủ kích thước và màu sắc khả dụng.');
        return false;
      }

      const qtyToAdd = quantity;
      if (!isRental && qtyToAdd > availableStock) {
        showToast(`Số lượng chọn vượt quá số lượng còn lại (${availableStock} sản phẩm).`);
        return false;
      }

      const isRentalItem = Boolean(isRental);
      let calculatedDueDate = '';
      if (isRentalItem && startDate) {
        const d = parseDateOnly(startDate);
        if (d) {
          d.setDate(d.getDate() + (rentalDuration || 1));
          calculatedDueDate = formatLocalDate(d);
        }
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
        availableStock: isRentalItem ? null : availableStock,
        rentalPricePerDay: isRentalItem ? rentalPricePerDay : 0,
        depositAmount: isRentalItem ? depositAmount : 0,
        startDate: isRentalItem ? startDate : '',
        dueDate: isRentalItem ? dueDate || calculatedDueDate : '',
        rentalDays: isRentalItem ? rentalDuration || 1 : 0,
        salePrice: !isRentalItem ? currentPrice : 0,
        selectedBranch: !isRentalItem && validBranchLocationId
          ? {
            locationId: validBranchLocationId,
            name: currentSelectedBranch?.name || 'Chi nhánh',
            address: currentSelectedBranch?.address || '',
          }
          : null,
      };

      const result = useCartStore.getState().addItem(cartItem);
      if (result && !result.success) {
        showToast(result.errorMessage || result.error || 'Không thể thêm sản phẩm vào giỏ hàng.');
        return false;
      }

      useCartStore.getState().openCart();
      showToast('Đã thêm sản phẩm vào giỏ hàng thành công!');
      return true;
    } catch {
      showToast('Đã xảy ra lỗi khi thêm vào giỏ hàng!');
      return false;
    }
  };

  const handleRentNow = () => {
    const success = handleAddToCart();
    if (success) {
      navigate('/cart');
    }
  };

  const handleChatWithShop = async () => {
    if (!user) {
      showToast('Vui lòng đăng nhập để nhắn tin tư vấn với Shop!');
      navigate(`/login?returnUrl=${encodeURIComponent(window.location.pathname)}`);
      return;
    }

    const normalizedUserRole = String(user.Role || user.role || '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]/g, '');
    if (normalizedUserRole !== 'customer') {
      showToast('Chỉ tài khoản Khách hàng mới có thể nhắn tin tư vấn với chi nhánh!');
      return;
    }

    try {
      const branchLabel = currentSelectedBranch?.name
        ? `cơ sở ${currentSelectedBranch.name}`
        : 'Shop';
      showToast(`Đang kết nối với ${branchLabel}...`);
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
        showToast('Không thể tạo cuộc trò chuyện với Shop. Vui lòng thử lại sau!');
      }
    } catch (err) {
      console.error('Lỗi mở chat tư vấn:', err);
      if (err.response?.status === 401 || err.status === 401) {
        showToast('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại!');
        navigate(`/login?returnUrl=${encodeURIComponent(window.location.pathname)}`);
        return;
      }
      showToast(err.message || 'Không thể kết nối tư vấn với Shop');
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
    const existsInColor = sizeOptions.some((s) => s.name === recommended);
    if (existsInColor) {
      setSelectedSize(recommended);
    }
  };

  // Real reviews data (no fake hardcoded defaults)
  const reviewsCount = Number(reviewsLoaded ? reviewStats.totalReviews : product?.reviewsCount || 0);
  const displayRating = Number(reviewsLoaded ? reviewStats.averageRating : product?.rating || 0);
  const hasRealRating = reviewsCount > 0 && displayRating > 0;

  // Primary CTA label
  const primaryCtaLabel = !isRental && isCheckingAvailability
    ? 'Đang kiểm tra...'
    : isOutOfStock
      ? 'Hết hàng'
      : isRental
        ? 'Thuê ngay'
        : 'Mua ngay';

  if (loading) {
    return (
      <div className="product-detail-page-container">
        <Navbar />
        <div className="pdetail-loading-box">
          <Loader2 size={36} className="pdetail-loading-spinner" />
          <p>Đang nạp thông tin chi tiết sản phẩm từ máy chủ...</p>
        </div>
        <Footer />
      </div>
    );
  }

  if (errorMsg || !product) {
    return (
      <div className="product-detail-page-container">
        <Navbar />
        <div className="pdetail-error-box">
          <AlertTriangle size={40} className="pdetail-error-icon" />
          <h2 className="pdetail-error-title">Không tìm thấy sản phẩm</h2>
          <p className="pdetail-error-text">
            {errorMsg || 'Sản phẩm có thể đã ngừng cung cấp hoặc không tồn tại.'}
          </p>
          <Link to="/catalog" className="pdetail-btn-rent-now pdetail-error-back-btn">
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
        <div className="pdetail-toast" role="status" aria-live="polite">
          <CheckCircle2 size={16} color="#22c55e" />
          <span>{toast}</span>
        </div>
      )}

      {/* 1. Breadcrumb */}
      <div className="pdetail-breadcrumb-bar">
        <Link to="/">
          <Home size={14} /> Trang chủ
        </Link>
        <span className="pdetail-breadcrumb-separator">&gt;</span>
        <Link to={`/catalog?type=${productTag === 'sale' ? 'sale' : 'rental'}`}>
          {productTag === 'sale' ? 'Mua sản phẩm' : productTag === 'both' ? 'Thuê & Mua' : 'Cho thuê'}
        </Link>
        <span className="pdetail-breadcrumb-separator">&gt;</span>
        <span className="pdetail-breadcrumb-current">
          {product.categoryName || (Array.isArray(product.category) ? product.category[0] : 'Trang phục')}
        </span>
      </div>

      {/* 2. Main 2-Column Layout */}
      <div className="pdetail-main-layout">
        {/* LEFT COLUMN: Sticky Gallery + Try-On Pills */}
        <div className="pdetail-gallery-column">
          <div className="pdetail-main-stage">
            <div
              className={`pdetail-badge-top-left badge-${productTag === 'sale' ? 'sale' : productTag === 'both' ? 'both' : 'rental'
                }`}
            >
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

            <button
              type="button"
              className={`pdetail-heart-top-right ${isFavorited ? 'favorited' : ''}`}
              onClick={toggleFavorite}
              title={isFavorited ? 'Bỏ thích' : 'Yêu thích'}
              aria-label="Thêm vào yêu thích"
            >
              <Heart
                size={18}
                fill={isFavorited ? '#e11d48' : 'none'}
                color={isFavorited ? '#e11d48' : '#171717'}
              />
            </button>

            <div className="pdetail-counter-bottom-right">
              {images.length > 0 ? `${selectedImgIndex + 1}/${images.length}` : '1/1'}
            </div>

            {images.length > 0 && images[selectedImgIndex] ? (
              <>
                {useContainMainImage && (
                  <img
                    src={images[selectedImgIndex]}
                    alt=""
                    aria-hidden="true"
                    className="pdetail-stage-backdrop"
                  />
                )}
                <img
                  src={images[selectedImgIndex]}
                  alt={product.name}
                  className={`pdetail-main-image ${useContainMainImage ? 'is-contain' : ''}`}
                  onLoad={(e) => {
                    const { naturalWidth, naturalHeight } = e.currentTarget;
                    if (
                      naturalWidth > 0 &&
                      naturalHeight > 0 &&
                      (naturalWidth < 360 || naturalHeight < 420 || naturalWidth / naturalHeight > 1.35)
                    ) {
                      setUseContainMainImage(true);
                    } else {
                      setUseContainMainImage(false);
                    }
                  }}
                  onError={(e) => {
                    e.target.style.display = 'none';
                    const fallback = e.target.parentElement?.querySelector('.pdetail-no-image-box');
                    if (fallback) fallback.style.display = 'flex';
                  }}
                />
              </>
            ) : null}

            <div
              className="pdetail-no-image-box"
              style={{ display: images.length > 0 && images[selectedImgIndex] ? 'none' : 'flex' }}
            >
              <Sparkles size={24} color="#C5A880" />
              <span>Hình ảnh trang phục đang cập nhật</span>
            </div>
          </div>

          {/* Scrollable Thumbnails (all images) */}
          {images.length > 1 && (
            <div className="pdetail-thumbnails-row">
              {images.map((imgUrl, idx) => (
                <div
                  key={idx}
                  className={`pdetail-thumb-item ${selectedImgIndex === idx ? 'active' : ''}`}
                  onClick={() => setSelectedImgIndex(idx)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedImgIndex(idx);
                    }
                  }}
                  aria-label={`Xem ảnh ${idx + 1}`}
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
          )}

          {/* AI Virtual Try-On Pills under Gallery */}
          {canTryOn && (
            <div className="pdetail-tryon-dual-row">
              <button
                type="button"
                className="pdetail-btn-tryon-photo"
                onClick={() =>
                  navigate(`/try-on/photo?productId=${encodeURIComponent(product._id || product.productCode)}`)
                }
                title="Ướm thử trang phục lên ảnh cá nhân hoặc người mẫu chuẩn"
              >
                <ImageIcon size={14} />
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
                <Camera size={14} />
                <span>Thử đồ qua video</span>
              </button>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: 5-Step Booking Flow */}
        <div className="pdetail-info-column">
          {/* Step 1: Identity & Price */}
          <h1 className="pdetail-title">{product.name}</h1>

          <div className="pdetail-meta-row">
            <span>SKU: {matchedVariant?.sku || product.sku || product.productCode || 'Đang cập nhật'}</span>
            <span className="pdetail-meta-divider">|</span>
            {hasRealRating ? (
              <div className="pdetail-meta-rating">
                <Star size={14} fill="#F59E0B" color="#F59E0B" />
                <span>{displayRating.toFixed(1)}</span>
                <span className="pdetail-reviews-count">({reviewsCount} đánh giá)</span>
              </div>
            ) : (
              <span>Chưa có đánh giá</span>
            )}
          </div>

          {canRent && canBuy && (
            <div className="pdetail-mode-switch" role="tablist" aria-label="Hình thức giao dịch">
              <button
                type="button"
                role="tab"
                aria-selected={selectedMode === 'rental'}
                onClick={() => setSelectedMode('rental')}
                className={`pdetail-mode-btn ${selectedMode === 'rental' ? 'active' : ''}`}
              >
                <Sparkles size={14} color={selectedMode === 'rental' ? '#C5A880' : 'currentColor'} />
                <span>Cho thuê</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedMode === 'sale'}
                onClick={() => setSelectedMode('sale')}
                className={`pdetail-mode-btn ${selectedMode === 'sale' ? 'active' : ''}`}
              >
                <ShoppingBag size={14} color={selectedMode === 'sale' ? '#C5A880' : 'currentColor'} />
                <span>Mua sản phẩm</span>
              </button>
            </div>
          )}

          <div className="pdetail-pricing-box">
            <div className="pdetail-pricing-main-row">
              <div className="pdetail-price-left">
                <span className="pdetail-price-main">{formatVND(currentPrice)}</span>
                {isRental ? (
                  <span className="pdetail-price-unit">/ ngày</span>
                ) : (
                  <span className="pdetail-price-unit">(Giá sở hữu)</span>
                )}
              </div>

              {isRental && (!hasValidPrice || depositAmount > 0) && (
                <div className="pdetail-deposit-right">
                  <ShieldCheck size={14} color="#C5A880" />
                  <span>Cọc hoàn trả:</span>
                  <span className="pdetail-deposit-amount">{formatVND(depositAmount)}</span>
                </div>
              )}
            </div>

            <div className="pdetail-pricing-note">
              {isRental ? (
                <Info size={14} color="#a1a1aa" />
              ) : (
                <Award size={14} color="#059669" />
              )}
              <span>
                {isRental
                  ? 'Tiền cọc được hoàn trả 100% sau khi trả đồ và kiểm tra tình trạng sản phẩm.'
                  : 'Sản phẩm chính hãng đã kiểm định chất lượng, được đồng kiểm khi nhận hàng.'}
              </span>
            </div>
          </div>

          {/* Step 2: Color & Size */}
          <div className="pdetail-section-group">
            <span className="pdetail-section-title">
              Màu sắc: <strong>{selectedColor || 'Mặc định'}</strong>
            </span>
            <div className="pdetail-size-buttons-row">
              {colorOptions.map(({ name: color, available }) => (
                <button
                  key={color}
                  type="button"
                  disabled={!available}
                  title={available ? `Chọn màu ${color || 'Mặc định'}` : 'Hết hàng'}
                  className={`pdetail-size-btn ${selectedColor === color ? 'active' : ''}`}
                  onClick={() => handleSelectColor(color)}
                >
                  {color || 'Mặc định'}
                </button>
              ))}
            </div>
          </div>

          <div className="pdetail-section-group">
            <div className="pdetail-section-header">
              <span className="pdetail-section-title">
                <Sparkles size={14} color="#C5A880" /> Kích thước (Size)
              </span>
              <button
                type="button"
                className="pdetail-ai-size-btn"
                onClick={() => {
                  setSizeModalTab('chart');
                  setShowSizeModal(true);
                }}
              >
                <Ruler size={13} /> Bảng size &amp; Gợi ý số đo
              </button>
            </div>

            <div className="pdetail-size-buttons-row">
              {sizeOptions.map((sz) => (
                <button
                  key={sz.name}
                  type="button"
                  disabled={!sz.available}
                  className={`pdetail-size-btn ${selectedSize === sz.name ? 'active' : ''}`}
                  onClick={() => handleSelectSize(sz.name)}
                  title={sz.available ? `Chọn size ${sz.name}` : 'Hết hàng'}
                >
                  {sz.name}
                </button>
              ))}
            </div>

            {selectedColor && selectedSize && !matchedVariant && (
              <div className="pdetail-availability-warning" role="alert">
                <AlertTriangle size={15} />
                <span>
                  Màu <strong>{selectedColor}</strong> không có kích thước <strong>{selectedSize}</strong>. Vui lòng chọn kích thước khác.
                </span>
              </div>
            )}
          </div>

          {/* Step 3: Compact Branch (expandable) */}
          {!isRental && sortedBranches.length > 0 && (
            <div className="pdetail-section-group">
              <div className="pdetail-branch-compact">
                <MapPin size={15} color="#C5A880" />
                <span>Nhận tại:</span>
                <span className="pdetail-branch-compact-name" title={currentSelectedBranch?.name}>
                  {currentSelectedBranch?.name}
                </span>
                {currentSelectedBranch?.distanceKm != null && (
                  <span className="pdetail-branch-compact-distance">
                    (~{formatDistanceLabel(currentSelectedBranch.distanceKm)})
                  </span>
                )}
                <button
                  type="button"
                  className="pdetail-branch-change-btn"
                  aria-expanded={showBranchPicker}
                  onClick={() => setShowBranchPicker((prev) => !prev)}
                >
                  {showBranchPicker ? 'Thu gọn' : 'Đổi chi nhánh'}
                  {showBranchPicker ? (
                    <ChevronUp size={13} style={{ verticalAlign: 'middle', marginLeft: 2 }} />
                  ) : (
                    <ChevronDown size={13} style={{ verticalAlign: 'middle', marginLeft: 2 }} />
                  )}
                </button>
              </div>

              {showBranchPicker && (
                <div className="pdetail-branch-expanded">
                  <div className="pdetail-branch-expanded-header">
                    <label htmlFor="pdetail-branch-select" className="pdetail-branch-label">
                      <MapPin size={14} color="#C5A880" />
                      <span>Chọn chi nhánh ({sortedBranches.length})</span>
                    </label>
                    {userLoc?.shortCity && sortedBranches.length > 1 && (
                      <span className="pdetail-branch-distance-pill">
                        <Navigation size={11} />
                        Gần {userLoc.shortCity}
                      </span>
                    )}
                  </div>

                  <div className="pdetail-branch-select-wrap">
                    <select
                      id="pdetail-branch-select"
                      value={selectedBranchId || ''}
                      onChange={(e) => setSelectedBranchId(e.target.value)}
                    >
                      {sortedBranches.map((b) => {
                        const distText =
                          b.distanceKm != null ? ` (~${formatDistanceLabel(b.distanceKm)})` : '';
                        const bQty = isCheckingAvailability
                          ? '...'
                          : variantStock(b, matchedVariant?._id) ?? 'chưa xác định';
                        return (
                          <option
                            key={b.locationId || b.name}
                            value={String(b.locationId || b.name)}
                          >
                            {b.name} — Còn {bQty} cái{distText}
                          </option>
                        );
                      })}
                    </select>
                    <ChevronDown size={14} className="pdetail-branch-select-icon" />
                  </div>

                  {currentSelectedBranch && (
                    <div className="pdetail-branch-detail-card">
                      <div className="pdetail-branch-detail-card-header">
                        <strong className="pdetail-branch-detail-card-name">
                          {currentSelectedBranch.name}
                        </strong>
                      </div>
                      <div className="pdetail-branch-detail-card-address">
                        <MapPin size={13} />
                        <span>{currentSelectedBranch.address || 'Địa chỉ đang cập nhật'}</span>
                      </div>
                      <div className="pdetail-branch-detail-footer">
                        {currentSelectedBranch.distanceKm != null && (
                          <span className="pdetail-branch-detail-card-distance">
                            <Navigation size={12} />
                            Cách bạn {formatDistanceLabel(currentSelectedBranch.distanceKm)}
                          </span>
                        )}
                        <Link
                          to={`/shops?productId=${encodeURIComponent(product._id || '')}&variantId=${encodeURIComponent(matchedVariant?._id || '')}${isRental ? `&startDate=${encodeURIComponent(startDate)}&dueDate=${encodeURIComponent(dueDate)}` : ''}`}
                          className="pdetail-branch-map-link"
                        >
                          Xem bản đồ chi nhánh
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Step 4: Rental Dates (only in rental mode) */}
          {isRental && (
            <div className="pdetail-rental-dates-wrapper">
              <div className="pdetail-rental-dates-header">
                <div className="pdetail-rental-dates-title">
                  <Calendar size={15} color="#C5A880" />
                  <span>Thời gian thuê trang phục</span>
                </div>
                <span className="pdetail-rental-dates-badge">{rentalDuration} ngày thuê</span>
              </div>

              {/* Start Date & Return Date (always visible side-by-side) */}
              <div className="pdetail-dates-grid">
                <div>
                  <label htmlFor="pdetail-start-date">Ngày nhận trang phục</label>
                  <input
                    id="pdetail-start-date"
                    type="date"
                    className="pdetail-date-picker-input"
                    value={startDate}
                    min={todayStr}
                    max={maxDateStr}
                    onChange={(e) => handleStartDateChange(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="pdetail-due-date" className="pdetail-due-label">
                    Ngày trả trang phục
                  </label>
                  <input
                    id="pdetail-due-date"
                    type="date"
                    className="pdetail-date-picker-input pdetail-due-input"
                    value={dueDate}
                    min={startDate || todayStr}
                    onChange={(e) => handleDueDateChange(e.target.value)}
                  />
                </div>
              </div>

              {/* Quick pickup date links */}
              <div className="pdetail-quick-date-chips">
                <span className="pdetail-quick-date-label">Nhận nhanh:</span>
                <button
                  type="button"
                  onClick={() => setQuickStartDate(0)}
                  className={`pdetail-quick-date-btn ${startDate === todayStr ? 'active' : ''}`}
                >
                  Hôm nay
                </button>
                <span className="pdetail-quick-date-dot">•</span>
                <button
                  type="button"
                  onClick={() => setQuickStartDate(1)}
                  className={`pdetail-quick-date-btn ${startDate === tomorrowStr ? 'active' : ''}`}
                >
                  Ngày mai
                </button>
                <span className="pdetail-quick-date-dot">•</span>
                <button
                  type="button"
                  onClick={() => setQuickStartDate(3)}
                  className={`pdetail-quick-date-btn`}
                >
                  3 ngày tới
                </button>
              </div>

              {/* Duration Chips */}
              <div className="pdetail-duration-chips">
                <span className="pdetail-duration-chips-label">Gói thuê:</span>
                {DURATION_OPTIONS.map((opt) => (
                  <button
                    key={opt.days}
                    type="button"
                    onClick={() => handleSelectDuration(opt.days)}
                    className={`pdetail-duration-chip ${rentalDuration === opt.days ? 'active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Clean selected date range summary */}
              <div className="pdetail-rental-summary-line">
                <span className="pdetail-rental-summary-dates">
                  Nhận <strong>{startDateFormatted || '—'}</strong>
                </span>
                <ArrowRight size={13} className="pdetail-rental-summary-arrow" />
                <span className="pdetail-return-date-pill">
                  Trả <strong>{endDateFormatted || '—'}</strong>
                </span>
                <span className="pdetail-rental-summary-duration">{rentalDuration} ngày thuê</span>
              </div>

              {/* Date validation error */}
              {!dateRangeStatus.isValid && (
                <div className="pdetail-availability-warning" role="alert" style={{ marginTop: 10 }}>
                  <AlertTriangle size={15} />
                  <span>{dateRangeStatus.errorMessage}</span>
                </div>
              )}

              {/* Rule 4: Mobile-friendly expandable buffer help */}
              <div className="pdetail-buffer-help" style={{ marginTop: 10 }}>
                <div className="pdetail-buffer-help-summary">
                  <Info size={14} color="#a1a1aa" />
                  <span>
                    Bạn kiểm tra yêu cầu và xác nhận thanh toán tiền thuê, giữ cọc qua ví. Chi nhánh xác nhận mới giữ hàng; nếu không đáp ứng, hoàn 100% về ví.
                    <button
                      type="button"
                      className="pdetail-buffer-help-toggle"
                      aria-expanded={showBufferHelp}
                      onClick={() => setShowBufferHelp((prev) => !prev)}
                    >
                      {showBufferHelp ? 'Thu gọn' : 'Tìm hiểu'}
                    </button>
                  </span>
                </div>

                {showBufferHelp && (
                  <div className="pdetail-buffer-help-detail">
                    Chi nhánh tiếp nhận sẽ xác nhận khả năng đáp ứng và hướng dẫn các bước tiếp theo; số lượng yêu cầu không bị giới hạn bởi tồn kho hiện tại.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quantity (Always visible - Rule 3) + Single Authoritative Availability Status (Rule 2) */}
          <div className="pdetail-qty-date-container">
            <div className="pdetail-qty-date-row">
              <div className="pdetail-stepper-wrap">
                <span className="pdetail-stepper-label">Số lượng:</span>
                <div className="pdetail-stepper">
                  <button
                    type="button"
                    className="pdetail-stepper-btn"
                    disabled={!Number.isSafeInteger(quantity) || quantity <= 1 || (!isRental && isCheckingAvailability)}
                    onClick={() => {
                      const next = Math.max(1, quantity - 1);
                      setQuantity(next);
                      setQuantityDraft(String(next));
                      setQuantityError('');
                    }}
                    aria-label="Giảm số lượng"
                  >
                    -
                  </button>
                  {isRental ? (
                    <input
                      className="pdetail-stepper-value pdetail-stepper-value--input"
                      aria-label="Số lượng thuê"
                      type="text"
                      inputMode="numeric"
                      value={quantityDraft}
                      onChange={(event) => {
                        const value = event.target.value;
                        setQuantityDraft(value);
                        const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
                        const valid = Number.isSafeInteger(parsed) && parsed >= 1;
                        setQuantityError(valid ? '' : 'Số lượng phải là số nguyên dương trong giới hạn an toàn.');
                        setQuantity(valid ? parsed : NaN);
                      }}
                    />
                  ) : <span className="pdetail-stepper-value">{quantity}</span>}
                  <button
                    type="button"
                    className="pdetail-stepper-btn"
                    disabled={isRental ? (!Number.isSafeInteger(quantity) || quantity >= Number.MAX_SAFE_INTEGER) : (
                      isCheckingAvailability || isOutOfStock || quantity >= Math.min(99, availableStock ?? 0)
                    )}
                    onClick={() => {
                      if (isRental) {
                        if (Number.isSafeInteger(quantity) && quantity < Number.MAX_SAFE_INTEGER) {
                          const next = quantity + 1;
                          setQuantityDraft(String(next));
                          setQuantity(next);
                          setQuantityError('');
                        }
                      } else {
                        setQuantity((current) => Math.min(99, availableStock ?? 1, current + 1));
                      }
                    }}
                    aria-label="Tăng số lượng"
                  >
                    +
                  </button>
                </div>
              </div>

              {calculationError && <p className="pdetail-calculation-error" role="alert">{calculationError}</p>}
              {quantityError && <p className="pdetail-calculation-error" role="alert">{quantityError}</p>}
              {isRental ? (
                <div className="pdetail-stock-indicator">
                  <span className="pdetail-stock-dot" />
                  <span>Chi nhánh tiếp nhận sẽ chọn tại bước gửi yêu cầu.</span>
                </div>
              ) : isCheckingAvailability ? (
                <div className="pdetail-checking-overlay" role="status" aria-live="polite">
                  <Loader2 size={14} />
                  <span>Đang kiểm tra lịch trống...</span>
                </div>
              ) : (
                <div
                  className={`pdetail-stock-indicator ${isOutOfStock || availabilityError ? 'out-of-stock' : ''
                    }`}
                >
                  <span
                    className={`pdetail-stock-dot ${isOutOfStock || availabilityError ? 'out-of-stock' : ''
                      }`}
                  />
                  <span>
                    {availabilityError
                      ? 'Không kiểm tra được tồn kho'
                      : availableStock === null
                        ? 'Chưa xác định tồn kho'
                        : !isOutOfStock
                          ? systemStock
                            ? `Còn ${branchStock || 0} tại ${currentSelectedBranch?.name || 'chi nhánh'} · ${availableStock} trên toàn hệ thống`
                            : `Còn hàng (${availableStock} sản phẩm)`
                          : 'Hết hàng'}
                  </span>
                </div>
              )}

              {!isRental && (
                <div className="pdetail-shipping-badge">
                  <Truck size={14} />
                  <span>Giao hàng toàn quốc (1 - 3 ngày)</span>
                </div>
              )}
            </div>

            {!isRental && availabilityError && (
              <div className="pdetail-availability-warning" role="alert">
                <AlertTriangle size={15} />
                <div className="pdetail-availability-warning-body">
                  <span>{availabilityError}</span>
                  <button
                    type="button"
                    className="pdetail-branch-alt-btn"
                    onClick={handleRetryAvailability}
                    style={{ alignSelf: 'flex-start' }}
                  >
                    Kiểm tra lại
                  </button>
                </div>
              </div>
            )}

            {/* Rule 1: Warn & suggest alternatives when selected branch is OOS — NEVER silently switch */}
            {!isCheckingAvailability &&
              !availabilityError &&
              (!isRental || dateRangeStatus.isValid) &&
              matchedVariant &&
              currentSelectedBranch &&
              isOutOfStock && (
                <div className="pdetail-availability-warning" role="alert">
                  <AlertTriangle size={15} />
                  <div className="pdetail-availability-warning-body">
                    <span>
                      Chi nhánh <strong>{currentSelectedBranch.name}</strong> hiện hết hàng cho{' '}
                      {isRental ? 'khoảng ngày và ' : ''}lựa chọn này.
                    </span>
                    {alternativeBranches.length > 0 ? (
                      <div className="pdetail-branch-alt-list">
                        {alternativeBranches.slice(0, 3).map((b) => {
                          const qty = variantStock(b, matchedVariant._id);
                          const dist =
                            b.distanceKm != null ? ` (~${formatDistanceLabel(b.distanceKm)})` : '';
                          return (
                            <div key={b.locationId || b.name} className="pdetail-branch-alt-item">
                              <span>
                                <strong>{b.name}</strong>
                                {dist} — Còn {qty} sản phẩm
                              </span>
                              <button
                                type="button"
                                className="pdetail-branch-alt-btn"
                                onClick={() => setSelectedBranchId(String(b.locationId || b.name))}
                              >
                                Chọn chi nhánh này
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span>
                        {isRental
                          ? 'Gợi ý: Bạn có thể thử chọn khoảng ngày thuê khác hoặc đổi size/màu khác.'
                          : 'Gợi ý: Bạn có thể thử chọn size hoặc màu khác.'}
                      </span>
                    )}
                  </div>
                </div>
              )}

            {!isCheckingAvailability && !isOutOfStock && !isQtyExceedingStock && needsConsolidation && (
              <div className="pdetail-availability-warning" role="status">
                <Truck size={15} />
                <span>
                  Chi nhánh chỉ còn {branchStock || 0} sản phẩm, phần còn lại sẽ được gom từ nơi khác nên đơn có thể giao
                  muộn 1–2 ngày.{isRental ? ' Ngày nhận đồ phải cách hôm nay ít nhất 3 ngày.' : ''}
                </span>
              </div>
            )}

            {isQtyExceedingStock && (
              <div className="pdetail-availability-warning" role="alert">
                <AlertTriangle size={15} />
                <span>
                  Số lượng bạn chọn ({quantity}) vượt quá số lượng khả dụng ({availableStock}). Vui lòng giảm số lượng để tiếp tục.
                </span>
              </div>
            )}
          </div>

          {/* Step 5: Clear Summary & Action Buttons */}
          <div className="pdetail-order-summary">
            {!matchedVariant ? (
              <div className="pdetail-order-summary-row">
                <span className="pdetail-order-summary-label">
                  Vui lòng chọn màu sắc và kích thước khả dụng để xem tạm tính.
                </span>
              </div>
            ) : isRental ? (
              <>
                <div className="pdetail-order-summary-row">
                  <span className="pdetail-order-summary-label">
                    Phí thuê ({rentalDuration} ngày × {quantity} bộ):
                  </span>
                  <span className="pdetail-order-summary-value">
                    {formatVND(rentalTotals.ok ? rentalTotals.lineRentalFee : null)}
                  </span>
                </div>
                {(depositAmount > 0 || !rentalTotals.ok) && (
                  <div className="pdetail-order-summary-row">
                    <span className="pdetail-order-summary-label">
                      Cọc hoàn trả ({quantity} bộ):
                    </span>
                    <span className="pdetail-order-summary-value deposit">
                      {formatVND(rentalTotals.ok ? rentalTotals.lineDeposit : null)}
                    </span>
                  </div>
                )}
                {calculationError && <p className="pdetail-calculation-error" role="alert">{calculationError}</p>}
                <div className="pdetail-order-summary-row total">
                  <span className="pdetail-order-summary-label">Tổng dự tính:</span>
                  <span className="pdetail-order-summary-value">{formatVND(subtotalAmount)}</span>
                </div>
              </>
            ) : (
              <>
                {calculationError && <p className="pdetail-calculation-error" role="alert">{calculationError}</p>}
                <div className="pdetail-order-summary-row total">
                  <span className="pdetail-order-summary-label">
                    Tổng tiền hàng ({quantity} bộ):
                  </span>
                  <span className="pdetail-order-summary-value">{formatVND(subtotalAmount)}</span>
                </div>
              </>
            )}
          </div>

          {/* Commercial CTA Row */}
          <div className="pdetail-actions-row-dual">
            <button
              type="button"
              className={`pdetail-btn-rent-now ${!canAdd ? 'pdetail-cta-disabled' : ''}`}
              onClick={handleRentNow}
              disabled={!canAdd}
              title={
                !isRental && isCheckingAvailability
                  ? 'Đang kiểm tra lịch trống'
                  : isOutOfStock
                    ? 'Sản phẩm hiện đang hết hàng tại chi nhánh này'
                    : !matchedVariant
                      ? 'Vui lòng chọn kích thước và màu sắc khả dụng'
                      : ''
              }
            >
              {!isRental && isCheckingAvailability ? (
                <Loader2 size={16} className="pdetail-loading-spinner" style={{ margin: 0, color: '#fff' }} />
              ) : isRental ? (
                <Sparkles size={16} />
              ) : (
                <ShoppingBag size={16} />
              )}
              <span>{primaryCtaLabel}</span>
              {!isCheckingAvailability && <ArrowRight size={14} />}
            </button>

            <button
              type="button"
              className={`pdetail-btn-add-cart ${!canAdd ? 'pdetail-cta-disabled' : ''}`}
              onClick={handleAddToCart}
              disabled={!canAdd}
              title={
                !isRental && isCheckingAvailability
                  ? 'Đang kiểm tra lịch trống'
                  : isOutOfStock
                    ? 'Sản phẩm hiện đang hết hàng tại chi nhánh này'
                    : !matchedVariant
                      ? 'Vui lòng chọn kích thước và màu sắc khả dụng'
                      : ''
              }
            >
              <ShoppingCart size={16} />
              <span>Thêm vào giỏ hàng</span>
            </button>
          </div>

          {/* Tertiary Chat Action — chỉ hiển thị cho Khách hàng (hoặc khách chưa đăng nhập) */}
          {(!user ||
            String(user.Role || user.role || '')
              .trim()
              .toLowerCase()
              .replace(/[\s_-]/g, '') === 'customer') && (
            <div>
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
                <MessageCircle size={15} />
                <span>
                  {currentSelectedBranch?.name
                    ? `Nhắn tin tư vấn (${currentSelectedBranch.name})`
                    : 'Nhắn tin tư vấn với Shop'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3. Lower Section: 3 Clean Tabs */}
      <div className="pdetail-tabs-section">
        <div className="pdetail-tabs-header-bar">
          <button
            type="button"
            className={`pdetail-tab-btn ${activeTab === 'desc' ? 'active' : ''}`}
            onClick={() => setActiveTab('desc')}
          >
            <FileText size={14} /> Mô tả sản phẩm
          </button>
          <button
            type="button"
            className={`pdetail-tab-btn ${activeTab === 'policy' ? 'active' : ''}`}
            onClick={() => setActiveTab('policy')}
          >
            <ShieldCheck size={14} /> {isRental ? 'Chính sách thuê' : 'Chính sách mua hàng'}
          </button>
          <button
            type="button"
            className={`pdetail-tab-btn ${activeTab === 'reviews' ? 'active' : ''}`}
            onClick={() => setActiveTab('reviews')}
          >
            <Star size={14} /> Đánh giá ({reviewsCount})
          </button>
        </div>

        <div className="pdetail-tabs-content-single">
          {activeTab === 'desc' && (
            <div className="pdetail-desc-box">
              <p className="pdetail-desc-paragraph">
                {product.description || 'Thông tin mô tả chi tiết cho sản phẩm này đang được cập nhật.'}
              </p>

              <ul className="pdetail-desc-bullets">
                {product.material && (
                  <li className="pdetail-bullet-item">
                    <span className="pdetail-bullet-check">
                      <Check size={12} />
                    </span>
                    <span>
                      <strong>Chất liệu:</strong> {product.material}
                    </span>
                  </li>
                )}
                {colorOptions.length > 0 && (
                  <li className="pdetail-bullet-item">
                    <span className="pdetail-bullet-check">
                      <Check size={12} />
                    </span>
                    <span>
                      <strong>Màu sắc:</strong> {colorOptions.map((c) => c.name || 'Mặc định').join(', ')}
                    </span>
                  </li>
                )}
                {product.brand && (
                  <li className="pdetail-bullet-item">
                    <span className="pdetail-bullet-check">
                      <Check size={12} />
                    </span>
                    <span>
                      <strong>Thương hiệu:</strong> {product.brand}
                    </span>
                  </li>
                )}
              </ul>
            </div>
          )}

          {activeTab === 'policy' && (
            <div className="pdetail-policy-box">
              <h3 className="pdetail-policy-title">
                <ShieldCheck size={16} color="#C5A880" />{' '}
                {isRental ? 'Quy chuẩn giặt hấp & Hoàn trả tiền cọc' : 'Chính sách mua bán & Bảo vệ người mua'}
              </h3>
              {isRental ? (
                <ul className="pdetail-policy-bullets">
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Kiểm duyệt chất lượng:</strong> Mọi trang phục trước khi giao đều được giặt hấp, khử khuẩn UV và kiểm tra đường may.
                    </span>
                  </li>
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Hoàn cọc minh bạch:</strong> Sau khi bạn trả đồ và hoàn tất kiểm tra tình trạng, tiền cọc được hoàn lại 100%.
                    </span>
                  </li>
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Không cần tự giặt:</strong> Vui lòng giữ gìn trang phục, tránh làm rách hoặc bám bẩn vĩnh viễn; chi phí giặt hấp đã bao gồm trong gói thuê.
                    </span>
                  </li>
                </ul>
              ) : (
                <ul className="pdetail-policy-bullets">
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Kiểm định chất lượng:</strong> Sản phẩm được kiểm tra nguồn gốc, chất liệu và độ hoàn thiện trước khi giao.
                    </span>
                  </li>
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Đồng kiểm khi nhận hàng:</strong> Quý khách được quyền kiểm tra sản phẩm trước khi xác nhận hoàn tất giao nhận.
                    </span>
                  </li>
                  <li className="pdetail-policy-item">
                    <Check size={14} className="pdetail-policy-check" />
                    <span>
                      <strong>Hỗ trợ đổi trả:</strong> Hoàn tiền hoặc đổi sản phẩm nếu có lỗi kỹ thuật hoặc sai khác mô tả.
                    </span>
                  </li>
                </ul>
              )}
            </div>
          )}

          {/* Reviews (Đánh giá thực tế từ khách hàng đã thuê/mua) */}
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
              ) : reviewsError ? (
                <div role="alert">
                  Chưa tải được đánh giá. <button type="button" onClick={fetchReviewsData}>Thử lại</button>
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
                  allProducts={reviewProducts}
                  onSuccess={() => {
                    fetchReviewsData();
                    setEligibleReviewOrders((prev) => prev.slice(1));
                  }}
                />
              )}
            </div>
          )}

        </div>
      </div>

      {/* 4. Similar Products */}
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
              const itemPrice =
                item.rentalPricePer3Days ||
                (item.rentalPricePerDay ? item.rentalPricePerDay * 3 : item.salePrice || 0);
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

      {/* 5. Size Chart + AI Measurement Modal */}
      {showSizeModal && (
        <div className="pdetail-modal-overlay" onClick={() => setShowSizeModal(false)}>
          <div className="pdetail-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="pdetail-modal-header">
              <h3 className="pdetail-modal-title">
                <Ruler size={18} color="#C5A880" /> Chọn kích thước phù hợp
              </h3>
              <button
                type="button"
                className="pdetail-modal-close-btn"
                onClick={() => setShowSizeModal(false)}
                aria-label="Đóng"
              >
                <X size={18} />
              </button>
            </div>

            <div className="pdetail-modal-tabs">
              <button
                type="button"
                className={`pdetail-modal-tab-btn ${sizeModalTab === 'chart' ? 'active' : ''}`}
                onClick={() => setSizeModalTab('chart')}
              >
                Bảng size chuẩn (cm)
              </button>
              <button
                type="button"
                className={`pdetail-modal-tab-btn ${sizeModalTab === 'ai' ? 'active' : ''}`}
                onClick={() => setSizeModalTab('ai')}
              >
                Gợi ý theo số đo
              </button>
            </div>

            {sizeModalTab === 'chart' ? (
              <div className="pdetail-size-table-wrap">
                <table className="pdetail-size-chart-table">
                  <thead>
                    <tr>
                      <th>Size</th>
                      <th>Ngực</th>
                      <th>Eo</th>
                      <th>Mông</th>
                      <th>Chiều cao</th>
                    </tr>
                  </thead>
                  <tbody>
                    {SIZE_CHART_ROWS.map((row) => (
                      <tr key={row.size}>
                        <td>{row.size}</td>
                        <td>{row.chest}</td>
                        <td>{row.waist}</td>
                        <td>{row.hips}</td>
                        <td>{row.height}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <>
                <p className="pdetail-modal-desc">
                  Nhập 3 chỉ số cơ thể của bạn (cm) để hệ thống gợi ý kích cỡ vừa vặn nhất:
                </p>

                <form onSubmit={handleCalculateAiSize} className="pdetail-modal-form">
                  <div className="pdetail-input-group">
                    <label htmlFor="ai-chest">Vòng 1 - Ngực (cm)</label>
                    <input
                      id="ai-chest"
                      type="number"
                      placeholder="Ví dụ: 86"
                      value={aiChest}
                      onChange={(e) => setAiChest(e.target.value)}
                      required
                    />
                  </div>

                  <div className="pdetail-input-group">
                    <label htmlFor="ai-waist">Vòng 2 - Eo (cm)</label>
                    <input
                      id="ai-waist"
                      type="number"
                      placeholder="Ví dụ: 66"
                      value={aiWaist}
                      onChange={(e) => setAiWaist(e.target.value)}
                      required
                    />
                  </div>

                  <div className="pdetail-input-group">
                    <label htmlFor="ai-hips">Vòng 3 - Mông (cm)</label>
                    <input
                      id="ai-hips"
                      type="number"
                      placeholder="Ví dụ: 92"
                      value={aiHips}
                      onChange={(e) => setAiHips(e.target.value)}
                      required
                    />
                  </div>

                  {aiSuggestedSize && (
                    <div className="pdetail-ai-result">
                      <div className="pdetail-ai-result-label">KÍCH CỠ GỢI Ý CHO BẠN</div>
                      <div className="pdetail-ai-result-size">SIZE {aiSuggestedSize}</div>
                      <div className="pdetail-ai-result-note">
                        {sizeOptions.some((s) => s.name === aiSuggestedSize)
                          ? `Đã chọn Size ${aiSuggestedSize} cho màu ${selectedColor || 'hiện tại'}.`
                          : `Màu ${selectedColor || 'hiện tại'} không có sẵn Size ${aiSuggestedSize}.`}
                      </div>
                    </div>
                  )}

                  <button type="submit" className="pdetail-btn-rent-now pdetail-modal-submit">
                    <Calculator size={16} /> Tính kích cỡ phù hợp
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* 6. Mobile Sticky Bottom Bar (hidden when modal/keyboard is open) */}
      <div
        className={`pdetail-mobile-bottom-bar ${showSizeModal || isKeyboardOpen ? 'hidden-for-keyboard' : ''
          }`}
      >
        <div className="pdetail-mobile-bottom-price">
          <span className="pdetail-mobile-bottom-price-main">
            {!isRental && isCheckingAvailability
              ? 'Đang kiểm tra...'
              : matchedVariant
                ? formatVND(subtotalAmount)
                : 'Chọn kích thước'}
          </span>
          <span className="pdetail-mobile-bottom-price-sub">
            {isRental ? `${rentalDuration} ngày × ${quantity} bộ` : `${quantity} bộ`}
          </span>
        </div>

        <button
          type="button"
          className="pdetail-mobile-bottom-cta"
          onClick={handleRentNow}
          disabled={!canAdd}
        >
          <span>{primaryCtaLabel}</span>
          {!isCheckingAvailability && <ArrowRight size={14} />}
        </button>
      </div>

      <Footer />
    </div>
  );
}
