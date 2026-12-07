import fs from 'node:fs';
import path from 'node:path';
import { contentType } from 'mime-types';

/*
 * Static text is transferred compressed.
 *
 * The front end ships ~450 kB of JavaScript and ~340 kB of CSS, and until now
 * every one of those bytes crossed the wire (loopback, LAN and the tailnet)
 * exactly as built, because Express was serving the folder as-is. `npm run
 * build` now writes a Brotli and a gzip twin next to every text asset
 * (scripts/precompress.mjs), and this middleware hands the browser the twin it
 * says it accepts. Nothing is compressed per request, so it costs no CPU.
 *
 * Only files that actually have a `.br`/`.gz` sibling are touched; everything
 * else falls through to the normal static handler.
 */

const ENCODINGS = [
  { token: 'br', extension: '.br' },
  { token: 'gzip', extension: '.gz' },
];

const ASSET_CACHE = 'public, max-age=31536000, immutable';
const FILE_CACHE = 'public, max-age=3600';
const DOCUMENT_CACHE = 'no-cache';

/** Add a value to `Vary` without dropping what is already there. */
function addVary(res, value) {
  const existing = String(res.getHeader('Vary') || '');
  if (!existing) {
    res.setHeader('Vary', value);
    return;
  }
  if (existing.toLowerCase().split(/,\s*/).includes(value.toLowerCase())) return;
  res.setHeader('Vary', `${existing}, ${value}`);
}

function cacheControlFor(relative) {
  if (relative === 'index.html') return DOCUMENT_CACHE;
  if (relative.startsWith('assets/')) return ASSET_CACHE;
  return FILE_CACHE;
}

/**
 * @param {string} distDir absolute path of the built front end (web/dist)
 */
export function servePrecompressed(distDir) {
  const root = path.resolve(distDir);

  return function precompressedStatic(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.headers.range) return next(); // range requests need the raw file
    if (req.path.startsWith('/api/')) return next();

    const accepted = String(req.headers['accept-encoding'] || '');
    const encoding = ENCODINGS.find((item) => accepted.includes(item.token));
    if (!encoding) return next();

    let relative;
    try {
      relative = decodeURIComponent(req.path);
    } catch {
      return next(); // malformed escape sequence: let Express answer 400
    }
    if (relative === '/' || relative === '') relative = '/index.html';
    relative = relative.replace(/^\/+/, '');

    const target = path.resolve(root, relative);
    // Never step outside the build folder.
    if (target !== root && !target.startsWith(root + path.sep)) return next();

    let stats;
    try {
      stats = fs.statSync(target + encoding.extension);
    } catch {
      return next(); // no pre-compressed twin: serve the original
    }
    if (!stats.isFile()) return next();

    res.setHeader('Content-Encoding', encoding.token);
    res.setHeader('Content-Length', String(stats.size));
    res.setHeader('Cache-Control', cacheControlFor(relative));
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', contentType(target) || 'application/octet-stream');
    }
    addVary(res, 'Accept-Encoding');
    // The uncompressed file would be served by a handler that also sets these.
    res.setHeader('Last-Modified', stats.mtime.toUTCString());

    if (req.method === 'HEAD') {
      res.end();
      return undefined;
    }

    const stream = fs.createReadStream(target + encoding.extension);
    stream.on('error', () => {
      // Headers are already out, so the only honest answer is a short body.
      res.destroy();
    });
    stream.pipe(res);
    return undefined;
  };
}
