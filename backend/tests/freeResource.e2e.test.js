/**
 * End to end over real HTTP for the Free Resources page (/api/free-resources), the whole journey:
 * an admin creates an experience through the admin API, a visitor sees its card, passes the email check
 * (/api/experience/verify) and opens it. Real routes, controllers, services, model, login middleware and
 * error handler on a real in-memory MongoDB. Only the network edges are faked: S3, Flodesk (axios) and
 * the reCAPTCHA verifier.
 *
 * What matters most:
 *  - nothing is free unless an admin switched it on AND published it (the rest is paid content);
 *  - the public list never carries a video link or a printable;
 *  - opening one needs the pass from the email check: no pass, a login token or a made-up one get nothing;
 *  - a refusal is never a 401 (a 401 reads as "you were logged out").
 */
const ENV = {
  JWT_SECRET: 'e2e-free-resource-secret-long-enough-1234567890',
  MAIL_DRIVER: 'log',
  FLODESK_API_KEY: 'e2e-flodesk-key',
  FLODESK_FREEBIE_SEGMENT_PT: 'seg-pt',
  FLODESK_FREEBIE_SEGMENT_ES: 'seg-es',
  EXPERIENCE_VIDEOS_PT: 'https://player.mediadelivery.net/embed/660084/smoothie-one',
  EXPERIENCE_ACCESS_MAX: '100000',
  FREE_RESOURCE_MAX: '100000',
};
const ENV_SNAPSHOT = {};
for (const [k, v] of Object.entries(ENV)) {
  ENV_SNAPSHOT[k] = process.env[k];
  process.env[k] = v;
}

