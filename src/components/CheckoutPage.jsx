import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  ShieldCheck,
  Check,
  Lock,
  Smartphone,
  CreditCard,
  Truck,
  Banknote,
  Loader2,
  CheckCircle2,
  AlertCircle,
  KeyRound,
} from 'lucide-react';
import {
  getRegions,
  getProvinces,
  getCities,
  getBarangays,
} from '../lib/phAddressApi';
import { createSecureOrderInvoice } from '../lib/xendit';
import { supabase } from '../lib/supabaseClient';
import { useAuth } from '../context/AuthContext';
import { removeItemsFromWishlist, getWishlist } from '../lib/wishlistManager';
import { trackInitiateCheckout } from '../lib/metaPixel';
import { calculateShippingFee, FREE_SHIPPING_THRESHOLD } from '../lib/shippingCalculator';
import { getCachedProducts } from '../lib/productCache';
import { PRODUCTS } from '../data/products';
import {
  RANK_VOUCHER_CATALOG,
  DEFAULT_TIER_CONFIG,
  MAX_PROMO_PERCENTAGE,
  calculateCustomerTier,
  isDeliveredOrderForRank,
  isOrderLockingVoucher,
  inferPromoRequiredTier,
  getManilaMonthAndYear,
  computeSafePromoDiscount,
} from '../lib/customerRanking';
import CustomerAuthModal from './CustomerAuthModal';
import {
  isEmailAllowedForCheckout,
  CHECKOUT_MAINTENANCE_MESSAGE,
} from '../lib/checkoutAccess';

