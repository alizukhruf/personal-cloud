import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { q, nowIso } from '../db.js';
import {
  createSession,
  getSettings,
  publicUser,
  requireAuth,
  revokeCurrentSession,
  serializeSession,
} from '../middleware/auth.js';
import { asyncHandler, badRequest, unauthorized } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';

const router = Router();

const DUMMY_HASH = bcrypt.hashSync('my-personal-cloud-placeholder', 10);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      error: {
        message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
        code: 'rate_limited',
      },
    });
  },
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AVATAR_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i;
const AVATAR_MAX_LENGTH = 900_000;

router.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      throw badRequest('Enter your username and password.', 'missing_credentials');
    }

    const user = q.get('SELECT * FROM users WHERE username = ? COLLATE NOCASE', username.trim().slice(0, 64));
    const hash = user ? user.password_hash : DUMMY_HASH;
    const valid = await bcrypt.compare(password.slice(0, 200), hash);

    if (!user || !valid) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      throw unauthorized('Incorrect username or password.', 'invalid_credentials');
    }

    createSession(req, res, user.id);
    const timestamp = nowIso();
    q.run('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', timestamp, timestamp, user.id);
    logActivity({
      userId: user.id,
      action: 'login',
      itemType: 'account',
      itemId: user.id,
      itemName: user.username,
      detail: JSON.stringify({ ip: req.ip || null }),
    });

    const fresh = q.get('SELECT * FROM users WHERE id = ?', user.id);
    res.json({ user: publicUser(fresh), settings: getSettings(user.id) });
  }),
);

router.post('/logout', (req, res) => {
  const hadSession = Boolean(req.cookies?.[config.cookieName]);
  revokeCurrentSession(req, res);
  res.json({ ok: true, hadSession });
});

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({
      user: publicUser(req.user),
      settings: getSettings(req.user.id),
      sessionId: req.sessionId,
    });
  }),
);

router.patch(
  '/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { displayName, email, avatarUrl } = req.body || {};
    const updates = [];
    const params = [];

    if (displayName !== undefined) {
      const value = String(displayName).trim();
      if (value.length < 1 || value.length > 60) {
        throw badRequest('Display name must be between 1 and 60 characters.', 'invalid_display_name');
      }
      updates.push('display_name = ?');
      params.push(value);
    }

    if (email !== undefined) {
      const value = String(email).trim();
      if (value && !EMAIL_RE.test(value)) {
        throw badRequest('Enter a valid email address.', 'invalid_email');
      }
      updates.push('email = ?');
      params.push(value || null);
    }

    if (avatarUrl !== undefined) {
      const value = avatarUrl == null ? '' : String(avatarUrl).trim();
      if (value && (!AVATAR_RE.test(value) || value.length > AVATAR_MAX_LENGTH)) {
        throw badRequest('Choose a smaller PNG, JPG, WebP or GIF image.', 'invalid_avatar');
      }
      updates.push('avatar_url = ?');
      params.push(value || null);
    }

    if (!updates.length) throw badRequest('Nothing to update.', 'no_changes');

    updates.push('updated_at = ?');
    params.push(nowIso(), req.user.id);
    q.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, ...params);

    const fresh = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
    res.json({ user: publicUser(fresh), message: 'Profile updated.' });
  }),
);

router.post(
  '/password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      throw badRequest('Enter your current and new password.', 'missing_passwords');
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw badRequest('The new password must be at least 8 characters long.', 'weak_password');
    }
    if (newPassword === currentPassword) {
      throw badRequest('Choose a new password that is different from the current one.', 'password_reused');
    }

    const valid = await bcrypt.compare(currentPassword, req.user.password_hash);
    if (!valid) throw unauthorized('Your current password is incorrect.', 'invalid_current_password');

    const hash = await bcrypt.hash(newPassword, 12);
    q.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, nowIso(), req.user.id);
    q.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL',
      nowIso(),
      req.user.id,
      req.sessionId,
    );
    logActivity({
      userId: req.user.id,
      action: 'password_change',
      itemType: 'account',
      itemId: req.user.id,
      itemName: req.user.username,
    });

    res.json({ message: 'Password updated. Other sessions have been signed out.' });
  }),
);

router.get(
  '/sessions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = q.all(
      'SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC',
      req.user.id,
    );
    res.json({ sessions: rows.map((row) => serializeSession(row, req.sessionId)) });
  }),
);

router.post(
  '/sessions/revoke-others',
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = q.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL',
      nowIso(),
      req.user.id,
      req.sessionId,
    );
    res.json({ message: 'Other sessions signed out.', revoked: Number(result.changes || 0) });
  }),
);

router.delete(
  '/sessions/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const session = q.get('SELECT * FROM sessions WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
    if (!session) throw badRequest('Session not found.', 'session_not_found');
    q.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', nowIso(), session.id);
    res.json({
      message: session.id === req.sessionId ? 'Signed out.' : 'Session revoked.',
      current: session.id === req.sessionId,
    });
  }),
);

export default router;
