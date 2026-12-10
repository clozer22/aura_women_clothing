import crypto from 'crypto';
import { getSupabaseServerClient } from './_lib/supabaseServer.js';
import { ensureServerEnv } from './_lib/envHelper.js';
import { sendOutForDeliveryEmail } from './_lib/emailService.js';
import { generateJtDigest, mapJtScanToOrderStatus } from './_lib/jtExpress.js';

const DEFAULT_UAT_PRIVATE_KEY = '8e88c8477d4e4939859c560192fcafbc';

/**
 * Timing-safe J&T MD5+Base64 digest comparison against candidate keys & raw payload strings.
 */
function verifyJtWebhookDigest(incomingDigest, candidateContents, candidateKeys) {
  if (!incomingDigest) return false;
  const trimmedIncoming = String(incomingDigest).trim();
  if (!trimmedIncoming) return false;

  const incBuf = Buffer.from(trimmedIncoming, 'utf8');

  for (const key of candidateKeys) {
    if (!key) continue;
    for (const content of candidateContents) {
      if (typeof content !== 'string' || content.length === 0) continue;
      const computed = generateJtDigest(content, key);
      const expBuf = Buffer.from(computed, 'utf8');
      if (incBuf.length === expBuf.length && crypto.timingSafeEqual(incBuf, expBuf)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Standard J&T Express Open Platform (`Push tracking info`) acknowledgment payload.
 * J&T's Java gateway expects HTTP 200 with `{ code: "1", msg: "success", data: "SUCCESS" }`.
 */
function sendJtSuccess(res, debugPayload = null) {
  const payload = {
    code: '1',
    msg: 'success',
    data: 'SUCCESS',
  };
  if (debugPayload) {
    payload.debug = debugPayload;
  }
  return res.status(200).json(payload);
}

export default async function handler(req, res) {
  // CORS Preflight & Headers
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, apiAccount, digest, data-digest, data_digest, timestamp'
  );

  if (req.method === 'OPTIONS' || req.method === 'HEAD') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    return sendJtSuccess(res);
  }

  try {
    ensureServerEnv();

    const url = new URL(req.url || '/api/jt-webhook', 'http://localhost');
    const isDebug = url.searchParams.get('debug') === '1';

    // 1. Safely read request body without crashing on empty JSON pings from J&T Console "Save" validator
    let rawBody = null;
    try {
      rawBody = req.body;
    } catch (_) {
      rawBody = '';
    }

    if ((rawBody === undefined || rawBody === null) && req && !req.readableEnded && typeof req[Symbol.asyncIterator] === 'function') {
      try {
        const chunks = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        if (chunks.length > 0) {
          rawBody = Buffer.concat(chunks).toString('utf8');
        }
      } catch (_) {}
    }

    if (Buffer.isBuffer(rawBody)) {
      rawBody = rawBody.toString('utf8');
    }

    let body = {};
    let rawBizContentString = '';
    let rawBodyString = typeof rawBody === 'string' ? rawBody : '';

    if (typeof rawBody === 'string') {
      const trimmed = rawBody.trim();
      if (trimmed) {
        try {
          const parsedJson = JSON.parse(trimmed);
          body = parsedJson && typeof parsedJson === 'object' ? parsedJson : {};
          if (typeof body.bizContent === 'string') {
            rawBizContentString = body.bizContent;
          } else if (typeof body.logistics_interface === 'string') {
            rawBizContentString = body.logistics_interface;
          }
        } catch (_) {
          try {
            const params = new URLSearchParams(rawBody);
            body = Object.fromEntries(params.entries());
            rawBizContentString =
              params.get('bizContent') ||
              params.get('logistics_interface') ||
              '';
          } catch (__) {
            body = {};
          }
        }
      }
    } else if (rawBody && typeof rawBody === 'object') {
      body = rawBody;
      if (typeof body.bizContent === 'string') {
        rawBizContentString = body.bizContent;
      } else if (typeof body.logistics_interface === 'string') {
        rawBizContentString = body.logistics_interface;
      }
    }

    // 2. Cryptographic signature verification (supports J&T Open Platform v2 `digest` and v1 `data_digest`)
    const isTestMode = String(process.env.JT_EXPRESS_TEST_MODE ?? 'true').trim().toLowerCase() !== 'false';
    const configuredPrivateKey = (process.env.JT_EXPRESS_PRIVATE_KEY || '').trim();
    const webhookPrivateKey = (process.env.JT_EXPRESS_WEBHOOK_KEY || '').trim();

    const incomingDigest =
      req.headers?.['digest'] ||
      req.headers?.['data-digest'] ||
      req.headers?.['data_digest'] ||
      body?.digest ||
      body?.data_digest ||
      '';

    const candidateKeys = [
      configuredPrivateKey,
      webhookPrivateKey,
      ...(isTestMode ? [DEFAULT_UAT_PRIVATE_KEY] : []),
    ].filter(Boolean);

    const serializedBizFallback =
      body?.bizContent && typeof body.bizContent === 'object'
        ? JSON.stringify(body.bizContent)
        : '';
    const serializedBodyFallback =
      !rawBizContentString && !serializedBizFallback && body && Object.keys(body).length > 0
        ? JSON.stringify(body)
        : '';

    const candidateContents = [
      rawBizContentString,
      serializedBizFallback,
      rawBodyString,
      serializedBodyFallback,
    ].filter(Boolean);

    const hasValidSignature = verifyJtWebhookDigest(
      incomingDigest,
      candidateContents,
      candidateKeys
    );

    // 3. Extract parcel tracking trajectory events from all J&T Open Platform push schemas
    let parsedBiz = null;
    const rawBizSource = body?.bizContent ?? body?.logistics_interface ?? null;
    if (typeof rawBizSource === 'string') {
      try {
        parsedBiz = JSON.parse(rawBizSource);
      } catch (_) {
        parsedBiz = null;
      }
    } else if (rawBizSource && typeof rawBizSource === 'object') {
      parsedBiz = rawBizSource;
    }

    const extractItemsFromContainer = (container) => {
      if (!container) return [];
      if (Array.isArray(container)) {
        return container.flatMap((entry) => extractItemsFromContainer(entry));
      }
      if (typeof container !== 'object') return [];

      const parentBillCode =
        container.billCode ||
        container.billcode ||
        container.mailNo ||
        container.waybillNo ||
        container.tracking_number ||
        '';
      const parentTxId = container.txlogisticId || container.txlogisticid || '';

      if (Array.isArray(container.details)) {
        return container.details.map((d) => ({
          ...d,
          billCode: d.billCode || d.billcode || parentBillCode,
          txlogisticId: d.txlogisticId || d.txlogisticid || parentTxId,
        }));
      }
      if (Array.isArray(container.traces)) {
        return container.traces.map((d) => ({
          ...d,
          billCode: d.billCode || d.billcode || parentBillCode,
          txlogisticId: d.txlogisticId || d.txlogisticid || parentTxId,
        }));
      }
      if (Array.isArray(container.data)) {
        return extractItemsFromContainer(container.data);
      }
      if (parentBillCode) {
        return [container];
      }
      return [];
    };

    const rawTrackingList = parsedBiz
      ? extractItemsFromContainer(parsedBiz)
      : extractItemsFromContainer(body);

    // Group checkpoints per billCode and sort chronologically ascending so the latest scan wins
    const eventsByBillcode = new Map();
    for (const item of rawTrackingList) {
      const rawBill =
        item.billCode ||
        item.billcode ||
        item.mailNo ||
        item.waybillNo ||
        item.tracking_number ||
        '';
      const billcode = String(rawBill).trim().toUpperCase();
      if (!billcode) continue;

      if (!eventsByBillcode.has(billcode)) {
        eventsByBillcode.set(billcode, []);
      }
      eventsByBillcode.get(billcode).push(item);
    }

    const supabase = getSupabaseServerClient();
    const updatedOrders = [];

    if (supabase && eventsByBillcode.size > 0) {
      for (const [billcode, events] of eventsByBillcode.entries()) {
        // Sort ascending by scanTime so the last mapped event is guaranteed to be the newest scan
        const sortedEvents = [...events].sort((a, b) => {
          const ta = new Date(a.scanTime || a.acceptTime || a.time || 0).getTime();
          const tb = new Date(b.scanTime || b.acceptTime || b.time || 0).getTime();
          if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
          return ta - tb;
        });

        let chosenScanType = '';
        let chosenDesc = '';
        let newStatus = null;

        for (const item of sortedEvents) {
          const primaryScan = String(
            item.scanType || item.scanTypeName || item.status || item.scanTypeCode || ''
          )
            .trim()
            .toUpperCase();
          const codeFallback = String(item.scanTypeCode || '').trim().toUpperCase();
          const desc =
            item.desc ||
            item.reason ||
            item.description ||
            item.acceptStation ||
            item.scanNetworkName ||
            '';

          const mapped =
            mapJtScanToOrderStatus(primaryScan, desc) ||
            (codeFallback ? mapJtScanToOrderStatus(codeFallback, desc) : null);

          if (mapped) {
            newStatus = mapped;
            chosenScanType = primaryScan || codeFallback;
            chosenDesc = desc;
          }
        }

        if (!newStatus) continue;

        try {
          const { data: matchedOrders } = await supabase
            .from('orders')
            .select('*')
            .eq('tracking_number', billcode);

          // Dummy / test waybills from J&T Console "Save" validator or Postman connectivity check:
          // Acknowledge cleanly with HTTP 200 SUCCESS without mutating any database state.
          if (!matchedOrders || matchedOrders.length === 0) {
            updatedOrders.push({ billcode, newStatus, matched: false });
            continue;
          }

          // Enforce strict cryptographic digest before mutating any real order in Production
          if (!isTestMode && !hasValidSignature) {
            console.warn(`[J&T Webhook] Rejected unsigned/invalid signature push for live order waybill ${billcode}.`);
            return res.status(401).json({
              code: '0',
              msg: 'Invalid signature digest',
              data: 'FAIL',
            });
          }

          if (isTestMode && incomingDigest && !hasValidSignature) {
            console.warn(`[J&T Webhook UAT] Digest mismatch tolerated in test mode for waybill ${billcode}.`);
          }

          const updatePayload = {
            status: newStatus,
            shipment_status: newStatus,
            courier_last_scan: chosenScanType,
            courier_last_description: chosenDesc,
            updated_at: new Date().toISOString(),
          };

          const paymentStatus = newStatus === 'DELIVERED' ? 'PAID' : null;

          try {
            await supabase.rpc('sync_order_by_tracking', {
              p_tracking_number: billcode,
              p_status: newStatus,
              p_payment_status: paymentStatus,
            });
          } catch (_) {}

          for (const ord of matchedOrders) {
            // Restore inventory if courier pushed CANCELLED or RETURNED and stock is still deducted
            if (
              (newStatus === 'CANCELLED' || newStatus === 'RETURNED') &&
              ord.inventory_deducted !== false &&
              Array.isArray(ord.items)
            ) {
              try {
                await supabase.rpc('restore_product_inventory', { p_items: ord.items });
              } catch (_) {}
            }

            let payload = ord.shipment_payload || {};
            let emailSent = false;

            if (newStatus === 'TO_DELIVER' && !payload.out_for_delivery_notified_at) {
              try {
                const emailRes = await sendOutForDeliveryEmail(ord);
                if (emailRes.success && !emailRes.skipped) {
                  emailSent = true;
                  payload = {
                    ...payload,
                    out_for_delivery_notified_at: new Date().toISOString(),
                    out_for_delivery_recipient: ord.customer_email,
                  };
                }
              } catch (emErr) {
                console.error('[J&T Webhook] Delivery email failed:', emErr.message);
              }
            }

            const auditEntry = {
              name: 'J&T Express Push Webhook',
              email: 'api@jtexpress.ph',
              role: 'System / Logistics',
              action: `J&T Express scan "${chosenScanType}" updated order status to ${newStatus}${chosenDesc ? ` (${chosenDesc})` : ''}`,
              timestamp: new Date().toISOString(),
            };
            const existingAudit = Array.isArray(ord.audit_trail) ? ord.audit_trail : [];

            const isCodOrder = (ord.payment_method || '').toUpperCase() === 'COD';
            const fullUpdate = {
              ...updatePayload,
              shipment_payload: payload,
              audit_trail: [auditEntry, ...existingAudit].slice(0, 50),
              last_touched_by: auditEntry,
              ...(newStatus === 'CANCELLED' || newStatus === 'RETURNED'
                ? { inventory_deducted: false }
                : {}),
              ...(isCodOrder && newStatus === 'DELIVERED'
                ? { payment_status: 'PAID' }
                : isCodOrder && newStatus === 'CANCELLED'
                ? { payment_status: 'CANCELLED' }
                : {}),
            };

            await supabase.from('orders').update(fullUpdate).eq('id', ord.id);
            updatedOrders.push({
              billcode,
              newStatus,
              matched: true,
              reference: ord.order_reference,
              emailNotified: emailSent,
            });
          }
        } catch (upErr) {
          console.error('[J&T Webhook] Update error:', upErr.message);
          updatedOrders.push({ billcode, newStatus, error: upErr.message });
        }
      }
    }

    return sendJtSuccess(
      res,
      isDebug
        ? {
            signatureVerified: hasValidSignature,
            updatedCount: updatedOrders.length,
            orders: updatedOrders,
          }
        : null
    );
  } catch (err) {
    console.error('J&T Webhook error:', err);
    return sendJtSuccess(res);
  }
}
