const multer = require('multer');
const path = require('path');
const fs = require('fs');

/**
 * A file the upload refused (wrong type or kind). It is the sender's mistake, so it is a 400 with its message shown,
 * not a 500 (which the error handler hides behind "Something went wrong").
 */
const fileRejection = (message) => Object.assign(new Error(message), { statusCode: 400 });

/**
 * Generate filename with date/time formatter
 * Format: YYYYMMDD-HHMMSS-random.ext
 */
const generateFileName = (originalname) => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const random = Math.round(Math.random() * 1E9);
  
  const ext = path.extname(originalname);
  const dateTime = `${year}${month}${day}-${hours}${minutes}${seconds}`;
  
  return `${dateTime}-${random}${ext}`;
};

/**
 * File Upload Middleware
 *
 * Default: memory storage; services upload to S3 (s3.service.js).
 * Explore video uploads use disk storage so large files stream to S3 without exhausting RAM.
 * CloudFront base URL from env: AWS_S3_BASE_URL
 */

// Memory storage for S3 upload path (services call s3Service.uploadFileFromMulter)
const memoryStorage = multer.memoryStorage();

// Ensure upload directories exist (for temp/extraction when needed, e.g. SCORM)
const ensureUploadDirs = () => {
  const dirs = [
    path.join(__dirname, '../uploads/activities'),
    path.join(__dirname, '../uploads/activities/scorm'),
    path.join(__dirname, '../uploads/scorm'),
    path.join(__dirname, '../uploads/scorm/audio-assignments'),
    path.join(__dirname, '../uploads/scorm/chants'),
    path.join(__dirname, '../uploads/html5'),
    path.join(__dirname, '../uploads/media/images'),
    path.join(__dirname, '../uploads/media/videos'),
    path.join(__dirname, '../uploads/media/videos/explore-temp'),
    path.join(__dirname, '../uploads/media/images/explore-temp'),
    path.join(__dirname, '../uploads/media/audio'),
    path.join(__dirname, '../uploads/media/other'),
    path.join(__dirname, '../uploads/courses'),
    path.join(__dirname, '../uploads/kids-wall'),
  ];

  dirs.forEach(dir => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });
};

ensureUploadDirs();

/** Max size per file for explore create (video + cover). Override with EXPLORE_VIDEO_MAX_BYTES (bytes). Capped at 5GB (S3 single-object practical limit). */
const DEFAULT_EXPLORE_VIDEO_MAX_BYTES = 1536 * 1024 * 1024; // 1.5 GB — supports ~600MB–1GB production videos with headroom
const _parsedExploreMax = parseInt(process.env.EXPLORE_VIDEO_MAX_BYTES || '', 10);
const exploreVideoMaxFileBytes =
  Number.isFinite(_parsedExploreMax) && _parsedExploreMax > 0
    ? Math.min(_parsedExploreMax, 5 * 1024 * 1024 * 1024)
    : DEFAULT_EXPLORE_VIDEO_MAX_BYTES;

const exploreTempVideoDir = path.join(__dirname, '../uploads/media/videos/explore-temp');
const exploreTempImageDir = path.join(__dirname, '../uploads/media/images/explore-temp');

const exploreUploadDiskStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'videoFile') {
      cb(null, exploreTempVideoDir);
    } else if (file.fieldname === 'coverImage') {
      cb(null, exploreTempImageDir);
    } else {
      cb(fileRejection(`Unknown explore upload field: ${file.fieldname}`));
    }
  },
  filename: (req, file, cb) => {
    cb(null, generateFileName(file.originalname));
  },
});

const storage = memoryStorage;

