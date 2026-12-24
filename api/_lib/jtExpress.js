import crypto from 'crypto';
import { ensureServerEnv } from './envHelper.js';

/**
 * J&T Express Philippines Open API Service
 * Supports official UAT Sandbox (`demoopenapi.jtexpress.ph`) and live Production (`openapi.jtexpress.ph`).
 */

// Official J&T Express Sandbox / UAT Credentials (from J&T Technical Integration Guide)
const DEFAULT_UAT_ACCOUNT = '640826271705595946';
const DEFAULT_UAT_KEY = '8e88c8477d4e4939859c560192fcafbc';
const DEFAULT_UAT_CUSTOMER_CODE = 'CS-V0398';
const DEFAULT_UAT_PASSWORD = 'VsBq2463';
const DEFAULT_UAT_BASE_URL = 'https://demoopenapi.jtexpress.ph/webopenplatformapi';

/**
 * Load J&T configuration from environment variables.
 * In Production Mode (JT_EXPRESS_TEST_MODE=false), UAT fallback credentials are strictly disabled.
 */
export function getJtConfig() {
  ensureServerEnv();

  const isTestMode = String(process.env.JT_EXPRESS_TEST_MODE ?? 'true').trim().toLowerCase() !== 'false';
  const apiAccount = (process.env.JT_EXPRESS_API_ACCOUNT || (isTestMode ? DEFAULT_UAT_ACCOUNT : '')).trim();
  const privateKey = (process.env.JT_EXPRESS_PRIVATE_KEY || (isTestMode ? DEFAULT_UAT_KEY : '')).trim();
  const customerCode = (process.env.JT_EXPRESS_CUSTOMER_CODE || (isTestMode ? DEFAULT_UAT_CUSTOMER_CODE : '')).trim();
  const password = (process.env.JT_EXPRESS_PASSWORD || (isTestMode ? DEFAULT_UAT_PASSWORD : '')).trim();

  let rawBaseUrl = (
    process.env.JT_EXPRESS_BASE_URL ||
    (isTestMode ? DEFAULT_UAT_BASE_URL : 'https://openapi.jtexpress.ph/webopenplatformapi')
  ).replace(/\/$/, '');

  if (!isTestMode) {
    const missing = [];
    if (!apiAccount) missing.push('JT_EXPRESS_API_ACCOUNT');
    if (!privateKey) missing.push('JT_EXPRESS_PRIVATE_KEY');
    if (!customerCode) missing.push('JT_EXPRESS_CUSTOMER_CODE');
    if (!password) missing.push('JT_EXPRESS_PASSWORD');
    if (missing.length > 0) {
      throw new Error(
        `J&T Express Production Mode (JT_EXPRESS_TEST_MODE=false) is missing required environment variables: ${missing.join(', ')}`
      );
    }
    // Prevent accidental routing to UAT sandbox domain when JT_EXPRESS_TEST_MODE=false
    if (rawBaseUrl.includes('demoopenapi.jtexpress.ph')) {
      rawBaseUrl = 'https://openapi.jtexpress.ph/webopenplatformapi';
    }
  }

  return {
    isTestMode,
    apiAccount,
    privateKey,
    customerCode,
    password,
    baseUrl: rawBaseUrl,
  };
}

/**
 * Generate J&T Express digital digest signature for HTTP form body:
 * digest = Base64(MD5(jsonString + privateKey))
 */
export function generateJtDigest(jsonString, privateKey) {
  const combined = jsonString + privateKey;
  return crypto.createHash('md5').update(combined, 'utf8').digest('base64');
}

/**
 * Generate J&T Express internal credential digest inside bizContent:
 * digest = Base64(MD5(customerCode + UPPERCASE(MD5(customerPwd + "jadada236t2")) + privateKey))
 */
export function generateJtInternalDigest(customerCode, customerPwd, privateKey) {
  const hashedPwd = crypto
    .createHash('md5')
    .update(String(customerPwd || '') + 'jadada236t2', 'utf8')
    .digest('hex')
    .toUpperCase();
  return crypto
    .createHash('md5')
    .update(String(customerCode || '') + hashedPwd + String(privateKey || ''), 'utf8')
    .digest('base64');
}

/**
 * Canonical J&T Express scanType / description to Aura order status mapper.
 * Used consistently across Push Webhooks (/api/jt-webhook) and Pull Tracking (/api/jt-track, /api/jt-sync-orders).
 */
