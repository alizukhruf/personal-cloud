#!/usr/bin/env node
/**
 * Backend smoke test used by the Windows packaging pipeline.
 *
 * Starts the real server in a disposable storage directory, checks the health
 * endpoint and the built web shell, then asks the server to shut down through
 * the same stdin channel the Electron supervisor uses. No user data, port 3000
 * or existing installation is touched.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(projectRoot, 'server', 'index.js');
const marker = 'smoke-test-shell';
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-cloud-smoke-'));
const dataDir = path.join(storageRoot, 'data');
const distDir = path.join(storageRoot, 'dist');

function fail(message) {
  console.error(`\n[smoke] FAILED: ${message}\n`);
  process.exitCode = 1;
  throw new Error(message);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function cleanup() {
  try {
    fs.rmSync(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`[smoke] Could not remove ${storageRoot}: ${error.message}`);
  }
}

async function waitForHealth(url, child, logs, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      fail(`server exited before becoming healthy (code ${child.exitCode}).\n${logs.join('')}`);
    }
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return response.json();
    } catch {
      /* server is still starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  fail(`server did not answer /api/health within ${timeoutMs} ms.\n${logs.join('')}`);
}

async function main() {
  if (!fs.existsSync(serverEntry)) fail(`Server entry not found: ${serverEntry}`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), `<!doctype html><title>${marker}</title><p>${marker}</p>`);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logs = [];
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', serverEntry], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      APP_ROOT: projectRoot,
      STORAGE_ROOT: storageRoot,
      DATA_DIR: dataDir,
      IMPORT_DIR: path.join(storageRoot, 'db'),
      DIST_DIR: distDir,
      DESKTOP_SUPERVISED: '1',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: '',
      JWT_SECRET_FILE: path.join(dataDir, '.jwt-secret'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));

  try {
    const health = await waitForHealth(baseUrl, child, logs);
    if (health.status !== 'ok') fail(`health status was ${JSON.stringify(health.status)}`);
    if (health.storageWritable !== true) fail('storage was reported as not writable');

    const page = await fetch(baseUrl, { signal: AbortSignal.timeout(5000) });
    if (!page.ok) fail(`GET / returned HTTP ${page.status}`);
    if (!(await page.text()).includes(marker)) fail('built web shell was not served from DIST_DIR');

    const unauthorised = await fetch(`${baseUrl}/api/system/stats`, { signal: AbortSignal.timeout(5000) });
    if (unauthorised.status !== 401) fail(`unauthenticated API call returned ${unauthorised.status}, expected 401`);

    if (!fs.existsSync(path.join(dataDir, 'cloud.db'))) fail('cloud.db was not created');
  } finally {
    if (child.exitCode === null) {
      child.stdin.write('shutdown\n');
      const exited = await Promise.race([
        new Promise((resolve) => child.once('exit', () => resolve(true))),
        new Promise((resolve) => setTimeout(() => resolve(false), 12000)),
      ]);
      if (!exited) {
        child.kill();
        fail('server did not shut down after the supervisor requested it');
      }
    }
  }

  if (child.exitCode !== 0) fail(`server exited with code ${child.exitCode}.\n${logs.join('')}`);

  const db = new DatabaseSync(path.join(dataDir, 'cloud.db'));
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    if (!row || String(Object.values(row)[0]).toLowerCase() !== 'ok') {
      fail(`SQLite integrity check failed: ${JSON.stringify(row)}`);
    }
  } finally {
    db.close();
  }

  console.log(`[smoke] OK - server healthy on ${baseUrl}, SQLite readable, graceful shutdown clean.`);
}

main()
  .catch((error) => {
    if (!process.exitCode) {
      console.error(error);
      process.exitCode = 1;
    }
  })
  .finally(cleanup);
