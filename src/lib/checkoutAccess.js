/**
 * Temporary Checkout Maintenance Gate for Live Production & J&T Express Testing.
 * When CHECKOUT_MAINTENANCE_ENABLED is true, only emails in CHECKOUT_ALLOWED_EMAILS
 * (plus optional comma-separated server env CHECKOUT_ALLOWED_EMAILS) can access checkout or place orders.
 * Set CHECKOUT_MAINTENANCE_ENABLED = false once live testing is complete to open checkout to all customers.
 */
export const CHECKOUT_MAINTENANCE_ENABLED = true;

export const CHECKOUT_ALLOWED_EMAILS = [
  'markjosephaballe1@gmail.com',
];

export const CHECKOUT_MAINTENANCE_TITLE = 'Checkout Temporarily Under Maintenance';

export const CHECKOUT_MAINTENANCE_MESSAGE =
  'Ordering is temporarily paused while our team completes final live courier and fulfillment checks. You can continue browsing our collection and saving items to your bag — checkout will be available shortly.';

/**
 * Checks whether a given email address is authorized to proceed to checkout.
 * @param {string|null|undefined} email
 * @param {string} [extraCommaSeparatedEmails='']
 * @returns {boolean}
 */
export function isEmailAllowedForCheckout(email, extraCommaSeparatedEmails = '') {
  if (!CHECKOUT_MAINTENANCE_ENABLED) return true;
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;

  const extra = String(extraCommaSeparatedEmails || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  const allowSet = new Set([
    ...CHECKOUT_ALLOWED_EMAILS.map((e) => e.trim().toLowerCase()),
    ...extra,
  ]);

  return allowSet.has(normalized);
}