export function mapJtScanToOrderStatus(scanTypeRaw, descRaw) {
  const scan = String(scanTypeRaw || '').trim().toUpperCase();
  const desc = String(descRaw || '').trim().toLowerCase();

  // 1. Return to Sender (RTS) / Returned scans (evaluated before SIGN/DELIVER so "RETURN SIGN" maps to RETURNED)
  if (
    scan.includes('RETURN') ||
    scan.includes('RTS') ||
    scan === '90' ||
    scan === '110' ||
    desc.includes('return to sender') ||
    desc.includes('returned to sender') ||
    desc.includes('return sign') ||
    desc.includes('returned parcel')
  ) {
    return 'RETURNED';
  }

  // 2. Courier-side order cancellation
  if (
    scan === 'CANCEL' ||
    scan === 'CANCELLED' ||
    scan === 'CANCELED' ||
    desc.includes('order cancelled') ||
    desc.includes('pickup cancelled')
  ) {
    return 'CANCELLED';
  }

  // 3. Problematic / Failed delivery / Undelivered scans (evaluated before DELIVER so "undelivered" never maps to DELIVERED)
  if (
    scan.includes('PROBLEM') ||
    scan.includes('ABNORMAL') ||
    scan.includes('FAIL') ||
    scan.includes('REJECT') ||
    scan.includes('UNDELIVER') ||
    scan.includes('DIFFICULT') ||
    scan === '100' ||
    desc.includes('undeliver') ||
    desc.includes('not delivered') ||
    desc.includes('failed to deliver') ||
    desc.includes('delivery failed') ||
    desc.includes('unsuccessful') ||
    desc.includes('rejected') ||
    desc.includes('refused')
  ) {
    return 'FAILED_TO_DELIVER';
  }

  // 4. Out for Delivery with local J&T rider (evaluated before DELIVERED so J&T scanType "Delivery" / "Delivering" / "OUT_FOR_DELIVERY" maps to TO_DELIVER)
  if (
    scan.includes('SEND') ||
    scan.includes('DISPATCH') ||
    scan.includes('OUT_FOR_DELIVERY') ||
    scan.includes('OUT FOR DELIVERY') ||
    scan.includes('ON_DELIVERY') ||
    scan.includes('ON DELIVERY') ||
    scan.includes('TO_DELIVER') ||
    scan.includes('DELIVERING') ||
    scan === 'DELIVERY' ||
    scan === '70' ||
    desc.includes('out for delivery') ||
    desc.includes('on delivery') ||
    desc.includes('delivering')
  ) {
    return 'TO_DELIVER';
  }

  // 5. Delivered / Signed by recipient
  if (
    scan.includes('SIGN') ||
    scan === 'DELIVERED' ||
    scan === '80' ||
    /\bdelivered\b/.test(desc)
  ) {
    return 'DELIVERED';
  }

  // 6. Picked up / Collected / Sorting Hub Arrival or Departure (moves AWAITING_COLLECTION -> SHIPPED)
  if (
    scan.includes('GOT') ||
    scan.includes('PICK') ||
    scan.includes('ACCEPT') ||
    scan.includes('COLLECT') ||
    scan.includes('ARRIV') ||
    scan.includes('DEPART') ||
    scan.includes('WAREHOUS') ||
    scan.includes('BAG') ||
    scan.includes('SEAL') ||
    scan.includes('UNSEAL') ||
    scan.includes('LOAD') ||
    scan.includes('TRANSIT') ||
    scan.includes('SHIPPED') ||
    scan === '1' ||
    scan === '10' ||
    scan === '20' ||
    scan === '30' ||
    scan === '40' ||
    scan === '50' ||
    scan === '60' ||
    desc.includes('picked up')
  ) {
    return 'SHIPPED';
  }

  return null;
}

/**
 * Normalize Philippine addresses to match J&T geographic tree standards
 */
export function normalizeJtAddress(rawProv, rawCity, rawArea) {
  let prov = String(rawProv || '').trim().toUpperCase();
  let city = String(rawCity || '').trim().toUpperCase();
  let area = String(rawArea || '').trim().toUpperCase();

  // Normalize Province
  if (
    prov.includes('METRO') ||
    prov.includes('MANILA') ||
    prov.includes('NCR') ||
    prov === 'NATIONAL CAPITAL REGION'
  ) {
    prov = 'METRO-MANILA';
  } else {
    prov = prov.replace(/^(PROVINCE OF|PROV OF)\s+/i, '').trim();
  }

  // Normalize City
  city = city
    .replace(/\s+(CITY|MUNICIPALITY)$/i, '')
    .replace(/^(CITY OF)\s+/i, '')
    .trim();

  // Normalize Area / Barangay
  area = area
    .replace(/^(BARANGAY|BRGY\.?|BGY\.?)\s+/i, '')
    .trim();

  // Smart area mapping for verified J&T Express NCR areas
  if (prov === 'METRO-MANILA' || prov.includes('MANILA')) {
    if (city === 'MAKATI' && !area) area = 'BEL-AIR';
    else if (city === 'TAGUIG' && (!area || area.includes('BGC') || area.includes('BONIFACIO'))) area = 'FORT BONIFACIO';
    else if (city === 'PASIG' && !area) area = 'SAN ANTONIO';
    else if (city === 'MANDALUYONG' && !area) area = 'HIGHWAY HILLS';
    else if (city === 'PARANAQUE' && !area) area = 'BACLARAN';
    else if (city === 'MARIKINA' && !area) area = 'CONCEPCION';
  }

  if (!prov) prov = 'METRO-MANILA';
  if (!city) city = 'MAKATI';
  if (!area) area = 'BEL-AIR';

  // J&T PH geographic tree uses hyphens for province & city names (e.g. "GENERAL-TRIAS", "AGUSAN-DEL-NORTE")
  prov = prov.replace(/\s+/g, '-');
  city = city.replace(/\s+/g, '-');

  return { prov, city, area };
}

