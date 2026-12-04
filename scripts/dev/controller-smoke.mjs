#!/usr/bin/env node
/**
 * Controller smoke test.
 *
 * Exercises the Server Manager API contract the Electron app relies on: health,
 * bearer-token auth, Web Manager sign-in, start, restart, crash recovery,
 * settings and stop. It never touches the real backend on port 3000 or the real
 * %APPDATA%\PersonalCloud folder: a disposable APPDATA, a disposable storage
 * root and a fake backend (scripts/dev/controller-smoke-backend) run on three
 * free high ports.
 *
 * Run with: npm run test:controller
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const controllerEntry = path.join(projectRoot, 'controller', 'index.js');
const fakeRoot = path.join(projectRoot, 'scripts', 'dev', 'controller-smoke-backend');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-cloud-controller-smoke-'));
const appData = path.join(scratch, 'appdata');
const storageRoot = path.join(scratch, 'storage');
const reportFile = process.env.PERSONAL_CLOUD_SMOKE_REPORT
  ? path.resolve(process.env.PERSONAL_CLOUD_SMOKE_REPORT)
  : path.join(scratch, 'report.txt');

const settingsFile = path.join(appData, 'PersonalCloud', 'controller.json');
const results = [];
const log = (line) => {
  const text = String(line);
  results.push(text);
  console.log(`[controller-smoke] ${text}`);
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

if (!fs.existsSync(controllerEntry)) {
  console.error(`[controller-smoke] FAILED: controller entry not found: ${controllerEntry}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(fakeRoot, 'server', 'index.js'))) {
  console.error(`[controller-smoke] FAILED: fake backend not found in ${fakeRoot}`);
  process.exit(1);
}

const [managerPort, controllerPort, backendPort] = await Promise.all([freePort(), freePort(), freePort()]);
const API = `http://127.0.0.1:${controllerPort}`;
const MANAGER = `http://127.0.0.1:${managerPort}`;
const BACKEND = `http://127.0.0.1:${backendPort}`;
log(`scratch=${scratch}`);
log(`ports manager=${managerPort} controller=${controllerPort} backend=${backendPort}`);

fs.mkdirSync(path.join(appData, 'PersonalCloud'), { recursive: true });
fs.mkdirSync(storageRoot, { recursive: true });

const controllerLog = [];
const controllerErr = [];
const child = spawn(process.execPath, [controllerEntry], {
  cwd: projectRoot,
  env: {
    ...process.env,
    APPDATA: appData,
    managerPort: String(managerPort),
    controllerPort: String(controllerPort),
    backendPort: String(backendPort),
    PERSONAL_CLOUD_ROOT: fakeRoot,
    PERSONAL_CLOUD_NO_AUTOSTART: '1',
    STORAGE_ROOT: storageRoot,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (chunk) => controllerLog.push(String(chunk)));
child.stderr.on('data', (chunk) => controllerErr.push(String(chunk)));

const readToken = () => {
  try {
    return String(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).token || '');
  } catch {
    return '';
  }
};
const authHeaders = () => ({ accept: 'application/json', authorization: `Bearer ${readToken()}` });
const jsonBody = (payload) => ({
  method: 'POST',
  headers: { ...authHeaders(), 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});

async function call(label, url, init = {}) {
  try {
    const response = await fetch(url, { ...init, cache: 'no-store' });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    log(`${label} -> HTTP ${response.status}`);
    return { status: response.status, json, text, headers: response.headers };
  } catch (error) {
    log(`${label} -> ERR ${error.message}`);
    return { status: 0, json: null, text: '', headers: new Headers(), error };
  }
}

async function waitFor(request, timeoutMs, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await request();
    if (last) return last;
    await sleep(intervalMs);
  }
  return last;
}

async function backendHealth() {
  const health = await call(`GET /api/health (${backendPort})`, `${BACKEND}/api/health`);
  return health.status === 200 ? health.json : null;
}

async function stopController() {
  try {
    if (!child.killed) child.kill();
  } catch {
    /* already gone */
  }
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(4_000)]);
}

function cleanup() {
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`[controller-smoke] Could not remove ${scratch}: ${error.message}`);
  }
}

