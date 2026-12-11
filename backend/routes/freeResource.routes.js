const express = require('express');
const router = express.Router();
const controller = require('../controllers/freeResource.controller');
const { freeResourceLimiter } = require('../middleware/rateLimit');

/**
 * Free Resources page of the sales site (public).
 *
 * Base path: /api/free-resources
 *
 * GET  /        - cards of the published experiences marked as free (?lang=pt|es). No video links.
 * POST /:uuid   - one of them with its videos and printable, for a device that passed the email check
 *                 (token from POST /api/experience/verify)
 */
router.use(freeResourceLimiter);

router.get('/', controller.list);
router.post('/:uuid', controller.open);

module.exports = router;