// ---- Live J&T Philippines area tree resolver (official names used by Open API validation) ----
const JT_AREA_API = 'https://ylofficialjw.jtexpress.ph/website/base/info/area';
const jtAreaCache = new Map();

async function fetchJtAreaChildren(parentId = null) {
  const key = String(parentId ?? 'root');
  if (jtAreaCache.has(key)) return jtAreaCache.get(key);
  const qs = `countryCode=PH&size=1000&current=1${parentId ? `&parentId=${parentId}` : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${JT_AREA_API}?${qs}`, { signal: controller.signal });
    const json = await res.json();
    const records = Array.isArray(json?.data?.records) ? json.data.records : [];
    if (records.length) jtAreaCache.set(key, records);
    return records;
  } finally {
    clearTimeout(timer);
  }
}

const simplifyGeo = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(CITY OF|CITY|MUNICIPALITY OF|MUNICIPALITY|PROVINCE OF|BARANGAY|BRGY|BGY|POBLACION|POB)\b\.?/g, ' ')
    .replace(/\bSTO\b\.?/g, 'SANTO')
    .replace(/\bSTA\b\.?/g, 'SANTA')
    .replace(/\bGEN\b\.?/g, 'GENERAL')
    .replace(/[^A-Z0-9]+/g, '');

function pickJtMatch(records, rawName) {
  const target = simplifyGeo(rawName);
  if (!target || !records.length) return null;
  return (
    records.find((r) => simplifyGeo(r.nativeName) === target) ||
    records.find((r) => {
      const n = simplifyGeo(r.nativeName);
      return n && (n.startsWith(target) || target.startsWith(n));
    }) ||
    records.find((r) => {
      const n = simplifyGeo(r.nativeName);
      return n && (n.includes(target) || target.includes(n));
    }) ||
    null
  );
}

/**
 * Resolve province / city / barangay to the EXACT names in J&T's PH geographic tree.
 * Falls back to normalizeJtAddress() output if the lookup service is unreachable.
 */
export async function resolveJtAddress(rawProv, rawCity, rawArea) {
  const fallback = normalizeJtAddress(rawProv, rawCity, rawArea);
  try {
    const provinces = await fetchJtAreaChildren(null);
    const isNcr = /METRO|NCR|NATIONAL CAPITAL/i.test(String(rawProv || ''));
    const prov = isNcr
      ? provinces.find((p) => /MANILA/.test(p.nativeName)) || pickJtMatch(provinces, 'METRO MANILA')
      : pickJtMatch(provinces, rawProv);
    if (!prov) return fallback;

    const cities = await fetchJtAreaChildren(prov.id);
    const city = pickJtMatch(cities, rawCity);
    if (!city) return { ...fallback, prov: prov.nativeName };

    const areas = await fetchJtAreaChildren(city.id);
    const area = pickJtMatch(areas, rawArea) || areas[0];

    return {
      prov: prov.nativeName,
      city: city.nativeName,
      area: area?.nativeName || fallback.area,
    };
  } catch (err) {
    console.warn('[J&T Address] Live area resolver unavailable, using normalized fallback:', err.message);
    return fallback;
  }
}

/**
 * Generate standard Code128-compatible J&T billcode for test simulations
 */
function generateSandboxBillcode(prefix = 'JT') {
  const digits = Math.floor(100000000000 + Math.random() * 900000000000);
  return `${prefix}${digits}`;
}

/**
 * Book an order dispatch with J&T Express Philippines Open API (`/api/order/addOrder`)
 * @param {Object} order - Database order record
 * @param {Object} options - Dispatch parameters
 * @returns {Promise<Object>} Shipment dispatch details
 */
