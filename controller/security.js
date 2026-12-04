/**
 * Authentication, host validation, CSRF/Origin checks and rate limiting for the
 * independent Server Controller (127.0.0.1:3102) and the Web Manager
 * (127.0.0.1:3101, optionally proxied by Tailscale Serve under /manager).
 */
import crypto from 'node:crypto';
import { ensureControllerToken } from './config.js';

export const SESSION_COOKIE = 'mpc_manager_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 64;

const sessions = new Map();

export function constantTimeEquals(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string' || !candidate || !expected) return false;
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function verifyToken(candidate) {
  return constantTimeEquals(String(candidate || ''), ensureControllerToken());
}

/** Parse a Host header into a lowercase hostname without the port. */
export function hostHeaderName(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 0 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(':')[0];
}

export function isLoopbackHostname(hostname) {
  const name = String(hostname || '').toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '::1' || name === '[::1]';
}

export function isTailnetHostname(hostname) {
  return /^[a-z0-9][a-z0-9.-]*\.ts\.net$/.test(String(hostname || '').toLowerCase());
}

export function isLoopbackAddress(address) {
  const value = String(address || '').toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

/** True when Tailscale Serve (or another local reverse proxy) sent the request. */
export function isProxiedRequest(req) {
  return Boolean(
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['tailscale-user-login'] ||
    req.headers['tailscale-user-name'],
  );
}

/**
 * The request came straight from this PC: loopback socket, loopback Host, and
 * no proxy headers that a client could spoof to pretend to be local.
 */
export function isDirectLoopbackRequest(req) {
  const host = hostHeaderName(req.headers.host);
  return isLoopbackAddress(req.socket?.remoteAddress) && isLoopbackHostname(host) && !isProxiedRequest(req);
}

export function requestHostnames(req) {
  const names = new Set();
  const host = hostHeaderName(req.headers.host);
  if (host) names.add(host);
  const forwarded = String(req.headers['x-forwarded-host'] || '').split(',')[0];
  const forwardedName = hostHeaderName(forwarded);
  if (forwardedName) names.add(forwardedName);
  return [...names];
}

export function clientAddress(req) {
  if (!isDirectLoopbackRequest(req)) {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return String(req.socket?.remoteAddress || 'unknown');
}

function parseCookies(header) {
  const jar = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        jar[name] = decodeURIComponent(value);
      } catch {
        jar[name] = value;
      }
    }
  }
  return jar;
}

export function createSession(req) {
  while (sessions.size >= MAX_SESSIONS) {
    sessions.delete(sessions.keys().next().value);
  }
  const id = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  sessions.set(id, { id, createdAt: now, lastSeenAt: now, address: clientAddress(req) });
  return id;
}

export function getSession(req) {
  const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (Date.now() - session.lastSeenAt > SESSION_TTL_MS) {
    sessions.delete(id);
    return null;
  }
  session.lastSeenAt = Date.now();
  return session;
}

export function destroySession(req) {
  const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (id) sessions.delete(id);
  return id || '';
}

export function sessionCookie(req, id) {
  const secure = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(id)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

/**
 * Reject cross-site mutations. Browsers send Origin on fetch POSTs; when it is
 * present its host must match the Host (or X-Forwarded-Host) of the request.
 */
export function isAllowedOrigin(req) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  if (origin === 'null') return false;
  let originHost = '';
  try {
    originHost = hostHeaderName(new URL(origin).host);
  } catch {
    return false;
  }
  return requestHostnames(req).includes(originHost);
}
/** Sliding-window rate limiter keyed by client address. */
export class RateLimiter {
  constructor({ windowMs, limit }) {
    this.windowMs = windowMs;
    this.limit = limit;
    this.buckets = new Map();
    const timer = setInterval(() => this.cleanup(), Math.max(windowMs, 60_000));
    timer.unref?.();
  }

  cleanup() {
    const cutoff = Date.now() - this.windowMs;
    for (const [key, hits] of this.buckets) {
      const remaining = hits.filter((time) => time > cutoff);
      if (remaining.length) this.buckets.set(key, remaining);
      else this.buckets.delete(key);
    }
  }

  consume(key) {
    const bucketKey = String(key || 'unknown');
    const cutoff = Date.now() - this.windowMs;
    const hits = (this.buckets.get(bucketKey) || []).filter((time) => time > cutoff);
    if (hits.length >= this.limit) {
      this.buckets.set(bucketKey, hits);
      const retryAfterMs = Math.max(1, this.windowMs - (Date.now() - hits[0]));
      return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000), remaining: 0 };
    }
    hits.push(Date.now());
    this.buckets.set(bucketKey, hits);
    return { allowed: true, retryAfterSeconds: 0, remaining: this.limit - hits.length };
  }
}

export const limiters = {
  login: new RateLimiter({ windowMs: 5 * 60_000, limit: 8 }),
  mutation: new RateLimiter({ windowMs: 60_000, limit: 30 }),
  read: new RateLimiter({ windowMs: 60_000, limit: 240 }),
};

/** Keep secrets out of logs and API responses. */
export function redactSecret(value) {
  const text = String(value || '');
  return text.length > 8 ? `${text.slice(0, 4)}...${text.slice(-4)}` : '***';
}
