/**
 * WhatsApp number check: a real number in the country its country code names, turned into one standard form.
 * Includes the number a client could not message ("The phone number +12982322732 isn't on WhatsApp").
 */
const { parseWhatsAppNumber } = require('../utils/whatsappNumber');
const { buildWhatsAppLink, normalizeWhatsAppPhone } = require('../services/whatsappLinkService');

describe('parseWhatsAppNumber', () => {
  it('refuses the number WhatsApp said was not on WhatsApp: +1 298 is not an existing US area code', () => {
    const result = parseWhatsAppNumber('+12982322732', { language: 'en' });

    expect(result.valid).toBe(false);
    expect(result.e164).toBeNull();
    expect(result.reason).toBe('invalid_number');
    expect(result.message).toMatch(/country code, area code and digits/);
  });

  it.each([
    ['+55 11 98765-4321', 'pt', '+5511987654321', 'BR'],
    ['+1 415 555 2671', 'en', '+14155552671', 'US'],
    ['+34 612 345 678', 'es', '+34612345678', 'ES'],
    ['+351 912 345 678', 'pt', '+351912345678', 'PT'],
    ['  +55 (11) 98765-4321  ', 'en', '+5511987654321', 'BR'],
  ])('accepts %s and writes it as %s', (typed, language, e164, country) => {
    const result = parseWhatsAppNumber(typed, { language });

    expect(result.valid).toBe(true);
    expect(result.e164).toBe(e164);
    expect(result.country).toBe(country);
  });

  it('reads a number without "+" in the country the language suggests (pt -> Brazil, en -> United States)', () => {
    expect(parseWhatsAppNumber('11 98765-4321', { language: 'pt' }).e164).toBe('+5511987654321');
    expect(parseWhatsAppNumber('(415) 555-2671', { language: 'en' }).e164).toBe('+14155552671');
    expect(parseWhatsAppNumber('1 415 555 2671', { language: 'en' }).e164).toBe('+14155552671');
  });

  it('reads a number that only forgot its "+", and a leading 00', () => {
    expect(parseWhatsAppNumber('5511987654321', { language: 'pt' }).e164).toBe('+5511987654321');
    expect(parseWhatsAppNumber('34612345678', { language: 'es' }).e164).toBe('+34612345678');
    expect(parseWhatsAppNumber('0055 11 98765-4321', { language: 'en' }).e164).toBe('+5511987654321');
  });

  it('asks for the country code when a Spanish-language number has none (Spanish is spoken in many countries)', () => {
    const result = parseWhatsAppNumber('55 1234 5678', { language: 'es' });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe('missing_country_code');
    expect(result.message).toMatch(/include the country code/);
  });

  it('does not guess a country for a number that is wrong for the language country', () => {
    // A Brazilian-looking number typed on the English page is not a valid US number, and not an international one either.
    const result = parseWhatsAppNumber('11987654321', { language: 'en' });

    expect(result.valid).toBe(false);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [undefined, 'empty'],
    [12345, 'empty'],
    ['abc', 'invalid_number'],
    ['+1 415 555 2671 ext 5', 'invalid_number'],
    ['+55 11 9876', 'too_short'],
    ['+55 11 98765-4321 0000000', 'too_long'],
    ['+999 123 456 789', 'invalid_country_code'],
    ['+1 555 123 4567', 'invalid_number'],
  ])('refuses %p with the reason %s', (typed, reason) => {
    const result = parseWhatsAppNumber(typed, { language: 'en' });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe(reason);
    expect(result.message).toEqual(expect.any(String));
  });

  it('says which kind of line it is, so a landline can be told apart from a mobile', () => {
    expect(parseWhatsAppNumber('+55 11 98765-4321').lineType).toBe('MOBILE');
    expect(parseWhatsAppNumber('+55 11 3456-7890').lineType).toBe('FIXED_LINE');
  });
});

describe('WhatsApp links use the checked number', () => {
  it('builds the link from the standard form when the number is valid', () => {
    const link = buildWhatsAppLink({ whatsapp: '(11) 98765-4321', parentName: 'Ana', language: 'pt' });

    expect(link.startsWith('https://wa.me/5511987654321?text=')).toBe(true);
  });

  it('still builds a link from the digits for an older lead whose number cannot be checked', () => {
    const link = buildWhatsAppLink({ whatsapp: '1 (555) 123-4567', parentName: 'John', language: 'en' });

    expect(link.startsWith('https://wa.me/15551234567?text=')).toBe(true);
    expect(normalizeWhatsAppPhone('1 (555) 123-4567')).toBe('15551234567');
  });

  it('has no link without a number', () => {
    expect(buildWhatsAppLink({ whatsapp: '', parentName: 'Ana', language: 'pt' })).toBeNull();
  });
});