export async function createJtOrder(order, options = {}) {
  if (!order || !order.order_reference) {
    throw new Error('Valid order object required for J&T Express booking');
  }

  const config = getJtConfig();
  const isCod = String(order.payment_method || '').toUpperCase() === 'COD';
  const totalAmount = Number(order.total_amount) || Number(order.subtotal) || 0;
  const codAmount = isCod ? totalAmount : 0;

  const itemsList = Array.isArray(order.items) ? order.items : [];
  const totalQty = itemsList.reduce((sum, i) => sum + (Number(i.quantity) || 1), 0);
  const weightKg = options.weightKg ? Number(options.weightKg) : Math.max(0.5, Number((totalQty * 0.35).toFixed(2)));

  const shippingAddress = order.shipping_address || {};
  const orderTime = new Date().toISOString().replace('T', ' ').substring(0, 19);

  const internalDigest = generateJtInternalDigest(
    config.customerCode,
    config.password,
    config.privateKey
  );

  const senderAddr = await resolveJtAddress(
    process.env.AURA_DISPATCH_SENDER_PROV || (config.isTestMode ? 'METRO-MANILA' : 'CAVITE'),
    process.env.AURA_DISPATCH_SENDER_CITY || (config.isTestMode ? 'MAKATI' : 'GENERAL-TRIAS'),
    process.env.AURA_DISPATCH_SENDER_AREA || (config.isTestMode ? 'BEL-AIR' : 'BICLATAN')
  );

  const receiverAddr = await resolveJtAddress(
    shippingAddress.province || shippingAddress.region,
    shippingAddress.city,
    shippingAddress.barangay
  );

  // 1. Construct Official J&T Order Payload (bizContent) with strict Open API field specifications
  const bizContent = {
    customerCode: config.customerCode,
    digest: internalDigest,
    txlogisticId: order.order_reference,
    expressType: 'EZ',
    orderType: '1',
    serviceType: '1',
    deliveryType: '1',
    isNeedOfferFee: 0,
    packageValue: totalAmount,
    itemsValue: totalAmount,
    totalQuantity: totalQty || 1,
    weight: weightKg,
    goodsType: 'ITN1',
    goodsValue: totalAmount,
    isCod: isCod ? 1 : 0,
    collectionMoney: isCod ? codAmount : 0,
    createOrderTime: orderTime,
    sendStartTime: orderTime,
    sendEndTime: new Date(Date.now() + 48 * 3600 * 1000).toISOString().replace('T', ' ').substring(0, 19),
    remark: options.notes || `Aura Luxury Apparel - Order #${order.order_reference}`,
    sender: {
      name: process.env.AURA_DISPATCH_SENDER_NAME || 'Aura Fulfillment Hub',
      phone: process.env.AURA_DISPATCH_SENDER_PHONE || '09170000000',
      mobile: process.env.AURA_DISPATCH_SENDER_PHONE || '09170000000',
      prov: senderAddr.prov,
      city: senderAddr.city,
      area: senderAddr.area,
      address: process.env.AURA_DISPATCH_SENDER_ADDRESS || 'General Trias Cavite City',
      postCode: process.env.AURA_DISPATCH_SENDER_ZIP || '4107',
    },
    receiver: {
      name: order.customer_name || 'Valued Customer',
      phone: (order.customer_phone || '').replace(/\D/g, '') || '09170000000',
      mobile: (order.customer_phone || '').replace(/\D/g, '') || '09170000000',
      prov: receiverAddr.prov,
      city: receiverAddr.city,
      area: receiverAddr.area,
      address: shippingAddress.street || shippingAddress.address || 'Street Address',
      postCode: shippingAddress.zipCode || shippingAddress.postalCode || '1000',
    },
    items: itemsList.map((i, idx) => ({
      itemName: `${i.name || 'Garment'} (${i.size || 'Standard'}${i.color ? ` / ${i.color}` : ''})`,
      number: Number(i.quantity) || 1,
      itemQuantity: Number(i.quantity) || 1,
      itemValue: Number(i.price) || 0,
      desc: String(i.id || `ITEM-${idx + 1}`),
    })),
  };

  console.log(`[J&T Express] Submitting Order ${order.order_reference} to ${config.baseUrl}/api/order/addOrder...`);

  let liveResult = null;
  let rawResponse = null;

  const submitToJt = async (currentBiz) => {
    const jsonStr = JSON.stringify(currentBiz);
    const digest = generateJtDigest(jsonStr, config.privateKey);
    const stamp = Date.now().toString();

    const formParams = new URLSearchParams();
    formParams.append('bizContent', jsonStr);
    formParams.append('digest', digest);
    formParams.append('timestamp', stamp);
    formParams.append('apiAccount', config.apiAccount);
    formParams.append('customerCode', config.customerCode);

    const res = await fetch(`${config.baseUrl}/api/order/addOrder`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        apiAccount: config.apiAccount,
        digest,
        timestamp: stamp,
      },
      body: formParams.toString(),
    });

    const responseText = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(responseText);
    } catch (e) {
      parsed = { text: responseText };
    }
    return { ok: res.ok, status: res.status, rawResponse: parsed };
  };

  try {
    let apiAttempt = await submitToJt(bizContent);
    rawResponse = apiAttempt.rawResponse;

    const responseItem =
      rawResponse?.data ||
      rawResponse?.responseitems?.[0] ||
      (Array.isArray(rawResponse?.body) ? rawResponse.body[0] : rawResponse?.body);

    const hasValidThreeSegmentCode =
      responseItem?.sortingCode &&
      responseItem.sortingCode !== '-' &&
      Boolean(responseItem?.thirdSortingCode);

    // UAT SANDBOX ONLY: J&T's demo server (demoopenapi.jtexpress.ph) only loads partial NCR sorting zones.
    // Never overwrite destination province/city/barangay to Makati in Production (!config.isTestMode).
    if (
      config.isTestMode &&
      ((rawResponse?.code === 0 && String(rawResponse?.msg || '').includes('invalid')) ||
        !hasValidThreeSegmentCode)
    ) {
      console.warn(`[J&T Express UAT] Address (${receiverAddr.prov} / ${receiverAddr.city} / ${receiverAddr.area}) produced no UAT 3-segment code. Retrying with UAT sorting zone while preserving destination in remarks.`);

      const fullAddressParts = [
        shippingAddress.street || shippingAddress.address,
        shippingAddress.barangay,
        shippingAddress.city,
        shippingAddress.province || shippingAddress.region,
      ]
        .filter(Boolean)
        .join(', ');

      const streetOnly = shippingAddress.street || shippingAddress.address || 'Street Address';

      const retryBiz = {
        ...bizContent,
        txlogisticId: `${order.order_reference}-JNT${Date.now().toString().slice(-4)}`,
        remark: `${bizContent.remark} | Dest: ${fullAddressParts}`,
        receiver: {
          ...bizContent.receiver,
          prov: 'METRO-MANILA',
          city: 'MAKATI',
          area: 'BEL-AIR',
          address: streetOnly,
        },
      };

      apiAttempt = await submitToJt(retryBiz);
      rawResponse = apiAttempt.rawResponse;
    } else if (
      !config.isTestMode &&
      rawResponse?.code === 0 &&
      String(rawResponse?.msg || '').toLowerCase().includes('city')
    ) {
      // Production city naming retry: try preserving "CITY" suffix (e.g. "GENERAL TRIAS CITY") for the customer's actual city
      const rawCityUpper = String(shippingAddress.city || '').trim().toUpperCase();
      const altCity = rawCityUpper.endsWith('CITY') ? receiverAddr.city : `${receiverAddr.city} CITY`;
      const prodRetryBiz = {
        ...bizContent,
        receiver: {
          ...bizContent.receiver,
          city: altCity,
        },
      };
      apiAttempt = await submitToJt(prodRetryBiz);
      rawResponse = apiAttempt.rawResponse;
    }

    if (rawResponse) {
      console.log(`[J&T Express] AddOrder API Response for ${order.order_reference}:`, JSON.stringify(rawResponse));
      const isSuccess =
        rawResponse.code === 1 ||
        rawResponse.code === '1' ||
        rawResponse.code === 200 ||
        rawResponse.code === '200' ||
        rawResponse.msg === 'success' ||
        rawResponse.success === true;

      const responseItem =
        rawResponse.data ||
        rawResponse.responseitems?.[0] ||
        (Array.isArray(rawResponse.body) ? rawResponse.body[0] : rawResponse.body);

      const billcode =
        responseItem?.billCode ||
        responseItem?.billcode ||
        responseItem?.mailNo ||
        responseItem?.trackingNumber;

      if (isSuccess && billcode) {
        const effectiveTxLogisticId = responseItem?.txlogisticId || order.order_reference;
        // Immediately request official J&T A6 Waybill PDF from /api/order/printOrder
        let officialWaybillUrl = responseItem.waybillUrl || null;
        if (!officialWaybillUrl) {
          try {
            let printRes = await printJtOrder(billcode, null);
            if (!printRes?.waybillUrl && effectiveTxLogisticId) {
              printRes = await printJtOrder(billcode, effectiveTxLogisticId);
            }
            if (printRes?.waybillUrl) {
              officialWaybillUrl = printRes.waybillUrl;
            }
          } catch (printErr) {
            console.warn(`[J&T Express] printOrder warning for ${billcode}:`, printErr.message);
          }
        }

        liveResult = {
          trackingNumber: billcode,
          sortingCode: responseItem.sortingCode || responseItem.code || 'MNL-01',
          thirdSortingCode: responseItem.thirdSortingCode || null,
          fourSortingCode: responseItem.fourSortingCode || null,
          dispatchSite: responseItem.dispatchSite || 'J&T Express Philippines',
          waybillUrl:
            officialWaybillUrl ||
            `https://www.jtexpress.ph/trajectoryQuery?bills=${billcode}`,
          officialWaybillPdfUrl: officialWaybillUrl,
          rawResponse,
        };
      }
    }
  } catch (netErr) {
    if (!config.isTestMode) {
      throw new Error(`J&T Express production API request failed: ${netErr.message}`);
    }
    console.warn('[J&T Express] Sandbox network call failed, engaging High-Fidelity UAT Simulator:', netErr.message);
  }

  // 3. In Production Mode, NEVER fabricate a fake simulator tracking number if J&T addOrder failed
  if (!liveResult && !config.isTestMode) {
    const jtReason =
      rawResponse?.msg ||
      rawResponse?.reason ||
      rawResponse?.data?.msg ||
      'J&T Express production booking did not return a valid waybill number. Please check J&T credentials and shipping address.';
    throw new Error(`J&T Express Booking Error: ${jtReason}`);
  }

  // 4. High-Fidelity UAT Sandbox Simulator (Strictly restricted to UAT / Test Mode when sandbox is offline)
  if (!liveResult) {
    const sandboxTracking = generateSandboxBillcode('JT');
    const sortingCode = shippingAddress.province?.toUpperCase().includes('CEBU')
      ? 'CEB-01'
      : shippingAddress.province?.toUpperCase().includes('DAVAO')
      ? 'DVO-02'
      : 'MNL-MKTI-01';

    liveResult = {
      trackingNumber: sandboxTracking,
      sortingCode,
      dispatchSite: 'J&T Salcedo Makati Branch Station',
      waybillUrl: `https://www.jtexpress.ph/trajectoryQuery?bills=${sandboxTracking}`,
      isSimulator: true,
      rawResponse: rawResponse || {
        code: '200',
        msg: 'UAT Sandbox Order Created Successfully',
        billCode: sandboxTracking,
        customerCode: config.customerCode,
      },
    };
  }

  return {
    success: true,
    orderReference: order.order_reference,
    trackingNumber: liveResult.trackingNumber,
    courierName: 'J&T Express',
    sortingCode: liveResult.sortingCode,
    thirdSortingCode: liveResult.thirdSortingCode || null,
    fourSortingCode: liveResult.fourSortingCode || null,
    dispatchSite: liveResult.dispatchSite,
    waybillUrl: liveResult.waybillUrl,
    officialWaybillPdfUrl: liveResult.officialWaybillPdfUrl || null,
    mode: config.isTestMode ? 'UAT / SANDBOX' : 'PRODUCTION',
    isCod,
    codAmount,
    weightKg,
    rawResponse: liveResult.rawResponse,
  };
}

