/**
 * PagBank (PagSeguro) Checkout API — Family Plan (Brazil).
 * Hosted checkout: POST /checkouts, GET /checkouts/{id}.
 *
 * PagBank is Brazil only, so it charges BRL from the ONE price list (config/familyPlanPricing.js, via
 * familyPlanPricing.service.js), 1 to 4 children, for one year, in one of two ways (paymentPlan):
 *   upfront      - the annual price, in one payment (card or PIX)
 *   installments - 12 x the table's monthly amount, split on the card by PagBank (card only, no interest added)
 * The amount is sent with every checkout; nothing is created on PagBank's side.
 * There is no activity box any more: nothing is added on top of the plan price.
 */

const crypto = require('crypto');
const axios = require('axios');
const pricing = require('./familyPlanPricing.service');
const logger = require('../config/logger');
const {
  PAGSEGURO_API_BASE,
  PAGSEGURO_ACCESS_TOKEN,
  SOFT_DESCRIPTOR,
  isPagseguroConfigured,
  getWebhookBaseUrl,
  getSaleAppBaseUrl,
} = require('../config/pagseguro');

const MIN_CHILDREN = pricing.MIN_CHILDREN;
const MAX_CHILDREN = pricing.MAX_CHILDREN;

/**
 * 1 to 4 children, as a whole number. Anything else is refused (a 400), never rounded into a plan.
 * @throws {FamilyPlanPricingError}
 */
function normalizeChildCount(childCount) {
  return pricing.normalizeChildCount(childCount);
}

// ACTIVITY BOX ADD-ON: SWITCHED OFF (the client no longer sells it). The code is kept here, commented out,
// so it can be switched on again. See docs/ACTIVITY_BOX_DISABLED.md for every place and how to re-enable it.
// The box price lived in config/pagseguroFamilyPlanPrices.json as `boxAmountCentsPerChild: 29700` (R$297 per child, in centavos).
//
// function getBoxAmountCents(childCount) {
//   const count = normalizeChildCount(childCount);
//   const perChild = 29700; // R$297 per child, in centavos (was boxAmountCentsPerChild in the old price file)
//   return perChild * count;
// }

const PAYMENT_PLANS = ['upfront', 'installments'];

/**
 * Nothing sent means up front. Anything else that is not a known plan is refused: it must never be guessed.
 * @throws {FamilyPlanPricingError}
 */
function normalizePaymentPlan(paymentPlan) {
  if (paymentPlan === undefined || paymentPlan === null || paymentPlan === '') return 'upfront';
  if (!PAYMENT_PLANS.includes(paymentPlan)) {
    throw new pricing.FamilyPlanPricingError('INVALID_PAYMENT_PLAN', 'paymentPlan must be "upfront" or "installments".');
  }
  return paymentPlan;
}

/** What the whole family pays for the year, in centavos. */
function getPlanAmountCents(childCount, paymentPlan) {
  const count = normalizeChildCount(childCount);
  return normalizePaymentPlan(paymentPlan) === 'installments'
    ? pricing.getInstallmentTotalCents('BRL', count)
    : pricing.getAnnualCents('BRL', count);
}

/**
 * Build PagBank line items (amounts in centavos): exactly one line, the plan, nothing added on top.
 * @returns {{ items: object[], totalCents: number }}
 */
function buildCheckoutLineItems(childCount, options) {
  const count = normalizeChildCount(childCount);
  const planCents = getPlanAmountCents(count, options?.paymentPlan);
  const childWord = count === 1 ? 'child' : 'children';

  const items = [
    {
      reference_id: `family-plan-${count}`,
      name: `Rise Up Kids Family Plan (${count} ${childWord})`,
      quantity: 1,
      unit_amount: planCents,
    },
  ];

  // ACTIVITY BOX ADD-ON: SWITCHED OFF (the client no longer sells it). The code is kept here, commented out,
// so it can be switched on again. See docs/ACTIVITY_BOX_DISABLED.md for every place and how to re-enable it.
  // To re-enable: take `addBox = false` as the second parameter of this function and use `let totalCents = planCents;`
  // instead of returning planCents directly:
  //
  //   if (addBox) {
  //     const boxCents = getBoxAmountCents(count);
  //     items.push({
  //       reference_id: `activity-box-${count}`,
  //       name: `Family Plan – Activity Box (${count} box${count > 1 ? 'es' : ''})`,
  //       quantity: 1,
  //       unit_amount: boxCents,
  //     });
  //     totalCents += boxCents;
  //   }
  return { items, totalCents: planCents };
}