jest.mock('axios');
jest.mock('../services/captcha.service', () => ({ verifyCaptcha: jest.fn() }));
jest.mock('../services/s3.service', () => ({
  uploadFileFromMulter: jest.fn(),
  deleteByKey: jest.fn(),
  getS3KeyFromUrl: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const axios = require('axios');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const s3 = require('../services/s3.service');
const { verifyCaptcha } = require('../services/captcha.service');
const { User } = require('../models');
const Experience = require('../models/Experience');
const experienceRoutes = require('../routes/experienceRoutes');
const experienceAdminRoutes = require('../routes/experienceAdmin.routes');
const experienceChildRoutes = require('../routes/experienceChild.routes');
const freeResourceRoutes = require('../routes/freeResource.routes');
const errorHandler = require('../middleware/errorHandler');
const requestId = require('../middleware/requestId');

jest.setTimeout(60000);

const BASE = '/api/free-resources';
const ADMIN_BASE = '/api/admin/experiences';
const V1 = 'https://iframe.mediadelivery.net/embed/660084/video-one';
const V2 = 'https://iframe.mediadelivery.net/embed/660084/video-two';
const PRINT_LINK = 'https://riseup.kids/downloads/colours.pdf';
const UNKNOWN_UUID = '3b241101-e2bb-4255-8caf-4136c566a962';

// The same mounts, in the same order, as server.js
function buildApp() {
  const app = express();
  app.set('trust proxy', false);
  app.use(requestId);
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/experience', experienceRoutes);
  app.use(ADMIN_BASE, experienceAdminRoutes);
  app.use('/api/experiences', experienceChildRoutes);
  app.use(BASE, freeResourceRoutes);
  app.use(errorHandler);
  return app;
}

let mongod;
let app;
let adminToken;
let parentToken;

beforeAll(async () => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Experience.init();
  app = buildApp();

  const make = async (name, role, extra = {}) => {
    const user = await User.create({ name, email: `${name}@example.com`, password: 'CorrectHorse42', role, ...extra });
    return jwt.sign({ id: user._id, tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  };
  adminToken = await make('admin', 'admin', { twoFactorEnabled: true });
  parentToken = await make('parent', 'parent');
});

afterAll(async () => {
  await mongoose.disconnect().catch(() => {});
  if (mongod) await mongod.stop().catch(() => {});
  for (const [k, v] of Object.entries(ENV_SNAPSHOT)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(async () => {
  await Experience.deleteMany({});
  jest.restoreAllMocks();
  jest.clearAllMocks();
  let counter = 0;
  s3.uploadFileFromMulter.mockImplementation(async (file, folder) => ({
    url: `https://cdn.test/${folder}/${++counter}-${file.originalname}`,
  }));
  s3.getS3KeyFromUrl.mockReturnValue(null);
  s3.deleteByKey.mockResolvedValue(undefined);
  verifyCaptcha.mockResolvedValue({ verified: true });
  // A confirmed subscriber of both freebie segments
  axios.get.mockResolvedValue({ data: { status: 'active', segments: [{ id: 'seg-pt' }, { id: 'seg-es' }] } });
});

const asAdmin = (req) => req.set('Authorization', `Bearer ${adminToken}`);

const body = (overrides = {}) => ({
  title: 'Colours at home',
  description: 'Find colours together',
  videos: [
    { title: 'Words', embedUrl: V1 },
    { title: 'Game', embedUrl: V2 },
  ],
  printable: { link: PRINT_LINK, button: 'Print cards' },
  isFreeResource: true,
  isPublished: true,
  ...overrides,
});

/** Creates the way an admin does: through the admin API. */
async function adminCreate(overrides) {
  const res = await asAdmin(request(app).post(ADMIN_BASE)).send(body(overrides));
  expect(res.status).toBe(201);
  return res.body.data;
}
const adminUpdate = (uuid, change) => asAdmin(request(app).put(`${ADMIN_BASE}/${uuid}`)).send(change);

const list = (lang) => request(app).get(lang ? `${BASE}?lang=${lang}` : BASE);
const open = (uuid, payload) => request(app).post(`${BASE}/${uuid}`).send(payload);

/** What the sales page does when a parent types their email. */
async function passEmailCheck(language = 'pt') {
  const res = await request(app)
    .post('/api/experience/verify')
    .send({ email: 'parent@example.com', language, captchaToken: 'tok' });
  expect(res.status).toBe(200);
  return res.body.data.token;
}

describe('the whole journey', () => {
  it('admin switches it on → card is public → email check → videos and printable', async () => {
    const created = await adminCreate();

    const cards = await list('pt');
    expect(cards.status).toBe(200);
    expect(cards.body.data).toEqual([
      {
        uuid: created.uuid,
        title: 'Colours at home',
        description: 'Find colours together',
        coverImage: null,
        videoCount: 2,
      },
    ]);

    const locked = await open(created.uuid, { language: 'pt' });
    expect(locked.status).toBe(403);

    const token = await passEmailCheck('pt');
    const opened = await open(created.uuid, { token, language: 'pt' });
    expect(opened.status).toBe(200);
    expect(opened.body.data.videos.map((v) => [v.position, v.title, v.embedUrl])).toEqual([
      [1, 'Words', V1],
      [2, 'Game', V2],
    ]);
    expect(opened.body.data.printable).toEqual({
      image: null,
      kind: 'link',
      url: PRINT_LINK,
      fileName: '',
      button: 'Print cards',
    });
    expect(opened.headers['cache-control']).toBe('private, no-store');
    // Nothing that belongs to the admin
    expect(Object.keys(opened.body.data).sort()).toEqual(
      ['coverImage', 'description', 'printable', 'title', 'uuid', 'videos'].sort()
    );
  });

  it('one email check opens every free resource', async () => {
    const first = await adminCreate();
    const second = await adminCreate({ title: 'Animals' });
    const token = await passEmailCheck();
    for (const item of [first, second]) {
      expect((await open(item.uuid, { token, language: 'pt' })).status).toBe(200);
    }
  });

  it('an email that is not signed up gets no pass, so nothing opens', async () => {
    await adminCreate();
    axios.get.mockResolvedValue({ data: { status: 'unconfirmed', segments: [{ id: 'seg-pt' }] } });
    const res = await request(app)
      .post('/api/experience/verify')
      .send({ email: 'someone@example.com', language: 'pt', captchaToken: 'tok' });
    expect(res.status).toBe(403);
    expect(res.body.data).toBeUndefined();
  });
});

describe('what is free', () => {
  it('only published AND switched on', async () => {
    await adminCreate({ title: 'free' });
    const paid = await adminCreate({ title: 'paid', isFreeResource: false });
    const draft = await adminCreate({ title: 'draft', isPublished: false });

    expect((await list()).body.data.map((c) => c.title)).toEqual(['free']);

    const token = await passEmailCheck();
    for (const hidden of [paid, draft]) {
      const res = await open(hidden.uuid, { token, language: 'pt' });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('EXPERIENCE_NOT_FOUND');
    }
  });

  it('is off unless an admin turns it on', async () => {
    const created = await asAdmin(request(app).post(ADMIN_BASE)).send(
      body({ isFreeResource: undefined })
    );
    expect(created.body.data.isFreeResource).toBe(false);
    expect((await list()).body.data).toEqual([]);
  });

  it('switching it off or unpublishing takes it away at once, even with a pass', async () => {
    const created = await adminCreate();
    const token = await passEmailCheck();

    await adminUpdate(created.uuid, { isFreeResource: false }).expect(200);
    expect((await list()).body.data).toEqual([]);
    expect((await open(created.uuid, { token, language: 'pt' })).status).toBe(404);

    await adminUpdate(created.uuid, { isFreeResource: true }).expect(200);
    expect((await open(created.uuid, { token, language: 'pt' })).status).toBe(200);

    await asAdmin(request(app).patch(`${ADMIN_BASE}/${created.uuid}/unpublish`)).expect(200);
    expect((await list()).body.data).toEqual([]);
    expect((await open(created.uuid, { token, language: 'pt' })).status).toBe(404);
  });

  it('switching it on or off does not change what signed-in families see', async () => {
    await adminCreate({ title: 'paid', isFreeResource: false });
    const res = await request(app).get('/api/experiences').set('Authorization', `Bearer ${parentToken}`);
    expect(res.body.data.map((c) => c.title)).toEqual(['paid']);
  });

  it('the public list carries no video link and no printable', async () => {
    await adminCreate();
    const res = await list();
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('mediadelivery');
    expect(text).not.toContain('downloads');
    expect(text).not.toContain('printable');
  });

  it('follows the admin order', async () => {
    const a = await adminCreate({ title: 'a' });
    const b = await adminCreate({ title: 'b' });
    await asAdmin(request(app).post(`${ADMIN_BASE}/reorder`)).send({ order: [b.uuid, a.uuid] }).expect(200);
    expect((await list()).body.data.map((c) => c.title)).toEqual(['b', 'a']);
  });
});

describe('the pass', () => {
  let item;
  beforeEach(async () => {
    item = await adminCreate();
  });

  const refused = (res) => {
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EXPERIENCE_TOKEN_INVALID');
    expect(res.body.data).toBeUndefined();
  };

  it('is required', async () => {
    refused(await open(item.uuid, {}));
    refused(await request(app).post(`${BASE}/${item.uuid}`));
    refused(await open(item.uuid, { token: 'nonsense', language: 'pt' }));
    refused(await open(item.uuid, { token: ['a'], language: 'pt' }));
  });

  it('a login token is not a pass', async () => {
    refused(await open(item.uuid, { token: parentToken, language: 'pt' }));
    refused(await open(item.uuid, { token: adminToken, language: 'pt' }));
  });

  it('is only good for the language it was given for', async () => {
    const token = await passEmailCheck('pt');
    refused(await open(item.uuid, { token, language: 'es' }));
    const spanish = await passEmailCheck('es');
    expect((await open(item.uuid, { token: spanish, language: 'es' })).status).toBe(200);
  });

  it('expires', async () => {
    process.env.EXPERIENCE_TOKEN_EXPIRE = '-1s';
    const token = await passEmailCheck();
    delete process.env.EXPERIENCE_TOKEN_EXPIRE;
    refused(await open(item.uuid, { token, language: 'pt' }));
  });

  it('is not given up by asking for an experience that does not exist', async () => {
    refused(await open(UNKNOWN_UUID, {}));
    const token = await passEmailCheck();
    expect((await open(UNKNOWN_UUID, { token, language: 'pt' })).status).toBe(404);
    expect((await open('not-a-uuid', { token, language: 'pt' })).status).toBe(404);
  });
});

describe('Portuguese and Spanish text', () => {
  const translations = {
    pt: { title: 'Cores em casa', description: 'Procurem cores' },
    es: { title: 'Colores en casa', description: '' },
  };

  it('each language gets its own, Spanish falling back to Portuguese field by field', async () => {
    const item = await adminCreate({ translations });
    expect((await list('pt')).body.data[0]).toMatchObject(translations.pt);
    expect((await list('es')).body.data[0]).toMatchObject({
      title: 'Colores en casa',
      description: 'Procurem cores',
    });
    const token = await passEmailCheck('es');
    expect((await open(item.uuid, { token, language: 'es' })).body.data.title).toBe('Colores en casa');
  });

  it('without a translation the main text is shown, and unknown languages read as Portuguese', async () => {
    await adminCreate();
    expect((await list('es')).body.data[0].title).toBe('Colours at home');
    await Experience.updateMany({}, { $set: { 'translations.pt.title': 'Cores' } });
    expect((await list('de')).body.data[0].title).toBe('Cores');
    expect((await list()).body.data[0].title).toBe('Cores');
  });

  it('the English page shows the main text, with the Portuguese pass', async () => {
    const item = await adminCreate({ translations });
    expect((await list('en')).body.data[0].title).toBe('Colours at home');
    const token = await passEmailCheck('pt');
    const res = await open(item.uuid, { token, language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Colours at home');
  });

  it('the app keeps the main text', async () => {
    await adminCreate({ translations });
    const res = await request(app).get('/api/experiences').set('Authorization', `Bearer ${parentToken}`);
    expect(res.body.data[0].title).toBe('Colours at home');
  });

  it('editing one language keeps the other', async () => {
    const item = await adminCreate({ translations });
    const res = await adminUpdate(item.uuid, { translations: { es: { title: 'Nuevo', description: 'Texto' } } });
    expect(res.status).toBe(200);
    expect(res.body.data.translations).toEqual({ pt: translations.pt, es: { title: 'Nuevo', description: 'Texto' } });
  });

  it('an older record without these fields reads as not free and untranslated', async () => {
    await Experience.collection.insertOne({
      uuid: UNKNOWN_UUID,
      title: 'Old',
      videos: [],
      isPublished: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect((await list()).body.data).toEqual([]);
    const res = await asAdmin(request(app).get(`${ADMIN_BASE}/${UNKNOWN_UUID}`));
    expect(res.body.data.isFreeResource).toBe(false);
    expect(res.body.data.translations).toEqual({
      pt: { title: '', description: '' },
      es: { title: '', description: '' },
    });
  });

  it('works from the multipart form the admin screen sends (JSON text, text booleans)', async () => {
    const res = await asAdmin(request(app).post(ADMIN_BASE))
      .field('title', 'Form')
      .field('videos', JSON.stringify([{ title: 'Words', embedUrl: V1 }]))
      .field('translations', JSON.stringify(translations))
      .field('isFreeResource', 'true')
      .field('isPublished', 'true');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ isFreeResource: true, translations });
  });

  it.each([
    ['translations', 'nope'],
    ['translations.pt', { pt: 'nope' }],
    ['translations.pt.title', { pt: { title: 'x'.repeat(201) } }],
    ['translations.es.description', { es: { description: 'x'.repeat(1001) } }],
  ])('refuses bad input at %s and saves nothing', async (field, value) => {
    const item = await adminCreate();
    // Text is parsed as JSON by the form reader, so "nope" is sent as a JSON string.
    const sent = typeof value === 'string' ? JSON.stringify(value) : value;
    const res = await adminUpdate(item.uuid, { translations: sent });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e) => e.field)).toContain(field);
  });

  it('refuses a free switch that is not true or false', async () => {
    const item = await adminCreate();
    const res = await adminUpdate(item.uuid, { isFreeResource: 'yes' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].field).toBe('isFreeResource');
  });
});

describe('when something breaks', () => {
  it('a database problem is a 500, never a 401', async () => {
    const token = await passEmailCheck();
    jest.spyOn(Experience, 'find').mockImplementation(() => {
      throw new Error('database down');
    });
    jest.spyOn(Experience, 'findOne').mockImplementation(() => {
      throw new Error('database down');
    });
    expect((await list()).status).toBe(500);
    expect((await open(UNKNOWN_UUID, { token, language: 'pt' })).status).toBe(500);
  });
});

describe('server.js', () => {
  it('mounts the page at /api/free-resources', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    expect(server).toContain("require('./routes/freeResource.routes')");
    expect(server).toContain("app.use('/api/free-resources', freeResourceRoutes);");
  });
});