let exitCode = 0;
try {
  const healthy = await waitFor(async () => (await fetch(`${API}/healthz`).catch(() => null))?.ok, 25_000);
  check('controller /healthz becomes ready', Boolean(healthy));
  if (!healthy) {
    log(`controller stderr: ${controllerErr.join('').trim().slice(0, 600) || '(empty)'}`);
    throw new Error('The controller did not start, so the remaining checks were skipped.');
  }

  const noAuth = await call('GET /api/status without token', `${API}/api/status`);
  check('status requires the bearer token', noAuth.status === 401, `HTTP ${noAuth.status}`);

  const token = readToken();
  check('controller.json holds a 64-hex token', /^[a-f0-9]{64}$/i.test(token), `${token.length} chars`);

  const status1 = await call('GET /api/status', `${API}/api/status`, { headers: authHeaders() });
  const backend1 = status1.json?.status?.backend || {};
  check('status.backend.status is present', typeof backend1.status === 'string', backend1.status);
  check('status.backend.startedAt key exists', 'startedAt' in backend1);
  check('status.backend.lastError key exists', 'lastError' in backend1);
  check('status.backend.health key exists', 'health' in backend1);
  check('backend starts stopped (no autostart)', backend1.status === 'stopped', backend1.status);
  const ports = status1.json?.status?.controller?.ports || {};
  check(
    'status exposes the configured ports',
    ports.backend === backendPort && ports.manager === managerPort && ports.controller === controllerPort,
    JSON.stringify(ports),
  );

  // Web Manager: reachable, serves the shell, refuses API calls without a session.
  const mgrHealth = await call('GET Web Manager /healthz', `${MANAGER}/healthz`);
  check(
    'Web Manager /healthz answers',
    mgrHealth.status === 200 && mgrHealth.json?.ok === true,
    `HTTP ${mgrHealth.status}`,
  );
  const mgrPage = await call('GET Web Manager /', `${MANAGER}/`);
  check(
    'Web Manager serves the HTML shell',
    mgrPage.status === 200 && /text\/html/i.test(mgrPage.headers?.get('content-type') || ''),
    `HTTP ${mgrPage.status}`,
  );
  const mgrNoAuth = await call('GET Web Manager /api/status without session', `${MANAGER}/api/status`);
  check('Web Manager API needs a session', mgrNoAuth.status === 401, `HTTP ${mgrNoAuth.status}`);
  const mgrBadLogin = await call('POST Web Manager /api/login (bad key)', `${MANAGER}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: MANAGER },
    body: JSON.stringify({ token: 'deadbeef'.repeat(8) }),
  });
  check('Web Manager rejects a wrong access key', mgrBadLogin.status === 401, `HTTP ${mgrBadLogin.status}`);
  const mgrLogin = await call('POST Web Manager /api/login (right key)', `${MANAGER}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: MANAGER },
    body: JSON.stringify({ token }),
  });
  const cookie = mgrLogin.headers?.get('set-cookie') || '';
  check(
    'Web Manager issues a session cookie',
    mgrLogin.status === 200 && /mpc_manager_session=/i.test(cookie) && /HttpOnly/i.test(cookie),
    `HTTP ${mgrLogin.status}`,
  );
  const mgrAuthed = await call('GET Web Manager /api/status with session', `${MANAGER}/api/status`, {
    headers: { cookie: cookie.split(';')[0] },
  });
  check(
    'Web Manager serves the status with a session',
    mgrAuthed.status === 200 && mgrAuthed.json?.ok === true,
    `HTTP ${mgrAuthed.status}`,
  );

  const started = await call('POST /api/start', `${API}/api/start`, jsonBody({}));
  const afterStart = started.json?.status?.backend || {};
  check('start returns ok', started.status === 200 && started.json?.ok === true, `HTTP ${started.status}`);
  check('start reports running', afterStart.status === 'running', afterStart.status);
  check(
    'start exposes health payload',
    afterStart.health?.app === 'Personal Cloud',
    JSON.stringify(afterStart.health || {}),
  );
  const firstPid = afterStart.pid;
  check('start records a backend pid', Number.isInteger(firstPid) && firstPid > 0, String(firstPid));
  const healthOk = await waitFor(backendHealth, 8_000);
  check('fake backend answers on its port', Boolean(healthOk), JSON.stringify(healthOk || {}));

  const again = await call('POST /api/start again', `${API}/api/start`, jsonBody({}));
  check(
    'second start is idempotent (same pid)',
    again.json?.status?.backend?.pid === firstPid,
    `${again.json?.status?.backend?.pid} vs ${firstPid}`,
  );

  const logs = await call('GET /api/logs?source=backend', `${API}/api/logs?source=backend&lines=20`, {
    headers: authHeaders(),
  });
  check(
    'backend log tail works',
    logs.status === 200 && Array.isArray(logs.json?.lines),
    `${logs.json?.lines?.length ?? 0} lines`,
  );
  const ctrlLogs = await call('GET /api/logs?source=controller', `${API}/api/logs?source=controller&lines=20`, {
    headers: authHeaders(),
  });
  check(
    'controller log tail works',
    ctrlLogs.status === 200 && Array.isArray(ctrlLogs.json?.lines),
    `${ctrlLogs.json?.lines?.length ?? 0} lines`,
  );

  const restart = await call('POST /api/restart', `${API}/api/restart`, jsonBody({}));
  const restartPid = restart.json?.status?.backend?.pid;
  check(
    'restart reports running',
    restart.json?.status?.backend?.status === 'running',
    restart.json?.status?.backend?.status,
  );
  check(
    'restart produced a new pid',
    Number.isInteger(restartPid) && restartPid !== firstPid,
    `${restartPid} vs ${firstPid}`,
  );

  // Crash recovery: kill the backend behind the controller's back.
  try {
    process.kill(restartPid);
    log(`killed backend pid ${restartPid} to simulate a crash`);
  } catch (error) {
    log(`could not kill backend pid ${restartPid}: ${error.message}`);
  }
  const recovered = await waitFor(
    async () => {
      const response = await call('GET /api/status (recovery)', `${API}/api/status`, { headers: authHeaders() });
      const backend = response.json?.status?.backend;
      return backend && backend.status === 'running' && backend.pid && backend.pid !== restartPid ? backend : null;
    },
    45_000,
    1_200,
  );
  check(
    'controller restarts a crashed backend',
    Boolean(recovered),
    JSON.stringify(recovered ? { pid: recovered.pid, status: recovered.status } : {}),
  );

  const settingsBad = await call('POST /api/settings (invalid)', `${API}/api/settings`, jsonBody({}));
  check('settings rejects a missing autostartBackend', settingsBad.status === 400, `HTTP ${settingsBad.status}`);
  const settingsOk = await call(
    'POST /api/settings (autostart on)',
    `${API}/api/settings`,
    jsonBody({ autostartBackend: true }),
  );
  check(
    'settings persists autostartBackend',
    settingsOk.status === 200 && settingsOk.json?.status?.controller?.autostartBackend === true,
    String(settingsOk.json?.status?.controller?.autostartBackend),
  );

  const tailscale = await call('GET /api/tailscale', `${API}/api/tailscale`, { headers: authHeaders() });
  check(
    'tailscale status is reachable',
    tailscale.status === 200 && typeof tailscale.json?.tailscale === 'object',
    `installed=${tailscale.json?.tailscale?.installed}`,
  );

  const stopped = await call('POST /api/stop', `${API}/api/stop`, jsonBody({}));
  check(
    'stop reports stopped',
    stopped.json?.status?.backend?.status === 'stopped',
    stopped.json?.status?.backend?.status,
  );
  const down = await waitFor(async () => ((await backendHealth()) ? null : 'down'), 15_000, 600);
  check('backend port is closed after stop', down === 'down', String(down));
} catch (error) {
  failures += 1;
  log(`FATAL  ${error.stack || error.message}`);
}

log(
  `controller stdout: ${controllerLog.join('').trim().split('\n').slice(0, 3).join(' | ').slice(0, 300) || '(empty)'}`,
);
log(`controller stderr: ${controllerErr.join('').trim().slice(0, 300) || '(empty)'}`);
exitCode = failures ? 1 : 0;

// Safety net: never leave a supervised backend behind when a check failed early.
try {
  if (await backendHealth()) {
    const forced = await call('POST /api/stop (cleanup)', `${API}/api/stop`, jsonBody({}));
    log(`cleanup stop -> HTTP ${forced.status}`);
  }
} catch (error) {
  log(`cleanup stop failed: ${error.message}`);
}

log(`SUMMARY failures=${failures}`);
await stopController();
cleanup();
console.log(`[controller-smoke] exit ${exitCode}`);
process.exitCode = exitCode;