/** Strip non-digits from CPF/CNPJ. */
function normalizeTaxId(value) {
  return String(value || '').replace(/\D/g, '');
}

/**
 * Basic CPF validation (11 digits + check digits).
 * @param {string} cpf - digits only
 */
function isValidCpf(cpf) {
  if (!cpf || cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += parseInt(cpf[i], 10) * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  if (d1 !== parseInt(cpf[9], 10)) return false;

  sum = 0;
  for (let i = 0; i < 10; i += 1) sum += parseInt(cpf[i], 10) * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  return d2 === parseInt(cpf[10], 10);
}

/**
 * Normalize BR mobile phone for PagBank (area 2 digits, number 9 digits starting with 9).
 */
function normalizeBrazilPhone(phone) {
  const area = String(phone?.area || '').replace(/\D/g, '').slice(0, 2);
  let number = String(phone?.number || '').replace(/\D/g, '');
  if (number.length === 11 && number.startsWith('9', 1)) {
    number = number.slice(2);
  }
  if (number.length === 10) {
    number = number.slice(1);
  }
  number = number.slice(0, 9);
  if (area.length !== 2 || number.length !== 9 || number[0] !== '9') {
    return null;
  }
  return { country: '+55', area, number };
}

function splitCustomerName(fullName) {
  const trimmed = String(fullName || '').trim();
  if (!trimmed) return 'Cliente Rise Up Kids';
  return trimmed;
}

function describeAxiosError(err) {
  if (!err || typeof err !== 'object') return String(err);
  const status = err.response?.status;
  const data = err.response?.data;
  const parts = [];
  if (status) parts.push('HTTP ' + status);
  if (err.message) parts.push(err.message);
  if (data?.error_messages?.length) {
    parts.push(
      data.error_messages
        .map((e) => `${e.code || 'error'}:${e.parameter_name || ''}:${e.description || ''}`)
        .join('; ')
    );
  } else if (data) {
    parts.push(JSON.stringify(data));
  }
  return parts.join(' | ');
}

/** PagBank requires public HTTPS redirect/notification URLs (no localhost). */
function isValidPagbankPublicHttpsUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function resolvePagbankRedirectUrls(successUrl, cancelUrl) {
  const saleBase = getSaleAppBaseUrl();
  const defaultSuccess = `${saleBase}/checkout/success?provider=pagseguro`;
  const defaultCancel = `${saleBase}/checkout/register`;

  return {
    successUrl: isValidPagbankPublicHttpsUrl(successUrl) ? successUrl.trim() : defaultSuccess,
    cancelUrl: isValidPagbankPublicHttpsUrl(cancelUrl) ? cancelUrl.trim() : defaultCancel,
  };
}

function mapPagbankErrorToClientMessage(err) {
  const messages = err.response?.data?.error_messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return 'Unable to create PagBank checkout. Please try again.';
  }
  const first = messages[0];
  if (first.code === 'allowlist_access_required') {
    return 'PagBank checkout is not enabled for this account yet. Please contact support.';
  }
  if (first.parameter_name === 'customer.tax_id' || first.code === 'invalid_format') {
    return 'Invalid CPF. Please check your tax ID and try again.';
  }
  if (
    first.parameter_name === 'redirect_url' ||
    first.parameter_name === 'return_url' ||
    first.parameter_name === 'notification_urls'
  ) {
    return 'Checkout redirect URLs must be public HTTPS (not localhost). Use staging sale URL or deploy.';
  }
  return first.description || 'Invalid checkout data. Please review your information.';
}

function getAuthHeaders() {
  return {
    Authorization: `Bearer ${PAGSEGURO_ACCESS_TOKEN}`,
    'Content-Type': 'application/json',
    accept: 'application/json',
    'x-api-version': '4.0',
  };
}

function extractPayUrl(links) {
  if (!Array.isArray(links)) return null;
  const pay = links.find((l) => String(l.rel).toUpperCase() === 'PAY');
  return pay?.href || null;
}

/**
 * Public config for sale app (no secrets).
 */
function getPagseguroConfig() {
  return {
    enabled: isPagseguroConfigured(),
    region: 'br',
    currency: pricing.resolveCurrency('br'),
    minChildren: MIN_CHILDREN,
    maxChildren: MAX_CHILDREN,
    installmentsLimit: pricing.MONTHLY_PAYMENTS,
    interestFreeInstallments: pricing.MONTHLY_PAYMENTS,
    paymentMethods: ['CREDIT_CARD', 'PIX'],
  };
}