// File filter - only allow specific file types
const fileFilter = (req, file, cb) => {
  // Allowed MIME types
  const allowedMimes = [
    // Images
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp',
    // Videos
    'video/mp4',
    'video/mpeg',
    'video/quicktime',
    'video/x-msvideo',
    'video/webm',
    // Audio
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav', // the same WAV audio, labelled differently by some browsers and systems
    'audio/wave',
    'audio/vnd.wave',
    'audio/ogg',
    'audio/webm',
    'audio/aac',
    'audio/mp4',       // Android (expo-av m4a/AAC)
    'audio/x-caf',     // iOS (expo-av Core Audio Format)
    'audio/x-m4a',     // Alternative m4a
    'audio/3gpp',      // Some Android devices (3gp)
    'audio/amr',       // Some Android devices (AMR)
    // SCORM files (ZIP)
    'application/zip',
    'application/x-zip-compressed',
  ];

  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      fileRejection(
        `Invalid file type. Allowed types: images (jpg, png, gif, webp), videos (mp4, mpeg, mov, avi, webm), audio (mp3, wav, ogg, aac), SCORM (zip)`
      ),
      false
    );
  }
};

// File filter for SCORM files only
const scormFileFilter = (req, file, cb) => {
  // Check if it's a ZIP file
  const isZip = file.mimetype === 'application/zip' || 
                file.mimetype === 'application/x-zip-compressed' ||
                path.extname(file.originalname).toLowerCase() === '.zip';
  
  if (isZip) {
    cb(null, true);
  } else {
    cb(fileRejection('SCORM file must be a ZIP file'), false);
  }
};

const scormStorage = memoryStorage;

// Configure multer
const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB max file size
  },
});

// Middleware for multiple files (for activity media)
const uploadActivityMedia = upload.fields([
  { name: 'images', maxCount: 10 },
  { name: 'videos', maxCount: 5 },
  { name: 'audio', maxCount: 5 },
]);

// Configure multer for SCORM files
const uploadScorm = multer({
  storage: scormStorage,
  fileFilter: scormFileFilter,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max file size for SCORM
  },
});

// Middleware for activity uploads (SCORM file + cover image)
const uploadActivity = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'scormFile') {
      // SCORM file must be ZIP
      const isZip = file.mimetype === 'application/zip' || 
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      // Cover image must be an image
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(null, true);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max file size
  },
}).fields([
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for activity update (SCORM package + cover image)
const uploadActivityUpdate = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection('Only scormFile and coverImage are allowed for updates'), false);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
}).fields([
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for book uploads (SCORM file + cover image) - same as activity
const uploadBook = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' || 
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(null, true);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max file size
  },
}).fields([
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for book update (package ZIP + cover image)
const uploadBookUpdate = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('Package file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection('Only scormFile and coverImage are allowed for updates'), false);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
}).fields([
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for video uploads (video file + SCORM file + cover image)
const uploadVideo = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'videoFile') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Video file must be a video file'), false);
      }
    } else if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' || 
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'html5File') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('HTML5 package must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(null, true);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max file size
  },
}).fields([
  { name: 'videoFile', maxCount: 1 },
  { name: 'scormFile', maxCount: 1 },
  { name: 'html5File', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for video update (main video, SCORM, HTML5 follow-up, cover image)
const uploadVideoUpdate = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'videoFile') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Video file must be a video file'), false);
      }
    } else if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else if (file.fieldname === 'html5File') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('HTML5 package must be a ZIP file'), false);
      }
    } else {
      cb(fileRejection('Invalid file field for video update'), false);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
}).fields([
  { name: 'videoFile', maxCount: 1 },
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
  { name: 'html5File', maxCount: 1 },
]);

