import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, X as CloseIcon } from 'lucide-react';
import Navbar from './components/Navbar';
import Hero from './components/Hero';
import MarqueeTicker from './components/MarqueeTicker';
import AboutSection from './components/AboutSection';
import ProductCatalog from './components/ProductCatalog';
import ContactSection from './components/ContactSection';
import Footer from './components/Footer';
import SplashScreen from './components/SplashScreen';
import WishlistDrawer from './components/WishlistDrawer';
import { PRODUCTS } from './data/products';
import { supabase } from './lib/supabaseClient';
import { getWishlist } from './lib/wishlistManager';
import { AuthProvider, useAuth } from './context/AuthContext';
import CustomerAuthModal from './components/CustomerAuthModal';
import PasswordPromptBanner from './components/PasswordPromptBanner';
import PageSkeleton from './components/common/PageSkeleton';
import { recordSiteVisit } from './lib/visitorTracking';
import CookieConsentBanner from './components/CookieConsentBanner';
import LegalModal from './components/LegalModal';
import CustomerLiveChat from './components/CustomerLiveChat';
import LandingPromoToast from './components/LandingPromoToast';
import { trackPageView, trackViewContent, trackInitiateCheckout } from './lib/metaPixel';
import {
  isEmailAllowedForCheckout,
  CHECKOUT_MAINTENANCE_TITLE,
  CHECKOUT_MAINTENANCE_MESSAGE,
} from './lib/checkoutAccess';

// Code-split route-level components for optimized INP and instant initial paint
const AdminPortal = React.lazy(() => import('./components/AdminPortal'));
const FullCatalogView = React.lazy(() => import('./components/FullCatalogView'));
const CheckoutPage = React.lazy(() => import('./components/CheckoutPage'));
const OrderConfirmed = React.lazy(() => import('./components/OrderConfirmed'));
const OrderHistory = React.lazy(() => import('./components/OrderHistory'));
const CustomerProfilePage = React.lazy(() => import('./components/CustomerProfilePage'));
const OrderDetailPage = React.lazy(() => import('./components/OrderDetailPage'));
const ProductDetailPage = React.lazy(() => import('./components/ProductDetailPage'));
import {
  getCachedProducts,
  isProductsCacheFresh,
  saveCachedProducts,
  getCachedConfig,
  isConfigCacheFresh,
  saveCachedConfig,
  invalidateProductsCache
} from './lib/productCache';

// Secret Admin Route driven by .env (defaults to obscure path if not specified)
const ADMIN_ROUTE = (import.meta.env.VITE_ADMIN_ROUTE || '/hq-atelier-gateway-92x').trim();

class RouteErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, errorMessage: error?.message || 'Unexpected rendering error' };
  }

  componentDidCatch(error) {
    const msg = String(error?.message || '');
    const isChunkError =
      msg.includes('Failed to fetch dynamically imported module') ||
      msg.includes('Importing a module script failed') ||
      msg.includes('Loading chunk');
    if (isChunkError) {
      try {
        const reloaded = sessionStorage.getItem('aura_chunk_reloaded');
        if (!reloaded) {
          sessionStorage.setItem('aura_chunk_reloaded', '1');
          window.location.reload();
        }
      } catch (e) {}
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FAF5F2] flex items-center justify-center p-6 text-center">
          <div className="bg-white border border-[#E8DCD7] p-8 max-w-md w-full shadow-lg space-y-4">
            <h2 className="font-brand text-xl font-bold text-[#2C1E1B]">Page Failed to Load</h2>
            <p className="text-xs text-[#705B56] break-words">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => {
                try {
                  sessionStorage.removeItem('aura_chunk_reloaded');
                } catch (e) {}
                window.location.reload();
              }}
              className="px-6 py-3 bg-[#2C1E1B] hover:bg-[#B86B60] text-white text-xs font-bold uppercase tracking-widest cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function MainApp() {
  const { user } = useAuth();

  useEffect(() => {
    try {
      sessionStorage.removeItem('aura_chunk_reloaded');
    } catch (e) {}
  }, []);

  const getInitialView = () => {
    const path = window.location.pathname;
    if (path === ADMIN_ROUTE) return 'admin';
    if (path === '/full-catalog') return 'full-catalog';
    if (path === '/product') return 'product';
    if (path === '/checkout') return 'checkout';
    if (path === '/orders') return 'orders';
    if (path === '/order-details') return 'order-details';
    if (path === '/order-confirmed') return 'order-confirmed';
    if (path === '/profile') return 'profile';
    return 'home';
  };

  const getInitialOrder = () => {
    try {
      localStorage.removeItem('aura_guest_orders');
      const params = new URLSearchParams(window.location.search);
      const ref = params.get('ref');
      const last = localStorage.getItem('aura_last_order');
      const lastOrder = last ? JSON.parse(last) : null;
      if (lastOrder && (!ref || lastOrder.order_reference === ref)) {
        return lastOrder;
      }
      return lastOrder || null;
    } catch (e) {
      return null;
    }
  };

  const [currentView, setCurrentView] = useState(getInitialView());
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [selectedProductId, setSelectedProductId] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('id') || null;
    } catch {
      return null;
    }
  });
  const getInitialCheckoutItems = () => {
    try {
      const saved = localStorage.getItem('aura_active_checkout_items');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return [];
  };

  const [toastMessage, setToastMessage] = useState(null);
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const [wishlistDrawerOpen, setWishlistDrawerOpen] = useState(false);
  const [checkoutItems, setCheckoutItems] = useState(getInitialCheckoutItems);
  const [pendingCheckoutItems, setPendingCheckoutItems] = useState(null);
  const [completedOrder, setCompletedOrder] = useState(getInitialOrder());
  const [selectedOrderRef, setSelectedOrderRef] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('ref') || null;
    } catch {
      return null;
    }
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [maintenanceModalOpen, setMaintenanceModalOpen] = useState(false);
  const [legalModalState, setLegalModalState] = useState({ isOpen: false, tab: 'privacy' });

  const handleOpenLegal = (tab = 'privacy') => {
    const mapped = tab === 'refund' || tab === 'replacement' ? 'returns' : tab;
    setLegalModalState({ isOpen: true, tab: mapped });
  };

  // Only show splash screen on very first visit in this session
  const [showSplash, setShowSplash] = useState(() => {
    try {
      return !sessionStorage.getItem('aura_splash_seen');
    } catch {
      return false;
    }
  });

  // Read initial cache from persistent localStorage to allow instantaneous loads with 0ms delay
  const initialProducts = getCachedProducts();
  const initialConfig = getCachedConfig();

  // Real-time products state loaded from database (initialized from persistent cache)
  const [dbProducts, setDbProducts] = useState(initialProducts);
  const dbProductsRef = useRef(initialProducts);
  dbProductsRef.current = dbProducts;
  const [isLoading, setIsLoading] = useState(initialProducts.length === 0);

  // Dynamic customization configs (loaded from Supabase / storefront_config)
  const [heroConfig, setHeroConfig] = useState(initialConfig || {
    id: null,
    posterUrl: null,
    title: 'Aura',
    aboutMediaUrl: null,
    aboutMediaType: 'image',
    aboutTitle: 'Oh What?',
    aboutSubtitle: 'Sakura Blossom - Milky Lavender',
    aboutDescription: 'The Brightening Secret. Lavender blushes are a viral beauty secret for a reason! This milky purple is a dream for fair skin and Asian skin tones, as the purple pigment acts as a color corrector to neutralize sallow or yellow tones, leaving a bright, "ethereal" glow.\n\nOn white skin with cool undertones, it creates a unique, high-fashion pastel flush. For darker skin, it can be used as a targeted brightening topper over a deeper blush to add a modern, multidimensional finish.',
  });

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  };

  // Fetch products from database using Stale-While-Revalidate with persistent client-side cache
  const fetchProducts = async (forceRefresh = false) => {
    const currentList = dbProductsRef.current;
    // 1. If cache is fresh and we already have products loaded, skip network entirely!
    if (!forceRefresh && isProductsCacheFresh() && currentList.length > 0) {
      setIsLoading(false);
      return;
    }

    // 2. Only show loading if we have zero products in cache
    if (currentList.length === 0) {
      setIsLoading(true);
    }

    try {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .order('createdAt', { ascending: false });

      if (error) throw error;
      if (data && Array.isArray(data)) {
        // Compare against live state via functional update to prevent stale closure bugs and wasteful DOM re-renders
        setDbProducts((prev) => {
          const hasChanged =
            data.length !== prev.length ||
            JSON.stringify(data.map((p) => `${p.id}-${p.qty}-${p.price}-${p.isFeatured}-${p.statusBadge}`)) !==
              JSON.stringify(prev.map((p) => `${p.id}-${p.qty}-${p.price}-${p.isFeatured}-${p.statusBadge}`));
          return hasChanged || prev.length === 0 ? data : prev;
        });
        saveCachedProducts(data);
      }
    } catch (err) {
      console.warn('Fallback to local mock data. Supabase products fetch error:', err.message);
    } finally {
      setIsLoading(false);
    }
  };

  // Fetch storefront configuration (cache-first)
  const fetchStorefrontConfig = async (forceRefresh = false) => {
    if (!forceRefresh && isConfigCacheFresh() && heroConfig?.posterUrl) {
      return;
    }

    try {
      const { data, error } = await supabase
        .from('storefront_config')
        .select('*')
        .limit(1)
        .single();

      if (error) throw error;
      if (data) {
        const configData = {
          id: data.id,
          posterUrl: data.posterUrl,
          title: data.title,
          aboutMediaUrl: data.about_media_url || 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?q=80&w=1000&auto=format&fit=crop',
          aboutMediaType: data.about_media_type || 'image',
          aboutTitle: data.about_title || 'Oh What?',
          aboutSubtitle: data.about_subtitle || 'Sakura Blossom - Milky Lavender',
          aboutDescription: data.about_description || 'The Brightening Secret. Lavender blushes are a viral beauty secret for a reason! This milky purple is a dream for fair skin and Asian skin tones, as the purple pigment acts as a color corrector to neutralize sallow or yellow tones, leaving a bright, "ethereal" glow.\n\nOn white skin with cool undertones, it creates a unique, high-fashion pastel flush. For darker skin, it can be used as a targeted brightening topper over a deeper blush to add a modern, multidimensional finish.',
        };
        setHeroConfig(configData);
        saveCachedConfig(configData);
      }
    } catch (err) {
      console.warn('Fallback to default hero. Supabase config fetch error:', err.message);
      // Restore hardcoded template defaults on failure
      setHeroConfig({
        id: null,
        posterUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?q=80&w=1600&auto=format&fit=crop',
        title: 'Aura',
        aboutMediaUrl: 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?q=80&w=1000&auto=format&fit=crop',
        aboutMediaType: 'image',
        aboutTitle: 'Oh What?',
        aboutSubtitle: 'Sakura Blossom - Milky Lavender',
        aboutDescription: 'The Brightening Secret. Lavender blushes are a viral beauty secret for a reason! This milky purple is a dream for fair skin and Asian skin tones, as the purple pigment acts as a color corrector to neutralize sallow or yellow tones, leaving a bright, "ethereal" glow.\n\nOn white skin with cool undertones, it creates a unique, high-fashion pastel flush. For darker skin, it can be used as a targeted brightening topper over a deeper blush to add a modern, multidimensional finish.',
      });
    }
  };

  // Page-specific on-demand data fetching: only load data needed for the current active page!
  useEffect(() => {
    if (currentView !== 'admin') {
      recordSiteVisit(window.location.pathname);
      trackPageView(currentView);
    }

    if (currentView === 'home') {
      fetchProducts();
      fetchStorefrontConfig();
    } else if (currentView === 'full-catalog' || currentView === 'product') {
      fetchProducts(); // Full catalog & product page need garment products
    } else if (currentView === 'checkout') {
      fetchProducts(); // Checkout needs garment products for item totals
    }
    // If currentView is 'admin', 'orders', or 'order-confirmed', skip storefront fetching entirely!
  }, [currentView]);

  // Real-time synchronization for products across all concurrent customers/users
  useEffect(() => {
    const channel = supabase
      .channel('storefront:products:realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'products' },
        (payload) => {
          if (payload.eventType === 'UPDATE' && payload.new) {
            setDbProducts((prev) => {
              const updated = prev.map((item) =>
                item.id === payload.new.id ? { ...item, ...payload.new } : item
              );
              saveCachedProducts(updated);
              return updated;
            });
            // Instantly sync modal if customer is currently inspecting this product
            setSelectedProduct((current) =>
              current && current.id === payload.new.id ? { ...current, ...payload.new } : current
            );
          } else if (payload.eventType === 'INSERT' && payload.new) {
            setDbProducts((prev) => {
              if (prev.some((p) => p.id === payload.new.id)) return prev;
              const updated = [payload.new, ...prev];
              saveCachedProducts(updated);
              return updated;
            });
          } else if (payload.eventType === 'DELETE' && payload.old) {
            setDbProducts((prev) => {
              const updated = prev.filter((item) => item.id !== payload.old.id);
              saveCachedProducts(updated);
              return updated;
            });
            setSelectedProduct((current) =>
              current && current.id === payload.old.id ? null : current
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Track product modal views
  useEffect(() => {
    if (selectedProduct) {
      trackViewContent(selectedProduct);
    }
  }, [selectedProduct?.id]);

  // Route URL listener on mount & popstate history listener
  useEffect(() => {
    const checkCurrentPath = () => {
      const path = window.location.pathname;
      if (path === ADMIN_ROUTE) {
        setCurrentView('admin');
      } else if (path === '/admin-dashboard' || path === '/admin') {
        // Obfuscation decoy: silently redirect to home, hiding the real admin portal
        window.history.replaceState(null, '', '/');
        setCurrentView('home');
      } else if (path === '/full-catalog') {
        setCurrentView('full-catalog');
      } else if (path === '/product') {
        const params = new URLSearchParams(window.location.search);
        const id = params.get('id');
        if (id) {
          setSelectedProductId(id);
          const found = dbProductsRef.current.find((p) => String(p.id) === String(id));
          if (found) setSelectedProduct(found);
        }
        setCurrentView('product');
      } else if (path === '/checkout') {
        setCurrentView('checkout');
      } else if (path === '/orders') {
        setCurrentView('orders');
      } else if (path === '/order-details') {
        const params = new URLSearchParams(window.location.search);
        const ref = params.get('ref');
        if (ref) setSelectedOrderRef(ref);
        setCurrentView('order-details');
      } else if (path === '/order-confirmed') {
        const params = new URLSearchParams(window.location.search);
        const ref = params.get('ref');
        if (ref) {
          try {
            const savedOrders = JSON.parse(localStorage.getItem('aura_guest_orders') || '[]');
            const found = savedOrders.find((o) => o.order_reference === ref);
            if (found) {
              if ((found.payment_method || '').toUpperCase() !== 'COD') {
                found.payment_status = 'PAID';
                found.status = 'TO_SHIP';
              } else {
                found.payment_status = 'PENDING';
              }
              localStorage.setItem('aura_guest_orders', JSON.stringify(savedOrders));
              setCompletedOrder(found);
            }
          } catch (e) {}
        }
        setCurrentView('order-confirmed');
      } else {
        setCurrentView('home');
      }
    };

    // Run path check on initial mount
    checkCurrentPath();

    const onProductsInvalidated = () => {
      fetchProducts(true);
      fetchStorefrontConfig(true);
    };

    window.addEventListener('aura:products-invalidated', onProductsInvalidated);
    window.addEventListener('popstate', checkCurrentPath);
    return () => {
      window.removeEventListener('aura:products-invalidated', onProductsInvalidated);
      window.removeEventListener('popstate', checkCurrentPath);
    };
  }, []);

  const navigateToFullCatalog = () => {
    setCatalogSearchQuery('');
    setCurrentView('full-catalog');
    window.history.pushState(null, '', '/full-catalog');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToProduct = (productOrId) => {
    const prod = typeof productOrId === 'object' && productOrId !== null ? productOrId : null;
    const id = prod?.id || (typeof productOrId === 'string' ? productOrId : null);
    if (prod) {
      setSelectedProduct(prod);
    }
    if (id) {
      setSelectedProductId(id);
    }
    setCurrentView('product');
    window.history.pushState(
      null,
      '',
      id ? `/product?id=${encodeURIComponent(id)}` : '/product'
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToHome = (scrollToSection = null) => {
    setCatalogSearchQuery('');
    setCurrentView('home');
    window.history.pushState(null, '', '/');

    if (scrollToSection && typeof scrollToSection === 'string') {
      setTimeout(() => {
        const element = document.getElementById(scrollToSection);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth' });
        }
      }, 150);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const navigateToAdmin = () => {
    setCurrentView('admin');
    window.history.pushState(null, '', ADMIN_ROUTE);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToCheckout = (items) => {
    const validItems = Array.isArray(items) && items.length > 0 ? items : getWishlist();
    if (validItems.length === 0) {
      showToast('Your wishlist / bag is currently empty.');
      return;
    }

    // Temporary live-testing gate: only allowlisted tester email(s) can proceed to checkout
    if (!isEmailAllowedForCheckout(user?.email)) {
      setPendingCheckoutItems(validItems);
      setWishlistDrawerOpen(false);
      setSelectedProduct(null);
      setMaintenanceModalOpen(true);
      return;
    }

    const estTotal = validItems.reduce(
      (sum, item) => sum + (Number(item.price) || 0) * (item.quantity || 1),
      0
    );
    try {
      trackInitiateCheckout(validItems, estTotal);
    } catch (e) {}

    try {
      localStorage.setItem('aura_active_checkout_items', JSON.stringify(validItems));
    } catch (e) {}

    setCheckoutItems(validItems);
    setCurrentView('checkout');
    window.history.pushState(null, '', '/checkout');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToOrders = () => {
    setCurrentView('orders');
    window.history.pushState(null, '', '/orders');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToOrderDetails = (orderOrRef) => {
    const ref = typeof orderOrRef === 'string' ? orderOrRef : orderOrRef?.order_reference;
    if (typeof orderOrRef === 'object' && orderOrRef !== null) {
      setCompletedOrder(orderOrRef);
    }
    if (ref) {
      setSelectedOrderRef(ref);
    }
    setCurrentView('order-details');
    window.history.pushState(
      null,
      '',
      ref ? `/order-details?ref=${encodeURIComponent(ref)}` : '/order-details'
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const navigateToProfile = () => {
    setCurrentView('profile');
    window.history.pushState(null, '', '/profile');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOrderCompleted = (order) => {
    setCompletedOrder(order);
    setCheckoutItems([]);
    try {
      localStorage.removeItem('aura_active_checkout_items');
      sessionStorage.removeItem('aura_pending_checkout_ref');
    } catch (e) {}
    setCurrentView('order-confirmed');
    window.history.pushState(null, '', '/order-confirmed');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBuyNow = (productWithVariant) => {
    navigateToCheckout([
      {
        id: productWithVariant.id,
        name: productWithVariant.name,
        image: productWithVariant.image,
        price: productWithVariant.price,
        size: productWithVariant.size || 'Standard',
        color: productWithVariant.color || 'Standard',
        quantity: productWithVariant.quantity || 1,
      },
    ]);
  };

  // Report subsequent route / view changes to Meta Pixel (initial landing PageView is fired by index.html)
  const isFirstViewRender = React.useRef(true);
  useEffect(() => {
    if (isFirstViewRender.current) {
      isFirstViewRender.current = false;
      return;
    }
    trackPageView(currentView);
  }, [currentView]);

  // Sync selectedProduct when deep-linking to /product?id=... and dbProducts finishes loading
  useEffect(() => {
    if (selectedProductId && (!selectedProduct || String(selectedProduct.id) !== String(selectedProductId))) {
      const found = dbProducts.find((p) => String(p.id) === String(selectedProductId));
      if (found) {
        setSelectedProduct(found);
      }
    }
  }, [selectedProductId, dbProducts, selectedProduct]);

  // Resolve active products list from database (filter out ARCHIVE)
  const allProducts = dbProducts;
  const activeProducts = useMemo(
    () => allProducts.filter((p) => p.statusBadge !== 'ARCHIVE'),
    [allProducts]
  );

  // Render full-screen Admin View if selected
  if (currentView === 'admin') {
    return (
      <RouteErrorBoundary>
        <React.Suspense fallback={<PageSkeleton label="Loading Administration Hub..." />}>
          <AdminPortal
            onClosePortal={() => {
              fetchProducts();
              fetchStorefrontConfig();
              navigateToHome();
            }}
            heroConfig={heroConfig}
            onUpdateHeroConfig={setHeroConfig}
            onRefreshData={() => {
              fetchProducts();
              fetchStorefrontConfig();
            }}
          />
        </React.Suspense>
      </RouteErrorBoundary>
    );
  }

  const renderCustomerAuthGuard = (title, description) => (
    <div className="min-h-screen bg-[#FAF5F2] flex items-center justify-center p-4">
      <div className="bg-white border border-[#E8DCD7] p-8 max-w-md w-full text-center shadow-xl">
        <span className="text-[10px] font-brand uppercase tracking-[0.25em] text-[#B86B60] font-bold block mb-1">
          AUTHENTICATION REQUIRED
        </span>
        <h2 className="font-brand text-2xl text-[#2C1E1B] mb-2">{title}</h2>
        <p className="text-xs text-[#705B56] mb-6 leading-relaxed">
          {description}
        </p>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            onClick={navigateToHome}
            className="flex-1 py-3 border border-[#2C1E1B] text-xs font-bold uppercase tracking-wider text-[#2C1E1B] hover:bg-[#FAF5F2] cursor-pointer"
          >
            Return to Shop
          </button>
          <button
            onClick={() => setAuthModalOpen(true)}
            className="flex-1 py-3 bg-[#2C1E1B] text-white text-xs font-bold uppercase tracking-wider hover:bg-[#B86B60] cursor-pointer"
          >
            Sign In
          </button>
        </div>
      </div>
    </div>
  );

  // Render full-screen Checkout View (Guarded: maintenance allowlist + login required)
  if (currentView === 'checkout') {
    if (!isEmailAllowedForCheckout(user?.email)) {
      return (
        <div className="min-h-screen bg-[#FAF5F2] flex items-center justify-center p-4">
          <div className="bg-white border border-[#E8DCD7] p-8 max-w-md w-full text-center shadow-xl">
            <div className="w-12 h-12 mx-auto mb-4 bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <span className="text-[10px] font-brand uppercase tracking-[0.25em] text-amber-700 font-bold block mb-1.5">
              SYSTEM NOTICE • UNDER MAINTENANCE
            </span>
            <h2 className="font-brand text-2xl text-[#2C1E1B] mb-2.5">{CHECKOUT_MAINTENANCE_TITLE}</h2>
            <p className="text-xs text-[#705B56] mb-6 leading-relaxed">
              {CHECKOUT_MAINTENANCE_MESSAGE}
            </p>
            {user?.email && (
              <p className="text-[11px] text-[#705B56] bg-[#FAF7F5] border border-[#E8DCD7] px-3 py-2 mb-5">
                Signed in as <strong className="text-[#2C1E1B]">{user.email}</strong> — ordering is temporarily restricted while live fulfillment testing is in progress.
              </p>
            )}
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                onClick={navigateToHome}
                className="flex-1 py-3 bg-[#2C1E1B] text-white text-xs font-bold uppercase tracking-wider hover:bg-[#B86B60] transition-colors cursor-pointer"
              >
                Return to Shop
              </button>
              {!user && (
                <button
                  onClick={() => setAuthModalOpen(true)}
                  className="flex-1 py-3 border border-[#2C1E1B] text-xs font-bold uppercase tracking-wider text-[#2C1E1B] hover:bg-[#FAF5F2] transition-colors cursor-pointer"
                >
                  Tester Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return (
      <React.Suspense fallback={<PageSkeleton label="Preparing Checkout..." />}>
        <CheckoutPage
          checkoutItems={
            checkoutItems.length > 0
              ? checkoutItems
              : (() => {
                  const saved = getInitialCheckoutItems();
                  return saved.length > 0 ? saved : getWishlist();
                })()
          }
          onBackToShop={navigateToHome}
          onOrderCompleted={handleOrderCompleted}
        />
      </React.Suspense>
    );
  }

  // Render full-screen Order Confirmation View
  if (currentView === 'order-confirmed') {
    return (
      <React.Suspense fallback={<PageSkeleton label="Retrieving Order Confirmation..." />}>
        <OrderConfirmed
          order={completedOrder}
          onContinueShopping={navigateToHome}
          onViewOrders={navigateToOrders}
        />
      </React.Suspense>
    );
  }

  // Render full-screen Order History View (Guarded: login required)
  if (currentView === 'orders') {
    if (!user) {
      return renderCustomerAuthGuard(
        'Sign In to View Orders',
        'Please sign in to your account to view your order history, shipment tracking, and reviews.'
      );
    }
    return (
      <React.Suspense fallback={<PageSkeleton label="Loading Order History..." />}>
        <OrderHistory
          onBackToShop={navigateToHome}
          onSelectOrder={navigateToOrderDetails}
        />
      </React.Suspense>
    );
  }

  // Render full-screen dedicated Order Details & Customer Ratings/Feedback View (Guarded: login required)
  if (currentView === 'order-details') {
    if (!user) {
      return renderCustomerAuthGuard(
        'Sign In to View Order Details',
        'Please sign in to your account to view full order details and courier tracking.'
      );
    }
    return (
      <React.Suspense fallback={<PageSkeleton label="Retrieving Order Details & Reviews..." />}>
        <OrderDetailPage
          orderRef={selectedOrderRef}
          order={completedOrder}
          onBack={navigateToOrders}
        />
      </React.Suspense>
    );
  }

  // Render full-screen Customer Profile & Settings View (Guarded: login required)
  if (currentView === 'profile') {
    if (!user) {
      return renderCustomerAuthGuard(
        'Sign In to Access Profile',
        'Please sign in to manage your personal details, saved delivery addresses, and VIP rewards.'
      );
    }
    return (
      <React.Suspense fallback={<PageSkeleton label="Loading Profile & Settings..." />}>
        <CustomerProfilePage
          onBackToShop={navigateToHome}
          onNavigateOrders={navigateToOrders}
        />
      </React.Suspense>
    );
  }

  return (
    <div className="min-h-screen bg-[#fff3f7] text-[#2C1E1B] selection:bg-[#D99B91] selection:text-white">

      {/* Premium Session-first Splash Screen */}
      <AnimatePresence>
        {showSplash && (
          <SplashScreen
            onComplete={() => {
              sessionStorage.setItem('aura_splash_seen', 'true');
              setShowSplash(false);
            }}
          />
        )}
      </AnimatePresence>
      {/* Animated Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.9 }}
            transition={{ duration: 0.3 }}
            className="fixed bottom-6 right-6 z-50 bg-[#2C1E1B] text-white px-5 py-3 rounded-none text-xs font-semibold shadow-2xl flex items-center gap-3 border border-white/20"
          >
            <span>{toastMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Password Creation Prompt for Google Users */}
      <PasswordPromptBanner onOpenProfile={navigateToProfile} />

      {/* Main Floating Glass Navbar */}
      <Navbar
        onNavigateHome={navigateToHome}
        onNavigateFullCatalog={navigateToFullCatalog}
        onNavigateAdmin={navigateToAdmin}
        onNavigateOrders={navigateToOrders}
        onOpenWishlist={() => setWishlistDrawerOpen(true)}
        onOpenAuth={() => setAuthModalOpen(true)}
        onOpenProfile={navigateToProfile}
        currentView={currentView}
        onSearch={(query) => {
          setCatalogSearchQuery(query);
          setCurrentView('full-catalog');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />

      {/* Floating Landing Page Promo / Voucher Toast (Top-Right, under Navbar) */}
      {currentView === 'home' && (
        <LandingPromoToast onSelectPromo={(promo) => showToast(`Voucher ${promo.code} copied to clipboard!`)} />
      )}

      <main>
        {/* Home View - Only rendered when user is on the Home page */}
        {currentView === 'home' && (
          <div>
            {/* Hero Banner with Custom Config */}
            <Hero config={heroConfig} />

            {/* Continuous Scrolling Marquee Ticker */}
            <MarqueeTicker />

            <div className="w-full flex items-center justify-center pt-[4rem] pb-7 bg-white">
              <h2
                className="font-brand font-light text-[2.2rem] sm:text-[5rem] tracking-[0.25em] leading-none text-[#705B56] block uppercase text-center select-none"
              >
                {heroConfig.aboutTitle || 'About Aura'}
              </h2>
            </div>
            <AboutSection
              config={heroConfig}
              products={activeProducts}
              onSelectProduct={navigateToProduct}
              onNavigateFullCatalog={navigateToFullCatalog}
            />
            <div className="w-full flex flex-col items-center justify-center py-5 px-3 bg-white pb-16">
              <div className='max-w-2xl'>
                <p className="text-xs sm:text-sm text-[#705B56] font-sans text-center leading-relaxed">
                  {heroConfig.aboutDescription || ''}
                </p>
              </div>
            </div>
            {/* Product Catalog Grid */}
            <ProductCatalog
              products={activeProducts}
              isLoading={isLoading}
              onSelectProduct={navigateToProduct}
              onViewFullCatalog={navigateToFullCatalog}
            />

            {/* Contact Us Section */}
            <ContactSection />
          </div>
        )}

        {/* Full Catalog View - Only rendered when user is on the Full Catalog page */}
        {currentView === 'full-catalog' && (
          <React.Suspense fallback={<PageSkeleton label="Browsing Full Collection..." />}>
            <FullCatalogView
              products={activeProducts}
              isLoading={isLoading}
              onBackToHome={navigateToHome}
              onSelectProduct={navigateToProduct}
              initialSearchQuery={catalogSearchQuery}
            />
          </React.Suspense>
        )}

        {/* Dedicated Product Detail Page View (Full Page, with Reviews & Feedback) */}
        {currentView === 'product' && (
          <React.Suspense fallback={<PageSkeleton label="Opening Product..." />}>
            <ProductDetailPage
              product={selectedProduct}
              productId={selectedProductId}
              allProducts={activeProducts}
              onBack={() => {
                if (window.history.length > 1) {
                  window.history.back();
                } else {
                  navigateToFullCatalog();
                }
              }}
              onBuyNow={handleBuyNow}
              onOpenWishlist={() => setWishlistDrawerOpen(true)}
              onSelectProduct={navigateToProduct}
              onNavigateOrders={navigateToOrders}
            />
          </React.Suspense>
        )}
      </main>

      {/* Footer */}
      <Footer onNavigateAdmin={navigateToAdmin} onOpenLegal={handleOpenLegal} />

      {/* Right Slide-out Wishlist Navigation Drawer */}
      <WishlistDrawer
        isOpen={wishlistDrawerOpen}
        onClose={() => setWishlistDrawerOpen(false)}
        onProceedToCheckout={(items) => navigateToCheckout(items)}
        onAddToCart={(item) => {
          showToast(`${item.name} moved to bag`);
        }}
      />

      {/* Customer Authentication Modal (Google / Email / OTP) */}
      <CustomerAuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={async () => {
          showToast('Welcome to Aura');
          if (pendingCheckoutItems && pendingCheckoutItems.length > 0) {
            let freshEmail = user?.email || '';
            try {
              const { data } = await supabase.auth.getUser();
              if (data?.user?.email) freshEmail = data.user.email;
            } catch (_) {}

            if (isEmailAllowedForCheckout(freshEmail)) {
              const items = [...pendingCheckoutItems];
              setPendingCheckoutItems(null);
              setMaintenanceModalOpen(false);
              setCheckoutItems(items);
              try {
                localStorage.setItem('aura_active_checkout_items', JSON.stringify(items));
              } catch (_) {}
              setCurrentView('checkout');
              window.history.pushState(null, '', '/checkout');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
              setPendingCheckoutItems(null);
              setMaintenanceModalOpen(true);
            }
          }
        }}
      />

      {/* Checkout Under Maintenance Modal */}
      <AnimatePresence>
        {maintenanceModalOpen && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-[#2C1E1B]/60 backdrop-blur-sm"
              onClick={() => setMaintenanceModalOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={{ duration: 0.2 }}
              className="relative bg-white border border-[#E8DCD7] p-7 sm:p-8 max-w-md w-full text-center shadow-2xl z-10"
            >
              <button
                type="button"
                onClick={() => setMaintenanceModalOpen(false)}
                className="absolute top-4 right-4 p-1.5 text-[#705B56] hover:text-[#2C1E1B] hover:bg-[#FAF7F5] transition-colors cursor-pointer"
                aria-label="Close notice"
              >
                <CloseIcon className="w-4 h-4" />
              </button>

              <div className="w-12 h-12 mx-auto mb-4 bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700">
                <AlertTriangle className="w-6 h-6" />
              </div>

              <span className="text-[10px] font-brand uppercase tracking-[0.25em] text-amber-700 font-bold block mb-1.5">
                UNDER MAINTENANCE
              </span>

              <h3 className="font-brand text-xl sm:text-2xl text-[#2C1E1B] mb-2.5">
                {CHECKOUT_MAINTENANCE_TITLE}
              </h3>

              <p className="text-xs text-[#705B56] leading-relaxed mb-6">
                {CHECKOUT_MAINTENANCE_MESSAGE}
              </p>

              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => setMaintenanceModalOpen(false)}
                  className="flex-1 py-3.5 px-5 bg-[#2C1E1B] text-white text-xs font-bold uppercase tracking-[0.15em] hover:bg-[#B86B60] transition-colors cursor-pointer"
                >
                  Continue Browsing
                </button>
                {!user && (
                  <button
                    type="button"
                    onClick={() => {
                      setMaintenanceModalOpen(false);
                      setAuthModalOpen(true);
                    }}
                    className="py-3.5 px-4 border border-[#E8DCD7] text-[11px] font-bold uppercase tracking-wider text-[#705B56] hover:text-[#2C1E1B] hover:border-[#2C1E1B] transition-colors cursor-pointer"
                  >
                    Tester Sign In
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Interactive Cookie Consent Banner */}
      <CookieConsentBanner onOpenLegal={handleOpenLegal} />

      {/* Comprehensive Legal Policies & Legitimacy Hub Modal */}
      <LegalModal
        isOpen={legalModalState.isOpen}
        initialTab={legalModalState.tab}
        onClose={() => setLegalModalState(prev => ({ ...prev, isOpen: false }))}
      />

      {/* Omnichannel Customer Service Realtime Live Chat Widget */}
      <CustomerLiveChat />

    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MainApp />
    </AuthProvider>
  );
}
