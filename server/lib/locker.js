import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { getAppSetting, nowIso, q, setAppSetting } from '../db.js';
import { logActivity } from './activity.js';
import { badRequest, HttpError, notFound } from './errors.js';
import {
  extensionOf,
  kindFor,
  mimeFor,
  resolveStoragePath,
  sanitizeFilename,
  serializeFile,
  uniqueName,
} from './media.js';
import { newStorageLocation, pruneEmptyDirectories } from './storage.js';
import { ensureAutoFolders } from './autoFolders.js';

/**
 * Locker
 * ------
 * The Locker is a hidden system folder whose contents are stored as encrypted
 * `.pclk` files under `<storageRoot>/blobs/locker`. Nothing is mirrored into
 * `My Files` or the Update DB drop folder, so the files cannot be opened by
 * browsing the drive. The UI unlocks the vault with a PIN (initial 1234) and
 * receives a short-lived signed token that is required by every locker API and
 * by preview/download URLs.
 */

const PIN_KEY = 'lockerPinHash';
const PIN_CHANGED_KEY = 'lockerPinChanged';
const DEFAULT_PIN = '1234';
const TOKEN_MINUTES = 30;

const MAGIC = Buffer.from('PCLK1');
const MAGIC_V2 = Buffer.from('PCLK2');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + IV_LENGTH;
const V2_BASE_LENGTH = MAGIC_V2.length + IV_LENGTH + 4;
const MAX_METADATA_LENGTH = 8 * 1024;

const keyCache = new Map();

function vaultKeyFile() {
  return path.join(config.dataDir, '.locker-key');
}

function vaultMarkerFile() {
  return path.join(config.blobsDir, 'locker.vault');
}

function readKeyFile(keyFile) {
  const stat = fs.statSync(keyFile);
  const cached = keyCache.get(keyFile);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.key;

  const key = fs.readFileSync(keyFile);
  if (key.length !== 32) {
    throw new Error('The locker key file is damaged. Restore data/.locker-key from backup.');
  }
  keyCache.set(keyFile, { mtimeMs: stat.mtimeMs, key });
  return key;
}

/**
 * Vault keys are looked up in every place an installation on this machine may
 * have kept one. The encrypted files live inside `blobs/locker`, which can be
 * shared by more than one Personal Cloud data folder (for example the desktop
 * app plus a development server). Trying each key means those files stay
 * readable instead of showing up as locked "Recovered ..." entries.
 */
function vaultKeyFiles() {
  const files = [vaultKeyFile()];
  const add = (candidate) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate).toLowerCase();
    if (!files.some((file) => path.resolve(file).toLowerCase() === resolved)) files.push(candidate);
  };
  add(path.join(config.storageRoot, 'data', '.locker-key'));
  add(path.join(os.homedir(), 'PersonalCloud', 'data', '.locker-key'));
  if (process.env.APPDATA) add(path.join(process.env.APPDATA, 'PersonalCloud', 'data', '.locker-key'));
  if (process.env.LOCALAPPDATA) add(path.join(process.env.LOCALAPPDATA, 'PersonalCloud', 'data', '.locker-key'));
  return files;
}

export function vaultKeys() {
  const keys = [];
  for (const keyFile of vaultKeyFiles()) {
    try {
      const key = readKeyFile(keyFile);
      if (!keys.some((existing) => existing.equals(key))) keys.push(key);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`Could not read the locker key ${keyFile}:`, error.message);
    }
  }
  if (!keys.length) keys.push(loadVaultKey());
  return keys;
}

/** The primary key. Created on first use so a fresh install has a vault key. */
export function loadVaultKey() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const keyFile = vaultKeyFile();
  try {
    return readKeyFile(keyFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated, { mode: 0o600 });
  keyCache.set(keyFile, { mtimeMs: fs.statSync(keyFile).mtimeMs, key: generated });
  return generated;
}

function validPin(pin) {
  return /^\d{4,12}$/.test(String(pin || '').trim());
}

export function ensureLockerPin() {
  const existing = getAppSetting(PIN_KEY);
  if (existing) return existing;
  const hash = bcrypt.hashSync(DEFAULT_PIN, 10);
  setAppSetting(PIN_KEY, hash);
  setAppSetting(PIN_CHANGED_KEY, '0');
  return hash;
}

export function verifyLockerPin(pin) {
  const hash = ensureLockerPin();
  if (!validPin(pin)) return false;
  return bcrypt.compareSync(String(pin).trim(), hash);
}

export function changeLockerPin(currentPin, newPin) {
  if (!verifyLockerPin(currentPin)) {
    throw badRequest('The current locker PIN is incorrect.', 'locker_pin_invalid');
  }
  if (!validPin(newPin)) {
    throw badRequest('Use a 4–12 digit PIN.', 'locker_pin_invalid');
  }
  setAppSetting(PIN_KEY, bcrypt.hashSync(String(newPin).trim(), 10));
  setAppSetting(PIN_CHANGED_KEY, '1');
  return true;
}

function signTokenBody(body) {
  return crypto.createHmac('sha256', config.jwtSecret).update(body).digest('base64url');
}

