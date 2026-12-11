/**
 * The public side of Experiences: the Free Resources page on the sales site.
 *
 * Only an experience that is BOTH published and marked as a free resource exists here. Two views of it:
 *  - the card (anyone): title, description, cover and how many videos. No video link, no printable.
 *  - the whole thing (only after the email check, enforced by the controller): videos and printable.
 *
 * A draft, a not-free, a deleted, an unknown and a malformed id are all the same "not found".
 */

const Experience = require('../models/Experience');
const { ExperienceError, isValidExperienceUuid } = require('../utils/experienceValidation.util');
const { toPrintable } = require('./experienceChild.service');

/** A safety net, not a page size: the page shows one list. */
const FREE_LIST_MAX = 100;

const VISIBLE = Object.freeze({ isPublished: true, isFreeResource: true });

// Only what each view needs. A video link never even leaves the database for the public list.
const CARD_FIELDS = 'uuid title description translations coverImage videos._id';
const DETAIL_FIELDS = 'uuid title description translations coverImage videos printable';

/** Spanish falls back to Portuguese, and both fall back to the main text the app shows. English is the main text. */
const FALLBACKS = Object.freeze({ pt: ['pt'], es: ['es', 'pt'], en: [] });

/** The language of the words on the page. Anything unknown reads as Portuguese, the site's default. */
function textLanguage(value) {
  const code = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(FALLBACKS, code) ? code : 'pt';
}

function localized(doc, field, language) {
  for (const code of FALLBACKS[language] || FALLBACKS.pt) {
    const text = doc.translations && doc.translations[code] && doc.translations[code][field];
    if (text) return text;
  }
  return doc[field] || '';
}

function toCard(doc, language) {
  return {
    uuid: doc.uuid,
    title: localized(doc, 'title', language),
    description: localized(doc, 'description', language),
    coverImage: doc.coverImage || null,
    videoCount: Array.isArray(doc.videos) ? doc.videos.length : 0,
  };
}

/** @param {'pt'|'es'|'en'} language */
async function listFreeResources(language) {
  const docs = await Experience.find(VISIBLE)
    .select(CARD_FIELDS)
    .sort({ order: 1, createdAt: 1 })
    .limit(FREE_LIST_MAX)
    .lean();
  return docs.map((doc) => toCard(doc, language));
}

/**
 * @param {string} uuid
 * @param {'pt'|'es'|'en'} language
 */
async function getFreeResource(uuid, language) {
  const notFound = () => new ExperienceError(404, 'EXPERIENCE_NOT_FOUND', 'Experience not found.');
  if (!isValidExperienceUuid(uuid)) throw notFound();
  const doc = await Experience.findOne({ ...VISIBLE, uuid }).select(DETAIL_FIELDS).lean();
  if (!doc) throw notFound();
  return {
    uuid: doc.uuid,
    title: localized(doc, 'title', language),
    description: localized(doc, 'description', language),
    coverImage: doc.coverImage || null,
    videos: (doc.videos || []).map((video, index) => ({
      id: String(video._id),
      title: video.title,
      embedUrl: video.embedUrl,
      position: index + 1,
    })),
    printable: toPrintable(doc.printable),
  };
}

module.exports = { listFreeResources, getFreeResource, textLanguage, FREE_LIST_MAX };
