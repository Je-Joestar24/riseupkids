/**
 * The sales-site forms refuse a WhatsApp number that cannot be messaged (with a reason the form can show) and keep
 * the ones that can in their standard international form.
 */
jest.mock('../services/lead.services', () => ({
  submitInvitationLead: jest.fn().mockResolvedValue({ flodesk: { id: 'f1' } }),
}));
jest.mock('../services/schoolProspect.services', () => ({
  submitSchoolProspect: jest.fn().mockResolvedValue({ flodesk: { id: 'f2', email: 'a@b.com' } }),
  normalizeLanguage: (l) => (['pt', 'en', 'es'].includes(String(l || '').trim().toLowerCase()) ? String(l).trim().toLowerCase() : null),
  normalizeRole: (r) => (['owner', 'principal', 'coordinator', 'teacher'].includes(r) ? r : null),
  normalizeCurrentEnglish: (v) => (['yes', 'no'].includes(v) ? v : null),
}));
jest.mock('../services/captcha.service', () => ({
  verifyCaptcha: jest.fn().mockResolvedValue({ verified: true }),
}));

const express = require('express');
const request = require('supertest');
const { submitInvitationLead } = require('../services/lead.services');
const { submitSchoolProspect } = require('../services/schoolProspect.services');
const { submitInvitation } = require('../controllers/invitationController');
const { submitSchoolApplication } = require('../controllers/schoolApplicationController');

const app = express();
app.use(express.json());
app.post('/invitation', submitInvitation);
app.post('/school', submitSchoolApplication);

const invitation = (overrides = {}) => ({
  parentName: 'Ana Silva',
  email: 'ana@example.com',
  whatsapp: '+55 11 98765-4321',
  age: '5',
  language: 'pt',
  consent: true,
  ...overrides,
});

const school = (overrides = {}) => ({
  schoolName: 'Escola Sol',
  cityCountry: 'Sao Paulo, Brazil',
  role: 'owner',
  whatsapp: '+55 11 98765-4321',
  email: 'a@b.com',
  studentCount: '120',
  ageGroup: '3-6',
  currentEnglish: 'no',
  interest: 'Learning English',
  language: 'pt',
  ...overrides,
});

beforeEach(() => jest.clearAllMocks());

describe('POST /invitation WhatsApp check', () => {
  it('refuses the number WhatsApp said was not on WhatsApp and says why', async () => {
    const res = await request(app).post('/invitation').send(invitation({ whatsapp: '+1 298 232 2732', language: 'en' }));

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'INVALID_WHATSAPP', reason: 'invalid_number' });
    expect(res.body.message).toMatch(/country code, area code and digits/);
    expect(submitInvitationLead).not.toHaveBeenCalled();
  });

  it('asks for the country code on a Spanish-language form when it is missing', async () => {
    const res = await request(app).post('/invitation').send(invitation({ whatsapp: '55 1234 5678', language: 'es' }));

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_WHATSAPP', reason: 'missing_country_code' });
  });

  it('stores a good number in its standard international form', async () => {
    const res = await request(app).post('/invitation').send(invitation({ whatsapp: '(11) 98765-4321' }));

    expect(res.status).toBe(200);
    expect(submitInvitationLead).toHaveBeenCalledWith(expect.objectContaining({ whatsapp: '+5511987654321' }));
  });
});

describe('POST /school WhatsApp check', () => {
  it('refuses a number that cannot be messaged', async () => {
    const res = await request(app).post('/school').send(school({ whatsapp: '+1 298 232 2732', language: 'en' }));

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, code: 'INVALID_WHATSAPP', reason: 'invalid_number' });
    expect(submitSchoolProspect).not.toHaveBeenCalled();
  });

  it('stores a good number in its standard international form', async () => {
    const res = await request(app).post('/school').send(school({ whatsapp: '+34 612 345 678', language: 'es' }));

    expect(res.status).toBe(200);
    expect(submitSchoolProspect).toHaveBeenCalledWith(expect.objectContaining({ whatsapp: '+34612345678' }));
  });
});
