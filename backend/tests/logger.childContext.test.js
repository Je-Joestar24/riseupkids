/**
 * Child loggers keep their own context. pino-http logs every request through a child logger (`req.log`) that carries the
 * request id and the request/response serializers. The console-style wrappers on config/logger used to be bound to the
 * base logger, so a child logged as the base one: no request id, and the WHOLE request object (sockets, headers, the
 * signed-in user, the query string) dumped on every request. That was a lot of CPU per request on a small server, and
 * tokens in links ended up in the log.
 *
 * The logger is silent under Jest and writes straight to the process output, so each case runs in its own Node process
 * the way production does, and reads what it printed.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const backendDir = path.resolve(__dirname, '..');

const runInProduction = (script) =>
  execFileSync(process.execPath, ['-e', script], {
    cwd: backendDir,
    env: { ...process.env, NODE_ENV: 'production', LOG_LEVEL: 'info' },
    encoding: 'utf8',
  })
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l));

describe('child loggers keep their own context', () => {
  it('a child logger line carries its bindings (they used to be dropped)', () => {
    const [line] = runInProduction(`
      const logger = require('./config/logger');
      logger.child({ reqId: 'abc-123' }).info({ a: 1 }, 'hello');
    `);

    expect(line.reqId).toBe('abc-123');
    expect(line.a).toBe(1);
    expect(line.msg).toBe('hello');
  });

  it('the child keeps its context for every level and for the console-style call forms', () => {
    const lines = runInProduction(`
      const logger = require('./config/logger');
      const c = logger.child({ reqId: 'r-1' });
      c.info('plain');
      c.warn({ x: 1 }, 'native form');
      c.error('console style:', new Error('boom'), { orderId: 7 });
      c.debug('below the level, not printed');
    `);

    expect(lines).toHaveLength(3);
    lines.forEach((l) => expect(l.reqId).toBe('r-1'));
    expect(lines.map((l) => l.level)).toEqual(['info', 'warn', 'error']);
  });

  it('the base logger still works, also when a method is taken off it', () => {
    const lines = runInProduction(`
      const logger = require('./config/logger');
      logger.info('from base');
      const { warn } = logger;
      warn('detached');
    `);

    expect(lines.map((l) => l.msg)).toEqual(['from base', 'detached']);
    lines.forEach((l) => expect(l.reqId).toBeUndefined());
  });

  it('request logging writes a short line with the request id and no query string, not the whole request', () => {
    const lines = runInProduction(`
      const express = require('express');
      const pinoHttp = require('pino-http');
      const request = require('supertest');
      const logger = require('./config/logger');
      const app = express();
      app.use((req, res, next) => { req.id = 'req-xyz'; next(); });
      app.use(pinoHttp({
        logger,
        genReqId: (req) => req.id,
        customSuccessMessage: (req, res) => req.method + ' ' + req.url.split('?')[0] + ' ' + res.statusCode,
        serializers: {
          req: (req) => ({ id: req.id, method: req.method, url: (req.url || '').split('?')[0] }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
      }));
      app.get('/me', (req, res) => { req.user = { email: 'a@b.com' }; res.json({ ok: 1 }); });
      request(app).get('/me?reset=SECRET-LINK-TOKEN').then(() => setTimeout(() => process.exit(0), 200));
    `);

    const [line] = lines;
    expect(line.msg).toBe('GET /me 200');
    expect(line.req).toEqual({ id: 'req-xyz', method: 'GET', url: '/me' });
    expect(line.res).toEqual({ statusCode: 200 });
    const raw = JSON.stringify(line);
    expect(raw.length).toBeLessThan(600);
    expect(raw).not.toMatch(/SECRET-LINK-TOKEN|_parsedUrl|socket|rawHeaders|a@b\.com/);
  });
  it('logging a finished upload does not freeze the server (the file bytes are never copied)', () => {
    const lines = runInProduction(`
      const express = require('express');
      const pinoHttp = require('pino-http');
      const request = require('supertest');
      const logger = require('./config/logger');
      const { upload } = require('./middleware/upload');
      const app = express();
      app.use((req, res, next) => { req.id = 'up-1'; next(); });
      app.use(pinoHttp({
        logger,
        genReqId: (req) => req.id,
        serializers: {
          req: (req) => ({ id: req.id, method: req.method, url: (req.url || '').split('?')[0] }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
      }));
      app.post('/media', upload.single('file'), (req, res) => res.status(201).json({ ok: 1 }));
      let last = Date.now();
      let maxLag = 0;
      setInterval(() => { const n = Date.now(); maxLag = Math.max(maxLag, n - last - 20); last = n; }, 20);
      request(app)
        .post('/media')
        .attach('file', Buffer.alloc(6 * 1024 * 1024, 1), { filename: 'v.mp4', contentType: 'video/mp4' })
        .then(() => setTimeout(() => {
          process.stdout.write(JSON.stringify({ msg: 'lag', maxLag }) + '\\n');
          process.exit(0);
        }, 1500));
    `);

    const lag = lines.find((l) => l.msg === 'lag');
    // It used to block the event loop about one second per megabyte (and use gigabytes of memory).
    expect(lag.maxLag).toBeLessThan(1000);
    expect(lines.find((l) => l.req && l.req.id === 'up-1').res).toEqual({ statusCode: 201 });
  });

  it('a file buffer inside anything that is logged is replaced by its size', () => {
    const [line] = runInProduction(`
      const logger = require('./config/logger');
      const t = Date.now();
      logger.info({ file: { originalname: 'v.mp4', buffer: Buffer.alloc(8 * 1024 * 1024, 1) } }, 'upload');
      console.log(JSON.stringify({ msg: 'took', ms: Date.now() - t }));
    `);
    expect(line.file.buffer).toBe('[Binary 8388608 bytes]');
    expect(line.file.originalname).toBe('v.mp4');
  });
});
