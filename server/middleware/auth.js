import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { q, nowIso } from '../db.js';
import { parseAppearance } from '../lib/appearance.js';
import { unauthorized } from '../lib/errors.js';

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email || '',
    role: row.role,
    avatarUrl: row.avatar_url || '',
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at || null,
  };
}

export function getSettings(userId) {
  let settings = q.get('SELECT * FROM user_settings WHERE user_id = ?', userId);
  if (!settings) {
    q.run(
      `INSERT INTO user_settings (user_id, theme, compact, default_view, updated_at)
       VALUES (?, 'dark', 0, 'grid', ?)`,
      userId,
      nowIso(),
    );
    settings = q.get('SELECT * FROM user_settings WHERE user_id = ?', userId);
  }
  return {
    theme: settings.theme || 'dark',
    compact: Boolean(settings.compact),
    defaultView: settings.default_view === 'list' ? 'list' : 'grid',
    appearance: parseAppearance(settings.appearance_json),
    updatedAt: settings.updated_at,
  };
}

function baseCookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(req.secure),
    path: '/',
  };
}

export function createSession(req, res, userId) {
  const sessionId = crypto.randomUUID();
  const timestamp = nowIso();
  q.run(
    `INSERT INTO sessions (id, user_id, ip, user_agent, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    sessionId,
    userId,
    req.ip || null,
    (req.get('user-agent') || '').slice(0, 400) || null,
    timestamp,
    timestamp,
  );

  const token = jwt.sign({ sub: userId, sid: sessionId }, config.jwtSecret, {
    expiresIn: `${config.sessionDays}d`,
  });

  res.cookie(config.cookieName, token, {
    ...baseCookieOptions(req),
    maxAge: config.sessionDays * 24 * 60 * 60 * 1000,
  });

  return sessionId;
}

export function revokeCurrentSession(req, res) {
  const token = req.cookies?.[config.cookieName];
  if (token) {
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      if (payload.sid) {
        q.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', nowIso(), payload.sid);
      }
    } catch {
      /* invalid/expired token: nothing to revoke */
    }
  }
  res.clearCookie(config.cookieName, baseCookieOptions(req));
}

export function requireAuth(req, res, next) {
  const token = req.cookies?.[config.cookieName];
  if (!token) {
    return next(unauthorized('Please sign in to continue.'));
  }

  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    res.clearCookie(config.cookieName, baseCookieOptions(req));
    return next(unauthorized('Your session has expired. Please sign in again.', 'session_expired'));
  }

  const session = q.get('SELECT * FROM sessions WHERE id = ? AND user_id = ?', payload.sid, payload.sub);
  if (!session || session.revoked_at) {
    res.clearCookie(config.cookieName, baseCookieOptions(req));
    return next(unauthorized('Your session is no longer valid. Please sign in again.', 'session_revoked'));
  }

  const user = q.get('SELECT * FROM users WHERE id = ?', payload.sub);
  if (!user) {
    return next(unauthorized('Account not found.', 'account_missing'));
  }

  req.user = user;
  req.sessionId = session.id;

  const lastSeen = new Date(session.last_seen_at).getTime();
  if (Number.isFinite(lastSeen) && Date.now() - lastSeen > 5 * 60 * 1000) {
    q.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', nowIso(), session.id);
  }

  return next();
}

export function serializeSession(row, currentSessionId) {
  return {
    id: row.id,
    ip: row.ip || 'Unknown network',
    userAgent: row.user_agent || 'Unknown device',
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    current: row.id === currentSessionId,
  };
}
