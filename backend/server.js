const express = require('express');
const http = require('http');
const dns = require('dns');
const mongoose = require('mongoose');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');
const dotenv = require('dotenv');
const path = require('path');

// Load environment variables
dotenv.config();
// Prefer IPv4 for DNS lookups — on some Windows networks IPv6 DNS (e.g. router ::1) refuses
// Node's SRV resolution while `nslookup` still works, causing querySrv ECONNREFUSED.
dns.setDefaultResultOrder('ipv4first');
// Fail fast on a missing/weak JWT_SECRET (RUK-SEC-003) — every auth token in the app depends on it.
require('./config/jwtSecret').assertStrongJwtSecret();
const logger = require('./config/logger');
const mailConfig = require('./config/mail');
const { startDeletionScheduler, stopDeletionScheduler } = require('./jobs/deletionScheduler');
const { startNotificationScheduler, stopNotificationScheduler } = require('./jobs/notificationScheduler');

// Import routes
const apiRoutes = require('./routes/api');
const authRoutes = require('./routes/auth.routes');
const parentsRoutes = require('./routes/parents.routes');
const teachersRoutes = require('./routes/teachers.routes');
const contentCreatorsRoutes = require('./routes/contentCreators.routes');
const childrenRoutes = require('./routes/children.routes');
const courseRoutes = require('./routes/course.routes');
const contentCollectionRoutes = require('./routes/contentCollection.routes');
const courseProgressRoutes = require('./routes/courseProgress.routes');
const activityRoutes = require('./routes/activity.routes');
const bookRoutes = require('./routes/book.routes');
const videoRoutes = require('./routes/video.routes');
const audioAssignmentRoutes = require('./routes/audioAssignment.routes');
const chantRoutes = require('./routes/chant.routes');
const scormRoutes = require('./routes/scorm.routes');
const html5handlerRoutes = require('./routes/html5handler.routes');
const kidsWallRoutes = require('./routes/kidsWall.routes');
const videoWatchRoutes = require('./routes/videoWatch.routes');
const bookReadingRoutes = require('./routes/bookReading.routes');
const exploreRoutes = require('./routes/explore.routes');
const exploreVideoWatchRoutes = require('./routes/exploreVideoWatch.routes');
const parentDashboardRoutes = require('./routes/parentDashboard.routes');
const contactSupportRoutes = require('./routes/contactSupport.routes');
const stripeRoutes = require('./routes/stripe.routes');
const checkoutRoutes = require('./routes/checkout.routes');
const paypalRoutes = require('./routes/paypal.routes');
const { uploadsStatic } = require('./middleware/uploadsStatic');
const pagseguroRoutes = require('./routes/pagseguro.routes');
const adminDashboardRoutes = require('./routes/adminDashboard.routes');
const accountDeletionRoutes = require('./routes/accountDeletion.routes');
const moduleAccessRoutes = require('./routes/moduleAccess.routes');
const adminNotificationsRoutes = require('./routes/adminNotifications.routes');
const appNotificationsRoutes = require('./routes/appNotifications.routes');
const adminAccountSecurityRoutes = require('./routes/adminAccountSecurity.routes');
const badgeRoutes = require('./routes/badge.routes');
const googleMeetRoutes = require('./routes/googleMeet.routes');
const meetingRoutes = require('./routes/meeting.routes');
const youtubeLiveRoutes = require('./routes/youtubeLive.routes');
const cloudfrontRoutes = require('./routes/cloudfront.routes');
const invitationRoutes = require('./routes/invitationRoutes');
const schoolApplicationRoutes = require('./routes/schoolApplicationRoutes');
const experienceRoutes = require('./routes/experienceRoutes');
const experienceAdminRoutes = require('./routes/experienceAdmin.routes');
const experienceChildRoutes = require('./routes/experienceChild.routes');
const freeResourceRoutes = require('./routes/freeResource.routes');
const leadRoutes = require('./routes/lead.routes');
const schoolProspectRoutes = require('./routes/schoolProspect.routes');
const mailRoutes = require('./routes/mail.routes');
const programMaterialsRoutes = require('./routes/programMaterials.routes');
const programMaterialsAdminRoutes = require('./routes/programMaterialsAdmin.routes');
const programLessonPlansAdminRoutes = require('./routes/programLessonPlansAdmin.routes');
const starCamRoutes = require('./routes/starCam.routes');
const starCamChildRoutes = require('./routes/starCamChild.routes');
const starCamMissionsAdminRoutes = require('./routes/starCamMissionsAdmin.routes');
const starCamLabelCatalogRoutes = require('./routes/starCamLabelCatalog.routes');
const cmsBookAdminRoutes = require('./routes/cmsBookAdmin.routes');
const cmsBookPlayerRoutes = require('./routes/cmsBookPlayer.routes');