/**
 * Build API payload for POST /checkouts.
 */
function buildCheckoutPayload({
  referenceId,
  user,
  taxId,
  phone,
  childCount,
  successUrl,
  cancelUrl,
  termsVersion,
  paymentPlan,
}) {
  const cpf = normalizeTaxId(taxId);
  if (!isValidCpf(cpf)) {
    throw new Error('Invalid CPF. Provide an 11-digit valid tax ID.');
  }

  const normalizedPhone = normalizeBrazilPhone(phone);
  if (!normalizedPhone) {
    throw new Error(
      'Invalid phone. Use Brazilian mobile: area (DDD) and 9-digit number starting with 9.'
    );
  }

  const plan = normalizePaymentPlan(paymentPlan);
  const { items } = buildCheckoutLineItems(childCount, { paymentPlan: plan });
  // PagBank cannot force an exact number: in installments the customer picks up to 12, none with interest.
  // Up front is one payment, otherwise the cheaper price could be split too.
  const inInstallments = plan === 'installments';
  const cardOptions = inInstallments
    ? [
        { option: 'INSTALLMENTS_LIMIT', value: String(pricing.MONTHLY_PAYMENTS) },
        { option: 'INTEREST_FREE_INSTALLMENTS', value: String(pricing.MONTHLY_PAYMENTS) },
      ]
    : [{ option: 'INSTALLMENTS_LIMIT', value: '1' }];
  const webhookBase = getWebhookBaseUrl();
  const { successUrl: finalSuccessUrl, cancelUrl: finalCancelUrl } = resolvePagbankRedirectUrls(
    successUrl,
    cancelUrl
  );
  const finalReturnUrl = finalCancelUrl;

  return {
    reference_id: referenceId,
    customer_modifiable: false,
    customer: {
      name: splitCustomerName(user.name),
      email: user.email,
      tax_id: cpf,
      phone: normalizedPhone,
    },
    items,
    // PIX pays everything at once, so it is only offered up front
    payment_methods: inInstallments ? [{ type: 'CREDIT_CARD' }] : [{ type: 'CREDIT_CARD' }, { type: 'PIX' }],
    payment_methods_configs: [{ type: 'CREDIT_CARD', config_options: cardOptions }],
    soft_descriptor: SOFT_DESCRIPTOR,
    redirect_url: finalSuccessUrl,
    return_url: finalReturnUrl,
    notification_urls: [`${webhookBase}/api/pagseguro/webhooks/checkout`],
    payment_notification_urls: [`${webhookBase}/api/pagseguro/webhooks/payment`],
  };
}

/**
 * Create PagBank checkout session.
 * @returns {Promise<{ referenceId, checkoutId, payUrl, amountCents, expiresAt? }>}
 */
function generateReferenceId() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 32);
}

async function createPagbankCheckout({
  referenceId,
  user,
  childCount,
  taxId,
  phone,
  successUrl,
  cancelUrl,
  termsVersion,
  paymentPlan,
}) {
  // What the customer sent is checked first, so a bad child count is a 400 whatever the server's own set-up is
  const count = normalizeChildCount(childCount);
  const { totalCents } = buildCheckoutLineItems(count, { paymentPlan });

  if (!isPagseguroConfigured()) {
    throw new Error('PagBank is not configured. Set PAGSEGURO_ACCESS_TOKEN.');
  }
  const finalReferenceId = referenceId || generateReferenceId();

  const payload = buildCheckoutPayload({
    referenceId: finalReferenceId,
    user,
    taxId,
    phone,
    childCount: count,
    successUrl,
    cancelUrl,
    termsVersion,
    paymentPlan,
  });

  try {
    const res = await axios.post(`${PAGSEGURO_API_BASE}/checkouts`, payload, {
      headers: getAuthHeaders(),
      timeout: 20000,
    });

    const data = res.data || {};
    const checkoutId = data.id;
    const payUrl = extractPayUrl(data.links);

    if (!checkoutId || !payUrl) {
      throw new Error('PagBank response missing checkout id or PAY link.');
    }

    return {
      referenceId: finalReferenceId,
      checkoutId,
      payUrl,
      amountCents: totalCents,
      expirationDate: data.expiration_date || null,
      status: data.status || 'ACTIVE',
    };
  } catch (err) {
    const clientMsg = mapPagbankErrorToClientMessage(err);
    const detail = describeAxiosError(err);
    const error = new Error(clientMsg);
    error.statusCode = err.response?.status === 400 ? 400 : 502;
    error.internalDetail = detail;
    throw error;
  }
}

