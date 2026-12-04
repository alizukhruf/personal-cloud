import crypto from 'node:crypto';
import { Router } from 'express';
import { nowIso, q } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { logActivity } from '../lib/activity.js';
import { badRequest, notFound } from '../lib/errors.js';

/**
 * Notepad
 * -------
 * One row per note, owned by the signed-in user. Notes are stored as Markdown so
 * they can be searched server-side, exported as `.md` and opened anywhere.
 * The editor auto-saves through PATCH, so there is no separate "save" state to
 * lose when the desktop app is closed.
 */

const router = Router();
router.use(requireAuth);

const MAX_TITLE = 180;
const MAX_BODY = 200_000;
const COLORS = new Set(['blue', 'violet', 'teal', 'amber', 'rose', 'slate']);

function serializeNote(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body || '',
    color: row.color || 'blue',
    pinned: Boolean(row.pinned),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE);
}

/** First non-empty line of the body, with Markdown decoration stripped. */
function titleFromBody(body) {
  const line = String(body || '')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find(Boolean);
  if (!line) return '';
  return cleanTitle(
    line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^>\s+/, '')
      .replace(/[*_`~]/g, ''),
  );
}

function cleanBody(value) {
  const body = String(value ?? '');
  if (body.length > MAX_BODY) {
    throw badRequest('This note is too large. Keep it under 200,000 characters.', 'note_too_large');
  }
  return body;
}

function cleanColor(value, fallback = 'blue') {
  const color = String(value || '')
    .trim()
    .toLowerCase();
  return COLORS.has(color) ? color : fallback;
}

function findNote(id, ownerId) {
  const row = q.get('SELECT * FROM notes WHERE id = ? AND owner_id = ?', id, ownerId);
  if (!row) throw notFound('Note not found.');
  return row;
}

router.get('/', (req, res, next) => {
  try {
    const search = String(req.query.q || '').trim();
    const rows = search
      ? q.all(
          `SELECT * FROM notes
            WHERE owner_id = ? AND (title LIKE ? COLLATE NOCASE OR body LIKE ? COLLATE NOCASE)
            ORDER BY pinned DESC, updated_at DESC
            LIMIT 500`,
          req.user.id,
          `%${search}%`,
          `%${search}%`,
        )
      : q.all(
          `SELECT * FROM notes WHERE owner_id = ?
            ORDER BY pinned DESC, updated_at DESC
            LIMIT 500`,
          req.user.id,
        );
    res.json({ notes: rows.map(serializeNote), count: rows.length, search });
  } catch (error) {
    next(error);
  }
});

router.post('/', (req, res, next) => {
  try {
    const body = cleanBody(req.body?.body);
    const title = cleanTitle(req.body?.title) || titleFromBody(body) || 'Untitled note';
    const color = cleanColor(req.body?.color);
    const id = crypto.randomUUID();
    const timestamp = nowIso();
    q.run(
      `INSERT INTO notes (id, owner_id, title, body, color, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      req.user.id,
      title,
      body,
      color,
      req.body?.pinned ? 1 : 0,
      timestamp,
      timestamp,
    );
    logActivity({
      userId: req.user.id,
      action: 'note_create',
      itemType: 'note',
      itemId: id,
      itemName: title,
    });
    res.status(201).json({ note: serializeNote(findNote(id, req.user.id)), message: 'Note created.' });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', (req, res, next) => {
  try {
    const note = findNote(req.params.id, req.user.id);
    const body = req.body || {};
    const changes = [];
    const params = [];

    if (body.body !== undefined) {
      const nextBody = cleanBody(body.body);
      changes.push('body = ?');
      params.push(nextBody);
      // Keep an auto-generated title in sync while the note has no real title.
      if (body.title === undefined && (!cleanTitle(note.title) || note.title === 'Untitled note')) {
        changes.push('title = ?');
        params.push(titleFromBody(nextBody) || 'Untitled note');
      }
    }
    if (body.title !== undefined) {
      const title = cleanTitle(body.title) || titleFromBody(body.body ?? note.body) || 'Untitled note';
      changes.push('title = ?');
      params.push(title);
    }
    if (body.color !== undefined) {
      changes.push('color = ?');
      params.push(cleanColor(body.color, note.color));
    }
    if (body.pinned !== undefined) {
      changes.push('pinned = ?');
      params.push(body.pinned ? 1 : 0);
    }

    if (!changes.length) {
      return res.json({ note: serializeNote(note), message: 'No changes.' });
    }

    changes.push('updated_at = ?');
    params.push(nowIso(), note.id);
    q.run(`UPDATE notes SET ${changes.join(', ')} WHERE id = ?`, ...params);

    const fresh = findNote(note.id, req.user.id);
    if (fresh.title !== note.title) {
      logActivity({
        userId: req.user.id,
        action: 'note_rename',
        itemType: 'note',
        itemId: note.id,
        itemName: fresh.title,
      });
    }
    res.json({ note: serializeNote(fresh), message: 'Note saved.' });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/duplicate', (req, res, next) => {
  try {
    const note = findNote(req.params.id, req.user.id);
    const id = crypto.randomUUID();
    const timestamp = nowIso();
    q.run(
      `INSERT INTO notes (id, owner_id, title, body, color, pinned, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      id,
      req.user.id,
      cleanTitle(`${note.title} (copy)`),
      note.body,
      note.color,
      timestamp,
      timestamp,
    );
    res.status(201).json({
      note: serializeNote(findNote(id, req.user.id)),
      message: 'Note duplicated.',
    });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    const note = findNote(req.params.id, req.user.id);
    q.run('DELETE FROM notes WHERE id = ?', note.id);
    logActivity({
      userId: req.user.id,
      action: 'note_delete',
      itemType: 'note',
      itemId: note.id,
      itemName: note.title,
    });
    res.json({ message: `“${note.title}” deleted.`, id: note.id });
  } catch (error) {
    next(error);
  }
});

export default router;