// Middleware for audio assignment uploads (reference audio + cover image)
const uploadAudioAssignment = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'referenceAudio') {
      if (file.mimetype.startsWith('audio/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Reference audio must be an audio file'), false);
      }
    } else if (file.fieldname === 'instructionVideo') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Instruction video must be a video file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(null, true);
    }
  },
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB max file size
  },
}).fields([
  { name: 'referenceAudio', maxCount: 1 },
  { name: 'instructionVideo', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for audio assignment update (reference audio, cover image, instruction video)
const uploadAudioAssignmentUpdate = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'referenceAudio') {
      if (file.mimetype.startsWith('audio/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Reference audio must be an audio file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else if (file.fieldname === 'instructionVideo') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Instruction video must be a video file'), false);
      }
    } else {
      cb(fileRejection('Only referenceAudio, coverImage, and instructionVideo are allowed for updates'), false);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
}).fields([
  { name: 'referenceAudio', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
  { name: 'instructionVideo', maxCount: 1 },
]);

// Middleware for course cover image upload
const uploadCourse = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection('Only cover image is allowed'), false);
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max file size for images
  },
}).fields([
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for chant creation (audio, scormFile, coverImage - all optional)
const uploadChant = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'audio') {
      if (file.mimetype.startsWith('audio/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Audio must be an audio file'), false);
      }
    } else if (file.fieldname === 'instructionVideo') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Instruction video must be a video file'), false);
      }
    } else if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' || 
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(null, true);
    }
  },
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB max file size
  },
}).fields([
  { name: 'audio', maxCount: 1 },
  { name: 'instructionVideo', maxCount: 1 },
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for chant update (audio, SCORM, cover image, instruction video)
const uploadChantUpdate = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'audio') {
      if (file.mimetype.startsWith('audio/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Audio must be an audio file'), false);
      }
    } else if (file.fieldname === 'instructionVideo') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Instruction video must be a video file'), false);
      }
    } else if (file.fieldname === 'scormFile') {
      const isZip = file.mimetype === 'application/zip' ||
                    file.mimetype === 'application/x-zip-compressed' ||
                    path.extname(file.originalname).toLowerCase() === '.zip';
      if (isZip) {
        cb(null, true);
      } else {
        cb(fileRejection('SCORM file must be a ZIP file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection('Invalid file field for chant update'), false);
    }
  },
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
}).fields([
  { name: 'audio', maxCount: 1 },
  { name: 'instructionVideo', maxCount: 1 },
  { name: 'scormFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for child recorded audio submissions (single audio file)
// Field name: recordedAudio
const uploadRecordedAudio = upload.single('recordedAudio');

/**
 * Only run multer when the request is multipart.
 * Watch-only chant completion sends JSON and must not go through multer.
 */
const uploadRecordedAudioIfMultipart = (req, res, next) => {
  const contentType = String(req.headers['content-type'] || '');
  if (contentType.includes('multipart/form-data')) {
    return uploadRecordedAudio(req, res, next);
  }
  return next();
};

// Middleware for explore content uploads (video file + cover photo for all video types)
// Disk storage: large videos stream to S3 from disk (see s3.service uploadFileFromMulter).
const uploadExplore = multer({
  storage: exploreUploadDiskStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'videoFile') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Video file must be a video file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
    }
  },
  limits: {
    fileSize: exploreVideoMaxFileBytes,
  },
}).fields([
  { name: 'videoFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for explore content update (video file + cover photo)
const uploadExploreUpdate = multer({
  storage: exploreUploadDiskStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'videoFile') {
      if (file.mimetype.startsWith('video/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Video file must be a video file'), false);
      }
    } else if (file.fieldname === 'coverImage') {
      if (file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(fileRejection('Cover image must be an image file'), false);
      }
    } else {
      cb(fileRejection('Only videoFile and coverImage are allowed for updates'), false);
    }
  },
  limits: {
    fileSize: exploreVideoMaxFileBytes,
  },
}).fields([
  { name: 'videoFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for KidsWall image uploads
const uploadKidsWallImage = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    // Only allow image files
    const allowedImageMimes = [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/gif',
      'image/webp',
    ];

    if (allowedImageMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        fileRejection('Invalid file type. Only image files (JPEG, PNG, GIF, WebP) are allowed'),
        false
      );
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB max file size
  },
});

// Middleware for program printable uploads (PDF + optional cover image)
// - Field: pdfFile (application/pdf)
// - Field: coverImage (image/*)
const uploadProgramPrintable = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'pdfFile') {
      if (file.mimetype === 'application/pdf') return cb(null, true);
      return cb(fileRejection('Printable must be a PDF file'), false);
    }

    if (file.fieldname === 'coverImage') {
      if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
      return cb(fileRejection('Cover image must be an image file'), false);
    }

    return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
  },
  limits: {
    // PDFs tend to be small; allow up to 50MB
    fileSize: 50 * 1024 * 1024,
  },
}).fields([
  { name: 'pdfFile', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 },
]);

