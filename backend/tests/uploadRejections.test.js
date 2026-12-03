/**
 * What the shared upload middleware says when it refuses a file: a wrong file type is a 400 that names the problem
 * (it used to be a plain Error, so a 500 that production hides behind "Something went wrong"), a file over the size
 * limit is a 413, and the WAV audio some browsers label differently is accepted like any other WAV.
 */
const express = require('express');
const request = require('supertest');
const errorHandler = require('../middleware/errorHandler');
const logger = require('../config/logger');
const { upload } = require('../middleware/upload');

const NODE_ENV = process.env.NODE_ENV;
let warnSpy;
let errSpy;

const buildApp = () => {
  const app = express();
  app.post('/media', upload.single('file'), (req, res) => res.status(201).json({ success: true, type: req.file.mimetype }));
  app.use(errorHandler);
  return app;
};

const send = (mime, bytes = 10, name = 'file.bin') =>
  request(buildApp()).post('/media').attach('file', Buffer.alloc(bytes, 1), { filename: name, contentType: mime });

beforeEach(() => {
  process.env.NODE_ENV = 'production';
  warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
  errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
  errSpy.mockRestore();
  process.env.NODE_ENV = NODE_ENV;
});

describe('upload middleware refusals', () => {
  it('refuses a file type that is not allowed with a 400 that says why, even in production', async () => {
    const res = await send('application/x-msdownload', 10, 'a.exe');

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid file type/);
  });

  it('refuses a file over the size limit with a 413 that says it is too large', async () => {
    const res = await send('video/mp4', 101 * 1024 * 1024, 'big.mp4');

    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/too large/i);
  });

  it.each(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'audio/mpeg', 'video/mp4', 'image/png'])(
    'accepts %s',
    async (mime) => {
      const res = await send(mime);

      expect(res.status).toBe(201);
      expect(res.body.type).toBe(mime);
    }
  );
});