export default function CheckoutPage({
  checkoutItems = [],
  onBackToShop,
  onOrderCompleted,
}) {
  const { user, profile, isEmailVerified, sendVerificationOtp } = useAuth();
  const [currentStep, setCurrentStep] = useState(1); // 1: Shipping, 2: Review, 3: Payment
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [isSendingOtp, setIsSendingOtp] = useState(false);

  // Resolve effective checkout items, preserving cached items from localStorage if returning from external payment redirect
  const effectiveCheckoutItems = useMemo(() => {
    if (Array.isArray(checkoutItems) && checkoutItems.length > 0) {
      try {
        localStorage.setItem('aura_active_checkout_items', JSON.stringify(checkoutItems));
      } catch (e) {}
      return checkoutItems;
    }
    try {
      const saved = localStorage.getItem('aura_active_checkout_items');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return getWishlist();
  }, [checkoutItems]);

  // Form State
  const [formData, setFormData] = useState({
    fullName: '',
    phone: '',
    email: '',
    street: '',
    country: 'Philippines',
    regionCode: '',
    regionName: '',
    provinceCode: '',
    provinceName: '',
    cityCode: '',
    cityName: '',
    barangayCode: '',
    barangayName: '',
    zipCode: '',
    saveAddress: false,
  });

  const [formErrors, setFormErrors] = useState({});
  const [savedAddresses, setSavedAddresses] = useState(null);
  const [selectedAddressKey, setSelectedAddressKey] = useState(null);

  // Dynamic Address Dropdown Options
  const [regions, setRegions] = useState([]);
  const [provinces, setProvinces] = useState([]);
  const [cities, setCities] = useState([]);
  const [barangays, setBarangays] = useState([]);

  const [loadingAddress, setLoadingAddress] = useState({
    regions: true,
    provinces: false,
    cities: false,
    barangays: false,
  });

  // Payment Selection State (Online payments temporarily Coming Soon; COD active)
  const [paymentMethod, setPaymentMethod] = useState('COD'); // 'COD' | 'GCASH' | 'MAYA' | 'CARD'
  const [isProcessingOrder, setIsProcessingOrder] = useState(false);
  const [paymentError, setPaymentError] = useState(null);

  // Promo Code & Rank Voucher State
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [promoError, setPromoError] = useState('');
  const [isApplyingPromo, setIsApplyingPromo] = useState(false);
  const [customerHistoricalItems, setCustomerHistoricalItems] = useState(0);
  const [usedVoucherCodes, setUsedVoucherCodes] = useState([]);
  const [hasAnyActivePastOrder, setHasAnyActivePastOrder] = useState(false);
  const [usedBirthdayThisYear, setUsedBirthdayThisYear] = useState(false);

  // Load customer's DELIVERED item count & already-used one-time vouchers
  useEffect(() => {
    if (!user) {
      setCustomerHistoricalItems(0);
      setUsedVoucherCodes([]);
      setHasAnyActivePastOrder(false);
      setUsedBirthdayThisYear(false);
      return;
    }

    async function fetchCustomerVoucherHistory() {
      try {
        let query = supabase
          .from('orders')
          .select('id, items, promo_code, status, payment_status, created_at');

        if (user.email) {
          query = query.or(`user_id.eq.${user.id},customer_email.ilike.${user.email}`);
        } else {
          query = query.eq('user_id', user.id);
        }

        const { data, error } = await query;
        if (!error && Array.isArray(data)) {
          let totalDeliveredItems = 0;
          let activeOrderCount = 0;
          let bdayUsedCurrentYear = false;
          const { year: currentYear } = getManilaMonthAndYear();
          const usedSet = new Set();

          data.forEach((ord) => {
            if (!isOrderLockingVoucher(ord)) return;
            activeOrderCount += 1;

            if (ord.promo_code) {
              const codeUpper = String(ord.promo_code).trim().toUpperCase();
              usedSet.add(codeUpper);
              if (codeUpper.includes('BDAY')) {
                const ordYear = ord.created_at
                  ? getManilaMonthAndYear(new Date(ord.created_at)).year
                  : currentYear;
                if (ordYear === currentYear) {
                  bdayUsedCurrentYear = true;
                }
              }
            }

            // Strictly count ONLY physically DELIVERED orders toward VIP tier & item milestones
            if (isDeliveredOrderForRank(ord)) {
              if (Array.isArray(ord.items) && ord.items.length > 0) {
                totalDeliveredItems += ord.items.reduce((s, it) => s + (Number(it?.quantity) || 1), 0);
              } else {
                totalDeliveredItems += 1;
              }
            }
          });

          setCustomerHistoricalItems(totalDeliveredItems);
          setUsedVoucherCodes(Array.from(usedSet));
          setHasAnyActivePastOrder(activeOrderCount > 0);
          setUsedBirthdayThisYear(bdayUsedCurrentYear);
        }
      } catch (e) {}
    }

    fetchCustomerVoucherHistory();
  }, [user]);

  // Real-time sold out item validation in checkout
  const soldOutItems = useMemo(() => {
    const liveProducts = getCachedProducts();
    return effectiveCheckoutItems.filter((item) => {
      const match =
        (Array.isArray(liveProducts) ? liveProducts.find((p) => String(p.id) === String(item.id)) : null) ||
        PRODUCTS.find((p) => String(p.id) === String(item.id)) ||
        item;
      const badge = (match?.statusBadge || item?.statusBadge || '').toUpperCase();
      const qty =
        match?.qty !== undefined && match?.qty !== null
          ? Number(match.qty)
          : item?.qty !== undefined && item?.qty !== null
          ? Number(item.qty)
          : null;
      return badge === 'SOLD OUT' || badge === 'ARCHIVE' || (qty !== null && qty <= 0);
    });
  }, [effectiveCheckoutItems]);

  const hasSoldOutItems = soldOutItems.length > 0;
  const isItemSoldOut = (item) => soldOutItems.some((s) => String(s.id) === String(item.id));

  // Manage selected items within checkout (defaults to all in-stock items)
  const [selectedItemIds, setSelectedItemIds] = useState(() => {
    return effectiveCheckoutItems
      .filter((item) => {
        const liveProducts = getCachedProducts();
        const match =
          (Array.isArray(liveProducts) ? liveProducts.find((p) => String(p.id) === String(item.id)) : null) ||
          PRODUCTS.find((p) => String(p.id) === String(item.id)) ||
          item;
        const badge = (match?.statusBadge || item?.statusBadge || '').toUpperCase();
        const qty =
          match?.qty !== undefined && match?.qty !== null
            ? Number(match.qty)
            : item?.qty !== undefined && item?.qty !== null
            ? Number(item.qty)
            : null;
        const isSoldOut = badge === 'SOLD OUT' || badge === 'ARCHIVE' || (qty !== null && qty <= 0);
        return !isSoldOut;
      })
      .map((item) => item.wishlistId || item.id);
  });

  // Re-sync selectedItemIds if effectiveCheckoutItems loads or rehydrates
  useEffect(() => {
    if (selectedItemIds.length === 0 && effectiveCheckoutItems.length > 0) {
      const inStockIds = effectiveCheckoutItems
        .filter((item) => !isItemSoldOut(item))
        .map((item) => item.wishlistId || item.id);
      if (inStockIds.length > 0) {
        setSelectedItemIds(inStockIds);
      }
    }
  }, [effectiveCheckoutItems, selectedItemIds.length]);

  const toggleItemSelection = (itemId) => {
    setSelectedItemIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId]
    );
  };

  const selectedCheckoutItems = useMemo(() => {
    const filtered = effectiveCheckoutItems.filter((item) => {
      const id = item.wishlistId || item.id;
      return selectedItemIds.includes(id) && !isItemSoldOut(item);
    });
    if (filtered.length === 0 && effectiveCheckoutItems.length > 0) {
      return effectiveCheckoutItems.filter((item) => !isItemSoldOut(item));
    }
    return filtered;
  }, [effectiveCheckoutItems, selectedItemIds, soldOutItems]);

  const hydrateAddressDropdowns = async (addr) => {
    if (!addr) return;
    try {
      if (addr.regionCode) {
        const provs = await getProvinces(addr.regionCode);
        setProvinces(provs || []);
      }
      if (addr.provinceCode || addr.regionCode === '130000000') {
        const cts = await getCities(addr.provinceCode || 'NCR_MANILA', addr.regionCode);
        setCities(cts || []);
      }
      if (addr.cityCode) {
        const brgys = await getBarangays(addr.cityCode);
        setBarangays(brgys || []);
      }
    } catch (e) {}
  };

  // Load saved profile / address from localStorage & Supabase on mount & report InitiateCheckout to Meta Pixel
  useEffect(() => {
    let initialAddr = null;
    try {
      const multi = localStorage.getItem('aura_saved_addresses');
      if (multi) {
        const parsedMulti = JSON.parse(multi);
        setSavedAddresses(parsedMulti);
        const defKey = parsedMulti.defaultKey || 'address1';
        setSelectedAddressKey(defKey);
        const defAddr = defKey === 'address2' && parsedMulti.address2 ? parsedMulti.address2 : parsedMulti.address1;
        if (defAddr && (defAddr.street || defAddr.regionCode)) {
          initialAddr = defAddr;
        }
      }
      const saved = localStorage.getItem('aura_saved_shipping_address');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!initialAddr && (parsed.street || parsed.regionCode)) {
          initialAddr = parsed;
        }
      }
      if (initialAddr) {
        setFormData((prev) => ({
          ...prev,
          street: initialAddr.street || prev.street || '',
          regionCode: initialAddr.regionCode || prev.regionCode || '',
          regionName: initialAddr.regionName || prev.regionName || '',
          provinceCode: initialAddr.provinceCode || (initialAddr.regionCode === '130000000' ? 'NCR_MANILA' : prev.provinceCode || ''),
          provinceName: initialAddr.provinceName || (initialAddr.regionCode === '130000000' ? 'Metro Manila' : prev.provinceName || ''),
          cityCode: initialAddr.cityCode || prev.cityCode || '',
          cityName: initialAddr.cityName || prev.cityName || '',
          barangayCode: initialAddr.barangayCode || prev.barangayCode || '',
          barangayName: initialAddr.barangayName || prev.barangayName || '',
          zipCode: initialAddr.zipCode || prev.zipCode || '',
        }));
        hydrateAddressDropdowns(initialAddr);
      }
    } catch (e) {}

    // Check if returning from cancelled or abandoned payment
    try {
      const search = window.location.search;
      if (search.includes('payment=cancelled') || search.includes('status=cancelled')) {
        setPaymentError('Payment was not completed. Your items are safe in checkout — feel free to choose another payment method or try again.');
        // Clean up URL query parameters without full reload
        const url = new URL(window.location.href);
        url.searchParams.delete('payment');
        url.searchParams.delete('status');
        window.history.replaceState({}, '', url.pathname);
      }
    } catch (e) {}

    if (Array.isArray(effectiveCheckoutItems) && effectiveCheckoutItems.length > 0) {
      try {
        const initialSubtotal = effectiveCheckoutItems.reduce(
          (sum, item) => sum + (Number(item.price) || 0) * (item.quantity || 1),
          0
        );
        trackInitiateCheckout(effectiveCheckoutItems, initialSubtotal + 150);
      } catch (err) {}
    }
  }, []);

  // Also fetch saved addresses from Supabase user_profiles when user is authenticated
  useEffect(() => {
    if (!user?.id) return;
    supabase
      .from('user_profiles')
      .select('addresses')
      .eq('id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        const dbAddr = data?.addresses;
        const hasAddr1 = Boolean(dbAddr?.address1 && (dbAddr.address1.street || dbAddr.address1.regionCode));
        const hasAddr2 = Boolean(dbAddr?.address2 && (dbAddr.address2.street || dbAddr.address2.regionCode));
        if (hasAddr1 || hasAddr2) {
          setSavedAddresses(dbAddr);
          const defKey = dbAddr.defaultKey || 'address1';
          setSelectedAddressKey(defKey);
          const activeAddr = defKey === 'address2' && hasAddr2 ? dbAddr.address2 : dbAddr.address1;
          if (activeAddr) {
            try {
              localStorage.setItem('aura_saved_addresses', JSON.stringify(dbAddr));
              localStorage.setItem('aura_saved_shipping_address', JSON.stringify(activeAddr));
            } catch (e) {}
            setFormData((prev) => {
              // Pre-fill if current street/region wasn't typed yet
              if (prev.street && prev.regionCode) return prev;
              hydrateAddressDropdowns(activeAddr);
              return {
                ...prev,
                street: activeAddr.street || prev.street || '',
                regionCode: activeAddr.regionCode || prev.regionCode || '',
                regionName: activeAddr.regionName || prev.regionName || '',
                provinceCode: activeAddr.provinceCode || (activeAddr.regionCode === '130000000' ? 'NCR_MANILA' : prev.provinceCode || ''),
                provinceName: activeAddr.provinceName || (activeAddr.regionCode === '130000000' ? 'Metro Manila' : prev.provinceName || ''),
                cityCode: activeAddr.cityCode || prev.cityCode || '',
                cityName: activeAddr.cityName || prev.cityName || '',
                barangayCode: activeAddr.barangayCode || prev.barangayCode || '',
                barangayName: activeAddr.barangayName || prev.barangayName || '',
                zipCode: activeAddr.zipCode || prev.zipCode || '',
              };
            });
          }
        }
      });
  }, [user?.id]);

  const selectSavedAddress = async (key) => {
    if (!savedAddresses) return;
    const addr = key === 'address2' ? savedAddresses.address2 : savedAddresses.address1;
    if (!addr) return;

    setSelectedAddressKey(key);
    setFormData((prev) => ({
      ...prev,
      street: addr.street || '',
      regionCode: addr.regionCode || '',
      regionName: addr.regionName || '',
      provinceCode: addr.provinceCode || (addr.regionCode === '130000000' ? 'NCR_MANILA' : ''),
      provinceName: addr.provinceName || (addr.regionCode === '130000000' ? 'Metro Manila' : ''),
      cityCode: addr.cityCode || '',
      cityName: addr.cityName || '',
      barangayCode: addr.barangayCode || '',
      barangayName: addr.barangayName || '',
      zipCode: addr.zipCode || '',
    }));

    await hydrateAddressDropdowns(addr);
  };

  // Pre-fill logged-in customer info (email is strictly locked to authenticated user)
  useEffect(() => {
    if (user) {
      setFormData((prev) => ({
        ...prev,
        fullName: prev.fullName || profile?.full_name || user.user_metadata?.full_name || '',
        email: user.email || prev.email || '',
        phone: prev.phone || profile?.phone || '',
      }));
    }
  }, [user, profile]);

  // Fetch initial Regions
  useEffect(() => {
    let mounted = true;
    async function loadRegions() {
      setLoadingAddress((prev) => ({ ...prev, regions: true }));
      const data = await getRegions();
      if (mounted) {
        setRegions(data);
        setLoadingAddress((prev) => ({ ...prev, regions: false }));
      }
    }
    loadRegions();
    return () => {
      mounted = false;
    };
  }, []);

  // When Region changes, fetch Provinces
  const handleRegionChange = async (e) => {
    const code = e.target.value;
    const selected = regions.find((r) => r.code === code);
    const regionName = selected ? selected.name : '';
    const isNcr = code === '130000000';

    setFormData((prev) => ({
      ...prev,
      regionCode: code,
      regionName,
      provinceCode: isNcr ? 'NCR_MANILA' : '',
      provinceName: isNcr ? 'Metro Manila' : '',
      cityCode: '',
      cityName: '',
      barangayCode: '',
      barangayName: '',
    }));

    setProvinces([]);
    setCities([]);
    setBarangays([]);

    if (code) {
      setLoadingAddress((prev) => ({ ...prev, provinces: true }));
      const provs = await getProvinces(code);
      setProvinces(provs);
      setLoadingAddress((prev) => ({ ...prev, provinces: false }));

      // If NCR, also preload cities
      if (isNcr) {
        setLoadingAddress((prev) => ({ ...prev, cities: true }));
        const ncrCities = await getCities('NCR_MANILA', code);
        setCities(ncrCities);
        setLoadingAddress((prev) => ({ ...prev, cities: false }));
      }
    }
  };

  // When Province changes, fetch Cities
  const handleProvinceChange = async (e) => {
    const code = e.target.value;
    const selected = provinces.find((p) => p.code === code);
    const provinceName = selected ? selected.name : '';

    setFormData((prev) => ({
      ...prev,
      provinceCode: code,
      provinceName,
      cityCode: '',
      cityName: '',
      barangayCode: '',
      barangayName: '',
    }));

    setCities([]);
    setBarangays([]);

    if (code) {
      setLoadingAddress((prev) => ({ ...prev, cities: true }));
      const cityList = await getCities(code, formData.regionCode);
      setCities(cityList);
      setLoadingAddress((prev) => ({ ...prev, cities: false }));
    }
  };

  // When City changes, fetch Barangays
  const handleCityChange = async (e) => {
    const code = e.target.value;
    const selected = cities.find((c) => c.code === code);
    const cityName = selected ? selected.name : '';

    setFormData((prev) => ({
      ...prev,
      cityCode: code,
      cityName,
      barangayCode: '',
      barangayName: '',
    }));

    setBarangays([]);

    if (code) {
      setLoadingAddress((prev) => ({ ...prev, barangays: true }));
      const brgyList = await getBarangays(code);
      setBarangays(brgyList);
      setLoadingAddress((prev) => ({ ...prev, barangays: false }));
    }
  };

  // When Barangay changes
  const handleBarangayChange = (e) => {
    const code = e.target.value;
    const selected = barangays.find((b) => b.code === code);
    setFormData((prev) => ({
      ...prev,
      barangayCode: code,
      barangayName: selected ? selected.name : '',
    }));
  };

  // Calculations based on selected available items
  const subtotal = selectedCheckoutItems.reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (item.quantity || 1),
    0
  );
  
  const discountAmount = appliedPromo
    ? computeSafePromoDiscount(appliedPromo, subtotal)
    : 0;

  const netSubtotal = Math.max(0, subtotal - discountAmount);
  const shippingDetails = calculateShippingFee({
    regionCode: formData.regionCode,
    regionName: formData.regionName,
    provinceName: formData.provinceName,
    subtotal: netSubtotal,
    itemCount: selectedCheckoutItems.length,
  });
  const shippingFee = selectedCheckoutItems.length > 0 ? shippingDetails.fee : 0;
  const totalAmount = netSubtotal + shippingFee;
  const isCodEligible = totalAmount <= 1000 && subtotal <= 1200;

  const selectedTotalQty = useMemo(
    () => selectedCheckoutItems.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0),
    [selectedCheckoutItems]
  );

  // Automatically revoke applied voucher if customer unchecks items or drops below min spend / min item quantity
  useEffect(() => {
    if (!appliedPromo) return;
    const rawVal = Number(appliedPromo.discount_value) || 0;
    const requiredMinSpend = Math.max(
      Number(appliedPromo.min_order_value) || 0,
      appliedPromo.discount_type !== 'percentage' ? Math.round(rawVal * 2) : 0
    );
    const requiredMinQty = Number(appliedPromo.min_order_items) || 1;

    if (selectedTotalQty < requiredMinQty) {
      const removedCode = appliedPromo.code;
      setAppliedPromo(null);
      setPromoError(`Voucher "${removedCode}" was removed because it requires at least ${requiredMinQty} selected items.`);
    } else if (requiredMinSpend > 0 && subtotal < requiredMinSpend) {
      const removedCode = appliedPromo.code;
      setAppliedPromo(null);
      setPromoError(`Voucher "${removedCode}" was removed because it requires a minimum spend of ₱${requiredMinSpend.toLocaleString()}.`);
    }
  }, [appliedPromo, subtotal, selectedTotalQty]);

  const customerTier = useMemo(
    () => (customerHistoricalItems > 0 ? calculateCustomerTier(customerHistoricalItems) : null),
    [customerHistoricalItems]
  );

  const handleApplyPromo = async (overrideCode = null) => {
    const rawCode = typeof overrideCode === 'string' ? overrideCode : promoCodeInput;
    if (!rawCode.trim()) return;
    const cleanCode = rawCode.trim().toUpperCase();
    setIsApplyingPromo(true);
    setPromoError('');
    try {
      // 0. Strictly enforce one-time use per customer
      if (usedVoucherCodes.includes(cleanCode)) {
        throw new Error(`Voucher "${cleanCode}" has already been redeemed on your account (One-time use only).`);
      }

      // 1. Check Official Rank Voucher Catalog first
      let promoData = RANK_VOUCHER_CATALOG[cleanCode]
        ? { ...RANK_VOUCHER_CATALOG[cleanCode] }
        : null;

      // 2. Check Supabase promotions table (canonical preset rules cannot be weakened by DB rows)
      try {
        const { data, error } = await supabase
          .from('promotions')
          .select('*')
          .eq('code', cleanCode)
          .maybeSingle();
        if (!error && data) {
          const presetMeta = RANK_VOUCHER_CATALOG[cleanCode];
          promoData = {
            ...(promoData || {}),
            ...data,
            ...(presetMeta
              ? {
                  discount_type: presetMeta.discount_type,
                  discount_value: Math.min(Number(data.discount_value) || presetMeta.discount_value, presetMeta.discount_value),
                  min_order_value: Math.max(Number(data.min_order_value) || 0, presetMeta.min_order_value || 0),
                  min_order_items: presetMeta.min_order_items || 1,
                  min_historical_items: presetMeta.min_historical_items || 0,
                  tier: presetMeta.tier || null,
                }
              : {}),
          };
        }
      } catch (e) {}

      // 3. Fallback strictly to official General Store Vouchers (never trust untrusted localStorage voucher definitions)
      if (!promoData) {
        if (cleanCode === 'AURA100') {
          promoData = { code: 'AURA100', promo_type: 'voucher', discount_type: 'fixed', discount_value: 100, min_order_value: 800, is_active: true };
        } else if (cleanCode === 'WELCOME50') {
          promoData = { code: 'WELCOME50', promo_type: 'voucher', discount_type: 'fixed', discount_value: 50, min_order_value: 500, first_order_only: true, is_active: true };
        }
      }

      if (!promoData) throw new Error('Invalid voucher or promo code.');

      promoData.tier = inferPromoRequiredTier(cleanCode, promoData.tier);

      if (!promoData.is_active) throw new Error('This voucher or promo code is no longer active.');
      if (promoData.expires_at && new Date(promoData.expires_at) < new Date()) {
        throw new Error('This voucher or promo code has expired.');
      }
      if (promoData.usage_limit && promoData.times_used >= promoData.usage_limit) {
        throw new Error('This voucher has reached its usage limit.');
      }

      const rawVal = Number(promoData.discount_value) || 0;
      if (rawVal <= 0 || (promoData.discount_type === 'percentage' && rawVal > MAX_PROMO_PERCENTAGE)) {
        throw new Error(`This promo code exceeds maximum allowed discount limits (${MAX_PROMO_PERCENTAGE}%) and cannot be used.`);
      }

      if (cleanCode === 'WELCOME50' && hasAnyActivePastOrder) {
        throw new Error('Voucher "WELCOME50" is valid exclusively for first-time customer orders.');
      }

      // Enforce Tier / Rank Requirement (AURA Muse: 1+, AURA Icon: 6+, AURA Royal: 16+ DELIVERED items)
      const tierMinMap = { 'AURA Muse': 1, 'AURA Icon': 6, 'AURA Royal': 16 };
      const requiredTierItems = promoData.tier ? (tierMinMap[promoData.tier] || 0) : 0;
      if (requiredTierItems > 0 && customerHistoricalItems < requiredTierItems) {
        throw new Error(
          `Voucher "${cleanCode}" is exclusive to ${promoData.tier} members (${requiredTierItems}+ delivered items required; your account has ${customerHistoricalItems}).`
        );
      }

      // Enforce Milestone Historical Item Requirement (strictly based on DELIVERED items)
      if (
        promoData.min_historical_items &&
        Number(promoData.min_historical_items) > 0 &&
        customerHistoricalItems < Number(promoData.min_historical_items)
      ) {
        throw new Error(
          `Voucher "${cleanCode}" requires at least ${promoData.min_historical_items} delivered items (Your delivered items: ${customerHistoricalItems}).`
        );
      }

      // Enforce Birthday Voucher Eligibility (Immutable birthdate + Manila birth month + 1x per year)
      if (cleanCode.includes('BDAY')) {
        if (usedBirthdayThisYear) {
          throw new Error('You have already redeemed a Birthday Voucher this year (limit 1 per year).');
        }
        if (!profile?.birthdate) {
          throw new Error(
            `Please set your birthdate in your Profile first to claim Birthday Voucher "${cleanCode}" (one-time setup).`
          );
        }
        const birthMonth = new Date(`${profile.birthdate}T00:00:00Z`).getUTCMonth();
        const { month: currentMonth } = getManilaMonthAndYear();
        if (Number.isNaN(birthMonth) || birthMonth !== currentMonth) {
          throw new Error(
            `Birthday Voucher "${cleanCode}" can only be redeemed during your birth month.`
          );
        }
      }

      // Enforce Loyalty Minimum Items in Current Order (3 for Muse, 4 for Icon, 6 for Royal)
      if (
        promoData.min_order_items &&
        Number(promoData.min_order_items) > 1 &&
        selectedTotalQty < Number(promoData.min_order_items)
      ) {
        throw new Error(
          `Loyalty voucher "${cleanCode}" requires at least ${promoData.min_order_items} items in this order (Currently selected: ${selectedTotalQty}).`
        );
      }

      // Enforce Minimum Spend Requirement (at least 2x fixed voucher value)
      const effectiveMinSpend = Math.max(
        Number(promoData.min_order_value) || 0,
        promoData.discount_type !== 'percentage' ? Math.round(rawVal * 2) : 0
      );
      if (effectiveMinSpend > 0 && subtotal < effectiveMinSpend) {
        throw new Error(`Minimum item spend of ₱${effectiveMinSpend.toLocaleString()} required for "${cleanCode}".`);
      }

      setAppliedPromo(promoData);
      setPromoCodeInput('');
    } catch (err) {
      setPromoError(err.message);
    } finally {
      setIsApplyingPromo(false);
    }
  };

  // Ensure COD stays selected while online payments are Coming Soon
  useEffect(() => {
    if (paymentMethod !== 'COD') {
      setPaymentMethod('COD');
    }
  }, [paymentMethod]);

  // Validation
  const validateShippingForm = () => {
    const errors = {};
    if (!formData.fullName.trim()) errors.fullName = 'Full name is required';

    // Strict 11-digit Philippine Mobile Number (09XXXXXXXXX)
    const cleanPhone = (formData.phone || '').replace(/\D/g, '');
    const phPhoneRegex = /^09\d{9}$/;
    if (!cleanPhone) {
      errors.phone = 'Mobile number is required for courier delivery';
    } else if (cleanPhone.length !== 11 || !phPhoneRegex.test(cleanPhone)) {
      errors.phone = 'Must be exactly 11 digits starting with 09 (e.g. 09171234567)';
    }

    if (!user?.email && (!formData.email || !formData.email.includes('@'))) {
      errors.email = 'Valid account email required';
    }

    if (!formData.street.trim()) errors.street = 'Street address is required';
    if (!formData.regionCode) errors.regionCode = 'Region is required';
    if (!formData.cityCode && !formData.cityName) errors.cityCode = 'City is required';
    if (!formData.barangayCode && !formData.barangayName) errors.barangayCode = 'Barangay is required';
    if (!formData.zipCode.trim()) errors.zipCode = 'Zip code is required';

    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const persistCheckoutAddressToProfile = async () => {
    const cleanAddr = {
      street: (formData.street || '').replace(/<[^>]*>?/gm, '').trim().slice(0, 150),
      regionCode: formData.regionCode || '',
      regionName: formData.regionName || '',
      provinceCode: formData.provinceCode || (formData.regionCode === '130000000' ? 'NCR_MANILA' : ''),
      provinceName: formData.provinceName || (formData.regionCode === '130000000' ? 'Metro Manila' : ''),
      cityCode: formData.cityCode || '',
      cityName: formData.cityName || '',
      barangayCode: formData.barangayCode || '',
      barangayName: formData.barangayName || '',
      zipCode: (formData.zipCode || '').replace(/\D/g, '').trim().slice(0, 10),
    };

    try {
      const targetKey = selectedAddressKey === 'address2' && savedAddresses?.address2 ? 'address2' : 'address1';
      const updatedMulti = {
        address1: targetKey === 'address1' ? cleanAddr : (savedAddresses?.address1 || cleanAddr),
        address2: targetKey === 'address2' ? cleanAddr : (savedAddresses?.address2 || null),
        defaultKey: savedAddresses?.defaultKey || targetKey,
      };
      setSavedAddresses(updatedMulti);
      localStorage.setItem('aura_saved_addresses', JSON.stringify(updatedMulti));
      localStorage.setItem('aura_saved_shipping_address', JSON.stringify(cleanAddr));

      if (user?.id) {
        const nowIso = new Date().toISOString();
        const cleanPhone = (formData.phone || '').replace(/\D/g, '').slice(0, 11);
        const cleanName = (formData.fullName || '').replace(/<[^>]*>?/gm, '').trim().slice(0, 80);
        const { error: updateErr, data: rows } = await supabase
          .from('user_profiles')
          .update({
            addresses: updatedMulti,
            ...(cleanPhone ? { phone: cleanPhone } : {}),
            ...(cleanName ? { full_name: cleanName } : {}),
            updated_at: nowIso,
          })
          .eq('id', user.id)
          .select('id');

        if (updateErr || !rows || rows.length === 0) {
          await supabase
            .from('user_profiles')
            .upsert(
              {
                id: user.id,
                email: user.email,
                full_name: cleanName || profile?.full_name || user.user_metadata?.full_name || '',
                phone: cleanPhone || profile?.phone || null,
                addresses: updatedMulti,
                updated_at: nowIso,
              },
              { onConflict: 'id' }
            );
        }
      }
    } catch (err) {
      console.warn('Persist checkout address notice:', err);
    }
  };

  const handleContinueToReview = (e) => {
    e.preventDefault();
    if (selectedCheckoutItems.length === 0) {
      setPaymentError('Please select at least one available item to checkout.');
      return;
    }
    // Strict Anti-Bogus Email Verification Gate
    if (!isEmailVerified) {
      setPaymentError('Email verification required: Please verify your account email with the 8-digit code before proceeding.');
      setShowOtpModal(true);
      return;
    }
    if (validateShippingForm()) {
      if (formData.saveAddress) {
        persistCheckoutAddressToProfile();
      }
      setCurrentStep(2);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Complete Order via Secure Serverless Payment API
  const handleCompleteOrder = async () => {
    if (!isEmailAllowedForCheckout(user?.email)) {
      setPaymentError(CHECKOUT_MAINTENANCE_MESSAGE);
      return;
    }
    if (selectedCheckoutItems.length === 0) {
      setPaymentError('Please select at least one available item to complete your order.');
      return;
    }
    // Strict Anti-Bogus Email Verification Gate
    if (!isEmailVerified) {
      setPaymentError('Email verification required: Please verify your account email before placing your order.');
      setShowOtpModal(true);
      return;
    }
    setIsProcessingOrder(true);
    setPaymentError(null);

    // Enforce 1,000 PHP total & 1,200 PHP pre-discount basket limit for COD
    if (paymentMethod === 'COD' && (totalAmount > 1000 || subtotal > 1200)) {
      setPaymentError('Cash on Delivery (COD) is strictly available for orders up to ₱1,000 total (max ₱1,200 pre-discount basket).');
      setIsProcessingOrder(false);
      return;
    }

    try {
      // 1. Call Secure Serverless Invoice & Order Endpoint
      const result = await createSecureOrderInvoice({
        customer: {
          fullName: (formData.fullName || '').trim(),
          email: (formData.email || user?.email || '').trim().toLowerCase(),
          phone: (formData.phone || '').trim(),
        },
        shippingAddress: {
          street: (formData.street || '').trim(),
          region: formData.regionName || '',
          province: formData.provinceName || 'Metro Manila',
          city: formData.cityName || '',
          barangay: formData.barangayName || '',
          zipCode: (formData.zipCode || '').trim(),
          country: 'Philippines',
        },
        items: selectedCheckoutItems.map((item) => ({
          id: item.id,
          size: item.size || 'Standard',
          color: item.color || 'Standard',
          quantity: item.quantity || 1,
        })),
        paymentMethod,
        promoCode: appliedPromo?.code || null,
      });

      // 2. Save active order for immediate state
      if (result.order) {
        try {
          localStorage.removeItem('aura_guest_orders');
          localStorage.setItem('aura_last_order', JSON.stringify(result.order));
        } catch (err) {}
      }

      // 3. Redirect to verified Xendit payment interface if online invoice provided
      if (result.invoiceUrl) {
        // Persist items & order reference so returning or cancelling from Xendit never loses items or state
        try {
          localStorage.setItem('aura_active_checkout_items', JSON.stringify(selectedCheckoutItems));
          sessionStorage.setItem('aura_pending_checkout_ref', result.orderReference);
        } catch (e) {}

        window.location.href = result.invoiceUrl;
        return;
      }

      // 4. For COD or direct instant orders, clear checked-out items and route directly to Order Confirmed
      try {
        await removeItemsFromWishlist(selectedCheckoutItems);
        localStorage.removeItem('aura_active_checkout_items');
      } catch (e) {}

      setIsProcessingOrder(false);

      if (onOrderCompleted && result.order) {
        onOrderCompleted(result.order);
        return;
      }

      if (result.redirectUrl) {
        window.location.href = result.redirectUrl;
        return;
      }
    } catch (err) {
      console.error('Order submission error:', err);
      setPaymentError(err.message || 'Payment processing failed. Please try again.');
      setIsProcessingOrder(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF5F2] text-[#2C1E1B] py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-6xl mx-auto">
        {/* Navigation & Security Banner */}
        <div className="flex items-center justify-between pb-6 border-b border-[#E8DCD7] mb-8">
          <button
            onClick={onBackToShop}
            className="text-xs uppercase font-brand font-semibold tracking-[0.2em] text-[#705B56] hover:text-[#2C1E1B] flex items-center gap-2 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Shop</span>
          </button>

          <div className="flex items-center gap-2 text-xs font-brand text-emerald-800 bg-emerald-50 px-3 py-1.5 border border-emerald-200">
            <Lock className="w-3.5 h-3.5" />
            <span className="font-semibold uppercase tracking-wider text-[11px]">
              256-Bit SSL Encrypted Checkout
            </span>
          </div>
        </div>

        {/* Step Indicator Header */}
        <div className="flex items-center justify-center max-w-xl mx-auto mb-10">
          {/* Step 1: Shipping */}
          <div className="flex flex-col items-center">
            <div
              className={`w-9 h-9 flex items-center justify-center text-xs font-bold transition-all ${
                currentStep > 1
                  ? 'bg-emerald-600 text-white'
                  : currentStep === 1
                  ? 'bg-[#2C1E1B] text-white'
                  : 'bg-white border border-[#E8DCD7] text-[#705B56]'
              }`}
            >
              {currentStep > 1 ? <Check className="w-4 h-4" /> : '1'}
            </div>
            <span className="text-[11px] font-brand uppercase tracking-[0.18em] font-semibold mt-2 text-[#2C1E1B]">
              1. Shipping
            </span>
          </div>

          <div className={`w-20 sm:w-28 h-[1px] mx-2 -mt-6 ${currentStep > 1 ? 'bg-emerald-600' : 'bg-[#E8DCD7]'}`} />

          {/* Step 2: Review */}
          <div className="flex flex-col items-center">
            <div
              className={`w-9 h-9 flex items-center justify-center text-xs font-bold transition-all ${
                currentStep > 2
                  ? 'bg-emerald-600 text-white'
                  : currentStep === 2
                  ? 'bg-[#2C1E1B] text-white'
                  : 'bg-white border border-[#E8DCD7] text-[#705B56]'
              }`}
            >
              {currentStep > 2 ? <Check className="w-4 h-4" /> : '2'}
            </div>
            <span
              className={`text-[11px] font-brand uppercase tracking-[0.18em] font-semibold mt-2 ${
                currentStep >= 2 ? 'text-[#2C1E1B]' : 'text-[#A38E88]'
              }`}
            >
              2. Review
            </span>
          </div>

          <div className={`w-20 sm:w-28 h-[1px] mx-2 -mt-6 ${currentStep > 2 ? 'bg-emerald-600' : 'bg-[#E8DCD7]'}`} />

          {/* Step 3: Payment */}
          <div className="flex flex-col items-center">
            <div
              className={`w-9 h-9 flex items-center justify-center text-xs font-bold transition-all ${
                currentStep === 3
                  ? 'bg-[#2C1E1B] text-white'
                  : 'bg-white border border-[#E8DCD7] text-[#705B56]'
              }`}
            >
              3
            </div>
            <span
              className={`text-[11px] font-brand uppercase tracking-[0.18em] font-semibold mt-2 ${
                currentStep === 3 ? 'text-[#2C1E1B]' : 'text-[#A38E88]'
              }`}
            >
              3. Payment
            </span>
          </div>
        </div>

        {/* Sold Out Informative Banner */}
        {hasSoldOutItems && (
          <div className="mb-6 p-4 bg-[#FAF5F2] border border-[#E8DCD7] text-[#705B56] flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-[#B86B60] flex-shrink-0 mt-0.5" />
            <div className="flex-1 text-xs">
              <p className="font-bold uppercase tracking-wider text-[#2C1E1B] mb-1">
                {soldOutItems.length} Sold Out Item(s) Kept in Bag
              </p>
              <p className="leading-relaxed">
                Sold-out items are excluded from this checkout and will remain safely saved in your shopping bag until restocked.
              </p>
            </div>
          </div>
        )}

        {/* 2-Column Checkout Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Main Form Left Column */}
          <div className="lg:col-span-7 space-y-6">
            {/* STEP 1: SHIPPING ADDRESS */}
            {currentStep === 1 && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white border border-[#E8DCD7] p-6 sm:p-8 shadow-sm"
              >
                <h2 className="font-brand text-sm uppercase tracking-[0.25em] font-bold text-[#2C1E1B] mb-6 pb-3 border-b border-[#E8DCD7]">
                  Shipping Address
                </h2>

                {/* Pre-Checkout Email Verification Security Banner */}
                {!isEmailVerified && (
                  <div className="mb-6 p-4 bg-amber-50/90 border border-amber-300 text-amber-900 rounded-none flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
                    <div className="flex items-start gap-3">
                      <ShieldCheck className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                          Account Verification Required
                        </h4>
                        <p className="text-[11px] text-amber-800 mt-0.5 leading-relaxed">
                          To protect against bogus transactions and ensure your J&T Express delivery updates reach you, please verify{' '}
                          <strong className="underline">{user?.email || formData.email}</strong> with your 8-digit email verification code before proceeding.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isSendingOtp}
                      onClick={async () => {
                        setIsSendingOtp(true);
                        try {
                          await sendVerificationOtp(user?.email || formData.email);
                        } catch (err) {
                          console.warn('Send OTP warning:', err);
                        } finally {
                          setIsSendingOtp(false);
                          setShowOtpModal(true);
                        }
                      }}
                      className="px-4 py-2 bg-[#2C1E1B] hover:bg-[#B86B60] text-white text-[11px] uppercase tracking-wider font-bold whitespace-nowrap cursor-pointer transition-all flex items-center gap-1.5 disabled:opacity-75"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{isSendingOtp ? 'Sending Code...' : 'Verify Email'}</span>
                    </button>
                  </div>
                )}

                <form onSubmit={handleContinueToReview} className="space-y-4">
                  {/* Full Name */}
                  <div>
                    <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                      Full Name *
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Maria Santos"
                      value={formData.fullName}
                      onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                      className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none"
                    />
                    {formErrors.fullName && (
                      <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.fullName}</span>
                    )}
                  </div>

                  {/* Phone & Email Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Recipient Mobile Number *
                      </label>
                      <input
                        type="tel"
                        maxLength={11}
                        placeholder="09171234567"
                        value={formData.phone}
                        onChange={(e) => {
                          const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 11);
                          setFormData({ ...formData, phone: digitsOnly });
                        }}
                        className={`w-full px-3.5 py-2.5 bg-[#FAF5F2] border text-xs text-[#2C1E1B] focus:outline-none transition-colors rounded-none ${
                          formErrors.phone
                            ? 'border-rose-400 focus:border-rose-500'
                            : 'border-[#E8DCD7] focus:border-[#2C1E1B]'
                        }`}
                      />
                      {formErrors.phone ? (
                        <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.phone}</span>
                      ) : (
                        <span className="text-[10px] text-[#A38E88] mt-1 block">
                          Exact 11 digits (e.g. 09171234567) for courier delivery SMS/call
                        </span>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5 flex items-center justify-between">
                        <span>Account Email *</span>
                        {isEmailVerified ? (
                          <span className="text-[10px] text-emerald-700 font-semibold flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Verified
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              sendVerificationOtp(user?.email || formData.email).catch(() => {});
                              setShowOtpModal(true);
                            }}
                            className="text-[10px] text-amber-700 hover:text-amber-900 font-bold flex items-center gap-1 underline cursor-pointer"
                          >
                            <AlertCircle className="w-3 h-3 text-amber-600" /> Verify with OTP
                          </button>
                        )}
                      </label>
                      <input
                        type="email"
                        readOnly
                        value={user?.email || formData.email}
                        className="w-full px-3.5 py-2.5 bg-[#F0EBE7] border border-[#E8DCD7] text-xs text-[#5C4A45] font-medium cursor-not-allowed rounded-none select-all"
                        title="Your order receipt and tracking are permanently tied to your verified account email."
                      />
                      <span className="text-[10px] text-[#A38E88] mt-1 block">
                        Official order receipts & tracking alerts are sent here.
                      </span>
                    </div>
                  </div>

                  {/* Saved Delivery Addresses Switcher */}
                  {(savedAddresses?.address1?.street || savedAddresses?.address1?.regionCode || savedAddresses?.address2?.street) && (
                    <div className="p-3 bg-[#FAF5F2] border border-[#E8DCD7] space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-brand font-bold uppercase tracking-wider text-[#705B56]">
                          Deliver To Saved Address:
                        </span>
                        <span className="text-[10px] text-[#B86B60] font-semibold">
                          From Profile
                        </span>
                      </div>
                      <div className={`grid grid-cols-1 ${savedAddresses?.address2?.street || savedAddresses?.address2?.regionCode ? 'sm:grid-cols-2' : ''} gap-2`}>
                        {(savedAddresses?.address1?.street || savedAddresses?.address1?.regionCode) && (
                          <button
                            type="button"
                            onClick={() => selectSavedAddress('address1')}
                            className={`p-2.5 text-left text-xs border transition-all cursor-pointer ${
                              selectedAddressKey === 'address1'
                                ? 'bg-[#2C1E1B] text-white border-[#2C1E1B] shadow-2xs'
                                : 'bg-white text-[#705B56] border-[#E8DCD7] hover:border-[#B86B60]'
                            }`}
                          >
                            <div className="font-bold flex items-center justify-between">
                              <span>Address 1 (Primary)</span>
                              {(savedAddresses.defaultKey || 'address1') === 'address1' && (
                                <span
                                  className={`text-[9px] font-mono uppercase px-1 py-0.5 ${
                                    selectedAddressKey === 'address1'
                                      ? 'bg-white/20 text-white'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  Default
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11px] opacity-80 mt-0.5">
                              {[savedAddresses.address1.street, savedAddresses.address1.cityName, savedAddresses.address1.provinceName]
                                .filter(Boolean)
                                .join(', ') || 'Address 1'}
                            </div>
                          </button>
                        )}

                        {(savedAddresses?.address2?.street || savedAddresses?.address2?.regionCode) && (
                          <button
                            type="button"
                            onClick={() => selectSavedAddress('address2')}
                            className={`p-2.5 text-left text-xs border transition-all cursor-pointer ${
                              selectedAddressKey === 'address2'
                                ? 'bg-[#2C1E1B] text-white border-[#2C1E1B] shadow-2xs'
                                : 'bg-white text-[#705B56] border-[#E8DCD7] hover:border-[#B86B60]'
                            }`}
                          >
                            <div className="font-bold flex items-center justify-between">
                              <span>Address 2 (Secondary)</span>
                              {savedAddresses.defaultKey === 'address2' && (
                                <span
                                  className={`text-[9px] font-mono uppercase px-1 py-0.5 ${
                                    selectedAddressKey === 'address2'
                                      ? 'bg-white/20 text-white'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  Default
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11px] opacity-80 mt-0.5">
                              {[savedAddresses.address2.street, savedAddresses.address2.cityName, savedAddresses.address2.provinceName]
                                .filter(Boolean)
                                .join(', ') || 'Address 2'}
                            </div>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Street Address */}
                  <div>
                    <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                      Street Address *
                    </label>
                    <input
                      type="text"
                      placeholder="House / Unit No., Street, Building Name"
                      value={formData.street}
                      onChange={(e) => setFormData({ ...formData, street: e.target.value })}
                      className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none"
                    />
                    {formErrors.street && (
                      <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.street}</span>
                    )}
                  </div>

                  {/* Country & Region Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Country
                      </label>
                      <select
                        value={formData.country}
                        disabled
                        className="w-full px-3.5 py-2.5 bg-[#F3EAE6] border border-[#E8DCD7] text-xs text-[#705B56] rounded-none cursor-not-allowed"
                      >
                        <option value="Philippines">Philippines</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Region *
                      </label>
                      <select
                        value={formData.regionCode}
                        onChange={handleRegionChange}
                        className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none"
                      >
                        <option value="">
                          {loadingAddress.regions ? 'Loading regions...' : 'Select Region'}
                        </option>
                        {regions.map((r) => (
                          <option key={r.code} value={r.code}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      {formErrors.regionCode && (
                        <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.regionCode}</span>
                      )}
                    </div>
                  </div>

                  {/* Province & City Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Province / State *
                      </label>
                      <select
                        value={formData.provinceCode}
                        onChange={handleProvinceChange}
                        disabled={!formData.regionCode || loadingAddress.provinces}
                        className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none disabled:opacity-50"
                      >
                        <option value="">
                          {loadingAddress.provinces
                            ? 'Loading provinces...'
                            : formData.regionCode
                            ? 'Select Province'
                            : 'Select Region First'}
                        </option>
                        {provinces.map((p) => (
                          <option key={p.code} value={p.code}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        City / Municipality *
                      </label>
                      <select
                        value={formData.cityCode}
                        onChange={handleCityChange}
                        disabled={(!formData.provinceCode && formData.regionCode !== '130000000') || loadingAddress.cities}
                        className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none disabled:opacity-50"
                      >
                        <option value="">
                          {loadingAddress.cities
                            ? 'Loading cities...'
                            : 'Select City / Municipality'}
                        </option>
                        {cities.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {formErrors.cityCode && (
                        <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.cityCode}</span>
                      )}
                    </div>
                  </div>

                  {/* Barangay & Zip Code Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Barangay *
                      </label>
                      <select
                        value={formData.barangayCode}
                        onChange={handleBarangayChange}
                        disabled={!formData.cityCode || loadingAddress.barangays}
                        className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none disabled:opacity-50"
                      >
                        <option value="">
                          {loadingAddress.barangays
                            ? 'Loading barangays...'
                            : formData.cityCode
                            ? 'Select Barangay'
                            : 'Select City First'}
                        </option>
                        {barangays.map((b) => (
                          <option key={b.code} value={b.code}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                      {formErrors.barangayCode && (
                        <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.barangayCode}</span>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] uppercase font-bold tracking-wider text-[#705B56] mb-1.5">
                        Zip Code *
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. 1203"
                        value={formData.zipCode}
                        onChange={(e) => setFormData({ ...formData, zipCode: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#FAF5F2] border border-[#E8DCD7] text-xs text-[#2C1E1B] focus:outline-none focus:border-[#2C1E1B] transition-colors rounded-none"
                      />
                      {formErrors.zipCode && (
                        <span className="text-[10px] text-rose-600 mt-1 block">{formErrors.zipCode}</span>
                      )}
                    </div>
                  </div>

                  {/* Save address checkbox */}
                  <div className="pt-2">
                    <label className="flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={formData.saveAddress}
                        onChange={(e) => setFormData({ ...formData, saveAddress: e.target.checked })}
                        className="w-4 h-4 rounded-none accent-[#2C1E1B]"
                      />
                      <span className="text-xs text-[#705B56]">
                        Save this address to my profile for future orders
                      </span>
                    </label>
                  </div>

                  {/* Submit Button */}
                  <div className="pt-6">
                    <button
                      type="submit"
                      disabled={selectedCheckoutItems.length === 0}
                      className="w-full bg-[#2C1E1B] hover:bg-[#B86B60] text-white py-4 px-6 text-xs uppercase font-bold tracking-[0.2em] shadow-md transition-all rounded-none cursor-pointer disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
                    >
                      {selectedCheckoutItems.length === 0
                        ? 'Select Items to Continue'
                        : !isEmailVerified
                        ? 'Verify Email to Continue'
                        : 'Continue to Order Review'}
                    </button>
                  </div>
                </form>
              </motion.div>
            )}

            {/* STEP 2: ORDER REVIEW */}
            {currentStep === 2 && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white border border-[#E8DCD7] p-6 sm:p-8 shadow-sm space-y-6"
              >
                <div className="flex items-center justify-between pb-3 border-b border-[#E8DCD7]">
                  <h2 className="font-brand text-sm uppercase tracking-[0.25em] font-bold text-[#2C1E1B]">
                    Order Review
                  </h2>
                  <button
                    onClick={() => setCurrentStep(1)}
                    className="text-[11px] uppercase font-bold tracking-wider text-[#B86B60] hover:underline"
                  >
                    Edit Shipping
                  </button>
                </div>

                {/* Shipping Summary Box */}
                <div className="bg-[#FAF5F2] p-4 border border-[#E8DCD7] space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#705B56]">Recipient:</span>
                    <span className="font-bold text-[#2C1E1B]">{formData.fullName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#705B56]">Contact:</span>
                    <span className="text-[#2C1E1B]">{formData.phone}</span>
                  </div>
                  {formData.email && (
                    <div className="flex justify-between">
                      <span className="text-[#705B56]">Email:</span>
                      <span className="text-[#2C1E1B]">{formData.email}</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-1 border-t border-[#E8DCD7]/60">
                    <span className="text-[#705B56]">Address:</span>
                    <span className="text-right text-[#2C1E1B] max-w-xs font-medium">
                      {formData.street}, {formData.barangayName}, {formData.cityName},{' '}
                      {formData.provinceName || formData.regionName} {formData.zipCode}
                    </span>
                  </div>
                </div>

                {/* Items Summary Table */}
                <div className="space-y-3">
                  <h3 className="text-xs font-brand uppercase tracking-wider font-bold text-[#705B56]">
                    Items in this Order ({selectedCheckoutItems.length} selected of {effectiveCheckoutItems.length})
                  </h3>
                  <div className="divide-y divide-[#E8DCD7]">
                    {effectiveCheckoutItems.map((item) => {
                      const itemIsSoldOut = isItemSoldOut(item);
                      const isSelected = !itemIsSoldOut && selectedItemIds.includes(item.wishlistId || item.id);
                      return (
                        <div key={item.wishlistId || item.id} className={`py-3 flex items-center justify-between text-xs ${itemIsSoldOut ? 'opacity-70' : !isSelected ? 'opacity-60' : ''}`}>
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={itemIsSoldOut}
                              onChange={() => toggleItemSelection(item.wishlistId || item.id)}
                              className="w-4 h-4 rounded-none accent-[#2C1E1B] disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                              title={itemIsSoldOut ? 'Sold out — kept in bag' : 'Select for checkout'}
                            />
                            <div className="relative flex-shrink-0">
                              <img
                                src={item.image}
                                alt={item.name}
                                loading="lazy"
                                decoding="async"
                                className="w-12 h-14 object-cover bg-[#FAF5F2]"
                              />
                              {itemIsSoldOut && (
                                <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                  <span className="bg-rose-600 text-white text-[8px] font-bold px-1 py-0.5 uppercase tracking-wider">
                                    Sold Out
                                  </span>
                                </div>
                              )}
                            </div>
                            <div>
                              <p className="font-semibold text-[#2C1E1B]">{item.name}</p>
                              <p className="text-[11px] text-[#B86B60]">
                                {typeof item.size === 'object' ? item.size?.name : (item.size || 'Standard')}
                                {item.color && (typeof item.color === 'object' ? item.color?.name : item.color) !== 'Standard'
                                  ? ` / ${typeof item.color === 'object' ? item.color?.name : item.color}`
                                  : ''}{' '}
                                • Qty: {item.quantity || 1}
                              </p>
                              {itemIsSoldOut ? (
                                <span className="inline-block mt-0.5 text-[10px] font-semibold text-[#B86B60] uppercase tracking-wider">
                                  Sold Out — Kept in bag until restock
                                </span>
                              ) : !isSelected ? (
                                <span className="inline-block mt-0.5 text-[10px] text-[#A38E88] uppercase tracking-wider">
                                  Deselected — Excluded from checkout
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <span className={`font-bold ${itemIsSoldOut || !isSelected ? 'line-through text-slate-400' : 'text-[#2C1E1B]'}`}>
                            ₱{((Number(item.price) || 0) * (item.quantity || 1)).toLocaleString()}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Compact Pricing Summary on Mobile (since Order Summary card is hidden on Steps 2 & 3 on mobile) */}
                <div className="lg:hidden space-y-2 text-xs font-brand pt-4 border-t border-[#E8DCD7]">
                  <div className="flex justify-between text-[#705B56]">
                    <span>Subtotal</span>
                    <span className="font-semibold text-[#2C1E1B]">₱{subtotal.toLocaleString()}</span>
                  </div>
                  {appliedPromo && (
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>Discount ({appliedPromo.code})</span>
                      <span>-₱{discountAmount.toLocaleString()}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[#705B56]">
                    <span>{shippingDetails.courier}</span>
                    <span className="font-semibold text-[#2C1E1B]">
                      {shippingDetails.isFree ? 'FREE' : `₱${shippingFee.toLocaleString()}`}
                    </span>
                  </div>
                  <div className="border-t border-[#E8DCD7] pt-2.5 flex justify-between text-sm font-bold text-[#2C1E1B]">
                    <span className="uppercase tracking-wider">Total Amount</span>
                    <span className="font-hero text-base">₱{totalAmount.toLocaleString()}</span>
                  </div>
                </div>

                {/* Step 2 Actions */}
                <div className="pt-6 flex flex-col sm:flex-row gap-3">
                  <button
                    type="button"
                    onClick={() => setCurrentStep(1)}
                    className="sm:w-1/3 py-4 px-6 border border-[#2C1E1B] text-[#2C1E1B] hover:bg-[#FAF5F2] text-xs uppercase font-bold tracking-[0.2em] rounded-none transition-colors"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedCheckoutItems.length === 0) return;
                      setCurrentStep(3);
                    }}
                    disabled={selectedCheckoutItems.length === 0}
                    className="flex-1 bg-[#2C1E1B] hover:bg-[#B86B60] text-white py-4 px-6 text-xs uppercase font-bold tracking-[0.2em] shadow-md transition-all rounded-none disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
                  >
                    {selectedCheckoutItems.length === 0 ? 'Select Items to Continue' : 'Continue to Payment'}
                  </button>
                </div>
              </motion.div>
            )}

            {/* STEP 3: SELECT PAYMENT METHOD (Matching Image 3) */}
            {currentStep === 3 && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white border border-[#E8DCD7] p-6 sm:p-8 shadow-sm space-y-6"
              >
                <h2 className="font-brand text-sm uppercase tracking-[0.25em] font-bold text-[#2C1E1B] pb-3 border-b border-[#E8DCD7]">
                  Select Payment Method
                </h2>

                {paymentError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-none">
                    {paymentError}
                  </div>
                )}

                {/* Payment Radio Options */}
                <div className="space-y-3">
                  {/* Option 1: GCash / E-Wallet (Coming Soon) */}
                  <div
                    aria-disabled="true"
                    className="flex items-center justify-between p-4 border border-[#E8DCD7] bg-[#FBF9F8] opacity-60 cursor-not-allowed transition-all"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-4 h-4 rounded-full border border-slate-300 bg-slate-100 flex items-center justify-center" />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#2C1E1B]">
                            GCash / E-Wallet
                          </span>
                          <span className="text-[9px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 uppercase tracking-wider border border-amber-200">
                            Coming Soon
                          </span>
                        </div>
                        <div className="text-[11px] text-[#705B56]">
                          Online e-wallet checkout is currently being finalized.
                        </div>
                      </div>
                    </div>
                    <Smartphone className="w-5 h-5 text-slate-400" />
                  </div>

                  {/* Option 2: Maya (PayMaya) (Coming Soon) */}
                  <div
                    aria-disabled="true"
                    className="flex items-center justify-between p-4 border border-[#E8DCD7] bg-[#FBF9F8] opacity-60 cursor-not-allowed transition-all"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-4 h-4 rounded-full border border-slate-300 bg-slate-100 flex items-center justify-center" />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#2C1E1B]">
                            Maya (PayMaya)
                          </span>
                          <span className="text-[9px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 uppercase tracking-wider border border-amber-200">
                            Coming Soon
                          </span>
                        </div>
                        <div className="text-[11px] text-[#705B56]">
                          Pay with Maya wallet or Maya credit — launching soon.
                        </div>
                      </div>
                    </div>
                    <Smartphone className="w-5 h-5 text-slate-400" />
                  </div>

                  {/* Option 3: Credit / Debit Card (Coming Soon) */}
                  <div
                    aria-disabled="true"
                    className="flex items-center justify-between p-4 border border-[#E8DCD7] bg-[#FBF9F8] opacity-60 cursor-not-allowed transition-all"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-4 h-4 rounded-full border border-slate-300 bg-slate-100 flex items-center justify-center" />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#2C1E1B]">
                            Credit / Debit Card
                          </span>
                          <span className="text-[9px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 uppercase tracking-wider border border-amber-200">
                            Coming Soon
                          </span>
                        </div>
                        <div className="text-[11px] text-[#705B56]">
                          Visa, Mastercard, JCB — launching soon.
                        </div>
                      </div>
                    </div>
                    <CreditCard className="w-5 h-5 text-slate-400" />
                  </div>

                  {/* Option 4: Cash on Delivery (COD) */}
                  <label
                    onClick={() => {
                      if (isCodEligible) {
                        setPaymentMethod('COD');
                        setPaymentError(null);
                      }
                    }}
                    className={`flex items-center justify-between p-4 border transition-all ${
                      !isCodEligible
                        ? 'border-[#E8DCD7] bg-[#FBF9F8] opacity-60 cursor-not-allowed'
                        : paymentMethod === 'COD'
                        ? 'border-[#2C1E1B] bg-[#FAF5F2] cursor-pointer'
                        : 'border-[#E8DCD7] hover:border-[#B86B60] bg-white cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                          !isCodEligible
                            ? 'border-slate-300 bg-slate-100'
                            : paymentMethod === 'COD'
                            ? 'border-[#2C1E1B]'
                            : 'border-[#A38E88]'
                        }`}
                      >
                        {paymentMethod === 'COD' && isCodEligible && (
                          <div className="w-2 h-2 rounded-full bg-[#2C1E1B]" />
                        )}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#2C1E1B]">
                            Cash on Delivery (COD)
                          </span>
                          {isCodEligible ? (
                            <span className="text-[9px] bg-emerald-100 text-emerald-800 font-bold px-1.5 py-0.5 uppercase tracking-wider border border-emerald-200">
                              Eligible (≤ ₱1,000)
                            </span>
                          ) : (
                            <span className="text-[9px] bg-rose-50 text-rose-700 font-bold px-1.5 py-0.5 uppercase tracking-wider border border-rose-200">
                              Exceeds ₱1,000 Limit
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#705B56] mt-0.5">
                          {isCodEligible
                            ? 'Pay with cash upon parcel delivery by courier rider.'
                            : `COD is only available for orders ₱1,000 and below (Current: ₱${totalAmount.toLocaleString()}). Please choose an online payment.`}
                        </div>
                      </div>
                    </div>
                    <Banknote
                      className={`w-5 h-5 flex-shrink-0 ${
                        !isCodEligible ? 'text-slate-400' : 'text-amber-800'
                      }`}
                    />
                  </label>
                </div>

                {/* Step 3 Actions */}
                <div className="pt-6 flex flex-col sm:flex-row gap-3">
                  <button
                    type="button"
                    onClick={() => setCurrentStep(2)}
                    disabled={isProcessingOrder}
                    className="sm:w-1/3 py-4 px-6 border border-[#2C1E1B] text-[#2C1E1B] hover:bg-[#FAF5F2] text-xs uppercase font-bold tracking-[0.2em] rounded-none transition-colors disabled:opacity-50"
                  >
                    Back
                  </button>

                  <button
                    type="button"
                    onClick={handleCompleteOrder}
                    disabled={isProcessingOrder || selectedCheckoutItems.length === 0 || paymentMethod !== 'COD' || !isCodEligible}
                    className="flex-1 bg-emerald-800 hover:bg-emerald-900 text-white py-4 px-6 text-xs uppercase font-bold tracking-[0.2em] shadow-lg transition-all rounded-none flex items-center justify-center gap-2 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
                  >
                    {isProcessingOrder ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Processing Order...</span>
                      </>
                    ) : selectedCheckoutItems.length === 0 ? (
                      <span>Select Items to Complete Order</span>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Complete Order (₱{totalAmount.toLocaleString()})</span>
                      </>
                    )}
                  </button>
                </div>
              </motion.div>
            )}
          </div>

          {/* Right Column: Order Summary (Hidden on Mobile during Step 2 Order Review & Step 3 Payment to prevent duplicate view) */}
          <div className={`lg:col-span-5 space-y-6 ${currentStep >= 2 ? 'hidden lg:block' : ''}`}>
            <div className="bg-white border border-[#E8DCD7] p-6 sm:p-8 shadow-sm space-y-6">
              <h3 className="font-brand text-xs uppercase tracking-[0.25em] font-bold text-[#2C1E1B] pb-3 border-b border-[#E8DCD7]">
                Order Summary ({selectedCheckoutItems.length} selected of {effectiveCheckoutItems.length})
              </h3>

              {/* Items List */}
              <div className="space-y-4 divide-y divide-[#E8DCD7]">
                {effectiveCheckoutItems.map((item) => {
                  const itemIsSoldOut = isItemSoldOut(item);
                  const isSelected = !itemIsSoldOut && selectedItemIds.includes(item.wishlistId || item.id);
                  return (
                    <div key={item.wishlistId || item.id} className={`pt-4 first:pt-0 flex gap-3 ${itemIsSoldOut ? 'opacity-70' : !isSelected ? 'opacity-50' : ''}`}>
                      {/* Checkbox */}
                      <div className="flex items-center pt-2 self-start flex-shrink-0">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={itemIsSoldOut}
                          onChange={() => toggleItemSelection(item.wishlistId || item.id)}
                          className="w-4 h-4 rounded-none accent-[#2C1E1B] disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                          title={itemIsSoldOut ? 'Sold out — kept in bag' : 'Select for checkout'}
                        />
                      </div>
                      <div className="relative flex-shrink-0">
                        <img
                          src={item.image}
                          alt={item.name}
                          loading="lazy"
                          decoding="async"
                          className="w-16 h-20 object-cover bg-[#FAF5F2]"
                        />
                        {itemIsSoldOut && (
                          <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                            <span className="bg-rose-600 text-white text-[8px] font-bold px-1 py-0.5 uppercase tracking-wider">
                              Sold Out
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-brand text-xs font-bold text-[#2C1E1B] truncate">
                          {item.name}
                        </p>
                        <p className="text-[11px] font-brand tracking-wider uppercase text-[#B86B60]">
                          {typeof item.size === 'object' ? item.size?.name : (item.size || 'Standard')}
                          {item.color && (typeof item.color === 'object' ? item.color?.name : item.color) !== 'Standard'
                            ? ` / ${typeof item.color === 'object' ? item.color?.name : item.color}`
                            : ''}
                        </p>
                        <p className="text-[11px] text-[#705B56]">Qty: {item.quantity || 1}</p>
                        {itemIsSoldOut ? (
                          <p className="text-[10px] font-semibold text-[#B86B60] uppercase tracking-wider mt-1">
                            Sold Out • Kept in bag
                          </p>
                        ) : !isSelected ? (
                          <p className="text-[10px] text-[#A38E88] uppercase tracking-wider mt-1">
                            Deselected
                          </p>
                        ) : (
                          <p className="font-hero text-xs font-bold text-[#2C1E1B] mt-1">
                            ₱{((Number(item.price) || 0) * (item.quantity || 1)).toLocaleString()}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Promo / Voucher Code Input */}
              <div className="pt-4 border-t border-[#E8DCD7] space-y-3">
                {appliedPromo ? (
                  <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 p-3 text-xs">
                    <div className="flex items-center gap-2 text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                      <div>
                        <span className="font-bold block">
                          Voucher {appliedPromo.code} applied (-₱{discountAmount.toLocaleString()})
                        </span>
                        <span className="text-[10px] text-emerald-700">
                          One-time use perk • Will be marked redeemed upon checkout
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAppliedPromo(null)}
                      className="text-emerald-700 hover:text-emerald-900 font-semibold underline cursor-pointer ml-2"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[10px] uppercase tracking-wider font-bold text-[#705B56] mb-1.5">
                      Voucher, Gift Card or Promo Code
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={promoCodeInput}
                        onChange={(e) => setPromoCodeInput(e.target.value)}
                        placeholder="Enter code (e.g. MUSE50, ICON100, ROYAL300)"
                        className="flex-1 px-3 py-2 border border-[#E8DCD7] bg-[#FAF5F2] text-xs focus:outline-none focus:border-[#2C1E1B] rounded-none uppercase"
                      />
                      <button
                        type="button"
                        onClick={() => handleApplyPromo()}
                        disabled={isApplyingPromo || !promoCodeInput.trim()}
                        className="px-4 py-2 bg-[#2C1E1B] text-white text-[10px] uppercase font-bold tracking-widest disabled:opacity-50 cursor-pointer"
                      >
                        {isApplyingPromo ? '...' : 'Apply'}
                      </button>
                    </div>
                    {promoError && <p className="text-[10px] text-rose-600 mt-1.5">{promoError}</p>}

                    {/* Customer Rank Perks Quick-Apply Selector */}
                    {user && customerTier && DEFAULT_TIER_CONFIG[customerTier]?.vouchers && (
                      <div className="mt-3 p-3 bg-[#FAF5F2] border border-[#E8DCD7] space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#2C1E1B]">
                            {customerTier} Perks ({DEFAULT_TIER_CONFIG[customerTier].tagline})
                          </span>
                          <span className="text-[9px] text-[#705B56] font-mono">
                            1x Use Only
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {DEFAULT_TIER_CONFIG[customerTier].vouchers.map((v) => {
                            const spec = RANK_VOUCHER_CATALOG[v.code];
                            const isUsed = usedVoucherCodes.includes(v.code);
                            const needsMoreSpend = spec?.min_order_value > 0 && subtotal < spec.min_order_value;
                            const needsMoreItems = spec?.min_order_items > 1 && selectedTotalQty < spec.min_order_items;
                            const needsMilestone =
                              spec?.min_historical_items > 0 &&
                              customerHistoricalItems < spec.min_historical_items;
                            const isBdayCode = v.code.includes('BDAY');
                            const missingBirthdate = isBdayCode && !profile?.birthdate;
                            const wrongBirthMonth =
                              isBdayCode &&
                              Boolean(profile?.birthdate) &&
                              new Date(`${profile.birthdate}T00:00:00`).getMonth() !== new Date().getMonth();
                            const isEligible =
                              !isUsed &&
                              !needsMoreSpend &&
                              !needsMoreItems &&
                              !needsMilestone &&
                              !missingBirthdate &&
                              !wrongBirthMonth;

                            return (
                              <div
                                key={v.code}
                                className={`p-2 bg-white border border-[#E8DCD7] flex items-center justify-between gap-2 text-[11px] ${
                                  isUsed ? 'opacity-55' : ''
                                }`}
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-[#2C1E1B] block truncate">
                                    {v.label}{' '}
                                    <span className="font-mono text-[10px] text-[#B86B60]">({v.code})</span>
                                  </span>
                                  <span className="text-[9px] text-[#705B56] block">
                                    {isUsed
                                      ? 'Already redeemed (One-time use)'
                                      : needsMilestone
                                      ? `Unlocks at ${spec.min_historical_items} purchased items (You have ${customerHistoricalItems})`
                                      : missingBirthdate
                                      ? 'Set your birthdate in Profile to unlock'
                                      : wrongBirthMonth
                                      ? 'Available during your birth month'
                                      : needsMoreItems
                                      ? `Add ${spec.min_order_items - selectedTotalQty} more item(s) to use`
                                      : needsMoreSpend
                                      ? `Min. spend ₱${spec.min_order_value.toLocaleString()} required`
                                      : v.sublabel}
                                  </span>
                                </div>
                                {isUsed ? (
                                  <span className="px-2 py-0.5 bg-slate-200 text-slate-600 text-[9px] font-bold uppercase tracking-wider">
                                    Used
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!isEligible || isApplyingPromo}
                                    onClick={() => handleApplyPromo(v.code)}
                                    className="px-2.5 py-1 bg-[#2C1E1B] hover:bg-[#B86B60] text-white text-[9px] font-bold uppercase tracking-wider disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex-shrink-0"
                                  >
                                    Use
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Pricing breakdown */}
              <div className="space-y-2 text-xs font-brand pt-4 border-t border-[#E8DCD7]">
                <div className="flex justify-between text-[#705B56]">
                  <span>Subtotal</span>
                  <span className="font-semibold text-[#2C1E1B]">₱{subtotal.toLocaleString()}</span>
                </div>
                {appliedPromo && (
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Discount ({appliedPromo.code})</span>
                    <span>-₱{discountAmount.toLocaleString()}</span>
                  </div>
                )}
                <div className="flex justify-between items-start text-[#705B56]">
                  <div>
                    <span className="block font-medium text-[#2C1E1B]">
                      {shippingDetails.courier}
                    </span>
                    <span className="text-[10px] text-[#A38E88] block">
                      {shippingDetails.zone} • Est: {shippingDetails.eta}
                    </span>
                  </div>
                  <div className="text-right">
                    {shippingDetails.isFree ? (
                      <div>
                        <span className="line-through text-[#A38E88] text-[10px] mr-1.5">
                          ₱{shippingDetails.originalFee}
                        </span>
                        <span className="font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 border border-emerald-200 text-[10px] uppercase tracking-wider">
                          FREE
                        </span>
                      </div>
                    ) : (
                      <span className="font-semibold text-[#2C1E1B]">₱{shippingFee.toLocaleString()}</span>
                    )}
                  </div>
                </div>

                {!shippingDetails.isFree && shippingDetails.amountNeededForFreeShipping > 0 && (
                  <div className="p-2 bg-[#FAF5F2] border border-dashed border-[#E8DCD7] text-[10px] text-[#705B56] flex items-center justify-between">
                    <span>Add ₱{shippingDetails.amountNeededForFreeShipping.toLocaleString()} more to unlock</span>
                    <strong className="text-[#B86B60] uppercase tracking-wider font-bold">FREE SHIPPING</strong>
                  </div>
                )}
                <div className="border-t border-[#E8DCD7] pt-3 flex justify-between text-sm font-bold text-[#2C1E1B]">
                  <span className="uppercase tracking-wider">Total Amount</span>
                  <span className="font-hero text-base">₱{totalAmount.toLocaleString()}</span>
                </div>
              </div>

              {/* Shopping Protection Box */}
              <div className="bg-[#FAF5F2] border border-[#E8DCD7] p-4 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[11px] text-[#2C1E1B]">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  <span>Shopping Protection</span>
                </div>
                <p className="text-[11px] text-[#705B56] leading-relaxed">
                  2-Day replacement guarantee upon delivery for defective, damaged, or incorrect items. All orders include door-to-door tracking.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 6-Digit Email OTP Verification Modal for Pre-Checkout */}
      <CustomerAuthModal
        isOpen={showOtpModal}
        onClose={() => setShowOtpModal(false)}
        initialMode="verify_otp"
        initialEmail={user?.email || formData.email}
        onSuccess={() => {
          setShowOtpModal(false);
          setPaymentError(null);
        }}
      />
    </div>
  );
}
