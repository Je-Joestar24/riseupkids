/**
 * Free Resources (/api/free-resources): what the sales site reads. No account is involved.
 *
 *   200 { success, data }                 the cards, or one experience
 *   403 EXPERIENCE_TOKEN_INVALID          the email check has not been passed on this device (or has expired)
 *   404 EXPERIENCE_NOT_FOUND              no such free experience
 *
 * The "pass" is the same signed device token as the free Smoothie page: POST /api/experience/verify issues
 * it, so one email check opens everything free. Never a 401: this is not a login, and a 401 must never
 * look like a logout.
 */

const service = require('../services/freeResource.service');
const {
  normalizeExperienceLanguage,
  verifyExperienceToken,
} = require('../services/experienceAccess.service');
const { ExperienceError } = require('../utils/experienceValidation.util');

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof ExperienceError) {
      const body = { success: false, code: error.code, message: error.message };
      if (req.id) body.requestId = req.id;
      return res.status(error.statusCode).json(body);
    }
    return next(error);
  }
};

/** @route GET /api/free-resources?lang=pt|es|en */
const list = handle(async (req, res) => {
  const data = await service.listFreeResources(service.textLanguage(req.query.lang));
  // An admin switching one off must show straight away.
  res.set('Cache-Control', 'no-cache');
  res.status(200).json({ success: true, data });
});

/**
 * @route POST /api/free-resources/:uuid   body: { token, language }
 * A POST so that the token is never part of an address. The sign-up exists in Portuguese and Spanish only, so
 * the English page passes with the Portuguese token and still gets the English (main) text.
 */
const open = handle(async (req, res) => {
  if (!verifyExperienceToken(req.body?.token, normalizeExperienceLanguage(req.body?.language))) {
    throw new ExperienceError(403, 'EXPERIENCE_TOKEN_INVALID', 'Please enter your email again.');
  }
  const data = await service.getFreeResource(req.params.uuid, service.textLanguage(req.body?.language));
  res.set('Cache-Control', 'private, no-store');
  res.status(200).json({ success: true, data });
});

module.exports = { list, open };
