#!/usr/bin/env node
/**
 * Trash regression smoke test.
 *
 * Guards the rule that the folder a user deletes is itself the root of the trash
 * subtree: its own row keeps `trashed_with` NULL (that is what lists it in
 * Trash) while every descendant folder and contained file inherits the root
 * folder ID. When the root row stored its own ID instead, the folder and all of
 * its files disappeared from the Trash page while the sidebar badge still
 * counted them.
 *
 * The legacy row shape is simulated and then re-opened in a child process to
 * prove the startup repair in server/db.js cleans it up. Everything runs on a
 * disposable storage root: the real cloud, port 3000 and D:\MyCloudStorage are
 * never touched.
 *
 * Run with: npm run test:trash
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-cloud-trash-smoke-'));

process.env.STORAGE_ROOT = path.join(scratch, 'storage');
// Deliberately *not* `<STORAGE_ROOT>\data`: that path triggers the legacy copy
// of the project's own data/db/cloud.db, which would mix real rows into the run.
process.env.DATA_DIR = path.join(scratch, 'metadata');
process.env.IMPORT_DIR = path.join(scratch, 'storage', 'drop');
process.env.ADMIN_USERNAME = 'trash-smoke';
process.env.ADMIN_PASSWORD = 'trash-smoke-password';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');

let failures = 0;
const log = (line) => console.log(`[trash-smoke] ${line}`);
const check = (label, actual, expected = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}` +
      (ok ? '' : ` (expected ${JSON.stringify(expected)})`),
  );
};

const { q, closeDatabase } = await import('../../server/db.js');
const { emptyTrash, listTrash, restoreFile, restoreFolder, trashFile, trashFolder, trashSummary } =
  await import('../../server/lib/trash.js');

const { id: userId } = q.get('SELECT id FROM users ORDER BY created_at LIMIT 1');
const stamp = new Date().toISOString();
const uuid = () => crypto.randomUUID();
const names = (list) => ({
  folders: list.folders.map((folder) => folder.name).sort(),
  files: list.files.map((file) => file.name).sort(),
});

function makeFolder(name, parentId = null) {
  const folderId = uuid();
  q.run(
    `INSERT INTO folders (id, owner_id, name, system_key, parent_id, starred, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, 0, ?, ?)`,
    folderId,
    userId,
    name,
    parentId,
    stamp,
    stamp,
  );
  return folderId;
}

function makeFile(name, folderId) {
  const fileId = uuid();
  q.run(
    `INSERT INTO files (id, owner_id, name, stored_name, rel_path, mime_type, ext, size, kind,
                        folder_id, starred, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'application/zip', 'zip', 1024, 'archive', ?, 0, ?, ?)`,
    fileId,
    userId,
    name,
    `${fileId}.zip`,
    `My Files/${name}`,
    folderId,
    stamp,
    stamp,
  );
  return fileId;
}

const dbEntryUrl = pathToFileURL(path.join(projectRoot, 'server', 'db.js')).href;

/** Re-open the disposable database in another process so the startup repair runs. */
function reopenDatabase() {
  const child = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(dbEntryUrl)});`,
    ],
    { cwd: projectRoot, env: process.env, encoding: 'utf8', windowsHide: true },
  );
  check('database re-opened in a child process', child.status, 0);
  if (child.status !== 0) log(`  child stderr: ${(child.stderr || '').trim()}`);
}

try {
  log(`scratch=${scratch}`);
  check('disposable database starts with one account', q.get('SELECT COUNT(*) c FROM users').c, 1);

  // A folder holding two files, nested folders with one file, and a loose file.
  const zipFolder = makeFolder('Zip Files');
  makeFile('a.zip', zipFolder);
  makeFile('b.zip', zipFolder);
  const outer = makeFolder('Outer');
  const inner = makeFolder('Inner', outer);
  makeFile('deep.zip', inner);
  const loose = makeFile('loose.zip', null);

  trashFolder(zipFolder, userId);
  trashFolder(outer, userId);
  trashFile(loose, userId);

  const listed = listTrash(userId);
  check('a deleted folder is listed in Trash', names(listed).folders, ['Outer', 'Zip Files']);
  check('files inside a deleted folder are listed through it', names(listed).files, ['loose.zip']);
  check('deleted folder reports its contents', listed.folders.find((f) => f.name === 'Zip Files').item_count, 2);
  check('deleted folder reports its size', listed.folders.find((f) => f.name === 'Zip Files').total_size, 2048);
  check('nested folder contents are counted once', listed.folders.find((f) => f.name === 'Outer').item_count, 1);
  check('summary matches the rows the page shows', trashSummary(userId), {
    folders: listed.folders.length,
    files: listed.files.length,
  });

  restoreFolder(zipFolder, userId);
  check(
    'restoring a folder makes it live',
    q.get('SELECT trashed_at FROM folders WHERE id = ?', zipFolder).trashed_at,
    null,
  );
  check(
    'restoring a folder revives the files inside it',
    q.all('SELECT id FROM files WHERE folder_id = ? AND trashed_at IS NOT NULL', zipFolder).length,
    0,
  );
  restoreFile(loose, userId);
  check('restoring a file empties the flat list', names(listTrash(userId)).files, []);

  // Legacy shape written by the buggy release: the deleted root folder stored
  // its own ID in `trashed_with`, which hid it and its files from Trash.
  trashFolder(zipFolder, userId);
  q.run('UPDATE folders SET trashed_with = id WHERE id = ?', zipFolder);
  check('legacy rows are invisible before the repair', names(listTrash(userId)).folders, ['Outer']);

  reopenDatabase();
  check(
    'startup repair clears the self-reference',
    q.get('SELECT trashed_with FROM folders WHERE id = ?', zipFolder).trashed_with,
    null,
  );
  check('legacy rows reappear after the repair', names(listTrash(userId)).folders, ['Outer', 'Zip Files']);

  const finalList = listTrash(userId);
  check('summary still matches after the repair', trashSummary(userId), {
    folders: finalList.folders.length,
    files: finalList.files.length,
  });

  emptyTrash(userId);
  check(
    'emptying the Trash removes trashed files',
    q.get('SELECT COUNT(*) c FROM files WHERE owner_id = ?', userId).c,
    1,
  );
  check(
    'emptying the Trash removes trashed folders',
    q.get('SELECT COUNT(*) c FROM folders WHERE owner_id = ?', userId).c,
    0,
  );
} finally {
  closeDatabase();
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    log(`could not remove ${scratch}: ${error.message}`);
  }
}

log(`SUMMARY failures=${failures}`);
process.exitCode = failures ? 1 : 0;
