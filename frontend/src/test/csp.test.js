import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const indexHtmlPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../index.html'
);
const html = readFileSync(indexHtmlPath, 'utf-8');

describe('index.html Content-Security-Policy meta tag', () => {
  it('is present', () => {
    expect(html).toMatch(/<meta\s+http-equiv="Content-Security-Policy"/);
  });

  it('restricts script-src to self only (no inline scripts in this SPA)', () => {
    expect(html).toMatch(/script-src 'self';/);
  });

  it('blocks plugins via object-src none', () => {
    expect(html).toMatch(/object-src 'none'/);
  });

  it('allows the production API origin for XHR/fetch', () => {
    expect(html).toMatch(/connect-src[^;]*https:\/\/api\.riseup\.kids/);
  });

  // The built-in book builder (admins and content creators) turns the pictures/audio a person adds, which the page
  // holds as data: or blob: addresses, into files with fetch() before uploading them. Without these the browser
  // blocks that fetch and "Save as draft" / "Publish" silently do nothing. Both only read what is already in the
  // page (no network request leaves the browser), so they open no way to send data out.
  it('lets the book builder read its own data: and blob: files (fetch)', () => {
    const connect = html.match(/connect-src([^;]*);/)?.[1] ?? '';
    expect(connect).toMatch(/(^|\s)data:(\s|$)/);
    expect(connect).toMatch(/(^|\s)blob:(\s|$)/);
  });

  it('lets the audio the builder just added (a data: address) be played back', () => {
    const media = html.match(/media-src([^;]*);/)?.[1] ?? '';
    expect(media).toMatch(/(^|\s)data:(\s|$)/);
    expect(media).toMatch(/(^|\s)blob:(\s|$)/);
  });

  it('does not open connect-src to every https site or to a wildcard', () => {
    const connect = html.match(/connect-src([^;]*);/)?.[1] ?? '';
    expect(connect).not.toMatch(/(^|\s)https:(\s|$)/);
    expect(connect).not.toMatch(/(^|\s)\*(\s|$)/);
  });
});
