/**
 * WhatsApp number check for the sales-site forms (parent invitation and schools).
 *
 * It does not need a text-message code: it checks that the number is a real number in the country its country code
 * names (the right length, and an area code / prefix that exists there) and turns it into one standard form, E.164
 * (`+5511987654321`), which is the form WhatsApp links need. It cannot tell whether that number actually has WhatsApp.
 * Only WhatsApp itself (or a code sent to the phone) can say that.
 *
 * A number written without "+" is read in the country the page language suggests (pt -> Brazil, en -> United States).
 * Spanish has no single country, so a Spanish-language number needs its "+" country code, or it is read as an
 * international number that is only missing the "+" (e.g. 34612345678).
 */
const { parsePhoneNumberFromString, validatePhoneNumberLength } = require('libphonenumber-js/max');

const DEFAULT_COUNTRY_BY_LANGUAGE = { pt: 'BR', en: 'US' };

const REASONS = {
  EMPTY: 'empty',
  MISSING_COUNTRY_CODE: 'missing_country_code',
  INVALID_COUNTRY_CODE: 'invalid_country_code',
  TOO_SHORT: 'too_short',
  TOO_LONG: 'too_long',
  INVALID_NUMBER: 'invalid_number',
};

const MESSAGES = {
  [REASONS.EMPTY]: 'A WhatsApp number is required.',
  [REASONS.MISSING_COUNTRY_CODE]: 'Please include the country code, for example +1 415 555 2671 or +55 11 98765-4321.',
  [REASONS.INVALID_COUNTRY_CODE]: 'That country code does not exist. Please check the number, including the + and the country code.',
  [REASONS.TOO_SHORT]: 'That WhatsApp number is too short. Please check it, including the country code.',
  [REASONS.TOO_LONG]: 'That WhatsApp number is too long. Please check it, including the country code.',
  [REASONS.INVALID_NUMBER]: 'That does not look like a valid WhatsApp number. Please check the country code, area code and digits.',
};

const fail = (reason) => ({
  valid: false,
  e164: null,
  display: null,
  country: null,
  lineType: null,
  reason,
  message: MESSAGES[reason],
});

/** "0055 11 ..." / "011 ..." style international prefix (00) -> "+". Anything else is left as typed. */
function withPlus(text) {
  return /^00[1-9]/.test(text) ? `+${text.slice(2)}` : text;
}

function ok(parsed) {
  return {
    valid: true,
    e164: parsed.number,
    display: parsed.formatInternational(),
    country: parsed.country || null,
    lineType: parsed.getType() || null,
    reason: null,
    message: null,
  };
}

/** The most useful single reason for a number that did not validate. */
function reasonFor(text, defaultCountry) {
  const length = validatePhoneNumberLength(text, defaultCountry);
  if (length === 'INVALID_COUNTRY') return REASONS.INVALID_COUNTRY_CODE;
  if (length === 'TOO_SHORT') return REASONS.TOO_SHORT;
  if (length === 'TOO_LONG') return REASONS.TOO_LONG;
  return REASONS.INVALID_NUMBER;
}

/**
 * @param {*} raw - what the person typed
 * @param {{ language?: string }} [options] - page language (pt | en | es), used only to read a number that has no "+"
 * @returns {{ valid: boolean, e164: string|null, display: string|null, country: string|null,
 *             lineType: string|null, reason: string|null, message: string|null }}
 */
function parseWhatsAppNumber(raw, { language } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return fail(REASONS.EMPTY);

  const text = withPlus(raw.trim());
  // Letters or an extension ("ext 5") mean it is not a phone number someone can open a WhatsApp chat with.
  if (/[A-Za-z]/.test(text)) return fail(REASONS.INVALID_NUMBER);

  const defaultCountry = DEFAULT_COUNTRY_BY_LANGUAGE[String(language || '').trim().toLowerCase()];

  if (text.startsWith('+')) {
    const parsed = parsePhoneNumberFromString(text);
    if (parsed && parsed.isValid()) return ok(parsed);
    return fail(reasonFor(text));
  }

  // No "+": read it in the country the language suggests...
  if (defaultCountry) {
    const local = parsePhoneNumberFromString(text, defaultCountry);
    if (local && local.isValid()) return ok(local);
  }
  // ...or as an international number that only forgot its "+" (e.g. 5511987654321, 34612345678).
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 8) {
    const international = parsePhoneNumberFromString(`+${digits}`);
    if (international && international.isValid()) return ok(international);
  }

  if (!defaultCountry) return fail(REASONS.MISSING_COUNTRY_CODE);
  return fail(reasonFor(text, defaultCountry));
}

module.exports = { parseWhatsAppNumber, WHATSAPP_REASONS: REASONS };