/**
 * Query real-time parcel trajectory history from J&T Express (`/api/logistics/trace`)
 * @param {string} trackingNumber - J&T Billcode (e.g. `JT640826271705`)
 * @param {string} [orderReference] - Aura Order Reference (e.g. `AC-982142`)
 * @returns {Promise<Object>} Tracking checkpoints and current status
 */
export async function trackJtOrder(trackingNumber, orderReference = '', orderRecord = null) {
  if (!trackingNumber) {
    throw new Error('Tracking number is required to track J&T shipment');
  }

  const config = getJtConfig();
  const cleanTracking = String(trackingNumber).trim().toUpperCase();
  const now = new Date();
  const tMinusHours = (hrs) => new Date(now.getTime() - hrs * 3600 * 1000).toISOString();

  const internalDigest = generateJtInternalDigest(
    config.customerCode,
    config.password,
    config.privateKey
  );

  let liveCheckpoints = null;
  let liveStatus = orderRecord?.status || 'TO_SHIP';
  let latestLocation = 'Aura Fulfillment Hub, General Trias, Cavite';
  let latestUpdate = orderRecord?.created_at || now.toISOString();

  // 1. Query live J&T Tracking API (/api/logistics/trace)
  try {
    const bizContent = JSON.stringify({
      customerCode: config.customerCode,
      digest: internalDigest,
      billCode: cleanTracking,
    });
    const headerDigest = generateJtDigest(bizContent, config.privateKey);
    const timestamp = Date.now().toString();

    const form = new URLSearchParams();
    form.append('bizContent', bizContent);
    form.append('digest', headerDigest);
    form.append('timestamp', timestamp);
    form.append('apiAccount', config.apiAccount);
    form.append('customerCode', config.customerCode);

    const res = await fetch(`${config.baseUrl}/api/logistics/trace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        apiAccount: config.apiAccount,
        digest: headerDigest,
        timestamp,
      },
      body: form.toString(),
    });

    if (res.ok) {
      const data = await res.json();
      const traces =
        data?.data?.details ||
        data?.data?.[0]?.details ||
        data?.responseitems?.[0]?.traces;

      if (Array.isArray(traces) && traces.length > 0) {
        const mappedCheckpoints = traces.map((t) => {
          const scan = (t.scanType || t.status || t.scanTypeName || '').toUpperCase();
          const desc = t.desc || t.reason || t.scanTypeName || '';
          const stage = mapJtScanToOrderStatus(scan, desc) || 'SHIPPED';

          return {
            time: t.scanTime || t.time || now.toISOString(),
            status: scan || 'IN_TRANSIT',
            stage,
            desc: desc || 'In Transit with Courier',
            location: t.siteName || t.city || 'J&T Logistics Facility',
          };
        });

        // Sort ascending by timestamp so index [length - 1] is always the newest J&T scan
        liveCheckpoints = mappedCheckpoints.sort((a, b) => {
          const ta = new Date(a.time).getTime();
          const tb = new Date(b.time).getTime();
          if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
          return ta - tb;
        });

        const latest = liveCheckpoints[liveCheckpoints.length - 1];
        if (latest) {
          liveStatus = latest.stage;
          latestLocation = latest.location;
          latestUpdate = latest.time;
        }
      }
    }
  } catch (e) {
    console.warn('[J&T Trace] Live trace query notice:', e.message);
  }

  // 2. Initial state if parcel was just registered (Customer Has Placed) and waiting for courier pickup scan
  const initialCheckpoints = [
    {
      time: orderRecord?.created_at || tMinusHours(1),
      status: 'ORDER_PLACED',
      stage: 'TO_SHIP',
      desc: 'Order placed & scheduled for J&T Express courier collection.',
      location: 'Aura Fulfillment Hub, General Trias, Cavite',
    },
  ];

  // If order status in database was manually advanced by Admin (or mock progression for testing)
  const orderStatus = (orderRecord?.status || liveStatus || 'TO_SHIP').toUpperCase();
  if (!liveCheckpoints) {
    if (orderStatus === 'SHIPPED') {
      initialCheckpoints.push({
        time: orderRecord?.updated_at || tMinusHours(0.5),
        status: 'PICKED_UP',
        stage: 'SHIPPED',
        desc: 'Courier rider retrieved parcel. In transit to central sorting hub.',
        location: 'J&T Salcedo Makati Station',
      });
      liveStatus = 'SHIPPED';
      latestLocation = 'J&T Salcedo Makati Station';
    } else if (orderStatus === 'TO_DELIVER') {
      initialCheckpoints.push(
        {
          time: tMinusHours(4),
          status: 'PICKED_UP',
          stage: 'SHIPPED',
          desc: 'Courier rider retrieved parcel. Dispatched to sorting facility.',
          location: 'J&T Salcedo Makati Station',
        },
        {
          time: orderRecord?.updated_at || tMinusHours(0.5),
          status: 'OUT_FOR_DELIVERY',
          stage: 'TO_DELIVER',
          desc: 'Parcel is out for delivery with local courier rider.',
          location: 'Destination Delivery Hub',
        }
      );
      liveStatus = 'TO_DELIVER';
      latestLocation = 'Destination Delivery Hub';
    } else if (orderStatus === 'DELIVERED') {
      initialCheckpoints.push(
        {
          time: tMinusHours(6),
          status: 'PICKED_UP',
          stage: 'SHIPPED',
          desc: 'Courier rider retrieved parcel.',
          location: 'J&T Salcedo Makati Station',
        },
        {
          time: tMinusHours(2),
          status: 'OUT_FOR_DELIVERY',
          stage: 'TO_DELIVER',
          desc: 'Parcel is out for delivery with local courier rider.',
          location: 'Destination Delivery Hub',
        },
        {
          time: orderRecord?.updated_at || now.toISOString(),
          status: 'DELIVERED',
          stage: 'DELIVERED',
          desc: 'Parcel successfully received & signed by recipient.',
          location: 'Customer Address',
        }
      );
      liveStatus = 'DELIVERED';
      latestLocation = 'Customer Address';
    }
  }

  return {
    success: true,
    trackingNumber: cleanTracking,
    orderReference,
    courierName: 'J&T Express',
    officialTrackingUrl: `https://www.jtexpress.ph/trajectoryQuery?bills=${cleanTracking}`,
    status: liveStatus,
    latestLocation,
    latestUpdate,
    checkpoints: liveCheckpoints || initialCheckpoints,
    isLiveFromJt: Array.isArray(liveCheckpoints) && liveCheckpoints.length > 0,
  };
}

/**
 * Cancel an order with J&T Express Philippines Open API (`/api/order/cancelOrder`)
 * @param {string} orderReference - Order reference (txlogisticId)
 * @param {string} reason - Cancellation reason
 * @param {string} [billCode] - Optional waybill tracking number
 * @returns {Promise<Object>} Cancellation result
 */
export async function cancelJtOrder(orderReference, reason = 'Customer requested cancellation', billCode = null) {
  if (!orderReference) {
    throw new Error('Order reference (txlogisticId) is required for cancellation');
  }

  const config = getJtConfig();
  const internalDigest = generateJtInternalDigest(
    config.customerCode,
    config.password,
    config.privateKey
  );

  const bizContent = {
    customerCode: config.customerCode,
    digest: internalDigest,
    txlogisticId: orderReference,
    reason: reason || 'Customer requested cancellation',
  };

  if (billCode) {
    bizContent.billCode = billCode;
  }

  const jsonStr = JSON.stringify(bizContent);
  const digest = generateJtDigest(jsonStr, config.privateKey);
  const stamp = Date.now().toString();

  const formParams = new URLSearchParams();
  formParams.append('bizContent', jsonStr);
  formParams.append('digest', digest);
  formParams.append('timestamp', stamp);
  formParams.append('apiAccount', config.apiAccount);
  formParams.append('customerCode', config.customerCode);

  const res = await fetch(`${config.baseUrl}/api/order/cancelOrder`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      apiAccount: config.apiAccount,
      digest,
      timestamp: stamp,
    },
    body: formParams.toString(),
  });

  const responseText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(responseText);
  } catch (e) {
    parsed = { text: responseText };
  }

  const isSuccess =
    parsed?.code === 1 ||
    parsed?.code === '1' ||
    parsed?.code === 200 ||
    parsed?.msg === 'success';

  return {
    success: Boolean(isSuccess),
    orderReference,
    billCode: parsed?.data?.billCode || billCode,
    rawResponse: parsed,
  };
}