// Import middleware
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');

// Initialize Express app
const app = express();

// Trust the reverse proxy in front of the API so `req.ip` is the real client IP, not the proxy.
// This matters for per-IP rate limiting (middleware/rateLimit.js) and any IP-based auditing.
// TRUST_PROXY = number of proxy hops (default 1 = a single nginx). Set to 0 / "false" if the API
// is exposed directly with no proxy. A wrong value here either lumps all users into one rate-limit
// bucket (too low) or lets clients spoof X-Forwarded-For (too high) — confirm your setup.
const trustProxyRaw = (process.env.TRUST_PROXY ?? '1').trim().toLowerCase();
const trustProxy =
  trustProxyRaw === 'false' || trustProxyRaw === '0'
    ? false
    : Number.isFinite(parseInt(trustProxyRaw, 10))
      ? parseInt(trustProxyRaw, 10)
      : 1;
app.set('trust proxy', trustProxy);
logger.info(
  { trustProxy, TRUST_PROXY: process.env.TRUST_PROXY ?? '(unset, default 1)' },
  'trust proxy configured'
);

// Request id (RUK-SEC-011) — every response carries X-Request-Id; production 5xx bodies reference it.
app.use(require('./middleware/requestId'));

// Security response headers (RUK-SEC-009). See config/securityHeaders.js for the rationale.
app.use(require('./config/securityHeaders').buildHelmet());

// CORS (RUK-SEC-025). See config/cors.js. Refuses to start in production/staging without CORS_ORIGIN.
const { buildCorsOptions, assertCorsConfig } = require('./config/cors');
assertCorsConfig();
if (!process.env.CORS_ORIGIN) {
  logger.warn('CORS_ORIGIN not set — allowing only localhost origins (development only)');
}
app.use(cors(buildCorsOptions()));

// HTTP request logging (RUK-SEC-010) — structured, correlated by request id, and scrubbed by
// config/logger. The URL is logged WITHOUT its query string (reset/verify links carry tokens),
// and Authorization/Cookie headers are dropped.
app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.id, // set by middleware/requestId, which runs just above
    autoLogging: {
      ignore: (req) => req.url === '/api/health' || req.url === '/favicon.ico',
    },
    customLogLevel: (req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    customSuccessMessage: (req, res) => `${req.method} ${req.url.split('?')[0]} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${req.url.split('?')[0]} ${res.statusCode}`,
    serializers: {
      req: (req) => ({
        id: req.id,
        method: req.method,
        url: (req.url || '').split('?')[0], // drop query string
        remoteAddress: req.remoteAddress,
      }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  })
);

// Stripe webhook route needs raw body BEFORE express.json()
// This must be before other routes that use express.json()
// The raw body will be used by stripeWebhook middleware for signature verification
app.post(
  '/api/stripe/webhook',
  express.raw({ type: 'application/json' }),
  (req, res, next) => {
    // Ensure body is a Buffer for webhook verification
    if (!Buffer.isBuffer(req.body)) {
      req.body = Buffer.from(JSON.stringify(req.body));
    }
    next();
  }
);