/** Charge statuses that mean the customer completed payment (PagBank Charge object). */
const SUCCESSFUL_CHARGE_STATUSES = new Set(['PAID', 'AUTHORIZED']);

/**
 * Normalize charge/payment entries from GET /checkouts/{id} (PagBank may use charges and/or payments).
 * @param {object} apiCheckout
 * @returns {Array<{ id?: string, status?: string }>}
 */
function extractCheckoutCharges(apiCheckout) {
  const list = [];
  if (Array.isArray(apiCheckout?.charges)) {
    list.push(...apiCheckout.charges);
  }
  if (Array.isArray(apiCheckout?.payments)) {
    for (const payment of apiCheckout.payments) {
      if (payment?.id && payment?.status) {
        list.push(payment);
      } else if (payment?.charge?.id) {
        list.push(payment.charge);
      }
    }
  }
  return list;
}

function findSuccessfulCharge(charges) {
  return charges.find((c) => SUCCESSFUL_CHARGE_STATUSES.has(String(c.status || '').toUpperCase()));
}

/**
 * Map PagBank charge/checkout statuses to our PagSeguroCheckout status.
 * @param {object} apiCheckout - GET /checkouts/{id} response
 * @returns {{ status: string, chargeIds: string[], paidChargeId?: string }}
 */
function analyzeCheckoutPayment(apiCheckout) {
  const checkoutStatus = String(apiCheckout?.status || '').toUpperCase();
  if (checkoutStatus === 'EXPIRED') {
    return { status: 'expired', chargeIds: [] };
  }

  const charges = extractCheckoutCharges(apiCheckout);
  const chargeIds = charges.map((c) => c.id).filter(Boolean);
  const statuses = charges.map((c) => String(c.status || '').toUpperCase());

  const successful = findSuccessfulCharge(charges);
  if (successful) {
    return { status: 'paid', chargeIds, paidChargeId: successful.id };
  }

  if (statuses.includes('IN_ANALYSIS')) {
    return { status: 'in_analysis', chargeIds };
  }
  if (statuses.includes('WAITING')) {
    return { status: 'waiting', chargeIds };
  }
  if (statuses.includes('DECLINED')) {
    return { status: 'declined', chargeIds };
  }
  if (statuses.includes('CANCELED')) {
    return { status: 'canceled', chargeIds };
  }

  if (checkoutStatus === 'INACTIVE') {
    return { status: 'pending', chargeIds };
  }

  return { status: 'pending', chargeIds };
}

/**
 * Extract checkout id from charge links or related fields.
 * @param {object} charge
 */
function extractCheckoutIdFromCharge(charge) {
  for (const link of charge?.links || []) {
    const href = link.href || '';
    const match = href.match(/checkouts\/(CHEC_[^/?]+)/i);
    if (match) return match[1];
  }
  return null;
}

/**
 * Retrieve a charge from PagBank (payment webhooks may send CHAR_ id only).
 */
async function getPagbankCharge(chargeId) {
  if (!isPagseguroConfigured()) {
    throw new Error('PagBank is not configured.');
  }
  try {
    const res = await axios.get(
      `${PAGSEGURO_API_BASE}/charges/${encodeURIComponent(chargeId)}`,
      { headers: getAuthHeaders(), timeout: 20000 }
    );
    return res.data;
  } catch (err) {
    throw new Error('PagBank getCharge failed: ' + describeAxiosError(err));
  }
}

/**
 * Retrieve checkout from PagBank (verification).
 */
async function getPagbankCheckout(checkoutId) {
  if (!isPagseguroConfigured()) {
    throw new Error('PagBank is not configured. Set PAGSEGURO_ACCESS_TOKEN.');
  }
  if (!checkoutId || typeof checkoutId !== 'string') {
    throw new Error('checkoutId is required.');
  }

  try {
    const res = await axios.get(
      `${PAGSEGURO_API_BASE}/checkouts/${encodeURIComponent(checkoutId)}`,
      {
        headers: getAuthHeaders(),
        timeout: 20000,
      }
    );
    return res.data;
  } catch (err) {
    if (err.response?.status === 404) {
      const notFound = new Error('Checkout not found.');
      notFound.statusCode = 404;
      throw notFound;
    }
    throw new Error('PagBank getCheckout failed: ' + describeAxiosError(err));
  }
}

