#!/usr/bin/env node
/**
 * Server Controller client smoke test.
 *
 * Verifies electron/controller-client.js - the module both desktop apps use to
 * reach the controller - against a disposable controller and the fake backend in
 * scripts/dev/controller-smoke-backend. A temporary %APPDATA%, a temporary
 * storage root and three free high ports keep the real installation, port 3000
 * and the real %APPDATA%\PersonalCloud folder untouched.
 *
 * Run with: npm run test:client
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createControllerClient } from '../../electron/controller-client.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const controllerEntry = path.join(projectRoot, 'controller', 'index.js');
const fakeRoot = path.join(projectRoot, 'scripts', 'dev', 'controller-smoke-backend');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-cloud-client-smoke-'));
const appData = path.join(scratch, 'appdata');
const shared = path.join(appData, 'PersonalCloud');
const storageRoot = path.join(scratch, 'storage');
const reportFile = process.env.PERSONAL_CLOUD_SMOKE_REPORT
  ? path.resolve(process.env.PERSONAL_CLOUD_SMOKE_REPORT)
  : path.join(scratch, 'client-report.txt');

const results = [];
const log = (line) => {
  const text = String(line);
  results.push(text);
  console.log(`[client-smoke] ${text}`);
  try {
    fs.writeFileSync(reportFile, `${results.join('\n')}\n`, 'utf8');
  } catch {
    /* the report is a convenience only */
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  [${detail}]` : ''}`);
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

async function waitFor(request, timeoutMs, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await request()) return true;
    await sleep(intervalMs);
  }
  return false;
}

function cleanup() {
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`[client-smoke] Could not remove ${scratch}: ${error.message}`);
  }
}

if (!fs.existsSync(controllerEntry)) {
  console.error(`[client-smoke] FAILED: controller entry not found: ${controllerEntry}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(fakeRoot, 'server', 'index.js'))) {
  console.error(`[client-smoke] FAILED: fake backend not found in ${fakeRoot}`);
  process.exit(1);
}

const [managerPort, controllerPort, backendPort] = await Promise.all([freePort(), freePort(), freePort()]);
const backendHealthUrl = `http://127.0.0.1:${backendPort}/api/health`;
log(`scratch=${scratch}`);
log(`ports manager=${managerPort} controller=${controllerPort} backend=${backendPort}`);

fs.mkdirSync(shared, { recursive: true });
fs.mkdirSync(storageRoot, { recursive: true });
fs.writeFileSync(
  path.join(shared, 'controller.json'),
  `${JSON.stringify({ managerPort, controllerPort, backendPort }, null, 2)}\n`,
  'utf8',
);

// The controller reads APPDATA; the client passes PERSONAL_CLOUD_ROOT/STORAGE_ROOT.
process.env.APPDATA = appData;
process.env.PERSONAL_CLOUD_ROOT = fakeRoot;
process.env.PERSONAL_CLOUD_NO_AUTOSTART = '1';
process.env.STORAGE_ROOT = storageRoot;

const client = createControllerClient({
  appDataDir: shared,
  appRoot: projectRoot,
  projectRoot,
  serverRoot: fakeRoot,
  storageRoot,
  log: (level, message) => log(`client ${level} ${message}`),
});

try {
  check('client reports no controller before the first start', (await client.healthy(400)) === false);
  const started = await client.ensureRunning(25_000);
  check('ensureRunning starts the detached controller', started === true);
  check(
    'managerUrl points at the configured manager port',
    client.managerUrl() === `http://127.0.0.1:${managerPort}/`,
    client.managerUrl(),
  );

  const token = client.token();
  check('client reads the 64-hex access key', /^[a-f0-9]{64}$/i.test(token), `${token.length} chars`);

  const concurrent = await Promise.all([
    client.ensureRunning(5_000),
    client.ensureRunning(5_000),
    client.ensureRunning(5_000),
  ]);
  check(
    'concurrent ensureRunning calls all resolve',
    concurrent.every((value) => value === true),
    JSON.stringify(concurrent),
  );

  const status1 = await client.status();
  check(
    'status() returns the configured ports',
    status1?.controller?.ports?.manager === managerPort && status1?.controller?.ports?.backend === backendPort,
    JSON.stringify(status1?.controller?.ports || {}),
  );
  check('status() reports a stopped backend', status1?.backend?.status === 'stopped', status1?.backend?.status);

  const startPayload = await client.start();
  const backend = startPayload?.status?.backend || {};
  check('start() reports running', backend.status === 'running', backend.status);
  check('start() returns the backend pid', Number.isInteger(backend.pid) && backend.pid > 0, String(backend.pid));
  check(
    'start() includes the health payload',
    backend.health?.app === 'Personal Cloud',
    JSON.stringify(backend.health || {}),
  );
  const backendPid = backend.pid;

  const status2 = await client.status();
  check(
    'status() matches the start response',
    status2?.backend?.status === 'running' && status2?.backend?.pid === backendPid,
  );

  const logs = await client.request('/api/logs?source=controller&lines=20');
  check(
    'request() reads the controller log tail',
    Array.isArray(logs?.lines) && logs.lines.length > 0,
    `${logs?.lines?.length ?? 0} lines`,
  );

  const stopped = await client.stop();
  check('stop() reports stopped', stopped?.status?.backend?.status === 'stopped', stopped?.status?.backend?.status);
  const closed = await waitFor(
    async () =>
      !(await fetch(backendHealthUrl)
        .then((response) => response.ok)
        .catch(() => false)),
    15_000,
    600,
  );
  check('the backend port is closed after stop()', closed);

  const emptyClient = createControllerClient({ appDataDir: path.join(scratch, 'empty'), projectRoot });
  let missingKey = null;
  try {
    await emptyClient.request('/api/status');
  } catch (error) {
    missingKey = error;
  }
  check(
    'request() explains a missing access key',
    Boolean(missingKey) && missingKey.status === 401,
    missingKey?.message || '',
  );

  const unauthorized = await fetch(`http://127.0.0.1:${controllerPort}/api/status`, {
    headers: { authorization: `Bearer ${'deadbeef'.repeat(8)}` },
  }).catch(() => null);
  check('the controller rejects a wrong bearer key', unauthorized?.status === 401, `HTTP ${unauthorized?.status ?? 0}`);
} catch (error) {
  failures += 1;
  log(`FATAL  ${error.stack || error.message}`);
}

// Cleanup: leave no supervised backend and no detached controller behind.
try {
  const status = await client.status().catch(() => null);
  if (status?.backend?.status === 'running') {
    await client.stop().catch(() => {});
    log('cleanup stopped the backend');
  }
} catch (error) {
  log(`cleanup stop failed: ${error.message}`);
}
try {
  const health = await fetch(`http://127.0.0.1:${controllerPort}/healthz`)
    .then((response) => response.json())
    .catch(() => null);
  if (health?.pid) {
    process.kill(health.pid);
    log(`terminated controller pid ${health.pid}`);
  }
} catch (error) {
  log(`could not terminate the controller: ${error.message}`);
}

log(`SUMMARY failures=${failures}`);
await sleep(600);
cleanup();
const exitCode = failures ? 1 : 0;
console.log(`[client-smoke] exit ${exitCode}`);
process.exitCode = exitCode;
