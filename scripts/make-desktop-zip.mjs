#!/usr/bin/env node
/**
 * Bundle the Windows desktop installers into one clean, ready-to-copy ZIP.
 *
 *   npm run dist:zip
 *
 * Output: release\Personal-Cloud-Desktop-<version>-x64.zip containing
 *   Personal-Cloud-Setup-<version>-x64.exe
 *   Personal-Cloud-Server-Manager-Setup-<version>-x64.exe
 *   INSTALL.txt      install order and upgrade notes
 *   SHA256SUMS.txt   hashes of every file in the archive
 *   README.md        the project quick start
 *
 * Both installers are already compressed, so they are stored (not deflated);
 * the archive is written next to them and nothing outside `release` changes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(projectRoot, 'release');

function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!version) throw new Error('package.json has no version field.');
  return version;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sumsFile(entries) {
  return entries.map((entry) => `${entry.hash}  ${entry.name}`).join('\r\n') + '\r\n';
}

function installNotes(version, installers) {
  return [
    `Personal Cloud ${version} - Windows 10/11 x64 desktop apps`,
    '='.repeat(62),
    '',
    'Install in this order:',
    `  1. Personal Cloud            ${installers[0]}`,
    `  2. Server Manager (optional) ${installers[1]}`,
    '',
    'Both installers are per-user: no administrator rights are needed. Choose',
    '"Only for me" when Windows asks about the install scope, and keep the default',
    'folder unless you have a reason to change it.',
    '',
    'Upgrading from an older version: just run the newer installer. It replaces the',
    'program files and keeps your storage folder, database, accounts, settings and',
    'logs. Close Personal Cloud from the tray first if the installer asks you to.',
    '',
    'The first launch opens the setup wizard:',
    '  1. Pick the storage folder (default %USERPROFILE%\\PersonalCloud).',
    '  2. Create the administrator account.',
    '  3. Wait until the panel reports the server as healthy, then open the app.',
    '',
    'Your data never lives inside the program folder. Setup, upgrades and uninstall',
    'leave it untouched: %APPDATA%\\PersonalCloud (settings and logs) plus the storage',
    'folder you picked (library, blobs, backups, cloud.db).',
    '',
    'Node.js is not required on the target PC - the installers carry their own runtime.',
    '',
    'Verify the files with SHA256SUMS.txt (PowerShell):',
    `  Get-FileHash -Algorithm SHA256 .\\Personal-Cloud-Setup-${version}-x64.exe`,
    '',
  ].join('\r\n');
}

function archiveSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function build(version) {
  const installers = [
    `Personal-Cloud-Setup-${version}-x64.exe`,
    `Personal-Cloud-Server-Manager-Setup-${version}-x64.exe`,
  ];
  const missing = installers.filter((name) => !fs.existsSync(path.join(releaseDir, name)));
  if (missing.length) {
    throw new Error(
      `Missing installer(s) in release: ${missing.join(', ')}. Run "npm run dist" and "npm run dist:manager" first.`,
    );
  }

  const entries = installers.map((name) => ({
    name,
    file: path.join(releaseDir, name),
    hash: sha256(path.join(releaseDir, name)),
  }));

  const zipPath = path.join(releaseDir, `Personal-Cloud-Desktop-${version}-x64.zip`);
  const output = fs.createWriteStream(zipPath);
  const archive = archiver('zip', { zlib: { level: 0 } });
  const finished = new Promise((resolve, reject) => {
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('warning', (error) =>
      error.code === 'ENOENT' ? console.warn(`warn: ${error.message}`) : reject(error),
    );
    archive.on('error', reject);
  });
  archive.pipe(output);

  for (const entry of entries) archive.file(entry.file, { name: entry.name });
  archive.append(installNotes(version, installers), { name: 'INSTALL.txt' });
  archive.append(sumsFile(entries), { name: 'SHA256SUMS.txt' });

  const readme = path.join(projectRoot, 'README.md');
  if (fs.existsSync(readme)) archive.file(readme, { name: 'README.md' });

  await archive.finalize();
  await finished;

  console.log(`Created ${path.relative(projectRoot, zipPath)} (${archiveSize(fs.statSync(zipPath).size)})`);
  for (const entry of entries) console.log(`  ${entry.name}  ${archiveSize(fs.statSync(entry.file).size)}`);
  console.log(`  SHA256 ${sha256(zipPath)}`);
  return zipPath;
}

build(readVersion()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
