import crypto from 'node:crypto';
import { nowIso, q } from '../db.js';
import { uniqueName } from './media.js';
import { ensureFolderDirectory } from './storage.js';

/**
 * Root folders used by the automatic filing feature. `systemKey` is stored on
 * the folder so renames do not break the dashboard shortcuts, and so the same
 * folder is reused rather than duplicated on every request.
 *
 * The order also decides the physical directory order on the storage drive.
 */
const AUTO_FOLDER_SPECS = [
  { kind: 'image', systemKey: 'photos', name: 'Photos' },
  { kind: 'video', systemKey: 'videos', name: 'Videos' },
  { kind: 'document', systemKey: 'documents', name: 'Documents' },
  { kind: 'audio', systemKey: 'audio', name: 'Audio' },
];

function findSystemFolder(ownerId, systemKey) {
  return q.get(
    `SELECT * FROM folders
      WHERE owner_id = ? AND system_key = ?
      ORDER BY (trashed_at IS NULL) DESC, created_at ASC
      LIMIT 1`,
    ownerId,
    systemKey,
  );
}

function adoptExistingFolder(ownerId, spec) {
  const candidate = q.get(
    `SELECT * FROM folders
      WHERE owner_id = ? AND parent_id IS NULL AND trashed_at IS NULL
        AND system_key IS NULL AND name = ? COLLATE NOCASE
      ORDER BY created_at ASC
      LIMIT 1`,
    ownerId,
    spec.name,
  );
  if (!candidate) return null;

  q.run('UPDATE folders SET system_key = ? WHERE id = ?', spec.systemKey, candidate.id);
  return { ...candidate, system_key: spec.systemKey };
}

function createSystemFolder(ownerId, spec) {
  const id = crypto.randomUUID();
  const timestamp = nowIso();
  const name = uniqueName(ownerId, null, spec.name);

  q.run(
    `INSERT INTO folders (id, owner_id, name, parent_id, system_key, starred, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, 0, ?, ?)`,
    id,
    ownerId,
    name,
    spec.systemKey,
    timestamp,
    timestamp,
  );

  return q.get('SELECT * FROM folders WHERE id = ?', id);
}

/**
 * Returns one active folder per auto-filed kind. Folders are created lazily so
 * existing installations and older users are upgraded without a manual step.
 * A system folder that has been moved to the Trash is intentionally not
 * recreated: uploads fall back to My Files until the user restores it.
 */
export function ensureAutoFolders(ownerId) {
  const folders = { image: null, video: null, document: null, audio: null };

  for (const spec of AUTO_FOLDER_SPECS) {
    const existing = findSystemFolder(ownerId, spec.systemKey);
    if (existing) {
      folders[spec.kind] = existing.trashed_at ? null : existing;
    } else {
      const adopted = adoptExistingFolder(ownerId, spec);
      folders[spec.kind] = adopted || createSystemFolder(ownerId, spec);
    }

    // Keep the storage drive in sync with the folder tree shown in the UI.
    if (folders[spec.kind]) {
      try {
        ensureFolderDirectory(folders[spec.kind].id);
      } catch (error) {
        console.error(`Could not prepare storage for "${folders[spec.kind].name}":`, error.message);
      }
    }
  }

  return folders;
}

/**
 * Serialise the mapping for API responses without leaking storage details.
 */
export function serializeAutoFolders(folders) {
  const result = {};
  for (const [kind, folder] of Object.entries(folders || {})) {
    result[kind] = folder ? { id: folder.id, name: folder.name } : null;
  }
  return result;
}
