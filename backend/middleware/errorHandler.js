/**
 * Central error handler.
 *
 * RUK-SEC-011: in production/staging, an unexpected 5xx must NOT leak internal detail
 * (raw DB errors, third-party API responses, stack traces, file paths). Those errors return a
 * generic message plus the request id; the full error is written to the server log under that id.
 * Client-facing 4xx validation messages are kept — they're meant to be shown to users.
 */
const logger = require('../config/logger');

const isProdLike = () => ['production', 'staging'].includes((process.env.NODE_ENV || '').toLowerCase());

const errorHandler = (err, req, res, next) => {
  let statusCode = Number.isInteger(err.statusCode) ? err.statusCode : 500;
  let message = err.message || 'Server Error';

  // An upload the server refused (multer): the sender's file is the problem, so say so with a 4xx. Without this it is
  // a 500, which production hides behind "Something went wrong", and nobody can tell the file was too big.
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      statusCode = 413;
      message = 'That file is too large to upload. Please use a smaller file.';
    } else {
      statusCode = 400;
      message = 'That file could not be uploaded. Please check it and try again.';
    }
  } else if (err.name === 'CastError') {
    statusCode = 404;
    message = 'Resource not found';
  } else if (err.code === 11000) {
    statusCode = 400;
    message = 'Duplicate field value entered';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(err.errors)
      .map((val) => val.message)
      .join(', ');
  }

  const requestId = req && req.id;
  const where = req ? `${req.method} ${req.originalUrl}` : '-';

  // 5xx: full detail to the log, keyed by the request id. 4xx: one line, no stack.
  const log = (req && req.log) || logger;
  if (statusCode >= 500) {
    log.error({ requestId, where, statusCode, err }, 'request failed');
  } else {
    log.warn({ requestId, where, statusCode }, message);
  }

  const body = { success: false };

  if (isProdLike() && statusCode >= 500) {
    body.message = 'Something went wrong. Please try again.';
  } else {
    body.message = message;
    if (!isProdLike() && err.stack) body.stack = err.stack;
  }
  // A short fixed code the web app reads instead of the message wording. Opt-in only: an error carries a
  // `publicCode` when it is safe and meant to be sent. `err.code` is never used: library errors put things
  // like 11000 or ECONNREFUSED there.
  if (typeof err.publicCode === 'string' && err.publicCode) body.code = err.publicCode;
  if (requestId) body.requestId = requestId;

  res.status(statusCode).json(body);
};

module.exports = errorHandler;