export function issueLockerToken(userId) {
  const expiresAt = Date.now() + TOKEN_MINUTES * 60 * 1000;
  const body = Buffer.from(JSON.stringify({ sub: userId, exp: expiresAt })).toString('base64url');
  return { token: `${body}.${signTokenBody(body)}`, expiresAt, minutes: TOKEN_MINUTES };
}

export function verifyLockerToken(token, userId) {
  if (!token || !userId) return false;
  try {
    const [body, signature] = String(token).split('.');
    if (!body || !signature) return false;
    const expected = signTokenBody(body);
    const providedBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    if (providedBuffer.length !== expectedBuffer.length) return false;
    if (!crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return false;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload.sub === userId && Number(payload.exp) > Date.now();
  } catch {
    return false;
  }
}

export function ensureLockerFolder(ownerId) {
  const existing = q.get(
    `SELECT * FROM folders
      WHERE owner_id = ? AND system_key = 'locker'
      ORDER BY created_at ASC
      LIMIT 1`,
    ownerId,
  );

  if (existing) {
    if (existing.trashed_at) {
      q.run(
        'UPDATE folders SET trashed_at = NULL, trashed_with = NULL, original_parent_id = NULL, parent_id = NULL, updated_at = ? WHERE id = ?',
        nowIso(),
        existing.id,
      );
      return q.get('SELECT * FROM folders WHERE id = ?', existing.id);
    }
    return existing;
  }

  const id = crypto.randomUUID();
  const timestamp = nowIso();
  const name = uniqueName(ownerId, null, 'Locker');
  q.run(
    `INSERT INTO folders (id, owner_id, name, system_key, parent_id, starred, created_at, updated_at)
     VALUES (?, ?, ?, 'locker', NULL, 0, ?, ?)`,
    id,
    ownerId,
    name,
    timestamp,
    timestamp,
  );
  return q.get('SELECT * FROM folders WHERE id = ?', id);
}

function lockerTotals(ownerId) {
  const row = q.get(
    `SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b
       FROM files
      WHERE owner_id = ? AND locked = 1 AND trashed_at IS NULL`,
    ownerId,
  );
  return { count: Number(row?.c || 0), sizeBytes: Number(row?.b || 0) };
}

function writeVaultMarker(ownerId, folder) {
  try {
    const totals = lockerTotals(ownerId);
    fs.mkdirSync(config.blobsDir, { recursive: true });
    fs.writeFileSync(
      vaultMarkerFile(),
      JSON.stringify(
        {
          type: 'personal-cloud-locker',
          version: 1,
          ownerId,
          folderId: folder?.id || null,
          files: totals.count,
          bytes: totals.sizeBytes,
          updatedAt: nowIso(),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  } catch (error) {
    console.error('Could not update the locker vault marker:', error.message);
  }
}

export function lockerInfo(ownerId) {
  const folder = ensureLockerFolder(ownerId);
  ensureLockerPin();
  const totals = lockerTotals(ownerId);
  return {
    folderId: folder.id,
    name: folder.name,
    count: totals.count,
    sizeBytes: totals.sizeBytes,
    pinSet: true,
    usingDefaultPin: getAppSetting(PIN_CHANGED_KEY, '0') !== '1',
    vaultFile: vaultMarkerFile(),
  };
}

export function warmLockerVault(ownerId) {
  const folder = ensureLockerFolder(ownerId);
  writeVaultMarker(ownerId, folder);
  return folder;
}

/* --------------------------------------------------------------------------
   Vault container
   --------------------------------------------------------------------------
   PCLK2  magic(5) | iv(12) | metaLen(4) | [metaIv(12) metaTag(16) metaBytes] |
          payload ciphertext | tag(16)
   PCLK1  magic(5) | iv(12) | payload ciphertext | tag(16)   (legacy)

   The optional encrypted metadata block records the original file name, MIME
   type and size. It is what lets the Locker "Update" button rebuild the list
   with the real file names after a database restore, instead of inventing
   "Recovered ..." placeholders.
   -------------------------------------------------------------------------- */

async function readContainerHeader(handle, stat) {
  const base = Buffer.alloc(V2_BASE_LENGTH);
  const read = await handle.read(base, 0, V2_BASE_LENGTH, 0);
  if (read.bytesRead < HEADER_LENGTH) return null;

  if (base.subarray(0, MAGIC_V2.length).equals(MAGIC_V2)) {
    const metaLength = base.readUInt32BE(MAGIC_V2.length + IV_LENGTH);
    const metaBytes = metaLength ? IV_LENGTH + TAG_LENGTH + metaLength : 0;
    const payloadStart = V2_BASE_LENGTH + metaBytes;
    return {
      version: 2,
      iv: Buffer.from(base.subarray(MAGIC_V2.length, HEADER_LENGTH)),
      metaLength,
      payloadStart,
      payloadEnd: stat.size - TAG_LENGTH,
      payloadLength: Math.max(0, stat.size - TAG_LENGTH - payloadStart),
    };
  }

  if (base.subarray(0, MAGIC.length).equals(MAGIC)) {
    return {
      version: 1,
      iv: Buffer.from(base.subarray(MAGIC.length, HEADER_LENGTH)),
      metaLength: 0,
      payloadStart: HEADER_LENGTH,
      payloadEnd: stat.size - TAG_LENGTH,
      payloadLength: Math.max(0, stat.size - TAG_LENGTH - HEADER_LENGTH),
    };
  }

  return null;
}

async function readContainerMeta(handle, header, key) {
  if (!header.metaLength || header.metaLength > MAX_METADATA_LENGTH) return null;
  const block = Buffer.alloc(IV_LENGTH + TAG_LENGTH + header.metaLength);
  const read = await handle.read(block, 0, block.length, V2_BASE_LENGTH);
  if (read.bytesRead < block.length) return null;

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, block.subarray(0, IV_LENGTH));
    decipher.setAuthTag(block.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    const plain = Buffer.concat([decipher.update(block.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]);
    const parsed = JSON.parse(plain.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function encryptToVault(sourcePath, targetPath, metadata = null) {
  const key = loadVaultKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  let metaLength = 0;
  let metaBlock = Buffer.alloc(0);
  if (metadata) {
    const json = Buffer.from(JSON.stringify(metadata), 'utf8');
    if (json.length && json.length <= MAX_METADATA_LENGTH) {
      metaLength = json.length;
      const metaIv = crypto.randomBytes(IV_LENGTH);
      const metaCipher = crypto.createCipheriv('aes-256-gcm', key, metaIv);
      const body = Buffer.concat([metaCipher.update(json), metaCipher.final()]);
      metaBlock = Buffer.concat([metaIv, metaCipher.getAuthTag(), body]);
    }
  }

  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(metaLength);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const output = fs.createWriteStream(targetPath);
  output.write(MAGIC_V2);
  output.write(iv);
  output.write(lengthBuffer);
  if (metaBlock.length) output.write(metaBlock);

  try {
    await pipeline(fs.createReadStream(sourcePath), cipher, output);
    await fs.promises.appendFile(targetPath, cipher.getAuthTag());
  } catch (error) {
    try {
      fs.unlinkSync(targetPath);
    } catch {
      /* target was never created */
    }
    throw error;
  }
  return targetPath;
}

/**
 * Decrypt one container into `targetPath`, trying every known vault key so a
 * file encrypted by another installation's key still opens. Returns the
 * decrypted metadata block when the container carries one.
 */
export async function decryptContainerToFile(sourcePath, targetPath) {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  const handle = await fs.promises.open(sourcePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size < HEADER_LENGTH + TAG_LENGTH) {
      throw new Error('The locker file is incomplete.');
    }

    const header = await readContainerHeader(handle, stat);
    if (!header) throw new Error('The locker file format is not recognised.');
    if (header.payloadEnd < header.payloadStart) throw new Error('The locker file is incomplete.');

    const tag = Buffer.alloc(TAG_LENGTH);
    await handle.read(tag, 0, TAG_LENGTH, stat.size - TAG_LENGTH);

    let lastError = null;
    for (const key of vaultKeys()) {
      const meta = await readContainerMeta(handle, header, key);
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.iv);
        decipher.setAuthTag(tag);

        if (header.payloadLength === 0) {
          decipher.final();
          await fs.promises.writeFile(targetPath, Buffer.alloc(0));
        } else {
          await pipeline(
            fs.createReadStream(sourcePath, {
              start: header.payloadStart,
              end: header.payloadEnd - 1,
            }),
            decipher,
            fs.createWriteStream(targetPath),
          );
        }
        return { path: targetPath, meta, encrypted: true };
      } catch (error) {
        lastError = error;
        try {
          fs.unlinkSync(targetPath);
        } catch {
          /* nothing to remove */
        }
      }
    }
    throw lastError || new Error('The locker file could not be decrypted.');
  } finally {
    await handle.close();
  }
}

export async function decryptToFile(sourcePath, targetPath) {
  const result = await decryptContainerToFile(sourcePath, targetPath);
  return result.path;
}

/** Decrypt on demand into the protected temp folder so ranges and previews work. */
export async function decryptLockerToCache(file) {
  const cacheDir = path.join(config.tempDir, 'locker-cache');
  await fs.promises.mkdir(cacheDir, { recursive: true });
  const cachePath = path.join(cacheDir, `${file.id}.cache`);
  const sourcePath = resolveStoragePath(file.rel_path);
  const updatedAt = new Date(file.updated_at || 0).getTime();

  try {
    const cached = await fs.promises.stat(cachePath);
    if (cached.isFile() && cached.mtimeMs >= updatedAt) return cachePath;
  } catch {
    /* cache miss */
  }

  const tempPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  await decryptToFile(sourcePath, tempPath);
  try {
    fs.renameSync(tempPath, cachePath);
  } catch {
    fs.copyFileSync(tempPath, cachePath);
    fs.unlinkSync(tempPath);
  }
  return cachePath;
}

export function cleanupLockerCache() {
  try {
    const cacheDir = path.join(config.tempDir, 'locker-cache');
    if (fs.existsSync(cacheDir)) fs.rmSync(cacheDir, { recursive: true, force: true });
  } catch (error) {
    console.error('Could not clean the locker preview cache:', error.message);
  }
}

function removeCachedPreview(fileId) {
  try {
    fs.unlinkSync(path.join(config.tempDir, 'locker-cache', `${fileId}.cache`));
  } catch {
    /* preview was never opened */
  }
}

export function lockerNeedsRepair(ownerId) {
  try {
    const row = q.get(
      `SELECT COUNT(*) AS c FROM files
        WHERE owner_id = ? AND locked = 1 AND trashed_at IS NULL
          AND (name LIKE 'Recovered %' OR kind = 'other' OR COALESCE(ext, '') = ''
               OR mime_type = 'application/octet-stream')`,
      ownerId,
    );
    return Number(row?.c || 0) > 0;
  } catch {
    return false;
  }
}

export function listLockerFiles(ownerId) {
  const rows = q.all(
    `SELECT f.*, p.name AS folder_name
       FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id
      WHERE f.owner_id = ? AND f.locked = 1 AND f.trashed_at IS NULL
      ORDER BY f.updated_at DESC`,
    ownerId,
  );
  return rows.map(serializeFile);
}

function fileWithFolder(id) {
  const row = q.get(
    `SELECT f.*, p.name AS folder_name FROM files f
       LEFT JOIN folders p ON p.id = f.folder_id WHERE f.id = ?`,
    id,
  );
  return row ? serializeFile(row) : null;
}

/**
 * Row lookup shared by the locker operations. `requireActive` matches files that
 * are still in the cloud library (not in the trash); recovery and deletion work
 * on trashed rows too.
 */
function lockerFileRow(ownerId, fileId, { requireActive = true } = {}) {
  const active = requireActive ? ' AND trashed_at IS NULL' : '';
  return q.get(`SELECT * FROM files WHERE id = ? AND owner_id = ? AND locked = 1${active}`, fileId, ownerId);
}

export async function moveFilesToLocker(ownerId, ids) {
  const folder = ensureLockerFolder(ownerId);
  const moved = [];
  const skipped = [];

  for (const id of [...new Set((ids || []).map(String))]) {
    const file = q.get(
      'SELECT * FROM files WHERE id = ? AND owner_id = ? AND trashed_at IS NULL AND locked = 0',
      id,
      ownerId,
    );
    if (!file) {
      skipped.push(id);
      continue;
    }

    let sourcePath;
    try {
      sourcePath = resolveStoragePath(file.rel_path);
      if (!fs.existsSync(sourcePath)) throw new Error('missing');
    } catch {
      skipped.push(id);
      continue;
    }

    const finalName = uniqueName(ownerId, folder.id, sanitizeFilename(file.name), {
      excludeFileId: file.id,
    });
    const location = newStorageLocation(finalName, folder.id);
    const timestamp = nowIso();

    try {
      await encryptToVault(sourcePath, location.absolutePath, {
        name: finalName,
        mime: file.mime_type,
        kind: file.kind,
        size: Number(file.size) || fs.statSync(sourcePath).size,
        addedAt: timestamp,
      });
      q.run(
        `UPDATE files
            SET name = ?, folder_id = ?, stored_name = ?, rel_path = ?, locked = 1, updated_at = ?
          WHERE id = ?`,
        finalName,
        folder.id,
        location.storedName,
        location.relPath,
        timestamp,
        file.id,
      );
      try {
        fs.unlinkSync(sourcePath);
      } catch {
        /* source already removed */
      }
      pruneEmptyDirectories(path.dirname(sourcePath));
      logActivity({
        userId: ownerId,
        action: 'locker_move_in',
        itemType: 'file',
        itemId: file.id,
        itemName: finalName,
      });
      moved.push(fileWithFolder(file.id));
    } catch (error) {
      try {
        fs.unlinkSync(location.absolutePath);
      } catch {
        /* vault file was not created */
      }
      console.error(`Could not move ${file.name} into the locker:`, error.message);
      skipped.push(id);
    }
  }

  writeVaultMarker(ownerId, folder);
  return { moved, skipped };
}

export async function restoreLockerFile(ownerId, fileId, targetFolderId = null) {
  const file = lockerFileRow(ownerId, fileId);
  if (!file) throw notFound('Locker file not found.');

  const sourcePath = resolveStoragePath(file.rel_path);

  // Recovered vault files can have an unknown type until they are inspected.
  // Reading the metadata/content now keeps "Move out" filing the file in the
  // right library folder (Photos, Videos, Documents, Audio) on the first try.
  let kind = file.kind;
  let mimeType = file.mime_type;
  let displayName = file.name;
  if (kind === 'other' || mimeType === 'application/octet-stream') {
    try {
      const info = await inspectVaultFile(sourcePath);
      const metaName = info?.meta?.name ? String(info.meta.name) : '';
      const detected = info?.detected || null;
      if (metaName && /^Recovered\b/i.test(displayName)) displayName = metaName;
      else if (detected?.ext && !extensionOf(displayName)) displayName = `${displayName}.${detected.ext}`;
      mimeType = info?.meta?.mime || detected?.mime || mimeFor(displayName, mimeType);
      kind = kindFor(displayName, mimeType);
      q.run(
        'UPDATE files SET name = ?, ext = ?, mime_type = ?, kind = ? WHERE id = ?',
        uniqueName(ownerId, file.folder_id, sanitizeFilename(displayName), { excludeFileId: file.id }),
        extensionOf(displayName) || null,
        mimeType,
        kind,
        file.id,
      );
      displayName = q.get('SELECT name FROM files WHERE id = ?', file.id)?.name || displayName;
    } catch (error) {
      console.error(`Could not inspect locker file ${file.name}:`, error.message);
    }
  }

  let target = null;
  let autoFiled = false;
  if (targetFolderId) {
    target = q.get(
      `SELECT * FROM folders
        WHERE id = ? AND owner_id = ? AND trashed_at IS NULL
          AND COALESCE(system_key, '') <> 'locker'`,
      String(targetFolderId),
      ownerId,
    );
    if (!target) throw badRequest('The destination folder no longer exists.', 'folder_missing');
  } else {
    // "Move out" lands in the library folder that matches the file: photos go
    // back to Photos, videos to Videos, and so on. Files without a library
    // category (archives, unknown types) go to My Files.
    try {
      const autoFolders = ensureAutoFolders(ownerId);
      target = autoFolders[kind] || null;
      autoFiled = Boolean(target);
    } catch (error) {
      console.error('Could not prepare the library folders:', error.message);
      target = null;
    }
  }

  const finalName = uniqueName(ownerId, target?.id ?? null, sanitizeFilename(displayName), {
    excludeFileId: file.id,
  });
  const location = newStorageLocation(finalName, target?.id ?? null);
  const timestamp = nowIso();

  try {
    await decryptToFile(sourcePath, location.absolutePath);
    q.run(
      `UPDATE files
          SET name = ?, folder_id = ?, stored_name = ?, rel_path = ?, locked = 0, updated_at = ?
        WHERE id = ?`,
      finalName,
      target?.id ?? null,
      location.storedName,
      location.relPath,
      timestamp,
      file.id,
    );
    try {
      fs.unlinkSync(sourcePath);
    } catch {
      /* encrypted source already removed */
    }
    removeCachedPreview(file.id);
    logActivity({
      userId: ownerId,
      action: 'locker_move_out',
      itemType: 'file',
      itemId: file.id,
      itemName: finalName,
      detail: JSON.stringify({
        folderId: target?.id ?? null,
        folderName: target?.name || null,
        autoFiled,
      }),
    });
    writeVaultMarker(ownerId, ensureLockerFolder(ownerId));
    return fileWithFolder(file.id);
  } catch (error) {
    try {
      fs.unlinkSync(location.absolutePath);
    } catch {
      /* destination was not created */
    }
    throw error;
  }
}

/**
 * Rename a protected file. Recovery of an old vault container can only guess a
 * name, so the UI lets the owner correct it without moving the file out first.
 */
export function renameLockerFile(ownerId, fileId, newName) {
  const file = lockerFileRow(ownerId, fileId);
  if (!file) throw notFound('Locker file not found.');

  const requested = sanitizeFilename(String(newName || '').trim());
  if (!requested || requested === 'untitled') {
    throw badRequest('Enter a name for this file.', 'invalid_name');
  }

  const finalName = uniqueName(ownerId, file.folder_id, requested, { excludeFileId: file.id });
  const ext = extensionOf(finalName);
  const mimeType = mimeFor(finalName, file.mime_type);
  const kind = kindFor(finalName, mimeType);

  q.run(
    'UPDATE files SET name = ?, ext = ?, mime_type = ?, kind = ?, updated_at = ? WHERE id = ?',
    finalName,
    ext || null,
    mimeType,
    kind,
    nowIso(),
    file.id,
  );
  logActivity({
    userId: ownerId,
    action: 'locker_rename',
    itemType: 'file',
    itemId: file.id,
    itemName: finalName,
    detail: JSON.stringify({ previousName: file.name }),
  });
  return fileWithFolder(file.id);
}

export function deleteLockerFile(ownerId, fileId) {
  const file = lockerFileRow(ownerId, fileId, { requireActive: false });
  if (!file) throw notFound('Locker file not found.');

  try {
    fs.unlinkSync(resolveStoragePath(file.rel_path));
  } catch {
    /* already gone */
  }
  removeCachedPreview(file.id);
  q.run('DELETE FROM files WHERE id = ?', file.id);
  logActivity({
    userId: ownerId,
    action: 'locker_delete',
    itemType: 'file',
    itemId: file.id,
    itemName: file.name,
  });
  writeVaultMarker(ownerId, ensureLockerFolder(ownerId));
  return file;
}

/* --------------------------------------------------------------------------
   Vault recovery
   --------------------------------------------------------------------------
   Encrypted files can outlive their database row: copying a backup of
   `blobs/locker` back in place, restoring the cloud on a new machine, or
   dropping a `.pclk` file in by hand all leave files on disk that the Locker
   page cannot list. The Update button scans the vault folder and re-indexes
   anything it finds, the same way "Update DB" re-indexes the drop folder.
   The original file name is not stored inside the encrypted blob, so the
   recovered entry is named from the file's date and its detected type.
   -------------------------------------------------------------------------- */

const SNIFF_LENGTH = 64 * 1024;

function startsWithBytes(buffer, bytes) {
  if (!buffer || buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

/** Identify a decrypted file from its leading bytes (no metadata required). */
function sniffContent(buffer) {
  if (!buffer || buffer.length < 4) return null;
  const ascii = (start, end) => buffer.subarray(start, Math.min(end, buffer.length)).toString('latin1');

  if (startsWithBytes(buffer, [0xff, 0xd8, 0xff])) return { ext: 'jpg', mime: 'image/jpeg' };
  if (startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47])) return { ext: 'png', mime: 'image/png' };
  if (startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38])) return { ext: 'gif', mime: 'image/gif' };
  if (startsWithBytes(buffer, [0x42, 0x4d])) return { ext: 'bmp', mime: 'image/bmp' };
  if (startsWithBytes(buffer, [0x00, 0x00, 0x01, 0x00])) return { ext: 'ico', mime: 'image/x-icon' };
  if (startsWithBytes(buffer, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(buffer, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { ext: 'tiff', mime: 'image/tiff' };
  }
  if (ascii(0, 4) === 'RIFF') {
    const form = ascii(8, 12);
    if (form === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    if (form === 'WAVE') return { ext: 'wav', mime: 'audio/wav' };
    if (form === 'AVI ') return { ext: 'avi', mime: 'video/x-msvideo' };
  }
  if (ascii(0, 5) === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12).toLowerCase();
    if (brand.startsWith('heic') || brand.startsWith('heix') || brand.startsWith('mif1')) {
      return { ext: 'heic', mime: 'image/heic' };
    }
    if (brand.startsWith('avif')) return { ext: 'avif', mime: 'image/avif' };
    if (brand.startsWith('qt')) return { ext: 'mov', mime: 'video/quicktime' };
    if (brand.startsWith('m4a')) return { ext: 'm4a', mime: 'audio/mp4' };
    return { ext: 'mp4', mime: 'video/mp4' };
  }
  if (startsWithBytes(buffer, [0x1a, 0x45, 0xdf, 0xa3])) {
    return ascii(0, Math.min(buffer.length, 64)).includes('webm')
      ? { ext: 'webm', mime: 'video/webm' }
      : { ext: 'mkv', mime: 'video/x-matroska' };
  }
  if (startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    const head = ascii(0, buffer.length);
    if (head.includes('word/')) {
      return {
        ext: 'docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    if (head.includes('xl/')) {
      return {
        ext: 'xlsx',
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }
    if (head.includes('ppt/')) {
      return {
        ext: 'pptx',
        mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      };
    }
    return { ext: 'zip', mime: 'application/zip' };
  }
  if (startsWithBytes(buffer, [0x52, 0x61, 0x72, 0x21])) return { ext: 'rar', mime: 'application/vnd.rar' };
  if (startsWithBytes(buffer, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return { ext: '7z', mime: 'application/x-7z-compressed' };
  }
  if (startsWithBytes(buffer, [0x1f, 0x8b])) return { ext: 'gz', mime: 'application/gzip' };
  if (startsWithBytes(buffer, [0x42, 0x5a, 0x68])) return { ext: 'bz2', mime: 'application/x-bzip2' };
  if (startsWithBytes(buffer, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
    return { ext: 'xz', mime: 'application/x-xz' };
  }
  if (ascii(0, 4) === 'fLaC') return { ext: 'flac', mime: 'audio/flac' };
  if (ascii(0, 4) === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' };
  if (ascii(0, 3) === 'ID3') return { ext: 'mp3', mime: 'audio/mpeg' };
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return { ext: 'mp3', mime: 'audio/mpeg' };

  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  let text = '';
  try {
    // Decoding as UTF-8 with `fatal` rejects the near-random bytes produced by
    // decrypting with the wrong vault key, so only real text is detected.
    text = new TextDecoder('utf-8', { fatal: true }).decode(sample);
  } catch {
    return null;
  }
  // Any control character means this is not plain text after all.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return { ext: 'json', mime: 'application/json' };
  if (/^<\?xml/i.test(trimmed)) return { ext: 'xml', mime: 'application/xml' };
  if (/^(<!doctype html|<html)/i.test(trimmed)) return { ext: 'html', mime: 'text/html' };
  if (trimmed.includes('<svg')) return { ext: 'svg', mime: 'image/svg+xml' };
  return { ext: 'txt', mime: 'text/plain' };
}

/**
 * Decrypt only the start of a vault file so its type can be identified
 * without copying the whole payload into memory. Every known vault key is
 * tried, and the metadata/recognisable content wins.
 */
async function decryptPreview(absolutePath) {
  const handle = await fs.promises.open(absolutePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size < HEADER_LENGTH + TAG_LENGTH) return null;

    const header = await readContainerHeader(handle, stat);
    if (!header) return null;

    const length = Math.min(header.payloadLength, SNIFF_LENGTH);
    let fallback = null;
    for (const key of vaultKeys()) {
      const meta = await readContainerMeta(handle, header, key);
      let buffer = Buffer.alloc(0);
      if (length > 0) {
        const chunk = Buffer.alloc(length);
        const read = await handle.read(chunk, 0, length, header.payloadStart);
        // GCM authenticates on final(); the prefix is safe to read for sniffing.
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.iv);
        buffer = decipher.update(chunk.subarray(0, read.bytesRead));
      }
      const candidate = { buffer, meta, payloadLength: header.payloadLength };
      if (!fallback) fallback = candidate;
      if (meta || sniffContent(buffer)) return candidate;
    }
    return fallback;
  } finally {
    await handle.close();
  }
}

/** Metadata and sniffed type for a stored vault file ("Move out", "Update"). */
async function inspectVaultFile(absolutePath) {
  const preview = await decryptPreview(absolutePath);
  if (!preview) return null;
  return {
    meta: preview.meta || null,
    detected: sniffContent(preview.buffer),
    payloadLength: preview.payloadLength,
  };
}

const KIND_LABELS = {
  image: 'photo',
  video: 'video',
  audio: 'audio',
  document: 'document',
  archive: 'archive',
};

function recoveredName(stat, ext, kind) {
  const when = new Date(Number(stat.mtimeMs) || Date.now());
  const pad = (value) => String(value).padStart(2, '0');
  const label = KIND_LABELS[kind] || 'file';
  const base = `Recovered ${label} ${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(
    when.getDate(),
  )} ${pad(when.getHours())}-${pad(when.getMinutes())}`;
  return ext ? `${base}.${ext}` : base;
}

/* Vault index kept by a sibling data folder ------------------------------- */

let legacyIndexCache = null;

function legacyIndexFiles() {
  const candidates = [
    path.join(config.storageRoot, 'data', 'cloud.db'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'PersonalCloud', 'data', 'cloud.db') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'PersonalCloud', 'data', 'cloud.db') : null,
    path.join(os.homedir(), 'PersonalCloud', 'data', 'cloud.db'),
  ];
  const current = path.resolve(config.dbFile).toLowerCase();
  const seen = new Set([current]);
  const files = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(resolved)) files.push(resolved);
  }
  return files;
}

/**
 * `blobs/locker` can be shared by more than one Personal Cloud data folder
 * (for example the desktop app and a development server). Another database
 * may still remember the original names of those encrypted files, so reading
 * that index (read-only) restores real names instead of "Recovered ...".
 */
function legacyVaultIndex() {
  if (legacyIndexCache && Date.now() - legacyIndexCache.at < 60_000) return legacyIndexCache.map;
  const map = new Map();
  for (const file of legacyIndexFiles()) {
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = db.prepare("SELECT rel_path, name, mime_type FROM files WHERE rel_path LIKE 'blobs/locker/%'").all();
      for (const row of rows) {
        if (!row.rel_path || !row.name) continue;
        const key = String(row.rel_path).toLowerCase();
        if (!map.has(key)) map.set(key, { name: String(row.name), mime: row.mime_type || '' });
      }
    } catch (error) {
      console.error(`Could not read the vault index at ${file}:`, error.message);
    } finally {
      try {
        db?.close();
      } catch {
        /* already closed */
      }
    }
  }
  legacyIndexCache = { at: Date.now(), map };
  return map;
}

export function requireLockerToken(token, userId) {
  if (!verifyLockerToken(token, userId)) {
    throw new HttpError(403, 'Unlock the locker to continue.', 'locker_locked');
  }
}

/**
 * Re-index vault files that exist on disk but have no database row, and repair
 * rows whose name/type was lost. Returns a summary the "Update" button shows.
 */
export async function recoverLockerFiles(ownerId) {
  const folder = ensureLockerFolder(ownerId);
  ensureLockerPin();
  const vaultDir = path.join(config.blobsDir, 'locker');
  const summary = {
    folderId: folder.id,
    vaultDir,
    scanned: 0,
    recovered: [],
    refreshed: [],
    adopted: 0,
    missing: [],
    failed: [],
  };

  if (!fs.existsSync(vaultDir)) {
    writeVaultMarker(ownerId, folder);
    return summary;
  }

  legacyIndexCache = null;
  const legacy = legacyVaultIndex();
  const rows = q.all('SELECT * FROM files WHERE owner_id = ? AND locked = 1', ownerId);
  const known = new Set(rows.map((row) => String(row.rel_path || '').toLowerCase()));

  for (const row of rows) {
    let exists = false;
    try {
      exists = Boolean(row.rel_path) && fs.existsSync(resolveStoragePath(row.rel_path));
    } catch {
      exists = false;
    }
    if (!exists) summary.missing.push({ id: row.id, name: row.name });
  }

  // Repair entries whose name/type was lost (vault files indexed by an older
  // build, or a restored backup that only carried the encrypted blobs).
  for (const row of rows) {
    try {
      if (!row.rel_path) continue;
      const absolute = resolveStoragePath(row.rel_path);
      if (!fs.existsSync(absolute)) continue;
      const info = await inspectVaultFile(absolute);
      if (!info) continue;

      const fromIndex = legacy.get(String(row.rel_path).toLowerCase());
      const metaName = info.meta?.name ? String(info.meta.name) : '';
      const nameWasRecovered = /^Recovered\b/i.test(row.name || '');
      const typeMissing = row.kind === 'other' || !row.ext || row.mime_type === 'application/octet-stream';
      if (!nameWasRecovered && !typeMissing) continue;

      // Only a guessed name may be replaced. A name the owner chose (or the
      // original upload name still stored in a PCLK2 container) always wins.
      const indexName = fromIndex?.name && !/^Recovered\b/i.test(fromIndex.name) ? fromIndex.name : '';
      let desiredName = row.name;
      if (nameWasRecovered) desiredName = metaName || indexName || desiredName;
      if (!extensionOf(desiredName) && info.detected?.ext) {
        desiredName = `${desiredName}.${info.detected.ext}`;
      }

      const mimeType =
        info.meta?.mime || info.detected?.mime || fromIndex?.mime || row.mime_type || mimeFor(desiredName);
      const kind = kindFor(desiredName, mimeType);
      const size = Number(info.meta?.size) > 0 ? Number(info.meta.size) : Number(row.size) || info.payloadLength;
      const finalName = uniqueName(ownerId, row.folder_id, sanitizeFilename(desiredName), {
        excludeFileId: row.id,
      });
      const ext = extensionOf(finalName) || null;

      if (finalName === row.name && ext === (row.ext || null) && mimeType === row.mime_type && kind === row.kind) {
        continue;
      }

      q.run(
        `UPDATE files SET name = ?, ext = ?, mime_type = ?, kind = ?, size = ?, updated_at = ?
          WHERE id = ?`,
        finalName,
        ext,
        mimeType,
        kind,
        size,
        nowIso(),
        row.id,
      );
      summary.refreshed.push({ id: row.id, name: finalName, previousName: row.name });
      row.name = finalName;
      row.ext = ext;
      row.mime_type = mimeType;
      row.kind = kind;
    } catch (error) {
      console.error(`Could not refresh locker file ${row.name}:`, error.message);
    }
  }

  const entries = fs
    .readdirSync(vaultDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const diskName of entries) {
    summary.scanned += 1;
    const relPath = path.posix.join('blobs', 'locker', diskName);
    if (known.has(relPath.toLowerCase())) continue;

    const absolutePath = path.join(vaultDir, diskName);
    try {
      const stat = fs.statSync(absolutePath);
      if (!stat.size) continue;

      // A null result means the file is not a PCLK container.
      const info = await inspectVaultFile(absolutePath);
      const isVaultFile = info !== null;
      if (!isVaultFile && diskName.toLowerCase().endsWith('.pclk')) {
        summary.failed.push({ name: diskName, reason: 'This vault file could not be decrypted.' });
        continue;
      }

      const fromIndex = legacy.get(relPath.toLowerCase());
      // A sibling index may itself only have a guessed name; never prefer it
      // over the metadata stored in the container or a sniffed type.
      const indexName = fromIndex?.name && !/^Recovered\b/i.test(fromIndex.name) ? fromIndex.name : '';
      const baseName = info?.meta?.name ? String(info.meta.name) : indexName;
      const mimeGuess = info?.meta?.mime || info?.detected?.mime || fromIndex?.mime || '';
      const extGuess = extensionOf(baseName) || info?.detected?.ext || (isVaultFile ? '' : extensionOf(diskName));
      const kindGuess = kindFor(`file${extGuess ? `.${extGuess}` : ''}`, mimeGuess);
      const displayName = uniqueName(
        ownerId,
        folder.id,
        sanitizeFilename(baseName || recoveredName(stat, extGuess, kindGuess)),
      );
      const mimeType = mimeFor(displayName, mimeGuess);

      let storedName = diskName;
      let storedRelPath = relPath;
      let plainSize = isVaultFile
        ? Number(info?.meta?.size) || info?.payloadLength || Math.max(0, stat.size - HEADER_LENGTH - TAG_LENGTH)
        : stat.size;

      if (!isVaultFile) {
        // A plain file dropped straight into blobs/locker: encrypt it in place.
        const location = newStorageLocation(displayName, folder.id);
        await encryptToVault(absolutePath, location.absolutePath, {
          name: displayName,
          mime: mimeType,
          kind: kindGuess,
          size: stat.size,
          addedAt: nowIso(),
        });
        try {
          fs.unlinkSync(absolutePath);
        } catch {
          /* the plain copy is already gone */
        }
        storedName = location.storedName;
        storedRelPath = location.relPath;
        plainSize = stat.size;
        summary.adopted += 1;
      }

      const id = crypto.randomUUID();
      q.run(
        `INSERT INTO files (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind,
                            folder_id, starred, created_at, updated_at, locked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1)`,
        id,
        ownerId,
        displayName,
        storedName,
        storedRelPath,
        mimeType,
        extensionOf(displayName) || null,
        plainSize,
        kindFor(displayName, mimeType),
        folder.id,
        new Date(Number(stat.mtimeMs) || Date.now()).toISOString(),
        nowIso(),
      );
      known.add(storedRelPath.toLowerCase());
      summary.recovered.push({ ...fileWithFolder(id), recovered: true });
    } catch (error) {
      console.error(`Could not recover locker file ${diskName}:`, error.message);
      summary.failed.push({ name: diskName, reason: error.message });
    }
  }

  if (summary.recovered.length || summary.refreshed.length) {
    logActivity({
      userId: ownerId,
      action: 'locker_recover',
      itemType: 'system',
      itemName: folder.name,
      detail: JSON.stringify({
        recovered: summary.recovered.length,
        refreshed: summary.refreshed.length,
        adopted: summary.adopted,
      }),
    });
  }

  writeVaultMarker(ownerId, folder);
  return summary;
}