// PagBank webhooks need exact raw bytes for SHA256 x-authenticity-token (before express.json)
const {
  pagseguroRawBodyParser,
  attachPagseguroRawBodyString,
} = require('./middleware/pagseguroRawBody');
const pagseguroWebhook = require('./middleware/pagseguroWebhook');
const {
  handleCheckoutWebhook,
  handlePaymentWebhook,
} = require('./controllers/pagseguro.controller');

const pagseguroWebhookChain = [
  pagseguroRawBodyParser,
  attachPagseguroRawBodyString,
  pagseguroWebhook,
];

app.post('/api/pagseguro/webhooks/checkout', ...pagseguroWebhookChain, handleCheckoutWebhook);
app.post('/api/pagseguro/webhooks/payment', ...pagseguroWebhookChain, handlePaymentWebhook);

// Regular JSON parsing for all other routes
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Chunk 9: parses the httpOnly refresh-token cookie into req.cookies. Reads headers only, so
// mounting it after the raw-body webhook routes above is fine — it never touches the body.
app.use(cookieParser());

// Ignore favicon requests (browsers automatically request this)
app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

// Serve uploaded files statically
app.use('/uploads', uploadsStatic(path.join(__dirname, 'uploads')));
// Email assets (logo for emails – must be at public URL for email clients)
app.use('/email-assets', express.static(path.join(__dirname, 'assets', 'email')));
// Default push / inbox fallback icon (Play Store app icon)
app.use('/notification-assets', express.static(path.join(__dirname, 'assets', 'notifications')));
// Seeded CMS book UI assets (e.g., reward home button icon)
app.use('/book-seeds', express.static(path.join(__dirname, 'assets', 'seeds', 'books')));

// Serve extracted SCORM packages
app.use('/scorm', express.static(path.join(__dirname, 'uploads/scorm')));
// Serve HTML5 packages (Captivate etc.)
app.use('/html5', express.static(path.join(__dirname, 'uploads/html5')));