// Middleware for Star Cam vocab uploads: image, main audio, try-again + success audio, optional intro audio, optional pronunciation video
const uploadStarCamVocab = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'image') {
      if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
      return cb(fileRejection('image must be an image file'), false);
    }
    if (file.fieldname === 'audio' || file.fieldname === 'introAudio' || file.fieldname === 'tryAgainAudio' || file.fieldname === 'successAudio') {
      if (file.mimetype && file.mimetype.startsWith('audio/')) return cb(null, true);
      return cb(fileRejection(`${file.fieldname} must be an audio file`), false);
    }
    if (file.fieldname === 'pronunciationVideo') {
      if (file.mimetype && file.mimetype.startsWith('video/')) return cb(null, true);
      return cb(fileRejection('pronunciationVideo must be a video file'), false);
    }
    return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
  },
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'audio', maxCount: 1 },
  { name: 'introAudio', maxCount: 1 },
  { name: 'tryAgainAudio', maxCount: 1 },
  { name: 'successAudio', maxCount: 1 },
  { name: 'pronunciationVideo', maxCount: 1 },
]);

// Middleware for Star Cam mission image upload (one image)
const uploadStarCamMissionImage = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname !== 'image') return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
    if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
    return cb(fileRejection('image must be an image file'), false);
  },
  limits: {
    fileSize: 20 * 1024 * 1024,
  },
}).fields([
  { name: 'image', maxCount: 1 },
]);

// Middleware for Star Cam mission-level media (short video + reward audio + reward video)
const uploadStarCamMissionMedia = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname === 'shortVideo') {
      if (file.mimetype && file.mimetype.startsWith('video/')) return cb(null, true);
      return cb(fileRejection('shortVideo must be a video file'), false);
    }
    if (file.fieldname === 'missionIntroAudio') {
      if (file.mimetype && file.mimetype.startsWith('audio/')) return cb(null, true);
      return cb(fileRejection('missionIntroAudio must be an audio file'), false);
    }
    if (file.fieldname === 'rewardAudio') {
      if (file.mimetype && file.mimetype.startsWith('audio/')) return cb(null, true);
      return cb(fileRejection('rewardAudio must be an audio file'), false);
    }
    if (file.fieldname === 'rewardVideo') {
      if (file.mimetype && file.mimetype.startsWith('video/')) return cb(null, true);
      return cb(fileRejection('rewardVideo must be a video file'), false);
    }
    return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
  },
  limits: {
    fileSize: 100 * 1024 * 1024,
  },
}).fields([
  { name: 'shortVideo', maxCount: 1 },
  { name: 'missionIntroAudio', maxCount: 1 },
  { name: 'rewardAudio', maxCount: 1 },
  { name: 'rewardVideo', maxCount: 1 },
]);

// Star Cam object detection: single camera capture (multipart field: image)
const uploadStarCamDetectImage = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname !== 'image') return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
    if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
    return cb(fileRejection('image must be an image file'), false);
  },
  limits: {
    fileSize: 15 * 1024 * 1024,
  },
}).single('image');

// Cover image only (live streams, meetings, courses, etc.)
const uploadCoverImage = uploadCourse;

const uploadNotificationImage = multer({
  storage: memoryStorage,
  fileFilter: function (req, file, cb) {
    if (file.fieldname !== 'image') return cb(fileRejection(`Unknown field: ${file.fieldname}`), false);
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) return cb(null, true);
    return cb(fileRejection('Notification image must be JPG, PNG, or WebP'), false);
  },
  limits: {
    fileSize: 8 * 1024 * 1024,
  },
}).fields([{ name: 'image', maxCount: 1 }]);

module.exports = {
  upload,
  uploadCoverImage,
  uploadActivityMedia,
  uploadScorm,
  uploadActivity,
  uploadActivityUpdate,
  uploadBook,
  uploadBookUpdate,
  uploadVideo,
  uploadVideoUpdate,
  uploadAudioAssignment,
  uploadAudioAssignmentUpdate,
  uploadChant,
  uploadChantUpdate,
  uploadRecordedAudio,
  uploadRecordedAudioIfMultipart,
  uploadCourse,
  uploadExplore,
  uploadExploreUpdate,
  uploadKidsWallImage,
  uploadProgramPrintable,
  uploadStarCamVocab,
  uploadStarCamMissionImage,
  uploadStarCamMissionMedia,
  uploadStarCamDetectImage,
  uploadNotificationImage,
};