/**
 * Normalize GET /orders?reference_id= response (list or single order).
 * @param {object} data
 * @returns {object[]}
 */
function extractOrdersFromListResponse(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.orders)) return data.orders;
  if (data.id && String(data.id).startsWith('ORDE_')) return [data];
  return [];
}

/**
 * List orders by our checkout reference_id (payment may live on ORDE_, not CHEC_ GET).
 */
async function getPagbankOrdersByReferenceId(referenceId) {
  if (!isPagseguroConfigured()) {
    throw new Error('PagBank is not configured.');
  }
  if (!referenceId || typeof referenceId !== 'string') {
    throw new Error('referenceId is required.');
  }

  try {
    const res = await axios.get(`${PAGSEGURO_API_BASE}/orders`, {
      headers: getAuthHeaders(),
      timeout: 20000,
      params: { reference_id: referenceId.trim() },
    });
    return res.data;
  } catch (err) {
    if (err.response?.status === 404) {
      return { orders: [] };
    }
    throw new Error('PagBank listOrders failed: ' + describeAxiosError(err));
  }
}

function pushTrace(trace, entry) {
  if (Array.isArray(trace)) {
    trace.push({ at: new Date().toISOString(), ...entry });
  }
}

async function tryResolvePaidFromChargeIds(chargeIds, trace) {
  const idsToTry = [...new Set((chargeIds || []).filter((id) => id && String(id).startsWith('CHAR_')))];
  pushTrace(trace, { step: 'get_charges_by_id', chargeIds: idsToTry });

  for (const chargeId of idsToTry) {
    try {
      const charge = await getPagbankCharge(chargeId);
      const chargeStatus = String(charge.status || '').toUpperCase();
      pushTrace(trace, {
        step: 'get_charge',
        chargeId,
        ok: true,
        status: charge.status,
        reference_id: charge.reference_id || null,
      });
      if (SUCCESSFUL_CHARGE_STATUSES.has(chargeStatus)) {
        return {
          status: 'paid',
          chargeIds: idsToTry,
          paidChargeId: charge.id,
        };
      }
    } catch (err) {
      pushTrace(trace, { step: 'get_charge', chargeId, ok: false, error: err.message });
      logger.warn('[PagSeguro] getCharge fallback failed for %s: %s', chargeId, err.message);
    }
  }
  return null;
}

/**
 * Retrieve order from PagBank (payment webhooks often send ORDE_ id).
 */
async function getPagbankOrder(orderId) {
  if (!isPagseguroConfigured()) {
    throw new Error('PagBank is not configured.');
  }
  try {
    const res = await axios.get(
      `${PAGSEGURO_API_BASE}/orders/${encodeURIComponent(orderId)}`,
      { headers: getAuthHeaders(), timeout: 20000 }
    );
    return res.data;
  } catch (err) {
    throw new Error('PagBank getOrder failed: ' + describeAxiosError(err));
  }
}

/**
 * List charges by reference_id (works after payment in many sandbox accounts).
 */
async function getPagbankChargesByReferenceId(referenceId) {
  if (!referenceId) return { charges: [] };
  try {
    const res = await axios.get(`${PAGSEGURO_API_BASE}/charges`, {
      headers: getAuthHeaders(),
      timeout: 20000,
      params: { reference_id: referenceId.trim() },
    });
    return res.data;
  } catch (err) {
    if (err.response?.status === 404) {
      return { charges: [] };
    }
    throw new Error('PagBank listCharges failed: ' + describeAxiosError(err));
  }
}

function extractChargesFromListResponse(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.charges)) return data.charges;
  if (data.id && String(data.id).startsWith('CHAR_')) return [data];
  return [];
}

/**
 * Resolve payment status from checkout payload and optional stored charge ids.
 * @param {object} apiCheckout
 * @param {{ storedChargeIds?: string[], referenceId?: string, trace?: object[] }} [options]
 * @returns {Promise<{ status: string, chargeIds: string[], paidChargeId?: string, ordersLookup?: object }>}
 */
