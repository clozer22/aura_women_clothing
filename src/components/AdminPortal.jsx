import React, { useState, useEffect, useRef, useTransition, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { User, ShoppingBag, Sliders, ArrowLeft, Search, Plus, X, Globe, Save, Trash2, LogOut, Upload, AlertTriangle, XCircle, Check, Edit, Star, Menu, ChevronLeft, ChevronRight, Loader2, LayoutDashboard, TrendingUp, Package, ShieldCheck, Users, CheckCircle2, DollarSign, Boxes, ArrowUpRight, Sparkles, RefreshCw, Bell, ExternalLink, MessageSquare } from 'lucide-react';
import { PRODUCTS } from '../data/products';
import { supabaseAdmin as supabase } from '../lib/supabaseClient';
import { invalidateProductsCache, saveCachedProducts, getCachedProducts } from '../lib/productCache';
import { fetchSiteVisitorStats } from '../lib/visitorTracking';

// Synchronous imports for instant admin tab switching & zero chunk-load race conditions across deployments
import AdminDashboardTab from './admin/AdminDashboardTab';
import AdminProductsTab from './admin/AdminProductsTab';
import AdminOrdersTab from './admin/AdminOrdersTab';
import AdminReviewsTab from './admin/AdminReviewsTab';
import AdminCustomizerTab from './admin/AdminCustomizerTab';
import AdminProfileTab from './admin/AdminProfileTab';
import AdminStaffTab from './admin/AdminStaffTab';
import AdminCustomersTab from './admin/AdminCustomersTab';
import AdminPromotionsTab from './admin/AdminPromotionsTab';
import AdminChatTab from './admin/AdminChatTab';
import AdminFinanceTab from './admin/AdminFinanceTab';
import AdminProductModal from './admin/AdminProductModal';
import AdminBulkModal from './admin/AdminBulkModal';

const isVideoUrl = (url) => url && (url.startsWith('data:video/') || url.match(/\.(mp4|mov|webm)($|\?)/i));

export const isAdminEmail = (email) => {
  if (!email) return false;
  const lower = email.toLowerCase().trim();
  return lower.endsWith('@admin.com') || lower.endsWith('@superadmin.com') || lower.endsWith('@aura.com');
};

export const getAdminRole = (email) => {
  if (!email) return 'Admin';
  const lower = email.toLowerCase().trim();
  if (lower.endsWith('@superadmin.com')) return 'Super Admin';
  if (lower.endsWith('@admin.com')) return 'Admin';
  if (lower.includes('super')) return 'Super Admin';
  return 'Admin';
};

// Persistent Module-Level & SessionStorage Page Cache (survives re-renders and reloads)
const memoryPageCache = new Map();

const getPageFromCache = (key) => {
  if (memoryPageCache.has(key)) {
    return memoryPageCache.get(key);
  }
  try {
    const raw = sessionStorage.getItem(`aura_p_cache_${key}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      memoryPageCache.set(key, parsed);
      return parsed;
    }
  } catch (e) {
    // ignore
  }
  return null;
};

const setPageToCache = (key, data, count) => {
  const payload = { data, count, timestamp: Date.now() };
  memoryPageCache.set(key, payload);
  try {
    sessionStorage.setItem(`aura_p_cache_${key}`, JSON.stringify(payload));
  } catch (e) {
    // ignore
  }
};

const clearAllPageCache = () => {
  memoryPageCache.clear();
  try {
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('aura_p_cache_')) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => sessionStorage.removeItem(k));
  } catch (e) {
    // ignore
  }
};

const updateFeaturedInPageCache = (productId, isFeatured) => {
  memoryPageCache.forEach((val, key) => {
    if (Array.isArray(val.data)) {
      val.data = val.data.map(p => p.id === productId ? { ...p, isFeatured } : p);
      try {
        sessionStorage.setItem(`aura_p_cache_${key}`, JSON.stringify(val));
      } catch (e) { }
    }
  });
};

export default function AdminPortal({
  onClosePortal,
  heroConfig,
  onUpdateHeroConfig,
  onRefreshData
}) {
  const [session, setSession] = useState(null);
  const isAdmin = !!(session?.user?.email && isAdminEmail(session.user.email));
  const adminRole = getAdminRole(session?.user?.email);

  // Login credentials states
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Persistent Tab & Navigation states
  const VALID_ADMIN_TABS = ['dashboard', 'products', 'orders', 'finance', 'customers', 'promotions', 'reviews', 'customize', 'profile', 'staff', 'messages'];

  const getInitialActiveTab = () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabFromUrl = params.get('tab');
      if (tabFromUrl && VALID_ADMIN_TABS.includes(tabFromUrl)) {
        return tabFromUrl;
      }
      const savedTab = sessionStorage.getItem('aura_admin_active_tab');
      if (savedTab && VALID_ADMIN_TABS.includes(savedTab)) {
        return savedTab;
      }
    } catch (e) {
      // ignore
    }
    return 'dashboard';
  };

  const getInitialSubfilter = () => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('subfilter') || sessionStorage.getItem('aura_admin_order_subfilter') || 'ALL';
    } catch {
      return 'ALL';
    }
  };

  // Dashboard states
  const [activeTab, setActiveTab] = useState(getInitialActiveTab); // 'dashboard' | 'products' | 'orders' | 'reviews' | 'customize' | 'profile' | 'customers' | 'promotions' | 'staff'
  const [isPendingTab, startTabTransition] = useTransition();

  // Orders Management & TikTok Shop Fulfillment Pipeline states
  const [ordersList, setOrdersList] = useState([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [paginatedOrders, setPaginatedOrders] = useState([]);
  const [ordersPage, setOrdersPage] = useState(1);
  const ordersPageSize = 20;
  const [totalOrdersCount, setTotalOrdersCount] = useState(0);
  const [isLoadingOrdersPage, setIsLoadingOrdersPage] = useState(false);
  const [orderFilterTab, setOrderFilterTab] = useState(getInitialSubfilter);
  const [orderCounts, setOrderCounts] = useState({
    total: 0,
    toShip: 0,
    awaitingShipment: 0,
    awaitingCollection: 0,
    shipped: 0,
    toDeliver: 0,
    delivered: 0,
    cancelled: 0,
    returned: 0,
    failedToDeliver: 0
  });

  // Customer Reviews & Ratings states
  const [customerReviews, setCustomerReviews] = useState([]);
  const [isLoadingReviews, setIsLoadingReviews] = useState(false);

  // Website Visitors Traffic states
  const [visitorStats, setVisitorStats] = useState({ totalVisits: 0, todayVisits: 0 });

  // Granular page permissions state
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [permissions, setPermissions] = useState(['dashboard', 'products', 'orders', 'finance', 'messages', 'reviews', 'customize', 'profile']);

  const hasPermission = useCallback((tabKey) => {
    if (adminRole === 'Super Admin') return true;
    if (tabKey === 'staff') return adminRole === 'Super Admin';
    if (!permissions || !Array.isArray(permissions)) return true;
    if (tabKey === 'finance' || tabKey === 'customers') {
      return permissions.includes(tabKey) || permissions.includes('orders');
    }
    if (tabKey === 'promotions') {
      return permissions.includes(tabKey) || permissions.includes('products');
    }
    return permissions.includes(tabKey);
  }, [adminRole, permissions]);

  // Sync active tab to sessionStorage and URL query parameter (without reloading)
  useEffect(() => {
    try {
      sessionStorage.setItem('aura_admin_active_tab', activeTab);
      const url = new URL(window.location.href);
      if (url.searchParams.get('tab') !== activeTab) {
        url.searchParams.set('tab', activeTab);
        window.history.replaceState({}, '', url.toString());
      }
    } catch (e) { }
  }, [activeTab]);

  // Handle browser back and forward navigation
  useEffect(() => {
    const handlePopState = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const tabFromUrl = params.get('tab');
        if (tabFromUrl && VALID_ADMIN_TABS.includes(tabFromUrl) && hasPermission(tabFromUrl)) {
          setActiveTab(tabFromUrl);
        }
      } catch (e) { }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [hasPermission]);

  const handleTabChange = useCallback((tab) => {
    if (!hasPermission(tab)) {
      return;
    }
    try {
      sessionStorage.setItem('aura_admin_active_tab', tab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      window.history.replaceState({}, '', url.toString());
    } catch (e) { }

    setActiveTab(tab);
  }, [hasPermission]);

  const handleNavigateTab = useCallback((tab, subfilter = null) => {
    if (!hasPermission(tab)) {
      return;
    }
    const normalizedSubfilter = subfilter === 'DELIVERED' ? 'COMPLETED' : subfilter;
    try {
      sessionStorage.setItem('aura_admin_active_tab', tab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      if (normalizedSubfilter) {
        url.searchParams.set('subfilter', normalizedSubfilter);
        url.searchParams.set('orderTab', normalizedSubfilter);
        sessionStorage.setItem('aura_admin_order_subfilter', normalizedSubfilter);
        sessionStorage.setItem('aura_admin_order_tab', normalizedSubfilter);
      }
      window.history.replaceState({}, '', url.toString());
    } catch (e) { }

    if (normalizedSubfilter) {
      setOrderFilterTab(normalizedSubfilter);
    }
    setActiveTab(tab);
  }, [hasPermission]);

  const [dashboardStats, setDashboardStats] = useState({
    totalSales: 0,
    paidOrdersCount: 0,
    totalStock: 0,
    totalProducts: 0,
    lowStockCount: 0,
    lowStockItems: [],
    adminCount: 1,
    verifiedUserCount: 0,
    recentOrders: [],
  });
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [productList, setProductList] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all'); // 'all' | 'top' | 'bottom'

  // Server-Side Range Pagination States
  const isInitialFilterMount = useRef(true);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;
  const [totalProductsCount, setTotalProductsCount] = useState(0);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [featuredCount, setFeaturedCount] = useState(0);

  const [isCheckingSession, setIsCheckingSession] = useState(true);

  // Dynamic profile loaded from admin_profiles table
  const [isLoadingProfile, setIsLoadingProfile] = useState(true);
  const [profile, setProfile] = useState({
    name: 'Yzelle Lim',
    role_title: 'CEO',
    avatar_url: '',
    bio: 'Bespoke designer commanding elegance for the modern profile.',
    email: ''
  });

  // Profile edit states
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [editProfileForm, setEditProfileForm] = useState({
    name: 'Yzelle Lim',
    role_title: 'CEO',
    avatar_url: '',
    bio: 'Bespoke designer commanding elegance for the modern profile.',
    email: ''
  });

  // Modals / Form states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addProductModalMode, setAddProductModalMode] = useState('single');
  const [editingProductId, setEditingProductId] = useState(null);
  const [newProduct, setNewProduct] = useState({
    name: '',
    category: 'Tops',
    mainCategory: 'top',
    subType: '',
    price: '',
    originalPrice: '',
    discountPercent: '',
    discountBadge: '',
    qty: '',
    colorsRaw: '',
    sizes: 'XXS-XS, S-M, L, XL',
    image: '',
    sizeChart: '',
    descriptionLabel: 'Description',
    description: '',
    shopeeLink: '',
    rating: '',
    solds: '',
    statusBadge: ''
  });

  // Local customize states preloaded from heroConfig props
  const [localHeroConfig, setLocalHeroConfig] = useState(heroConfig);
  const [isUploadingPoster, setIsUploadingPoster] = useState(false);
  const [isUploadingAboutMedia, setIsUploadingAboutMedia] = useState(false);
  const [isUploadingProductImage, setIsUploadingProductImage] = useState(false);
  const [isUploadingSizeChart, setIsUploadingSizeChart] = useState(false);
  const [isSavingTheme, setIsSavingTheme] = useState(false);
  const [notification, setNotification] = useState(null); // { type: 'success' | 'error' | 'warning', title: string, message: string }
  const [confirmDialog, setConfirmDialog] = useState(null); // { message: string, onConfirm: () => void }
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [selectedProductIds, setSelectedProductIds] = useState([]);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkSizeChart, setBulkSizeChart] = useState('');

  // Notification Bell Center State
  const [adminNotifications, setAdminNotifications] = useState(() => {
    try {
      const saved = localStorage.getItem('aura_admin_notifications');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });
  const [isNotifDropdownOpen, setIsNotifDropdownOpen] = useState(false);
  const notifDropdownRef = useRef(null);

  const addNotification = (item) => {
    const newNotif = {
      id: item.id || `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title: item.title,
      message: item.message,
      type: item.type || 'order',
      timestamp: new Date().toISOString(),
      read: false,
      orderReference: item.orderReference || null,
      amount: item.amount || null,
      customerName: item.customerName || null,
    };
    setAdminNotifications((prev) => {
      const next = [newNotif, ...prev.slice(0, 49)];
      try {
        localStorage.setItem('aura_admin_notifications', JSON.stringify(next));
      } catch (e) { }
      return next;
    });
  };

  const markAllNotificationsAsRead = () => {
    setAdminNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      try {
        localStorage.setItem('aura_admin_notifications', JSON.stringify(next));
      } catch (e) { }
      return next;
    });
  };

  const clearAllNotifications = () => {
    setAdminNotifications([]);
    try {
      localStorage.removeItem('aura_admin_notifications');
    } catch (e) { }
  };

  const markNotificationAsRead = (id) => {
    setAdminNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      try {
        localStorage.setItem('aura_admin_notifications', JSON.stringify(next));
      } catch (e) { }
      return next;
    });
  };

  const formatNotifTime = (isoString) => {
    if (!isoString) return '';
    try {
      const diffMs = Date.now() - new Date(isoString).getTime();
      const diffMins = Math.floor(diffMs / 60000);
      if (diffMins < 1) return 'Just now';
      if (diffMins < 60) return `${diffMins}m ago`;
      const diffHours = Math.floor(diffMins / 60);
      if (diffHours < 24) return `${diffHours}h ago`;
      const diffDays = Math.floor(diffHours / 24);
      return `${diffDays}d ago`;
    } catch (e) {
      return '';
    }
  };

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (notifDropdownRef.current && !notifDropdownRef.current.contains(event.target)) {
        setIsNotifDropdownOpen(false);
      }
    };
    if (isNotifDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isNotifDropdownOpen]);

  const triggerNotification = (type, title, message) => {
    setNotification({ type, title, message });
  };

  useEffect(() => {
    if (heroConfig) {
      setLocalHeroConfig(heroConfig);
    }
  }, [heroConfig]);

  // Generic Media Upload Handler with Base64 fallback
  const handleMediaUpload = async (e, type) => {
    const file = e.target.files[0];
    if (!file) return;

    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);
    const isVideo = file.type.startsWith('video/') ||
      file.type.toLowerCase().includes('quicktime') ||
      !!file.name.toLowerCase().match(/\.(mp4|webm|mov|ogg|qt|m4v|avi|mkv)$/i);

    if (!isImage && !isVideo) {
      triggerNotification('warning', 'Invalid File Format', 'Only images (PNG, JPG, JPEG) and videos (MP4, MOV, WEBM) are allowed.');
      return;
    }

    if (type === 'poster') {
      setIsUploadingPoster(true);
    } else {
      setIsUploadingAboutMedia(true);
    }

    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `${type}_media_${Date.now()}.${fileExt}`;
      const filePath = `${fileName}`;

      // Upload to bucket 'storefront'
      const { data, error: uploadError } = await supabase.storage
        .from('storefront')
        .upload(filePath, file, { cacheControl: '31536000', upsert: true });

      if (!uploadError && data) {
        // Get public URL
        const { data: { publicUrl } } = supabase.storage
          .from('storefront')
          .getPublicUrl(filePath);

        if (type === 'poster') {
          setLocalHeroConfig(prev => ({
            ...prev,
            posterUrl: publicUrl
          }));
        } else {
          const isVideoFile = file.type.startsWith('video/') ||
            file.type.toLowerCase().includes('quicktime') ||
            !!file.name.toLowerCase().match(/\.(mp4|webm|mov|ogg|qt|m4v|avi|mkv)$/i);
          setLocalHeroConfig(prev => ({
            ...prev,
            aboutMediaUrl: publicUrl,
            aboutMediaType: isVideoFile ? 'video' : 'image'
          }));
        }
      } else {
        // Base64 Fallback
        console.warn('Storage upload failed, utilizing Base64 fallback:', uploadError?.message);
        const reader = new FileReader();
        reader.onload = (event) => {
          if (type === 'poster') {
            setLocalHeroConfig(prev => ({
              ...prev,
              posterUrl: event.target.result
            }));
          } else {
            const isVideoFile = file.type.startsWith('video/') ||
              file.type.toLowerCase().includes('quicktime') ||
              !!file.name.toLowerCase().match(/\.(mp4|webm|mov|ogg|qt|m4v|avi|mkv)$/i);
            setLocalHeroConfig(prev => ({
              ...prev,
              aboutMediaUrl: event.target.result,
              aboutMediaType: isVideoFile ? 'video' : 'image'
            }));
          }
        };
        reader.readAsDataURL(file);
      }
    } catch (err) {
      triggerNotification('error', 'Upload Failed', err.message);
    } finally {
      if (type === 'poster') {
        setIsUploadingPoster(false);
      } else {
        setIsUploadingAboutMedia(false);
      }
    }
  };

  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  const handleAvatarUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);
    if (!isImage) {
      triggerNotification('warning', 'Invalid File Format', 'Only image files (PNG, JPG, JPEG) are allowed.');
      return;
    }

    setIsUploadingAvatar(true);
    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `profile_avatar_${session?.user?.id || 'admin'}_${Date.now()}.${fileExt}`;
      const filePath = `avatars/${fileName}`;

      const { data, error: uploadError } = await supabase.storage
        .from('storefront')
        .upload(filePath, file, { cacheControl: '31536000', upsert: true });

      if (!uploadError && data) {
        const { data: { publicUrl } } = supabase.storage
          .from('storefront')
          .getPublicUrl(filePath);

        setEditProfileForm(prev => ({
          ...prev,
          avatar_url: publicUrl
        }));
        triggerNotification('success', 'Upload Successful', 'Profile photo uploaded successfully.');
      } else {
        console.warn('Storage upload failed, utilizing Base64 fallback:', uploadError?.message);
        const reader = new FileReader();
        reader.onload = (event) => {
          setEditProfileForm(prev => ({
            ...prev,
            avatar_url: event.target.result
          }));
          triggerNotification('success', 'Upload Successful', 'Profile photo loaded as Base64.');
        };
        reader.readAsDataURL(file);
      }
    } catch (err) {
      triggerNotification('error', 'Upload Failed', err.message);
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const validateImageDimensions = (file) => {
    return new Promise((resolve) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      img.src = objectUrl;
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve({
          width: img.naturalWidth,
          height: img.naturalHeight,
          isPortrait: img.naturalHeight > img.naturalWidth
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      };
    });
  };

  const handleProductImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const isVideo = file.type.startsWith('video/') || !!file.name.toLowerCase().match(/\.(mp4|mov|webm)$/i);
    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);

    if (!isImage && !isVideo) {
      triggerNotification('warning', 'Invalid File Format', 'Only image and video files (PNG, JPG, JPEG, WEBP, MP4, MOV, WEBM) are allowed.');
      return;
    }

    setIsUploadingProductImage(true);
    try {
      if (isImage) {
        const dimensions = await validateImageDimensions(file);
        if (dimensions) {
          if (!dimensions.isPortrait) {
            triggerNotification(
              'error',
              'Invalid Image Orientation',
              `Aura collection layouts require portrait photos (height must be greater than width). Uploaded size: ${dimensions.width}x${dimensions.height}px.`
            );
            setIsUploadingProductImage(false);
            return;
          }
          if (dimensions.height < 600) {
            triggerNotification(
              'warning',
              'Low Resolution Warning',
              `We recommend portrait images with at least 600px height for optimal display. Uploaded size: ${dimensions.width}x${dimensions.height}px.`
            );
          }
        }
      }

      const fileExt = file.name.split('.').pop();
      const fileName = `product_${Date.now()}.${fileExt}`;
      const filePath = `products/${fileName}`;

      const { data, error: uploadError } = await supabase.storage
        .from('storefront')
        .upload(filePath, file, { cacheControl: '31536000', upsert: true });

      if (!uploadError && data) {
        const { data: { publicUrl } } = supabase.storage
          .from('storefront')
          .getPublicUrl(filePath);

        setNewProduct(prev => ({
          ...prev,
          image: publicUrl
        }));
      } else {
        console.warn('Storage upload failed, utilizing Base64 fallback:', uploadError?.message);
        const reader = new FileReader();
        reader.onload = (event) => {
          setNewProduct(prev => ({
            ...prev,
            image: event.target.result
          }));
        };
        reader.readAsDataURL(file);
      }
    } catch (err) {
      triggerNotification('error', 'Upload Failed', err.message);
    } finally {
      setIsUploadingProductImage(false);
    }
  };

  const handleSizeChartUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);
    if (!isImage) {
      triggerNotification('warning', 'Invalid File Format', 'Only image files (PNG, JPG, JPEG, WEBP) are allowed for size charts.');
      return;
    }

    setIsUploadingSizeChart(true);
    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `sizechart_${Date.now()}.${fileExt}`;
      const filePath = `products/${fileName}`;

      const { data, error: uploadError } = await supabase.storage
        .from('storefront')
        .upload(filePath, file, { cacheControl: '31536000', upsert: true });

      if (!uploadError && data) {
        const { data: { publicUrl } } = supabase.storage
          .from('storefront')
          .getPublicUrl(filePath);

        setNewProduct(prev => ({
          ...prev,
          sizeChart: publicUrl
        }));
      } else {
        console.warn('Storage upload failed, utilizing Base64 fallback:', uploadError?.message);
        const reader = new FileReader();
        reader.onload = (event) => {
          setNewProduct(prev => ({
            ...prev,
            sizeChart: event.target.result
          }));
        };
        reader.readAsDataURL(file);
      }
    } catch (err) {
      triggerNotification('error', 'Upload Failed', err.message);
    } finally {
      setIsUploadingSizeChart(false);
    }
  };

  // Monitor Supabase admin session changes using isolated admin client
  useEffect(() => {
    let active = true;

    // Check initial session from secure vault
    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (active) {
        setSession(initialSession);
        setIsCheckingSession(false);
      }
    }).catch(() => {
      if (active) setIsCheckingSession(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (active) {
        setSession(session);
        setIsCheckingSession(false);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // 1. Fetch admin profile details
  const fetchAdminProfile = async () => {
    if (!session?.user) return;
    setIsLoadingProfile(true);
    try {
      const { data: profData, error: profErr } = await supabase
        .from('admin_profiles')
        .select('*')
        .or(`id.eq.${session.user.id},email.ilike.${(session.user.email || '').toLowerCase()}`)
        .maybeSingle();

      if (profErr) throw profErr;
      if (!profData || profData.is_active === false) {
        await supabase.auth.signOut();
        setSession(null);
        setAuthError('Access Denied: Your administrator account is inactive or not authorized.');
        return;
      }

      if (profData) {
        const profObj = {
          name: profData.name || session.user.user_metadata?.full_name || 'Administrator',
          role_title: profData.role_title || (adminRole === 'Super Admin' ? 'Super Administrator' : 'Administrator'),
          avatar_url: profData.avatar_url || '',
          bio: profData.bio || 'Bespoke designer commanding elegance for the modern profile.',
          email: session.user.email,
          role: profData.role || adminRole,
          permissions: profData.permissions || ['dashboard', 'products', 'orders', 'finance', 'reviews', 'customize', 'profile'],
          is_active: profData.is_active !== false,
        };
        setProfile(profObj);
        setEditProfileForm(profObj);
        if (profData.permissions && Array.isArray(profData.permissions)) {
          setPermissions(profData.permissions);
          const isTabPermitted =
            adminRole === 'Super Admin' ||
            profData.permissions.includes(activeTab) ||
            ((activeTab === 'finance' || activeTab === 'customers') && profData.permissions.includes('orders')) ||
            (activeTab === 'promotions' && profData.permissions.includes('products'));
          if (!isTabPermitted) {
            const firstAllowed = profData.permissions[0] || 'dashboard';
            setActiveTab(firstAllowed);
          }
        }
      }
    } catch (err) {
      console.warn('Admin profile fetch notice:', err.message);
      const defaultProf = {
        name: session.user.user_metadata?.full_name || session.user.email?.split('@')[0] || 'Administrator',
        role_title: adminRole === 'Super Admin' ? 'Super Administrator' : 'Administrator',
        avatar_url: '',
        bio: 'Bespoke designer commanding elegance for the modern profile.',
        email: session.user.email
      };
      setProfile(defaultProf);
      setEditProfileForm(defaultProf);
    } finally {
      setIsLoadingProfile(false);
    }
  };

  // 0. Fetch high-level analytics & metrics for the Main Dashboard
  const fetchDashboardStats = async () => {
    if (!session?.user) return;
    setIsLoadingStats(true);
    try {
      // 1. Fetch all products for stock calculations, low stock alerts, and pagination pre-warming
      const { data: prodsData, error: prodsErr } = await supabase
        .from('products')
        .select('*')
        .order('createdAt', { ascending: false });

      let totalStock = 0;
      let lowStockItems = [];
      let totalProducts = 0;

      if (!prodsErr && prodsData) {
        totalProducts = prodsData.length;
        totalStock = prodsData.reduce((acc, p) => acc + (Number(p.qty) || 0), 0);
        lowStockItems = [...prodsData].filter(p => (Number(p.qty) || 0) <= 10).sort((a, b) => (Number(a.qty) || 0) - (Number(b.qty) || 0));

        // Synchronize featured count directly from catalog
        const fCount = prodsData.filter(p => p.isFeatured).length;
        setFeaturedCount(fCount);

        // Pre-warm all page cache entries so pagination is 100% instantaneous
        saveCachedProducts(prodsData);
        const totalP = Math.ceil(totalProducts / pageSize);
        for (let p = 1; p <= totalP; p++) {
          const pKey = `p_${p}_s__c_all`;
          const pSlice = prodsData.slice((p - 1) * pageSize, p * pageSize);
          setPageToCache(pKey, pSlice, totalProducts);
        }
      }

      // 2. Fetch orders for total sales revenue, order fulfillment pipeline, & recent activity
      setIsLoadingOrders(true);
      let totalSales = 0;
      let paidOrdersCount = 0;
      let recentOrders = [];
      const counts = {
        total: 0,
        toShip: 0,
        shipped: 0,
        toDeliver: 0,
        delivered: 0,
        cancelled: 0,
        returned: 0,
        failedToDeliver: 0
      };

      try {
        const { data: ordersData, error: ordersErr } = await supabase
          .from('orders')
          .select('*')
          .order('created_at', { ascending: false });

        if (ordersErr) {
          console.error('[AdminPortal] Error loading orders from Supabase:', ordersErr.message || ordersErr);
        }

        if (!ordersErr && ordersData) {
          console.log(`[AdminPortal] Successfully loaded ${ordersData.length} orders.`);
          setOrdersList(ordersData);
          counts.total = ordersData.length;
          recentOrders = ordersData.slice(0, 6);

          ordersData.forEach(o => {
            const s = (o.status || 'PENDING').toUpperCase();
            const p = (o.payment_status || '').toUpperCase();
            const m = (o.payment_method || '').toUpperCase();
            const isCod = m === 'COD' || m.includes('CASH ON DELIVERY') || m === 'CASH';
            const isCancelledOrRefunded = s === 'CANCELLED' || s === 'RETURNED' || s === 'REFUNDED' || p === 'REFUNDED' || p === 'REFUND_PENDING';

            // COD orders are ONLY counted in Total Sales when actually DELIVERED (never before delivery)
            const isPaid = !isCancelledOrRefunded && (
              isCod
                ? ((s === 'DELIVERED' || s === 'COMPLETED') && p !== 'CANCELLED')
                : p === 'PAID'
            );
            if (isPaid) {
              const netSales = Math.max(0, (Number(o.total_amount) || 0) - (Number(o.shipping_fee) || 0));
              totalSales += netSales;
              paidOrdersCount += 1;
            }

            if (s === 'AWAITING_COLLECTION') {
              counts.toShip += 1;
              counts.awaitingCollection = (counts.awaitingCollection || 0) + 1;
            } else if (s === 'PENDING' || s === 'PROCESSING' || s === 'TO_SHIP' || s === 'AWAITING_SHIPMENT') {
              counts.toShip += 1;
              counts.awaitingShipment = (counts.awaitingShipment || 0) + 1;
            } else if (s === 'SHIPPED') {
              counts.shipped += 1;
            } else if (s === 'TO_DELIVER' || s === 'OUT_FOR_DELIVERY') {
              counts.toDeliver += 1;
            } else if (s === 'DELIVERED' || s === 'COMPLETED') {
              counts.delivered += 1;
            } else if (s === 'CANCELLED') {
              counts.cancelled += 1;
            } else if (s === 'RETURNED' || s === 'REFUNDED') {
              counts.returned += 1;
            } else if (s === 'FAILED_TO_DELIVER' || s === 'DELIVERY_FAILED') {
              counts.failedToDeliver += 1;
            }
          });
          setOrderCounts(counts);
        }
      } catch (ordErr) {
        console.warn('Orders fetch note:', ordErr.message);
      } finally {
        setIsLoadingOrders(false);
      }

      // 3. Fetch Customer Reviews & Ratings
      setIsLoadingReviews(true);
      try {
        const { data: revsData } = await supabase
          .from('product_reviews')
          .select('*')
          .order('created_at', { ascending: false });
        if (revsData) {
          setCustomerReviews(revsData);
        }
      } catch (rErr) {
        console.debug('Customer reviews fetch note:', rErr?.message);
      } finally {
        setIsLoadingReviews(false);
      }

      // 4. Fetch Website Visitor Traffic Analytics
      try {
        const vStats = await fetchSiteVisitorStats();
        setVisitorStats(vStats);
      } catch (vErr) {
        console.debug('Visitor tracking note:', vErr?.message);
      }

      // 5. Count active administrators
      let adminCount = 1;
      try {
        const { data: adminData } = await supabase
          .from('admin_profiles')
          .select('id, email');

        const adminSet = new Set((adminData || []).map(a => a.id || a.email).filter(Boolean));
        if (session?.user?.id) adminSet.add(session.user.id);
        if (session?.user?.email) adminSet.add(session.user.email);
        adminCount = Math.max(1, adminSet.size);
      } catch (admErr) {
        console.warn('Admin count note:', admErr.message);
      }

      // 6. Count verified customer users (excluding admin accounts)
      let verifiedUserCount = 0;
      try {
        const { data: userData, error: userErr } = await supabase
          .from('user_profiles')
          .select('id, email, role');

        if (!userErr && userData) {
          const verifiedUsers = userData.filter(u => {
            if (!u.email) return false;
            if (isAdminEmail(u.email)) return false;
            return true;
          });
          verifiedUserCount = verifiedUsers.length;
        }
      } catch (uErr) {
        console.warn('User profiles note:', uErr.message);
      }

      // 7. Count unread customer service chat tickets
      try {
        const { data: ticketsData } = await supabase
          .from('chat_tickets')
          .select('unread_admin_count');
        if (ticketsData) {
          const unreadSum = ticketsData.reduce((acc, t) => acc + (t.unread_admin_count || 0), 0);
          setUnreadChatCount(unreadSum);
        }
      } catch (cErr) {
        console.debug('Chat tickets count note:', cErr?.message);
      }

      setDashboardStats({
        totalSales,
        paidOrdersCount,
        totalStock,
        totalProducts,
        lowStockCount: lowStockItems.length,
        lowStockItems,
        topSolds: [...(prodsData || [])].sort((a, b) => (Number(b.solds) || 0) - (Number(a.solds) || 0)).slice(0, 5),
        adminCount,
        verifiedUserCount,
        recentOrders,
      });
    } catch (err) {
      console.warn('Dashboard stats fetch failed:', err.message);
    } finally {
      setIsLoadingStats(false);
    }
  };

  const averageReviewRating = customerReviews.length > 0
    ? (customerReviews.reduce((sum, r) => sum + (Number(r.rating) || 5), 0) / customerReviews.length).toFixed(1)
    : '5.0';

  const recalculateOrderCounts = (updatedOrders) => {
    const counts = {
      total: updatedOrders.length,
      toShip: 0,
      awaitingShipment: 0,
      awaitingCollection: 0,
      shipped: 0,
      toDeliver: 0,
      delivered: 0,
      cancelled: 0,
      returned: 0,
      failedToDeliver: 0
    };
    let nextTotalSales = 0;
    let nextPaidCount = 0;

    updatedOrders.forEach(o => {
      const s = (o.status || 'PENDING').toUpperCase();
      const p = (o.payment_status || '').toUpperCase();
      const m = (o.payment_method || '').toUpperCase();
      const isCod = m === 'COD' || m.includes('CASH ON DELIVERY') || m === 'CASH';
      const isCancelledOrRefunded = s === 'CANCELLED' || s === 'RETURNED' || s === 'REFUNDED' || p === 'REFUNDED' || p === 'REFUND_PENDING';

      const isPaid = !isCancelledOrRefunded && (
        isCod
          ? ((s === 'DELIVERED' || s === 'COMPLETED') && p !== 'CANCELLED')
          : p === 'PAID'
      );
      if (isPaid) {
        const netSales = Math.max(0, (Number(o.total_amount) || 0) - (Number(o.shipping_fee) || 0));
        nextTotalSales += netSales;
        nextPaidCount += 1;
      }

      if (s === 'AWAITING_COLLECTION') {
        counts.toShip += 1;
        counts.awaitingCollection += 1;
      } else if (s === 'PENDING' || s === 'PROCESSING' || s === 'TO_SHIP' || s === 'AWAITING_SHIPMENT') {
        counts.toShip += 1;
        counts.awaitingShipment += 1;
      } else if (s === 'SHIPPED') {
        counts.shipped += 1;
      } else if (s === 'TO_DELIVER' || s === 'OUT_FOR_DELIVERY') {
        counts.toDeliver += 1;
      } else if (s === 'DELIVERED' || s === 'COMPLETED') {
        counts.delivered += 1;
      } else if (s === 'CANCELLED') {
        counts.cancelled += 1;
      } else if (s === 'RETURNED' || s === 'REFUNDED') {
        counts.returned += 1;
      } else if (s === 'FAILED_TO_DELIVER' || s === 'DELIVERY_FAILED') {
        counts.failedToDeliver += 1;
      }
    });
    setOrderCounts(counts);
    setDashboardStats(prev => ({
      ...prev,
      totalSales: nextTotalSales,
      paidOrdersCount: nextPaidCount,
      recentOrders: updatedOrders.slice(0, 6),
    }));
  };

  const handleUpdateOrderStatus = async (orderId, newStatus, modifierInfo = null, additionalFields = {}) => {
    try {
      const existingOrder = ordersList.find(o => o.id === orderId);
      const upperExisting = (existingOrder?.status || 'PENDING').toUpperCase();
      const upperTarget = (newStatus || '').toUpperCase();

      // Strict Production Fulfillment Lock:
      // Once an order is in AWAITING_COLLECTION (or any J&T transit/terminal state),
      // admins CANNOT manually change its status. Subsequent status updates come strictly from J&T Express.
      const courierLockedStatuses = [
        'AWAITING_COLLECTION',
        'SHIPPED',
        'IN_TRANSIT',
        'TO_DELIVER',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'COMPLETED',
        'RETURNED',
        'REFUNDED',
        'FAILED_TO_DELIVER',
        'DELIVERY_FAILED',
      ];
      const isAlreadyInCollectionOrBeyond =
        courierLockedStatuses.includes(upperExisting) ||
        existingOrder?.arranged_for_collection === true;

      if (isAlreadyInCollectionOrBeyond && upperTarget !== upperExisting) {
        throw new Error(
          'Order is already handed over to J&T Express Collection. Status updates are now strictly controlled by J&T Express scans.'
        );
      }

      // Before collection, admins may only arrange shipment (AWAITING_COLLECTION) or cancel unarranged orders (CANCELLED)
      if (!isAlreadyInCollectionOrBeyond && upperTarget !== upperExisting) {
        const allowedAdminTargets = ['AWAITING_COLLECTION', 'CANCELLED'];
        if (!allowedAdminTargets.includes(upperTarget)) {
          throw new Error(
            'Manual status overrides are disabled in production. Use "Arrange shipment" to book J&T Express collection.'
          );
        }
      }
      const modifier = modifierInfo || {
        name: profile.name || session?.user?.email?.split('@')[0] || 'Administrator',
        email: session?.user?.email || '',
        role: adminRole,
        action: `Status changed to ${newStatus}`,
        timestamp: new Date().toISOString()
      };

      const existingAudit = Array.isArray(existingOrder?.audit_trail) ? existingOrder.audit_trail : [];
      const updatedAudit = [modifier, ...existingAudit].slice(0, 50);

      // Automatic inventory sync upon cancellation / restoration
      let newInventoryDeducted = existingOrder?.inventory_deducted;
      if (newStatus === 'CANCELLED' && existingOrder?.status !== 'CANCELLED') {
        if (existingOrder?.items && Array.isArray(existingOrder.items) && existingOrder.inventory_deducted !== false) {
          try {
            await supabase.rpc('restore_product_inventory', { p_items: existingOrder.items });
            newInventoryDeducted = false;
          } catch (rErr) {
            console.warn('Notice: Could not restore inventory via RPC:', rErr.message);
          }
        }
      } else if (existingOrder?.status === 'CANCELLED' && newStatus !== 'CANCELLED') {
        if (existingOrder?.items && Array.isArray(existingOrder.items) && !existingOrder.inventory_deducted) {
          try {
            await supabase.rpc('deduct_product_inventory', { p_items: existingOrder.items });
            newInventoryDeducted = true;
          } catch (dErr) {
            console.warn('Notice: Could not deduct inventory via RPC:', dErr.message);
          }
        }
      }

      // Enforce strict COD payment_status rule:
      // COD is NEVER tagged as PAID until the order status is DELIVERED (or COMPLETED)
      const orderPayMethod = (existingOrder?.payment_method || '').toUpperCase();
      const isCodOrder = orderPayMethod === 'COD' || orderPayMethod.includes('CASH ON DELIVERY') || orderPayMethod === 'CASH';
      let resolvedPaymentStatus = additionalFields?.payment_status;
      if (!resolvedPaymentStatus && isCodOrder) {
        const upperNew = (newStatus || '').toUpperCase();
        if (upperNew === 'DELIVERED' || upperNew === 'COMPLETED') {
          resolvedPaymentStatus = 'PAID';
        } else if (upperNew === 'CANCELLED') {
          resolvedPaymentStatus = 'CANCELLED';
        } else if (upperNew === 'RETURNED' || upperNew === 'REFUNDED') {
          resolvedPaymentStatus = 'REFUNDED';
        } else {
          resolvedPaymentStatus = 'PENDING';
        }
      }

      const updatePayload = {
        status: newStatus,
        last_touched_by: modifier,
        audit_trail: updatedAudit,
        updated_at: new Date().toISOString(),
        ...(additionalFields || {})
      };
      if (resolvedPaymentStatus) {
        updatePayload.payment_status = resolvedPaymentStatus;
      }
      if (newInventoryDeducted !== undefined) {
        updatePayload.inventory_deducted = newInventoryDeducted;
      }

      const { error } = await supabase
        .from('orders')
        .update(updatePayload)
        .eq('id', orderId);

      if (error) throw error;

      setOrdersList(prev => {
        const next = prev.map(o => o.id === orderId ? {
          ...o,
          ...updatePayload,
          status: newStatus,
          inventory_deducted: newInventoryDeducted !== undefined ? newInventoryDeducted : o.inventory_deducted,
          last_touched_by: modifier,
          audit_trail: updatedAudit
        } : o);
        recalculateOrderCounts(next);
        return next;
      });
      setPaginatedOrders(prev => prev.map(o => o.id === orderId ? {
        ...o,
        ...updatePayload,
        status: newStatus,
        inventory_deducted: newInventoryDeducted !== undefined ? newInventoryDeducted : o.inventory_deducted,
        last_touched_by: modifier,
        audit_trail: updatedAudit
      } : o));
      triggerNotification('success', 'Status Updated', `Order fulfillment set to ${newStatus}.`);

      // If status changed to Out for Delivery (TO_DELIVER), notify customer via official email
      if (newStatus === 'TO_DELIVER' && existingOrder?.customer_email) {
        fetch('/api/notify-delivery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId: existingOrder.id, orderReference: existingOrder.order_reference }),
        })
          .then((r) => r.json())
          .then((data) => {
            if (data.success && !data.emailResult?.skipped) {
              triggerNotification('info', 'Customer Notified', `Out for delivery email dispatched to ${existingOrder.customer_email}.`);
            }
          })
          .catch((e) => console.warn('Delivery email dispatch note:', e.message));
      }
    } catch (err) {
      triggerNotification('error', 'Update Failed', err.message);
    }
  };

  const handleUpdateOrderTracking = async (orderId, trackingNumber, courierName, modifierInfo = null) => {
    try {
      const existingOrder = ordersList.find(o => o.id === orderId);
      const modifier = modifierInfo || {
        name: profile.name || session?.user?.email?.split('@')[0] || 'Administrator',
        email: session?.user?.email || '',
        role: adminRole,
        action: `Updated tracking (${courierName} #${trackingNumber})`,
        timestamp: new Date().toISOString()
      };

      const existingAudit = Array.isArray(existingOrder?.audit_trail) ? existingOrder.audit_trail : [];
      const updatedAudit = [modifier, ...existingAudit].slice(0, 50);

      const { error } = await supabase
        .from('orders')
        .update({
          tracking_number: trackingNumber,
          courier_name: courierName,
          last_touched_by: modifier,
          audit_trail: updatedAudit,
          updated_at: new Date().toISOString()
        })
        .eq('id', orderId);

      if (error) throw error;

      setOrdersList(prev => prev.map(o => o.id === orderId ? {
        ...o,
        tracking_number: trackingNumber,
        courier_name: courierName,
        last_touched_by: modifier,
        audit_trail: updatedAudit
      } : o));
      triggerNotification('success', 'Tracking Saved', `Parcel tracking #${trackingNumber} recorded.`);
    } catch (err) {
      triggerNotification('error', 'Tracking Update Failed', err.message);
    }
  };

  const handleDeleteReview = async (reviewId) => {
    try {
      const { error } = await supabase
        .from('product_reviews')
        .delete()
        .eq('id', reviewId);

      if (error) throw error;

      setCustomerReviews(prev => prev.filter(r => r.id !== reviewId));
      triggerNotification('success', 'Review Removed', 'Customer feedback was deleted.');
    } catch (err) {
      triggerNotification('error', 'Deletion Failed', err.message);
    }
  };

  // 2. Fetch products using Server-Side Range Pagination with Persistent Page Caching
  const fetchProductsPage = async (page = 1, search = searchQuery, category = categoryFilter, forceRefresh = false) => {
    if (!session?.user) return;

    const normalizedSearch = (search || '').trim().toLowerCase();
    const normalizedCat = category || 'all';
    const cacheKey = `p_${page}_s_${normalizedSearch}_c_${normalizedCat}`;

    // 1. Instant zero-delay return if already cached in memory or sessionStorage
    if (!forceRefresh) {
      const cached = getPageFromCache(cacheKey);
      if (cached) {
        setProductList(cached.data);
        setTotalProductsCount(cached.count);
        setIsLoadingProducts(false);
        return;
      }

      // Check fallback from full catalog cache if query is default
      if (!normalizedSearch && normalizedCat === 'all') {
        const allCached = getCachedProducts();
        if (allCached && allCached.length > 0) {
          const from = (page - 1) * pageSize;
          const to = from + pageSize;
          const pageItems = allCached.slice(from, to);
          if (pageItems.length > 0 || from === 0) {
            setPageToCache(cacheKey, pageItems, allCached.length);
            setProductList(pageItems);
            setTotalProductsCount(allCached.length);
            setIsLoadingProducts(false);
            return;
          }
        }
      }
    }

    setIsLoadingProducts(true);
    try {
      let query = supabase
        .from('products')
        .select('*', { count: 'exact' });

      if (normalizedSearch) {
        query = query.or(`name.ilike.%${normalizedSearch}%,subType.ilike.%${normalizedSearch}%`);
      }
      if (normalizedCat !== 'all') {
        query = query.eq('mainCategory', normalizedCat);
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      const { data, count, error } = await query
        .order('createdAt', { ascending: false })
        .range(from, to);

      if (error) throw error;
      const items = data || [];
      const total = count || 0;

      // Cache this page's result persistently
      setPageToCache(cacheKey, items, total);

      setProductList(items);
      setTotalProductsCount(total);

      // Prefetch adjacent next page silently in background
      const nextPage = page + 1;
      const maxPages = Math.ceil(total / pageSize);
      if (nextPage <= maxPages) {
        const nextCacheKey = `p_${nextPage}_s_${normalizedSearch}_c_${normalizedCat}`;
        if (!getPageFromCache(nextCacheKey)) {
          const nextFrom = (nextPage - 1) * pageSize;
          const nextTo = nextFrom + pageSize - 1;
          let nextQuery = supabase.from('products').select('*', { count: 'exact' });
          if (normalizedSearch) {
            nextQuery = nextQuery.or(`name.ilike.%${normalizedSearch}%,subType.ilike.%${normalizedSearch}%`);
          }
          if (normalizedCat !== 'all') {
            nextQuery = nextQuery.eq('mainCategory', normalizedCat);
          }
          nextQuery.order('createdAt', { ascending: false }).range(nextFrom, nextTo).then(({ data: nextData }) => {
            if (nextData) {
              setPageToCache(nextCacheKey, nextData, total);
            }
          }).catch(() => { });
        }
      }
    } catch (err) {
      console.warn('Supabase paginated fetch failed:', err.message);
      setProductList([]);
      setTotalProductsCount(0);
    } finally {
      setIsLoadingProducts(false);
    }
  };

  // Server-Side Paginated Orders Fetcher (scales cleanly to 10,000+ orders)
  const fetchOrdersPage = async (page = 1, statusFilter = 'ALL', search = '') => {
    if (!session?.user || !isAdmin) return;
    setIsLoadingOrdersPage(true);
    try {
      let query = supabase
        .from('orders')
        .select('*', { count: 'exact' });

      const cleanFilter = (statusFilter || 'ALL').toUpperCase();
      if (cleanFilter === 'TO_SHIP') {
        query = query.in('status', ['PENDING', 'PROCESSING', 'TO_SHIP', 'AWAITING_SHIPMENT', 'AWAITING_COLLECTION']);
      } else if (cleanFilter === 'SHIPPED') {
        query = query.in('status', ['SHIPPED', 'IN_TRANSIT']);
      } else if (cleanFilter === 'TO_DELIVER') {
        query = query.in('status', ['TO_DELIVER', 'OUT_FOR_DELIVERY']);
      } else if (cleanFilter === 'DELIVERED') {
        query = query.in('status', ['DELIVERED', 'COMPLETED']);
      } else if (cleanFilter === 'CANCELLED') {
        query = query.eq('status', 'CANCELLED');
      } else if (cleanFilter === 'RETURNED') {
        query = query.in('status', ['RETURNED', 'REFUNDED']);
      } else if (cleanFilter === 'FAILED_TO_DELIVER') {
        query = query.in('status', ['FAILED_TO_DELIVER', 'DELIVERY_FAILED']);
      }

      const normalizedSearch = (search || '').trim();
      if (normalizedSearch) {
        query = query.or(
          `order_reference.ilike.%${normalizedSearch}%,customer_name.ilike.%${normalizedSearch}%,customer_email.ilike.%${normalizedSearch}%,tracking_number.ilike.%${normalizedSearch}%`
        );
      }

      const from = (page - 1) * ordersPageSize;
      const to = from + ordersPageSize - 1;

      const { data, count, error } = await query
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;
      setPaginatedOrders(data || []);
      setTotalOrdersCount(count || 0);
    } catch (err) {
      console.warn('Supabase paginated orders fetch failed:', err.message);
    } finally {
      setIsLoadingOrdersPage(false);
    }
  };

  const handleOrdersPageChange = useCallback((nextPage, nextFilter = orderFilterTab, nextSearch = '') => {
    setOrdersPage(nextPage);
    if (nextFilter !== undefined && nextFilter !== orderFilterTab) {
      setOrderFilterTab(nextFilter);
    }
    fetchOrdersPage(nextPage, nextFilter, nextSearch);
  }, [orderFilterTab, session?.user?.id, isAdmin]);

  const adminInitializedForUser = useRef(null);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const categoryFilterRef = useRef(categoryFilter);
  categoryFilterRef.current = categoryFilter;

  // Initial load when session is active and user has admin authorization
  useEffect(() => {
    if (session?.user?.id && isAdmin) {
      // Prevent refetching/resetting to page 1 when browser tab re-focuses or token refreshes for the same user
      if (adminInitializedForUser.current === session.user.id) {
        return;
      }
      adminInitializedForUser.current = session.user.id;

      fetchAdminProfile();
      fetchDashboardStats();
      fetchProductsPage(currentPageRef.current || 1, searchQueryRef.current || '', categoryFilterRef.current || 'all');
      fetchOrdersPage(ordersPage || 1, orderFilterTab || 'ALL', '');
    } else if (!session) {
      adminInitializedForUser.current = null;
    }
  }, [session?.user?.id, isAdmin]);

  // Re-fetch orders whenever admin switches to orders, dashboard, or finance tab
  useEffect(() => {
    if (session && isAdmin && (activeTab === 'orders' || activeTab === 'dashboard' || activeTab === 'finance')) {
      fetchDashboardStats();
      if (activeTab === 'orders') {
        fetchOrdersPage(ordersPage, orderFilterTab, '');
      }
    }
  }, [activeTab]);

  // Real-time synchronization for Orders and Products in Admin Portal
  useEffect(() => {
    if (!session?.user?.id || !isAdmin) return;

    const channel = supabase
      .channel('admin:realtime:portal')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders' },
        (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            setOrdersList((prev) => {
              if (prev.some((o) => o.id === payload.new.id)) return prev;
              const next = [payload.new, ...prev];
              recalculateOrderCounts(next);
              return next;
            });
            // Push directly to Notification Bell instead of blocking modal popup
            const ref = payload.new.order_reference || (payload.new.id ? payload.new.id.slice(0, 8) : 'NEW');
            const customer = payload.new.customer_name || 'Customer';
            const amount = payload.new.total_amount ? `₱${Number(payload.new.total_amount).toLocaleString()}` : '';
            addNotification({
              type: 'order',
              title: `New Order #${ref}`,
              message: `${customer} placed an order${amount ? ` for ${amount}` : ''} (${payload.new.payment_method || 'COD'}).`,
              orderReference: payload.new.order_reference,
              amount: payload.new.total_amount,
              customerName: payload.new.customer_name,
            });
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            setOrdersList((prev) => {
              const next = prev.map((o) => (o.id === payload.new.id ? { ...o, ...payload.new } : o));
              recalculateOrderCounts(next);
              return next;
            });
          } else if (payload.eventType === 'DELETE' && payload.old) {
            setOrdersList((prev) => {
              const next = prev.filter((o) => o.id !== payload.old.id);
              recalculateOrderCounts(next);
              return next;
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'products' },
        (payload) => {
          if (payload.eventType === 'UPDATE' && payload.new) {
            setProductList((prev) =>
              prev.map((p) => (p.id === payload.new.id ? { ...p, ...payload.new } : p))
            );
            fetchDashboardStats();
          } else if (payload.eventType === 'INSERT' || payload.eventType === 'DELETE') {
            fetchDashboardStats();
            fetchProductsPage(currentPageRef.current || 1, searchQueryRef.current || '', categoryFilterRef.current || 'all');
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_tickets' },
        () => {
          fetchDashboardStats();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, isAdmin]);

  // Handle Search and Filter changes with debouncing (resets to page 1, skips first mount)
  useEffect(() => {
    if (isInitialFilterMount.current) {
      isInitialFilterMount.current = false;
      return;
    }
    if (session && isAdmin) {
      setCurrentPage(1);
      const timer = setTimeout(() => {
        fetchProductsPage(1, searchQuery, categoryFilter);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [searchQuery, categoryFilter]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError(null);

    if (!isAdminEmail(authEmail)) {
      setAuthError('Access Denied: You do not have permission to access the administrator dashboard.');
      return;
    }

    setIsLoggingIn(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: authEmail,
        password: authPassword,
      });
      if (error) throw error;
      if (data?.user && !isAdminEmail(data.user.email)) {
        await supabase.auth.signOut();
        throw new Error('Access Denied: Account does not have administrator privileges.');
      }

      if (data?.user) {
        const { data: profData, error: profErr } = await supabase
          .from('admin_profiles')
          .select('id, is_active')
          .or(`id.eq.${data.user.id},email.ilike.${(data.user.email || '').toLowerCase()}`)
          .maybeSingle();

        if (profErr || !profData || profData.is_active === false) {
          await supabase.auth.signOut();
          throw new Error('Access Denied: Your administrator account is inactive or not registered.');
        }
      }
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setSession(null);
    setAuthEmail('');
    setAuthPassword('');
  };

  // Filter products based on search & category
  const filteredProducts = productList.filter((p) => {
    const matchesSearch = p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.subType.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = categoryFilter === 'all' || p.mainCategory === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  const getHexForColorName = (name) => {
    const n = name.toLowerCase();
    if (n.includes('pink')) return '#F3C5C5';
    if (n.includes('rose')) return '#D99B91';
    if (n.includes('beige')) return '#E6D7CD';
    if (n.includes('espresso')) return '#362420';
    if (n.includes('gray') || n.includes('grey')) return '#6B7280';
    if (n.includes('white')) return '#FFFFFF';
    if (n.includes('black')) return '#111827';
    if (n.includes('cream')) return '#F9F6F0';
    if (n.includes('gold')) return '#E5D3B3';
    if (n.includes('taupe')) return '#D99B91';
    if (n.includes('sandstone')) return '#DED3C9';
    if (n.includes('ivory')) return '#FAF5F2';
    if (n.includes('mocha')) return '#A8928B';
    return '#E6D7CD'; // default nude tone
  };

  const handleSaveProduct = async (e) => {
    e.preventDefault();
    const colorsList = newProduct.colorsRaw.split(',')
      .map(c => c.trim())
      .filter(Boolean)
      .map(c => ({
        name: c,
        hex: getHexForColorName(c)
      }));

    const regularPrice = Number(newProduct.originalPrice) || Number(newProduct.price) || 0;
    const discountPct = Math.max(0, Math.min(99, Number(newProduct.discountPercent) || 0));

    let finalSellingPrice = Number(newProduct.price) || regularPrice;
    let finalOriginalPrice = null;
    let finalDiscountBadge = null;

    if (discountPct > 0) {
      finalOriginalPrice = regularPrice;
      finalSellingPrice = Math.round(regularPrice * (1 - discountPct / 100));
      finalDiscountBadge = `${discountPct}% OFF`;
    } else if (newProduct.originalPrice && Number(newProduct.originalPrice) > finalSellingPrice) {
      finalOriginalPrice = Number(newProduct.originalPrice);
      const computedPct = Math.round(((finalOriginalPrice - finalSellingPrice) / finalOriginalPrice) * 100);
      finalDiscountBadge = `${computedPct}% OFF`;
    }

    const productObj = {
      name: newProduct.name,
      subtitle: 'Signature Collection',
      category: newProduct.mainCategory === 'top' ? 'Tops' : 'Bottoms',
      mainCategory: newProduct.mainCategory,
      subType: newProduct.subType,
      price: finalSellingPrice,
      originalPrice: finalOriginalPrice,
      discountPercent: discountPct,
      discountBadge: finalDiscountBadge,
      qty: Number(newProduct.qty) || 0,
      colors: colorsList,
      sizes: newProduct.sizes,
      image: newProduct.image,
      hoverImage: newProduct.hoverImage || newProduct.image, // fall back to light-mode if empty
      sizeChart: newProduct.sizeChart || null,
      descriptionLabel: newProduct.descriptionLabel || 'Description',
      description: newProduct.description,
      shopeeLink: newProduct.shopeeLink || 'https://shopee.ph',
      rating: editingProductId ? (Number(newProduct.rating) || 5.0) : 5.0,
      solds: editingProductId ? (Number(newProduct.solds) || 0) : 0,
      statusBadge: newProduct.statusBadge || null
    };

    try {
      if (editingProductId) {
        const existingProd = productList.find(p => p.id === editingProductId) || {};
        const wasOutOfStock = Number(existingProd.qty ?? 0) <= 0;
        const newStockQty = Number(productObj.qty ?? 0);
        const isNowInStock = wasOutOfStock && newStockQty > 0;

        const updatePayload = {
          ...productObj,
          rating: Number(existingProd.rating) || 5.0,
          solds: Number(existingProd.solds) || 0,
        };

        const { error } = await supabase
          .from('products')
          .update(updatePayload)
          .eq('id', editingProductId);

        if (error) throw error;

        const updatedObj = {
          ...updatePayload,
          id: editingProductId,
          reviewsCount: existingProd.reviewsCount || 0,
          isNew: existingProd.isNew ?? true,
          isFeatured: existingProd.isFeatured ?? false
        };
        setProductList(productList.map(p => p.id === editingProductId ? updatedObj : p));
        triggerNotification('success', 'Product Updated', 'Product updated successfully!');

        // Dispatch back-in-stock email alert to customers who have this sold-out item in their bag
        if (isNowInStock) {
          fetch('/api/notify-restock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              productId: editingProductId,
              productName: productObj.name,
              productImage: productObj.image,
              productPrice: productObj.price,
              newQty: newStockQty,
            }),
          })
            .then((r) => r.json())
            .then((res) => {
              if (res.success && res.notifiedCount > 0) {
                triggerNotification(
                  'info',
                  'Restock Email Dispatched',
                  `Emailed ${res.notifiedCount} customer(s) who saved this product in their cart.`
                );
              }
            })
            .catch((err) => console.warn('Restock email notification error:', err));
        }
      } else {
        // Create mode (Insert)
        const randomId = `aura-custom-${Date.now()}`;
        const newProductObj = {
          ...productObj,
          id: randomId,
          rating: 5.0,
          solds: 0,
          reviewsCount: 0,
          isNew: true
        };

        const { error } = await supabase.from('products').insert([newProductObj]);
        if (error) throw error;

        setProductList([newProductObj, ...productList]);
        triggerNotification('success', 'Product Created', 'Product uploaded successfully!');
      }

      setIsAddModalOpen(false);

      // Invalidate persistent page cache and force-refresh paginated catalog
      clearAllPageCache();
      invalidateProductsCache();
      await fetchProductsPage(currentPage, searchQuery, categoryFilter, true);
      fetchDashboardStats();
      if (onRefreshData) onRefreshData();

      // Reset Form
      setNewProduct({
        name: '',
        category: 'Tops',
        mainCategory: 'top',
        subType: '',
        price: '',
        originalPrice: '',
        discountPercent: '',
        discountBadge: '',
        qty: '',
        colorsRaw: '',
        sizes: 'XXS-XS, S-M, L, XL',
        image: '',
        sizeChart: '',
        descriptionLabel: 'Description',
        description: '',
        shopeeLink: '',
        rating: '',
        solds: '',
        statusBadge: ''
      });
      setEditingProductId(null);
    } catch (err) {
      triggerNotification('error', 'Database Write Failed', `Check your Supabase settings. Details: ${err.message}`);
    }
  };

  const handleBulkSaveProducts = async (batchProducts) => {
    try {
      const { error } = await supabase.from('products').insert(batchProducts);
      if (error) throw error;

      setProductList(prev => [...batchProducts, ...prev]);
      setIsAddModalOpen(false);

      clearAllPageCache();
      invalidateProductsCache();
      await fetchProductsPage(currentPage, searchQuery, categoryFilter, true);
      fetchDashboardStats();
      if (onRefreshData) onRefreshData();

      triggerNotification(
        'success',
        'Products Published',
        `Successfully created ${batchProducts.length} color variants! Each item is now displayed individually across the storefront.`
      );
    } catch (err) {
      triggerNotification('error', 'Bulk Creation Failed', err.message);
      throw err;
    }
  };

  const handleUploadVariantImage = async (file) => {
    if (!file) return null;
    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);
    const isVideo = file.type.startsWith('video/') || !!file.name.toLowerCase().match(/\.(mp4|mov|webm)$/i);

    if (!isImage && !isVideo) {
      triggerNotification('warning', 'Invalid File Format', 'Only image and video files are allowed.');
      throw new Error('Invalid file format');
    }

    if (isImage) {
      const dimensions = await validateImageDimensions(file);
      if (dimensions && !dimensions.isPortrait) {
        triggerNotification(
          'error',
          'Invalid Image Orientation',
          `Aura collection layouts require portrait photos (height must be greater than width). Uploaded size: ${dimensions.width}x${dimensions.height}px.`
        );
        throw new Error('Image must be in portrait orientation.');
      }
    }

    const fileExt = file.name.split('.').pop();
    const fileName = `product_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${fileExt}`;
    const filePath = `products/${fileName}`;

    const { data, error: uploadError } = await supabase.storage
      .from('storefront')
      .upload(filePath, file, { cacheControl: '31536000', upsert: true });

    if (!uploadError && data) {
      const { data: { publicUrl } } = supabase.storage
        .from('storefront')
        .getPublicUrl(filePath);
      return publicUrl;
    }

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (event) => resolve(event.target.result);
      reader.readAsDataURL(file);
    });
  };

  // Pagination navigation handler
  const totalPages = Math.max(1, Math.ceil(totalProductsCount / pageSize));

  const handlePageChange = useCallback((newPage) => {
    if (newPage < 1 || newPage > totalPages || newPage === currentPage) return;
    startTabTransition(() => {
      setCurrentPage(newPage);
      fetchProductsPage(newPage, searchQuery, categoryFilter);
    });
    const tableContainer = document.getElementById('admin-products-table-container');
    if (tableContainer) {
      const rect = tableContainer.getBoundingClientRect();
      if (rect.top < 0) {
        tableContainer.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    }
  }, [totalPages, currentPage, searchQuery, categoryFilter]);

  const handleSearchChange = useCallback((val) => {
    setSearchQuery(val);
  }, []);

  const handleCategoryChange = useCallback((cat) => {
    startTabTransition(() => {
      setCategoryFilter(cat);
    });
  }, []);

  const handleOpenAddProduct = useCallback((mode = 'single') => {
    if (!hasPermission('products')) return;
    setEditingProductId(null);
    setAddProductModalMode(mode === 'bulk' ? 'bulk' : 'single');
    setNewProduct({
      name: '',
      category: 'Tops',
      mainCategory: 'top',
      subType: '',
      price: '',
      qty: '',
      colorsRaw: '',
      sizes: 'XXS-XS, S-M, L, XL',
      image: '',
      sizeChart: '',
      descriptionLabel: 'Description',
      description: '',
      shopeeLink: '',
      rating: '5.0',
      solds: '0',
      statusBadge: ''
    });
    setIsAddModalOpen(true);
  }, [hasPermission]);

  const handleEditProductClick = (product) => {
    if (!hasPermission('products')) return;
    setAddProductModalMode('single');
    const origPrice = product.originalPrice ? Number(product.originalPrice) : '';
    const currentPrice = Number(product.price) || '';
    let pct = Number(product.discountPercent) || '';
    if (!pct && origPrice && currentPrice && origPrice > currentPrice) {
      pct = Math.round(((origPrice - currentPrice) / origPrice) * 100);
    }

    setEditingProductId(product.id);
    setNewProduct({
      name: product.name,
      category: product.category || (product.mainCategory === 'bottom' ? 'Bottoms' : 'Tops'),
      mainCategory: product.mainCategory || 'top',
      subType: product.subType || '',
      price: currentPrice,
      originalPrice: origPrice || (pct ? currentPrice : ''),
      discountPercent: pct,
      discountBadge: product.discountBadge || (pct ? `${pct}% OFF` : ''),
      qty: product.qty || 0,
      colorsRaw: (product.colors || []).map(c => c.name).join(', '),
      sizes: product.sizes || '',
      image: product.image || '',
      sizeChart: product.sizeChart || '',
      descriptionLabel: product.descriptionLabel || 'Description',
      description: product.description || '',
      shopeeLink: product.shopeeLink || '',
      rating: product.rating || '4.9',
      solds: product.solds || '0',
      statusBadge: product.statusBadge || ''
    });
    setIsAddModalOpen(true);
  };

  const handleDeleteProduct = async (id) => {
    setConfirmDialog({
      message: 'Are you sure you want to remove this product from inventory?',
      onConfirm: async () => {
        try {
          const { error } = await supabase.from('products').delete().eq('id', id);
          if (error) throw error;

          // Remove from selection if deleted
          setSelectedProductIds(prev => prev.filter(item => item !== id));
          clearAllPageCache();
          invalidateProductsCache();
          await fetchProductsPage(currentPage, searchQuery, categoryFilter, true);
          fetchDashboardStats();
          if (onRefreshData) onRefreshData();
          triggerNotification('success', 'Product Deleted', 'The product has been removed from inventory successfully.');
        } catch (err) {
          triggerNotification('error', 'Delete Failed', err.message);
        }
      }
    });
  };

  const handleToggleSelectProduct = (id) => {
    setSelectedProductIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllFiltered = (filteredList) => {
    const filteredIds = filteredList.map(p => p.id);
    const allSelected = filteredIds.length > 0 && filteredIds.every(id => selectedProductIds.includes(id));

    if (allSelected) {
      setSelectedProductIds(prev => prev.filter(id => !filteredIds.includes(id)));
    } else {
      setSelectedProductIds(prev => {
        const union = new Set([...prev, ...filteredIds]);
        return Array.from(union);
      });
    }
  };

  const handleDeleteSelected = async () => {
    if (selectedProductIds.length === 0) return;

    setConfirmDialog({
      message: `Are you sure you want to remove the ${selectedProductIds.length} selected products from inventory?`,
      onConfirm: async () => {
        try {
          const { error } = await supabase
            .from('products')
            .delete()
            .in('id', selectedProductIds);

          if (error) throw error;

          setSelectedProductIds([]);
          clearAllPageCache();
          invalidateProductsCache();
          await fetchProductsPage(currentPage, searchQuery, categoryFilter, true);
          fetchDashboardStats();
          if (onRefreshData) onRefreshData();
          triggerNotification('success', 'Products Deleted', 'The selected products have been removed from inventory successfully.');
        } catch (err) {
          triggerNotification('error', 'Delete Failed', err.message);
        }
      }
    });
  };

  const handleBulkSizeChartUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const isImage = file.type.startsWith('image/') || !!file.name.toLowerCase().match(/\.(png|jpg|jpeg|gif|webp)$/i);
    if (!isImage) {
      triggerNotification('warning', 'Invalid File Format', 'Only image files (PNG, JPG, JPEG, WEBP) are allowed for size charts.');
      return;
    }

    setIsUploadingSizeChart(true);
    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `sizechart_${Date.now()}.${fileExt}`;
      const filePath = `products/${fileName}`;

      const { data, error: uploadError } = await supabase.storage
        .from('storefront')
        .upload(filePath, file, { cacheControl: '31536000', upsert: true });

      if (!uploadError && data) {
        const { data: { publicUrl } } = supabase.storage
          .from('storefront')
          .getPublicUrl(filePath);

        setBulkSizeChart(publicUrl);
      } else {
        console.warn('Storage upload failed, utilizing Base64 fallback:', uploadError?.message);
        const reader = new FileReader();
        reader.onload = (event) => {
          setBulkSizeChart(event.target.result);
        };
        reader.readAsDataURL(file);
      }
    } catch (err) {
      triggerNotification('error', 'Upload Failed', err.message);
    } finally {
      setIsUploadingSizeChart(false);
    }
  };

  const handleBulkUpdate = async (e) => {
    e.preventDefault();
    if (selectedProductIds.length === 0) return;

    if (!bulkSizeChart) {
      triggerNotification('warning', 'No Image Selected', 'Please upload a size chart image to bulk update.');
      return;
    }

    try {
      const { error } = await supabase
        .from('products')
        .update({ sizeChart: bulkSizeChart })
        .in('id', selectedProductIds);

      if (error) throw error;

      // Update local state and purge page cache
      clearAllPageCache();
      setProductList(prevList =>
        prevList.map(p =>
          selectedProductIds.includes(p.id) ? { ...p, sizeChart: bulkSizeChart } : p
        )
      );
      setSelectedProductIds([]);
      setBulkSizeChart('');
      setIsBulkModalOpen(false);
      if (onRefreshData) onRefreshData();
      triggerNotification('success', 'Bulk Update Success', `Successfully updated the size chart for ${selectedProductIds.length} selected products.`);
    } catch (err) {
      triggerNotification('error', 'Bulk Update Failed', err.message);
    }
  };

  const handleApplyCustomizations = async () => {
    if (isSavingTheme || isUploadingPoster || isUploadingAboutMedia) return;
    setIsSavingTheme(true);
    try {
      const { error } = await supabase
        .from('storefront_config')
        .update({
          posterUrl: localHeroConfig.posterUrl,
          title: localHeroConfig.title,
          about_media_url: localHeroConfig.aboutMediaUrl,
          about_media_type: localHeroConfig.aboutMediaType,
          about_title: localHeroConfig.aboutTitle,
          about_subtitle: localHeroConfig.aboutSubtitle,
          about_description: localHeroConfig.aboutDescription
        })
        .eq('id', localHeroConfig.id || 'd18d4dc0-5bfa-4c48-b4b9-1234567890ab');

      if (error) throw error;

      onUpdateHeroConfig(localHeroConfig);
      invalidateProductsCache();
      if (onRefreshData) onRefreshData();
      triggerNotification('success', 'Theme Saved', 'Theme configurations applied to frontpage successfully!');
    } catch (err) {
      triggerNotification('error', 'Save Failed', err.message);
    } finally {
      setIsSavingTheme(false);
    }
  };

  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    if (!session?.user) return;
    try {
      const { error } = await supabase
        .from('admin_profiles')
        .upsert({
          id: session.user.id,
          name: editProfileForm.name,
          role_title: editProfileForm.role_title,
          avatar_url: editProfileForm.avatar_url,
          bio: editProfileForm.bio,
          email: session.user.email,
          updated_at: new Date().toISOString()
        });

      if (error) throw error;

      setProfile(editProfileForm);
      setIsEditingProfile(false);
      triggerNotification('success', 'Profile Updated', 'Profile updated successfully!');
    } catch (err) {
      triggerNotification('error', 'Update Failed', err.message);
    }
  };

  const handleToggleFeatured = async (id, isChecked) => {
    if (isChecked && featuredCount >= 6) {
      triggerNotification('warning', 'Limit Reached', 'You can only select up to 6 featured items for the homepage collection.');
      return;
    }
    try {
      const { error } = await supabase
        .from('products')
        .update({ isFeatured: isChecked })
        .eq('id', id);

      if (error) throw error;

      setProductList(prevList => prevList.map(p => p.id === id ? { ...p, isFeatured: isChecked } : p));
      setFeaturedCount(prev => isChecked ? prev + 1 : Math.max(0, prev - 1));

      // Keep persistent cached pages in sync with featured state
      updateFeaturedInPageCache(id, isChecked);
      invalidateProductsCache();
      triggerNotification(
        'success',
        isChecked ? 'Product Featured' : 'Product Unfeatured',
        isChecked ? 'Product successfully added to home collection.' : 'Product successfully removed from home collection.'
      );
      if (onRefreshData) onRefreshData();
    } catch (err) {
      triggerNotification('error', 'Update Failed', err.message);
    }
  };

  // 0. RENDER CONNECTING SCREEN WHILE INITIALIZING SESSION
  if (isCheckingSession) {
    return (
      <div className="min-h-screen bg-[#FAF0EC] flex items-center justify-center p-6 select-none font-sans">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-t-transparent border-[#B86B60] rounded-full animate-spin" />
          <span className="text-[10px] uppercase tracking-widest font-bold text-[#705B56]">Connecting to Server...</span>
        </div>
      </div>
    );
  }

  // 1. RENDER ACCESS DENIED IF LOGGED IN WITH NON-ADMIN / CUSTOMER ACCOUNT
  if (session && !isAdmin) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-6 select-none font-sans">
        <div className="w-full max-w-md bg-white border border-slate-200 shadow-xl p-8 rounded-2xl text-center">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4 border border-amber-200">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold font-sans text-slate-900 mb-2">
            Administrator Access Required
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed mb-6 font-sans">
            This dashboard is strictly reserved for authorized administrators. Your current account does not have administrative privileges.
          </p>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-700 mb-6 font-mono break-all">
            Logged in as: {session.user?.email}
          </div>
          <button
            onClick={handleLogout}
            className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition-all cursor-pointer shadow-xs"
          >
            Sign Out & Switch to Admin
          </button>
        </div>
      </div>
    );
  }

  // 2. RENDER SECURE LOGIN SCREEN IF NOT AUTHENTICATED
  if (!session) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-6 select-none font-sans">
        <div className="w-full max-w-md bg-white border border-slate-200 shadow-xl p-8 rounded-2xl flex flex-col justify-between">
          <div>
            <div className="text-center mb-8">
              <span className="text-3xl font-bold font-sans text-blue-600 tracking-tight block mb-1">AURA</span>
              <span className="text-[10px] tracking-wider uppercase font-bold text-slate-400">Admin Portal Login</span>
              <p className="text-xs text-slate-500 mt-1">Authorized Store Administrators Only</p>
            </div>

            <form onSubmit={handleLogin} className="space-y-4">
              {authError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold rounded-xl text-center">
                  {authError}
                </div>
              )}

              <div>
                <label className="block text-[11px] uppercase tracking-wider font-semibold text-slate-600 mb-1.5">
                  Administrator Email
                </label>
                <input
                  type="email"
                  required
                  placeholder="admin@aura.com"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white transition-all placeholder:text-slate-400"
                />
              </div>

              <div>
                <label className="block text-[11px] uppercase tracking-wider font-semibold text-slate-600 mb-1.5">
                  Security Password
                </label>
                <input
                  type="password"
                  required
                  placeholder="••••••••••••"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white transition-all placeholder:text-slate-400"
                />
              </div>

              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2 shadow-xs shadow-blue-600/20 disabled:opacity-50 cursor-pointer mt-2"
              >
                {isLoggingIn ? 'Verifying Credentials...' : 'Access Admin Dashboard'}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // 2. RENDER WORKSPACE ONCE LOGGED IN
  return (
    <div className="min-h-screen bg-[#F4F6F9] text-slate-800 flex flex-col antialiased selection:bg-blue-600 selection:text-white">

      {/* Modern Top Header Bar */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200/80 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-4 shadow-xs">
        {/* Left: Mobile Drawer Trigger & Brand Logo */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setIsMobileDrawerOpen(true)}
            className="md:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl focus:outline-none transition-colors"
            aria-label="Open sidebar drawer"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2">
            <span className="text-xl font-bold tracking-tight text-blue-600 font-sans">AURA</span>
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200/60 hidden sm:inline-block">
              {adminRole}
            </span>
          </div>
        </div>

        {/* Center: Global Quick Search Input */}
        <div className="flex-1 max-w-md mx-2 hidden md:block">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={handleSearchChange}
              placeholder="Search products, orders, catalog..."
              className="w-full bg-slate-100/80 hover:bg-slate-100 focus:bg-white text-xs text-slate-700 placeholder:text-slate-400 pl-9 pr-4 py-2 rounded-xl border border-slate-200/70 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 outline-none transition-all"
            />
          </div>
        </div>

        {/* Right Actions: Storefront Link, Orders notification, Admin Profile */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Interactive Notification Bell Dropdown */}
          <div className="relative" ref={notifDropdownRef}>
            <button
              id="admin-notification-bell-btn"
              type="button"
              onClick={() => setIsNotifDropdownOpen((prev) => !prev)}
              className={`relative p-2 rounded-xl transition-all cursor-pointer ${isNotifDropdownOpen
                  ? 'bg-blue-50 text-blue-600'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                }`}
              title="Notifications"
              aria-label="View notifications"
            >
              <Bell className="w-4 h-4" />
              {adminNotifications.filter((n) => !n.read).length > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] bg-rose-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1 ring-2 ring-white shadow-xs animate-pulse">
                  {adminNotifications.filter((n) => !n.read).length > 99
                    ? '99+'
                    : adminNotifications.filter((n) => !n.read).length}
                </span>
              )}
            </button>

            <AnimatePresence>
              {isNotifDropdownOpen && (
                <motion.div
                  id="admin-notification-dropdown"
                  initial={{ opacity: 0, scale: 0.95, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 8 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl shadow-2xl border border-slate-200/90 z-50 overflow-hidden font-sans"
                >
                  {/* Dropdown Header */}
                  <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-800 tracking-wide uppercase">
                        Notifications
                      </span>
                      {adminNotifications.filter((n) => !n.read).length > 0 && (
                        <span className="bg-blue-100 text-blue-700 text-[10px] font-bold px-2 py-0.5 rounded-full">
                          {adminNotifications.filter((n) => !n.read).length} new
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {adminNotifications.some((n) => !n.read) && (
                        <button
                          type="button"
                          onClick={markAllNotificationsAsRead}
                          className="text-[11px] text-blue-600 hover:text-blue-800 font-semibold cursor-pointer"
                        >
                          Mark all read
                        </button>
                      )}
                      {adminNotifications.length > 0 && (
                        <button
                          type="button"
                          onClick={clearAllNotifications}
                          className="text-[11px] text-slate-400 hover:text-slate-600 font-medium cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Notification List */}
                  <div className="max-h-[360px] overflow-y-auto divide-y divide-slate-100">
                    {adminNotifications.length === 0 ? (
                      <div className="py-10 text-center px-4">
                        <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-2">
                          <Bell className="w-5 h-5 text-slate-400" />
                        </div>
                        <p className="text-xs font-semibold text-slate-700">All caught up!</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          New customer purchases and order updates will appear here.
                        </p>
                      </div>
                    ) : (
                      adminNotifications.map((notif) => (
                        <div
                          key={notif.id}
                          onClick={() => {
                            markNotificationAsRead(notif.id);
                            setIsNotifDropdownOpen(false);
                            handleTabChange('orders');
                          }}
                          className={`p-3.5 flex items-start gap-3 hover:bg-slate-50 transition-colors cursor-pointer text-left relative ${!notif.read ? 'bg-blue-50/40' : ''
                            }`}
                        >
                          <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5 ${notif.type === 'order'
                              ? 'bg-emerald-100 text-emerald-700'
                              : notif.type === 'stock'
                                ? 'bg-amber-100 text-amber-700'
                                : 'bg-blue-100 text-blue-700'
                            }`}>
                            <ShoppingBag className="w-4 h-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-1 mb-0.5">
                              <p className="text-xs font-bold text-slate-900 truncate">
                                {notif.title}
                              </p>
                              <span className="text-[10px] text-slate-400 flex-shrink-0 font-medium">
                                {formatNotifTime(notif.timestamp)}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 leading-snug line-clamp-2">
                              {notif.message}
                            </p>
                          </div>
                          {!notif.read && (
                            <span className="w-2 h-2 rounded-full bg-blue-600 flex-shrink-0 mt-2" />
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {/* Footer Action */}
                  <div className="p-2 border-t border-slate-100 bg-slate-50 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setIsNotifDropdownOpen(false);
                        handleTabChange('orders');
                      }}
                      className="w-full py-2 text-xs font-semibold text-slate-700 hover:text-blue-600 transition-colors cursor-pointer"
                    >
                      View All Orders &rarr;
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            onClick={() => window.open('/', '_blank')}
            className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-blue-600 px-3 py-1.5 rounded-xl hover:bg-slate-100 border border-slate-200/60 transition-colors"
            title="Open Customer Storefront"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>View Store</span>
          </button>

          <div
            onClick={() => handleTabChange('profile')}
            className="flex items-center gap-2.5 pl-2 sm:pl-3 border-l border-slate-200 cursor-pointer hover:opacity-80 transition-opacity"
            title="Account Profile"
          >
            <div className="relative">
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={profile.name}
                  loading="lazy"
                  decoding="async"
                  className="w-8 h-8 rounded-full object-cover border border-slate-200"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold text-xs flex items-center justify-center">
                  {(profile.name || 'A')[0]}
                </div>
              )}
              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-500 rounded-full ring-2 ring-white" title="Online" />
            </div>
            <div className="hidden lg:block text-left">
              <p className="text-xs font-semibold text-slate-800 leading-tight truncate max-w-[110px]">
                {profile.name || 'Store Owner'}
              </p>
              <p className="text-[10px] text-slate-400 capitalize truncate">
                {profile.role_title || adminRole}
              </p>
            </div>
          </div>
        </div>
      </header>

      {/* Main Workspace Layout */}
      <div className="flex flex-1 relative overflow-hidden">

        {/* Mobile Off-Canvas Drawer */}
        <AnimatePresence>
          {isMobileDrawerOpen && (
            <>
              {/* Backdrop */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                onClick={() => setIsMobileDrawerOpen(false)}
                className="md:hidden fixed inset-0 z-40 bg-black/50 backdrop-blur-xs"
              />

              {/* Drawer Container */}
              <motion.aside
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                className="md:hidden fixed top-0 bottom-0 left-0 z-50 w-72 bg-[#131722] text-slate-300 p-5 flex flex-col justify-between shadow-2xl border-r border-slate-800/80 overflow-y-auto"
              >
                <div className="space-y-6">
                  {/* Header with Close */}
                  <div className="flex items-center justify-between pb-4 border-b border-white/10">
                    <div className="flex items-center gap-2">
                      <span className="text-xl font-bold tracking-tight text-blue-500 font-sans">AURA</span>
                      <span className="text-[9px] font-semibold text-slate-400 uppercase tracking-wider bg-white/10 px-1.5 py-0.5 rounded">Admin</span>
                    </div>
                    <button
                      onClick={() => setIsMobileDrawerOpen(false)}
                      className="p-1.5 text-slate-400 hover:text-white rounded-lg focus:outline-none"
                      aria-label="Close drawer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  {/* Navigation Groups */}
                  <div className="space-y-4">
                    {hasPermission('dashboard') && (
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Menu</p>
                        <button
                          onClick={() => { handleTabChange('dashboard'); setIsMobileDrawerOpen(false); }}
                          className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'dashboard' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        >
                          <div className="flex items-center gap-2.5">
                            <LayoutDashboard className="w-4 h-4" />
                            <span>Dashboard</span>
                          </div>
                          {activeTab === 'dashboard' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                        </button>
                      </div>
                    )}

                    {(hasPermission('products') || hasPermission('orders') || hasPermission('reviews')) && (
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Ecommerce</p>
                        <div className="space-y-1">
                          {hasPermission('products') && (
                            <button
                              onClick={() => { handleTabChange('products'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'products' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <ShoppingBag className="w-4 h-4" />
                                <span>Manage Products</span>
                              </div>
                              {dashboardStats.lowStockCount > 0 ? (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-500/20 text-amber-300 rounded-md">
                                  {dashboardStats.lowStockCount} low
                                </span>
                              ) : (
                                activeTab === 'products' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                              )}
                            </button>
                          )}

                          {hasPermission('orders') && (
                            <button
                              onClick={() => { handleTabChange('orders'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'orders' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <Package className="w-4 h-4" />
                                <span>Manage Orders</span>
                              </div>
                              {orderCounts.toShip > 0 ? (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 bg-rose-500 text-white rounded-md">
                                  {orderCounts.toShip}
                                </span>
                              ) : (
                                activeTab === 'orders' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                              )}
                            </button>
                          )}

                          {hasPermission('orders') && (
                            <button
                              onClick={() => { handleTabChange('finance'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'finance' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <DollarSign className="w-4 h-4 text-emerald-400" />
                                <span>Finance</span>
                              </div>
                              {activeTab === 'finance' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                            </button>
                          )}

                          {hasPermission('orders') && (
                            <button
                              onClick={() => { handleTabChange('customers'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'customers' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <Users className="w-4 h-4" />
                                <span>Customer CRM</span>
                              </div>
                              {activeTab === 'customers' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                            </button>
                          )}

                          {hasPermission('products') && (
                            <button
                              onClick={() => { handleTabChange('promotions'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'promotions' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <Sparkles className="w-4 h-4" />
                                <span>Promotions</span>
                              </div>
                              {activeTab === 'promotions' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                            </button>
                          )}

                          {hasPermission('reviews') && (
                            <button
                              onClick={() => { handleTabChange('reviews'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'reviews' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <Star className="w-4 h-4" />
                                <span>Customer Reviews</span>
                              </div>
                              {customerReviews.length > 0 ? (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-500/20 text-amber-300 rounded-md">
                                  {customerReviews.length}
                                </span>
                              ) : (
                                activeTab === 'reviews' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                              )}
                            </button>
                          )}

                          {hasPermission('messages') && (
                            <button
                              onClick={() => { handleTabChange('messages'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'messages' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <MessageSquare className="w-4 h-4" />
                                <span>Live Chat Support</span>
                              </div>
                              {unreadChatCount > 0 ? (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 bg-rose-500 text-white rounded-md animate-pulse">
                                  {unreadChatCount} new
                                </span>
                              ) : (
                                activeTab === 'messages' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {(hasPermission('customize') || hasPermission('profile')) && (
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Settings</p>
                        <div className="space-y-1">
                          {hasPermission('customize') && (
                            <button
                              onClick={() => { handleTabChange('customize'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'customize' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <Sliders className="w-4 h-4" />
                                <span>Store Customizer</span>
                              </div>
                              {activeTab === 'customize' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                            </button>
                          )}

                          {hasPermission('profile') && (
                            <button
                              onClick={() => { handleTabChange('profile'); setIsMobileDrawerOpen(false); }}
                              className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'profile' ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                            >
                              <div className="flex items-center gap-2.5">
                                <User className="w-4 h-4" />
                                <span>Owner Profile</span>
                              </div>
                              {activeTab === 'profile' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {adminRole === 'Super Admin' && (
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Governance</p>
                        <button
                          onClick={() => { handleTabChange('staff'); setIsMobileDrawerOpen(false); }}
                          className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'staff' ? 'bg-indigo-600 text-white font-semibold shadow-xs shadow-indigo-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                          title="Staff & Role Governance"
                        >
                          <div className="flex items-center gap-2.5">
                            <ShieldCheck className="w-4 h-4 opacity-90 text-indigo-400" />
                            <span>Staff & Roles</span>
                          </div>
                          {activeTab === 'staff' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bottom Actions */}
                <div className="pt-4 border-t border-white/10 flex flex-col gap-2 w-full">
                  <a
                    href="/"
                    target="_blank"
                    className="py-2.5 w-full bg-white/5 hover:bg-white/10 text-slate-300 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>View Store</span>
                  </a>
                  <button
                    onClick={handleLogout}
                    className="py-2.5 w-full bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        {/* Desktop Stationary Sidebar */}
        <aside className="hidden md:flex md:w-64 bg-[#131722] text-slate-300 flex-col justify-between p-4 z-20 border-r border-slate-800/80 sticky top-[57px] h-[calc(100vh-57px)] flex-shrink-0">
          <div className="space-y-5 overflow-y-auto pr-1">

            {/* Profile Card Summary */}
            {isLoadingProfile ? (
              <div className="flex items-center gap-3 bg-white/5 p-3 rounded-xl border border-white/5 w-full animate-pulse">
                <div className="w-10 h-10 bg-white/10 rounded-full flex-shrink-0" />
                <div className="space-y-1.5 flex-grow">
                  <div className="h-3.5 bg-white/10 rounded w-3/4" />
                  <div className="h-2.5 bg-white/10 rounded w-1/2" />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 bg-white/5 p-3 rounded-xl border border-white/5 w-full">
                {profile.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={profile.name}
                    loading="lazy"
                    decoding="async"
                    className="w-10 h-10 object-cover rounded-full border border-blue-500/30 flex-shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 bg-blue-600/20 text-blue-400 flex items-center justify-center rounded-full font-bold text-sm flex-shrink-0">
                    {(profile.name || 'A')[0]}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <h4 className="font-sans font-semibold text-xs text-white truncate">{profile.name}</h4>
                  <p className="text-[10px] text-slate-400 uppercase tracking-wider truncate mt-0.5">{profile.role_title}</p>
                </div>
              </div>
            )}

            {/* Navigation Groups */}
            <div className="space-y-4">
              {hasPermission('dashboard') && (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Menu</p>
                  <button
                    onClick={() => handleTabChange('dashboard')}
                    className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'dashboard' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                    title="Dashboard Overview"
                  >
                    <div className="flex items-center gap-2.5">
                      <LayoutDashboard className="w-4 h-4 opacity-90" />
                      <span>Dashboard</span>
                    </div>
                    {activeTab === 'dashboard' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                  </button>
                </div>
              )}

              {(hasPermission('products') || hasPermission('orders') || hasPermission('reviews')) && (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Ecommerce</p>
                  <div className="space-y-1">
                    {hasPermission('products') && (
                      <button
                        onClick={() => handleTabChange('products')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'products' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Products Inventory"
                      >
                        <div className="flex items-center gap-2.5">
                          <ShoppingBag className="w-4 h-4 opacity-90" />
                          <span>Manage Products</span>
                        </div>
                        {dashboardStats.lowStockCount > 0 ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-500/20 text-amber-300 rounded-md">
                            {dashboardStats.lowStockCount} low
                          </span>
                        ) : (
                          activeTab === 'products' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                        )}
                      </button>
                    )}

                    {hasPermission('orders') && (
                      <button
                        onClick={() => handleTabChange('orders')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'orders' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Manage Orders & Courier Dispatch"
                      >
                        <div className="flex items-center gap-2.5">
                          <Package className="w-4 h-4 opacity-90" />
                          <span>Manage Orders</span>
                        </div>
                        {orderCounts.toShip > 0 ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 bg-rose-500 text-white rounded-md">
                            {orderCounts.toShip} new
                          </span>
                        ) : (
                          activeTab === 'orders' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                        )}
                      </button>
                    )}

                    {hasPermission('orders') && (
                      <button
                        onClick={() => handleTabChange('finance')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'finance' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Finance, Xendit & COD Sales Tracking"
                      >
                        <div className="flex items-center gap-2.5">
                          <DollarSign className="w-4 h-4 text-emerald-400 opacity-90" />
                          <span>Finance</span>
                        </div>
                        {activeTab === 'finance' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                      </button>
                    )}

                    {hasPermission('orders') && (
                      <button
                        onClick={() => handleTabChange('customers')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'customers' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Customer CRM & Lifetime Value"
                      >
                        <div className="flex items-center gap-2.5">
                          <Users className="w-4 h-4 opacity-90" />
                          <span>Customer CRM</span>
                        </div>
                        {activeTab === 'customers' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                      </button>
                    )}

                    {hasPermission('products') && (
                      <button
                        onClick={() => handleTabChange('promotions')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'promotions' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Discount Codes & Promotions"
                      >
                        <div className="flex items-center gap-2.5">
                          <Sparkles className="w-4 h-4 opacity-90" />
                          <span>Promotions</span>
                        </div>
                        {activeTab === 'promotions' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                      </button>
                    )}

                    {hasPermission('reviews') && (
                      <button
                        onClick={() => handleTabChange('reviews')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'reviews' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Customer Reviews & Ratings"
                      >
                        <div className="flex items-center gap-2.5">
                          <Star className="w-4 h-4 opacity-90" />
                          <span>Customer Reviews</span>
                        </div>
                        {customerReviews.length > 0 ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-500/20 text-amber-300 rounded-md">
                            {customerReviews.length}
                          </span>
                        ) : (
                          activeTab === 'reviews' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                        )}
                      </button>
                    )}

                    {hasPermission('messages') && (
                      <button
                        onClick={() => handleTabChange('messages')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'messages' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Customer Live Chat & Automated Inquiries"
                      >
                        <div className="flex items-center gap-2.5">
                          <MessageSquare className="w-4 h-4 opacity-90" />
                          <span>Live Chat Support</span>
                        </div>
                        {unreadChatCount > 0 ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 bg-rose-500 text-white rounded-md animate-pulse">
                            {unreadChatCount} new
                          </span>
                        ) : (
                          activeTab === 'messages' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {(hasPermission('customize') || hasPermission('profile')) && (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Settings</p>
                  <div className="space-y-1">
                    {hasPermission('customize') && (
                      <button
                        onClick={() => handleTabChange('customize')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'customize' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Store Customizer"
                      >
                        <div className="flex items-center gap-2.5">
                          <Sliders className="w-4 h-4 opacity-90" />
                          <span>Store Customizer</span>
                        </div>
                        {activeTab === 'customize' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                      </button>
                    )}

                    {hasPermission('profile') && (
                      <button
                        onClick={() => handleTabChange('profile')}
                        className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'profile' ? 'bg-blue-600 text-white font-semibold shadow-xs shadow-blue-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                        title="Owner Profile"
                      >
                        <div className="flex items-center gap-2.5">
                          <User className="w-4 h-4 opacity-90" />
                          <span>Owner Profile</span>
                        </div>
                        {activeTab === 'profile' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {adminRole === 'Super Admin' && (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-3 mb-1.5">Governance</p>
                  <button
                    onClick={() => handleTabChange('staff')}
                    className={`w-full py-2.5 px-3 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-all ${activeTab === 'staff' ? 'bg-indigo-600 text-white font-semibold shadow-xs shadow-indigo-600/30' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}
                    title="Staff & Role Governance"
                  >
                    <div className="flex items-center gap-2.5">
                      <ShieldCheck className="w-4 h-4 opacity-90 text-indigo-400" />
                      <span>Staff & Roles</span>
                    </div>
                    {activeTab === 'staff' && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Actions */}
          <div className="pt-3 border-t border-slate-800/80 flex flex-col gap-1.5 w-full">
            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="py-2 px-3 w-full text-slate-400 hover:text-white hover:bg-white/5 rounded-xl text-xs font-medium transition-all flex items-center gap-2.5"
            >
              <Globe className="w-4 h-4 text-slate-500" />
              <span>Visit Website</span>
            </a>
            <button
              onClick={handleLogout}
              className="py-2 px-3 w-full text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-xl text-xs font-semibold transition-all flex items-center gap-2.5 cursor-pointer"
              title="Log Out"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </aside>

        {/* Main Panel Content Area */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 overflow-y-auto max-h-[calc(100vh-57px)] bg-[#F4F6F9] overscroll-contain" style={{ WebkitOverflowScrolling: 'touch' }}>
          {/* TAB CONTENTS */}
          {activeTab === 'dashboard' && (
            <AdminDashboardTab
              dashboardStats={dashboardStats}
              orderCounts={orderCounts}
              visitorStats={visitorStats}
              averageReviewRating={averageReviewRating}
              totalReviewsCount={customerReviews.length}
              isLoadingStats={isLoadingStats}
              onRefresh={fetchDashboardStats}
              onAddProduct={handleOpenAddProduct}
              onNavigateTab={handleNavigateTab}
              onEditProduct={handleEditProductClick}
              hasPermission={hasPermission}
            />
          )}

          {activeTab === 'products' && (
            <AdminProductsTab
              productList={productList}
              totalProductsCount={totalProductsCount}
              currentPage={currentPage}
              pageSize={pageSize}
              totalPages={totalPages}
              searchQuery={searchQuery}
              categoryFilter={categoryFilter}
              featuredCount={featuredCount}
              selectedProductIds={selectedProductIds}
              isLoadingProducts={isLoadingProducts}
              onSearchChange={handleSearchChange}
              onCategoryChange={handleCategoryChange}
              onAddProduct={handleOpenAddProduct}
              onEditProduct={handleEditProductClick}
              onDeleteProduct={handleDeleteProduct}
              onToggleFeatured={handleToggleFeatured}
              onSelectAllFiltered={handleSelectAllFiltered}
              onToggleSelectProduct={handleToggleSelectProduct}
              onOpenBulkModal={() => {
                setBulkSizeChart('');
                setIsBulkModalOpen(true);
              }}
              onDeleteSelected={handleDeleteSelected}
              onPageChange={handlePageChange}
            />
          )}

          {activeTab === 'orders' && (
            <AdminOrdersTab
              orders={ordersList}
              orderCounts={orderCounts}
              isLoading={isLoadingOrders}
              ordersPage={ordersPage}
              ordersPageSize={ordersPageSize}
              totalOrdersCount={ordersList.length || orderCounts.total}
              onOrdersPageChange={handleOrdersPageChange}
              onRefresh={() => {
                fetchDashboardStats();
              }}
              onUpdateOrderStatus={handleUpdateOrderStatus}
              onUpdateOrderTracking={handleUpdateOrderTracking}
              initialFilterTab={orderFilterTab}
              currentAdmin={{
                name: profile.name || session?.user?.email?.split('@')[0] || 'Administrator',
                email: session?.user?.email || '',
                role: adminRole,
              }}
            />
          )}

          {activeTab === 'finance' && (
            <AdminFinanceTab
              orders={ordersList}
              isLoading={isLoadingOrders}
              onRefresh={fetchDashboardStats}
            />
          )}

          {activeTab === 'customers' && (
            <AdminCustomersTab
              orders={ordersList}
            />
          )}

          {activeTab === 'promotions' && (
            <AdminPromotionsTab />
          )}

          {activeTab === 'reviews' && (
            <AdminReviewsTab
              reviews={customerReviews}
              isLoading={isLoadingReviews}
              onRefresh={fetchDashboardStats}
              onDeleteReview={handleDeleteReview}
            />
          )}

          {activeTab === 'customize' && (
            <AdminCustomizerTab
              localHeroConfig={localHeroConfig}
              setLocalHeroConfig={setLocalHeroConfig}
              isUploadingPoster={isUploadingPoster}
              isUploadingAboutMedia={isUploadingAboutMedia}
              isSavingTheme={isSavingTheme}
              onMediaUpload={handleMediaUpload}
              onApplyCustomizations={handleApplyCustomizations}
            />
          )}

          {activeTab === 'profile' && (
            <AdminProfileTab
              profile={profile}
              editProfileForm={editProfileForm}
              setEditProfileForm={setEditProfileForm}
              isEditingProfile={isEditingProfile}
              setIsEditingProfile={setIsEditingProfile}
              isLoadingProfile={isLoadingProfile}
              isUploadingAvatar={isUploadingAvatar}
              adminRole={adminRole}
              userEmail={session?.user?.email}
              onAvatarUpload={handleAvatarUpload}
              onUpdateProfile={handleUpdateProfile}
            />
          )}

          {activeTab === 'messages' && hasPermission('messages') && (
            <AdminChatTab
              currentAdmin={{
                name: profile.name || session?.user?.email?.split('@')[0] || 'Administrator',
                email: session?.user?.email || '',
                role: adminRole,
              }}
            />
          )}

          {activeTab === 'staff' && adminRole === 'Super Admin' && (
            <AdminStaffTab
              currentAdminEmail={session?.user?.email || ''}
              currentAdminRole={adminRole}
              adminSession={session}
              onNotification={triggerNotification}
            />
          )}
        </main>
      </div>

      {/* MODALS */}
      {isAddModalOpen && (
        <AdminProductModal
          isOpen={isAddModalOpen}
          initialMode={addProductModalMode}
          editingProductId={editingProductId}
          newProduct={newProduct}
          setNewProduct={setNewProduct}
          isUploadingProductImage={isUploadingProductImage}
          onProductImageUpload={handleProductImageUpload}
          onSaveProduct={handleSaveProduct}
          onBulkSaveProducts={handleBulkSaveProducts}
          onUploadVariantImage={handleUploadVariantImage}
          onClose={() => setIsAddModalOpen(false)}
        />
      )}

      {isBulkModalOpen && (
        <AdminBulkModal
          isOpen={isBulkModalOpen}
          selectedCount={selectedProductIds.length}
          bulkSizeChart={bulkSizeChart}
          setBulkSizeChart={setBulkSizeChart}
          isUploadingSizeChart={isUploadingSizeChart}
          onBulkSizeChartUpload={handleBulkSizeChartUpload}
          onBulkUpdate={handleBulkUpdate}
          onClose={() => {
            setBulkSizeChart('');
            setIsBulkModalOpen(false);
          }}
        />
      )}

      {/* Custom Confirmation Dialog */}
      <AnimatePresence>
        {confirmDialog && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 15 }}
              className="w-full max-w-sm bg-white border border-slate-200 shadow-2xl p-6 text-center rounded-2xl relative"
            >
              <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-100 flex items-center justify-center text-rose-600 mb-4">
                <Trash2 className="w-5 h-5" />
              </div>
              <h3 className="font-sans font-bold text-lg text-slate-900 mb-2">
                Confirm Removal
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed mb-6 font-sans">
                {confirmDialog.message}
              </p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setConfirmDialog(null)}
                  className="w-1/2 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-all"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    confirmDialog.onConfirm();
                    setConfirmDialog(null);
                  }}
                  className="w-1/2 py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-all shadow-sm shadow-rose-600/20"
                >
                  Delete
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Custom Notification Modal */}
      <AnimatePresence>
        {notification && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 15 }}
              className="w-full max-w-sm bg-white border border-slate-200 shadow-2xl p-6 text-center rounded-2xl relative"
            >
              <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center mb-4">
                {notification.type === 'error' ? (
                  <XCircle className="w-6 h-6 text-rose-600" />
                ) : (
                  <Check className="w-6 h-6 text-emerald-600" />
                )}
              </div>
              <h3 className="font-sans font-bold text-lg text-slate-900 mb-2">
                {notification.title}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed mb-6 font-sans">
                {notification.message}
              </p>
              <button
                type="button"
                onClick={() => setNotification(null)}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl transition-all shadow-sm shadow-blue-600/20"
              >
                Okay
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