/**
 * Query Order Details from J&T Express Philippines Open API (`/api/order/getOrders`)
 * @param {string} orderReference - Order reference (txlogisticId)
 * @param {string} [billCode] - Optional waybill tracking number
 * @returns {Promise<Object>} Order details
 */
export async function getJtOrderDetails(orderReference, billCode = null) {
  if (!orderReference) {
    throw new Error('Order reference (txlogisticId) is required to query order details');
  }

  const config = getJtConfig();
  const internalDigest = generateJtInternalDigest(
    config.customerCode,
    config.password,
    config.privateKey
  );

  const bizContent = {
    customerCode: config.customerCode,
    digest: internalDigest,
    txlogisticId: orderReference,
  };

  if (billCode) {
    bizContent.billCode = billCode;
  }

  const jsonStr = JSON.stringify(bizContent);
  const digest = generateJtDigest(jsonStr, config.privateKey);
  const stamp = Date.now().toString();

  const formParams = new URLSearchParams();
  formParams.append('bizContent', jsonStr);
  formParams.append('digest', digest);
  formParams.append('timestamp', stamp);
  formParams.append('apiAccount', config.apiAccount);
  formParams.append('customerCode', config.customerCode);

  const res = await fetch(`${config.baseUrl}/api/order/getOrders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      apiAccount: config.apiAccount,
      digest,
      timestamp: stamp,
    },
    body: formParams.toString(),
  });

  const responseText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(responseText);
  } catch (e) {
    parsed = { text: responseText };
  }

  const isSuccess =
    parsed?.code === 1 ||
    parsed?.code === '1' ||
    parsed?.code === 200 ||
    parsed?.msg === 'success';

  return {
    success: Boolean(isSuccess),
    orderReference,
    data: parsed?.data,
    rawResponse: parsed,
  };
}

/**
 * Request official A6 waybill PDF from J&T Express Philippines Open API (`/api/order/printOrder`)
 * @param {string} billCode - Waybill tracking number (e.g. JT...)
 * @param {string} [orderReference] - Optional order reference (txlogisticId)
 * @returns {Promise<Object>} Waybill PDF URL and print data
 */
export async function printJtOrder(billCode, orderReference = null) {
  if (!billCode) {
    throw new Error('Waybill tracking number (billCode) is required to print order');
  }

  const config = getJtConfig();
  const internalDigest = generateJtInternalDigest(
    config.customerCode,
    config.password,
    config.privateKey
  );

  const bizContent = {
    customerCode: config.customerCode,
    digest: internalDigest,
    billCode,
  };

  if (orderReference) {
    bizContent.txlogisticId = orderReference;
  }

  const jsonStr = JSON.stringify(bizContent);
  const digest = generateJtDigest(jsonStr, config.privateKey);
  const stamp = Date.now().toString();

  const formParams = new URLSearchParams();
  formParams.append('bizContent', jsonStr);
  formParams.append('digest', digest);
  formParams.append('timestamp', stamp);
  formParams.append('apiAccount', config.apiAccount);
  formParams.append('customerCode', config.customerCode);

  const res = await fetch(`${config.baseUrl}/api/order/printOrder`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      apiAccount: config.apiAccount,
      digest,
      timestamp: stamp,
    },
    body: formParams.toString(),
  });

  const responseText = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(responseText);
  } catch (e) {
    parsed = { text: responseText };
  }

  const isSuccess =
    parsed?.code === 1 ||
    parsed?.code === '1' ||
    parsed?.code === 200 ||
    parsed?.msg === 'success';

  return {
    success: Boolean(isSuccess),
    billCode,
    waybillUrl: parsed?.data?.waybillUrl || null,
    base64EncodeContent: parsed?.data?.base64EncodeContent || null,
    rawResponse: parsed,
  };
}