async function resolveCheckoutPaymentStatus(apiCheckout, options = {}) {
  const trace = options.trace;
  let ordersLookup = null;

  let analysis = analyzeCheckoutPayment(apiCheckout);
  pushTrace(trace, {
    step: 'analyze_checkout',
    checkoutStatus: apiCheckout?.status,
    resultStatus: analysis.status,
    chargeIds: analysis.chargeIds,
  });

  if (analysis.status === 'paid') {
    return { ...analysis, ordersLookup };
  }

  let chargeIds = [
    ...new Set([...(analysis.chargeIds || []), ...(options.storedChargeIds || [])]),
  ];

  const paidFromCharges = await tryResolvePaidFromChargeIds(chargeIds, trace);
  if (paidFromCharges) {
    return { ...paidFromCharges, ordersLookup };
  }

  const referenceId = options.referenceId || apiCheckout?.reference_id;
  if (referenceId) {
    try {
      const ordersData = await getPagbankOrdersByReferenceId(referenceId);
      const orders = extractOrdersFromListResponse(ordersData);
      ordersLookup = {
        referenceId,
        orderCount: orders.length,
        orders: orders.map((order) => ({
          id: order.id,
          status: order.status,
          charges: extractCheckoutCharges(order).map((c) => ({ id: c.id, status: c.status })),
        })),
      };
      pushTrace(trace, { step: 'list_orders_by_reference_id', ok: true, ...ordersLookup });

      for (const order of orders) {
        const orderAnalysis = analyzeCheckoutPayment(order);
        chargeIds = [...new Set([...chargeIds, ...(orderAnalysis.chargeIds || [])])];

        if (orderAnalysis.status === 'paid') {
          return {
            status: 'paid',
            chargeIds,
            paidChargeId: orderAnalysis.paidChargeId,
            ordersLookup,
          };
        }
      }

      const paidFromOrders = await tryResolvePaidFromChargeIds(chargeIds, trace);
      if (paidFromOrders) {
        return { ...paidFromOrders, ordersLookup };
      }

      analysis = { ...analysis, chargeIds };
    } catch (err) {
      ordersLookup = { referenceId, error: err.message };
      pushTrace(trace, {
        step: 'list_orders_by_reference_id',
        ok: false,
        referenceId,
        error: err.message,
      });
      logger.warn(
        '[PagSeguro] orders by reference_id failed for %s: %s',
        referenceId,
        err.message
      );
    }

    try {
      const chargesData = await getPagbankChargesByReferenceId(referenceId);
      const listedCharges = extractChargesFromListResponse(chargesData);
      pushTrace(trace, {
        step: 'list_charges_by_reference_id',
        ok: true,
        chargeCount: listedCharges.length,
        charges: listedCharges.map((c) => ({ id: c.id, status: c.status })),
      });

      for (const charge of listedCharges) {
        if (charge.id) chargeIds.push(charge.id);
        const chargeStatus = String(charge.status || '').toUpperCase();
        if (SUCCESSFUL_CHARGE_STATUSES.has(chargeStatus)) {
          return {
            status: 'paid',
            chargeIds: [...new Set(chargeIds)],
            paidChargeId: charge.id,
            ordersLookup,
          };
        }
      }

      const paidFromListed = await tryResolvePaidFromChargeIds(chargeIds, trace);
      if (paidFromListed) {
        return { ...paidFromListed, ordersLookup };
      }

      analysis = { ...analysis, chargeIds: [...new Set(chargeIds)] };
    } catch (err) {
      pushTrace(trace, {
        step: 'list_charges_by_reference_id',
        ok: false,
        referenceId,
        error: err.message,
      });
    }
  }

  return { ...analysis, ordersLookup };
}

module.exports = {
  MIN_CHILDREN,
  MAX_CHILDREN,
  normalizeChildCount,
  getPlanAmountCents,
  buildCheckoutLineItems,
  normalizeTaxId,
  isValidCpf,
  normalizeBrazilPhone,
  getPagseguroConfig,
  buildCheckoutPayload,
  generateReferenceId,
  createPagbankCheckout,
  getPagbankCheckout,
  getPagbankCharge,
  getPagbankOrder,
  getPagbankOrdersByReferenceId,
  getPagbankChargesByReferenceId,
  extractOrdersFromListResponse,
  extractChargesFromListResponse,
  analyzeCheckoutPayment,
  resolveCheckoutPaymentStatus,
  extractCheckoutCharges,
  extractCheckoutIdFromCharge,
  extractPayUrl,
  describeAxiosError,
  isPagseguroConfigured,
  isValidPagbankPublicHttpsUrl,
  resolvePagbankRedirectUrls,
};