// Routes
app.use('/api', apiRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/parents', parentsRoutes);
app.use('/api/teachers', teachersRoutes);
app.use('/api/content-creators', contentCreatorsRoutes);
app.use('/api/children', childrenRoutes);
// Course routes: /api/courses/activity-groups (existing activity groups)
app.use('/api/courses', courseRoutes);
// Content Collection routes: /api/courses (root - create, list, get, update, delete courses)
app.use('/api/courses', contentCollectionRoutes);
// Course Progress routes: /api/course-progress
app.use('/api/course-progress', courseProgressRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/books', bookRoutes);
app.use('/api/videos', videoRoutes);
app.use('/api/audio-assignments', audioAssignmentRoutes);
app.use('/api/chants', chantRoutes);
app.use('/api/scorm', scormRoutes);
app.use('/api/html5handler', html5handlerRoutes);
app.use('/api/kids-wall', kidsWallRoutes);
app.use('/api/video-watch', videoWatchRoutes);
app.use('/api/book-reading', bookReadingRoutes);
app.use('/api/explore', exploreRoutes);
app.use('/api/explore/videos', exploreVideoWatchRoutes);
app.use('/api/parent-dashboard', parentDashboardRoutes);
app.use('/api/contact-support', contactSupportRoutes);
app.use('/api/badges', badgeRoutes);
app.use('/api/google', googleMeetRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/youtube', youtubeLiveRoutes);
app.use('/api/cloudfront', cloudfrontRoutes);
app.use('/api/invitation', invitationRoutes);
app.use('/api/school-application', schoolApplicationRoutes);
app.use('/api/experience', experienceRoutes);
app.use('/api/admin/experiences', experienceAdminRoutes);
app.use('/api/experiences', experienceChildRoutes);
app.use('/api/free-resources', freeResourceRoutes);
app.use('/api/admin/leads', leadRoutes);
app.use('/api/admin/school-prospects', schoolProspectRoutes);
app.use('/api/mail', mailRoutes);
app.use('/api/parent/program-materials', programMaterialsRoutes);
app.use('/api/admin/program-materials', programMaterialsAdminRoutes);
app.use('/api/admin/program-lesson-plans', programLessonPlansAdminRoutes);
app.use('/api/star-cam', starCamRoutes);
app.use('/api/child/star-cam', starCamChildRoutes);
app.use('/api/admin/star-cam/missions', starCamMissionsAdminRoutes);
app.use('/api/admin/star-cam/label-catalog', starCamLabelCatalogRoutes);
app.use('/api/admin/cms-books', cmsBookAdminRoutes);
app.use('/api/parent/cms-books', cmsBookPlayerRoutes);
app.use('/api/stripe', stripeRoutes);
app.use('/api/checkout', checkoutRoutes);
app.use('/api/paypal', paypalRoutes);
app.use('/api/pagseguro', pagseguroRoutes);
app.use('/api/admin/dashboard', adminDashboardRoutes);
app.use('/api/admin/deletion-requests', accountDeletionRoutes);
app.use('/api/admin/module-access', moduleAccessRoutes);
app.use('/api/admin/notifications', adminNotificationsRoutes);
app.use('/api/notifications', appNotificationsRoutes);
app.use('/api/admin/account-security', adminAccountSecurityRoutes);

// Root route — minimal in production/staging (RUK-SEC-031), verbose in development.
app.get('/', (req, res) => {
  if (['production', 'staging'].includes((process.env.NODE_ENV || '').toLowerCase())) {
    return res.json({ status: 'ok' });
  }
  res.json({
    message: 'Welcome to Rise Up Kids API',
    status: 'running',
    endpoints: { api: '/api', auth: '/api/auth', health: '/api/health' },
  });
});

// 404 handler (must be after all routes)
app.use(notFound);

// Error handling middleware (must be last)
app.use(errorHandler);

// Database connection
const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/riseupkids');
    logger.info({ host: conn.connection.host }, 'MongoDB connected');
  } catch (error) {
    logger.error({ err: error }, 'Database connection failed');
    process.exit(1);
  }
};

// Start server
const PORT = process.env.PORT || 5000;

const startServer = async () => {
  // Fail fast with one consolidated list of any missing required env vars (RUK-SEC-034).
  // Runs only on a real boot, not when this module is `require`d by a test.
  const { checkEnv, reportEnv } = require('./scripts/check-env');
  reportEnv(checkEnv(), { exitOnFailure: true });

  await connectDB();
  startDeletionScheduler();
  startNotificationScheduler();
  const server = http.createServer(app);
  // Node's default request timeout (~5m) aborts slow large multipart uploads (e.g. explore videos).
  const requestTimeoutMs = parseInt(process.env.HTTP_REQUEST_TIMEOUT_MS || '0', 10);
  server.requestTimeout = Number.isFinite(requestTimeoutMs) && requestTimeoutMs >= 0 ? requestTimeoutMs : 0;
  if (server.requestTimeout > 0) {
    server.headersTimeout = server.requestTimeout + 120000;
  }
  server.listen(PORT, '0.0.0.0', () => {
    logger.info(
      {
        port: PORT,
        env: process.env.NODE_ENV || 'development',
        mail: {
          driver: mailConfig.driver,
          from: mailConfig.from.address,
          smtpConfigured:
            mailConfig.driver === 'smtp'
              ? Boolean(mailConfig.smtp.host && mailConfig.smtp.user && mailConfig.smtp.password)
              : undefined,
        },
      },
      'Backend is running'
    );
  });

  const shutdown = (signal) => {
    logger.info({ signal }, 'Shutting down');
    stopDeletionScheduler();
    stopNotificationScheduler();
    server.close(() => process.exit(0));
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
};

// Only boot (connect DB, start schedulers, listen) when run directly — not when `require`d by a test.
if (require.main === module) {
  startServer();
}

module.exports = app;

