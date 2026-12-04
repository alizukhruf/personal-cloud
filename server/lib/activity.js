import crypto from 'node:crypto';
import { q, nowIso } from '../db.js';

/**
 * Persist a small activity record. The activity log powers notifications and
 * the Downloads history; it never contains filesystem paths.
 */
export function logActivity({ userId, action, itemType = null, itemId = null, itemName = null, detail = null }) {
  try {
    q.run(
      `INSERT INTO activity_logs (id, user_id, action, item_type, item_id, item_name, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      userId,
      action,
      itemType,
      itemId,
      itemName,
      detail,
      nowIso(),
    );
    q.run(
      `DELETE FROM activity_logs WHERE user_id = ? AND id NOT IN (
         SELECT id FROM activity_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 500
       )`,
      userId,
      userId,
    );
  } catch (error) {
    console.error('Failed to write activity log:', error.message);
  }
}

export function serializeActivity(row) {
  return {
    id: row.id,
    action: row.action,
    itemType: row.item_type,
    itemId: row.item_id,
    itemName: row.item_name,
    detail: row.detail ? safeJson(row.detail) : null,
    createdAt: row.created_at,
  };
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
