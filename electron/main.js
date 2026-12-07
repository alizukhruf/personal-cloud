import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  shell,
  ipcMain,
  dialog,
  nativeImage,
  nativeTheme,
  Notification,
  clipboard,
} from 'electron';
import { createControllerClient } from './controller-client.js';

const APP_PORT = 3000;
const BASE_URL = `http://127.0.0.1:${APP_PORT}`;
const HEALTH_TIMEOUT_MS = 30_000;
const CONTROLLER_START_TIMEOUT_MS = 20_000;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download/windows';
const MIN_FREE_SPACE_BYTES = 100 * 1024 * 1024;

/* Window chrome before the page paints. The web app's own Light/Dark choice is
   separate and wins once it loads; this only stops a white flash on a dark
   desktop (and a black flash on a light one). */
const WINDOW_BACKGROUND = { dark: '#0b1424', light: '#f4f7fc' };

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}

function applyWindowBackgroundToAll() {
  const colour = windowBackground();
  for (const win of [mainWindow, setupWindow]) {
    if (win && !win.isDestroyed()) win.setBackgroundColor(colour);
  }
}

app.setName('Personal Cloud');
app.setAppUserModelId('com.personalcloud.desktop');

const isDev = !app.isPackaged;
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = isDev ? projectRoot : app.getAppPath();
const userDataDir = path.join(app.getPath('appData'), 'PersonalCloud');
const configFile = path.join(userDataDir, 'desktop.json');
const setupFile = path.join(userDataDir, 'setup.complete');
const logsDir = path.join(userDataDir, 'logs');
const desktopLog = path.join(logsDir, 'desktop.log');
const backendLog = path.join(logsDir, 'backend.log');
app.setPath('userData', userDataDir);

let mainWindow = null;
let setupWindow = null;
let tray = null;
let trayRefreshTimer = null;
let trayRefreshPromise = null;
let lastTailscale = {
  installed: false,
  connected: false,
  serveConfigured: false,
  funnelEnabled: false,
  remoteUrl: '',
};

let backendStartPromise = null;
let backendStoppingPromise = null;
let backendState = { status: 'stopped', startedAt: null, lastError: '' };

let isQuitting = false;
let quitReady = false;
let quitPromise = null;

function serverRootPath() {
  if (isDev) return projectRoot;
  const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked');
  return fs.existsSync(path.join(unpacked, 'server', 'index.js')) ? unpacked : appRoot;
}

function scriptsPath() {
  return isDev ? path.join(projectRoot, 'scripts') : path.join(process.resourcesPath, 'scripts');
}

function ensureDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function rotateLog(filePath) {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > LOG_ROTATE_BYTES) {
      const previous = `${filePath}.1`;
      try {
        fs.rmSync(previous, { force: true });
      } catch {
        /* ignore */
      }
      fs.renameSync(filePath, previous);
    }
  } catch {
    /* logging must never stop the application */
  }
}

function redact(value) {
  return String(value ?? '')
    .replace(/\b(password|passwd|secret|token|authorization)\b(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2[redacted]')
    .replace(/([?&](?:token|password|secret)=)[^&\s]+/gi, '$1[redacted]');
}

function appendLog(filePath, level, message) {
  try {
    ensureDirectory(path.dirname(filePath));
    rotateLog(filePath);
    const line = `[${new Date().toISOString()}] [${level}] ${redact(message)}\n`;
    fs.appendFileSync(filePath, line, 'utf8');
  } catch {
    /* logging must never stop the application */
  }
}

function logInfo(message) {
  appendLog(desktopLog, 'INFO', message);
}

function logWarn(message) {
  appendLog(desktopLog, 'WARN', message);
}

function logError(message, error = null) {
  const detail = error ? `${message}: ${error.stack || error.message || error}` : message;
  appendLog(desktopLog, 'ERROR', detail);
}

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfig(patch, options = {}) {
  ensureDirectory(userDataDir);
  const current = readConfig();
  const next = { ...current, ...patch, configVersion: 2, updatedAt: new Date().toISOString() };
  const temporary = `${configFile}.${process.pid}.tmp`;
  try {
    if (options.backup !== false && fs.existsSync(configFile)) {
      try {
        fs.copyFileSync(configFile, `${configFile}.bak`);
      } catch {
        /* a failed backup must not block saving preferences */
      }
    }
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(temporary, configFile);
    } catch {
      fs.rmSync(configFile, { force: true });
      fs.renameSync(temporary, configFile);
    }
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
  return next;
}

function defaultStoragePath() {
  return path.join(os.homedir(), 'PersonalCloud');
}

function getPaths(config = readConfig()) {
  const storageRoot = path.resolve(config.storageRoot || defaultStoragePath());
  const dataDir = path.resolve(config.dataDir || path.join(storageRoot, 'data'));
  const importDir = path.resolve(config.importDir || path.join(storageRoot, 'db'));
  return {
    storageRoot,
    dataDir,
    importDir,
    blobsDir: path.join(storageRoot, 'blobs'),
    tempDir: path.join(storageRoot, '.uploads'),
    backupsDir: path.join(storageRoot, 'backups'),
    dbFile: path.join(dataDir, 'cloud.db'),
    jwtSecretFile: path.join(dataDir, '.jwt-secret'),
  };
}

function isSetupClaimed() {
  const config = readConfig();
  if (config.setupComplete === true) return true;
  if (config.setupComplete === false) return false;
  return fs.existsSync(setupFile);
}

function isPathInside(parent, candidate) {
  if (!parent || !candidate) return false;
  const parentResolved = path.resolve(parent);
  const candidateResolved = path.resolve(candidate);
  const relative = path.relative(parentResolved, candidateResolved);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function databaseSummary(dbFile) {
  const result = {
    exists: false,
    valid: false,
    hasUsers: false,
    adminUsername: '',
    error: '',
  };
  if (!fs.existsSync(dbFile)) return result;
  result.exists = true;

  let database = null;
  try {
    database = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const row = database.prepare('SELECT COUNT(*) AS count FROM users').get();
      result.hasUsers = Number(row?.count || 0) > 0;
      result.valid = true;
      if (result.hasUsers) {
        const admin = database
          .prepare("SELECT username FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1")
          .get();
        result.adminUsername = String(admin?.username || '');
      }
    } catch (error) {
      if (/no such table/i.test(String(error?.message || error))) {
        result.valid = true;
      } else {
        result.error = error?.message || String(error);
      }
    }
  } catch (error) {
    result.error = error?.message || String(error);
  } finally {
    try {
      database?.close();
    } catch {
      /* already closed */
    }
  }
  return result;
}

function normalizedStoragePath(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('Choose a storage folder.');
  if (raw.length > 240) throw new Error('The storage path is too long for a reliable Windows installation.');
  if (!path.isAbsolute(raw)) throw new Error('Choose a full Windows path for the storage folder.');
  if (raw.startsWith('\\\\')) {
    throw new Error('Network shares are not supported for the database. Choose a folder on a local or external drive.');
  }
  const resolved = path.resolve(raw);
  if (resolved === path.parse(resolved).root) {
    throw new Error('The storage folder cannot be a drive root. Create or choose a folder instead.');
  }

  const protectedRoots = [
    process.env.WINDIR,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    path.dirname(process.execPath),
    appRoot,
    serverRootPath(),
  ].filter(Boolean);
  for (const protectedRoot of protectedRoots) {
    if (isPathInside(protectedRoot, resolved)) {
      throw new Error('Choose a folder outside the Personal Cloud installation and Windows system folders.');
    }
  }
  return resolved;
}

function probeDirectory(directory, label) {
  ensureDirectory(directory);
  const probe = path.join(
    directory,
    `.personal-cloud-write-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  try {
    fs.writeFileSync(probe, 'ok', { mode: 0o600 });
  } catch {
    throw new Error(`${label} is not writable. Choose another folder or check its permissions.`);
  } finally {
    try {
      fs.unlinkSync(probe);
    } catch {
      /* the probe may already be gone */
    }
  }
  return directory;
}

function freeSpaceFor(directory) {
  try {
    const stats = fs.statfsSync(directory);
    return {
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      totalBytes: Number(stats.blocks) * Number(stats.bsize),
    };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}

function inspectStoragePath(value, options = {}) {
  const resolved = normalizedStoragePath(value);
  if (options.create !== false) probeDirectory(resolved, 'The storage folder');
  const existingPaths = getPaths();
  const sameAsConfigured =
    fs.existsSync(configFile) && path.resolve(existingPaths.storageRoot).toLowerCase() === resolved.toLowerCase();
  const dataDir = sameAsConfigured ? existingPaths.dataDir : path.join(resolved, 'data');
  const dbFile = path.join(dataDir, 'cloud.db');
  const database = databaseSummary(dbFile);
  const space = freeSpaceFor(resolved);
  if (space.freeBytes != null && space.freeBytes < MIN_FREE_SPACE_BYTES) {
    throw new Error('The selected drive has less than 100 MB free. Free some space and try again.');
  }
  return {
    ok: true,
    path: resolved,
    dataDir,
    dbFile,
    database,
    hasExistingUsers: database.hasUsers,
    adminUsername: database.adminUsername,
    writable: true,
    ...space,
  };
}

function ensureStorageLayout(paths) {
  normalizedStoragePath(paths.storageRoot);
  normalizedStoragePath(paths.dataDir);
  normalizedStoragePath(paths.importDir);
  probeDirectory(paths.storageRoot, 'The storage folder');
  probeDirectory(paths.dataDir, 'The database folder');
  probeDirectory(paths.importDir, 'The drop folder');
  ensureDirectory(paths.blobsDir);
  ensureDirectory(paths.tempDir);
  ensureDirectory(paths.backupsDir);

  const libraryRoot = path.join(paths.storageRoot, 'My Files');
  ensureDirectory(libraryRoot);
  for (const name of ['Photos', 'Videos', 'Documents', 'Audio']) {
    ensureDirectory(path.join(libraryRoot, name));
  }
  const space = freeSpaceFor(paths.storageRoot);
  if (space.freeBytes != null && space.freeBytes < MIN_FREE_SPACE_BYTES) {
    throw new Error('The storage drive is almost full. Free at least 100 MB and try again.');
  }
  return space;
}

function runCommand(file, args, timeout = 30_000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error?.code ?? 0,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}

function validateUsername(value) {
  const username = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/.test(username)) {
    throw new Error('Use 2-40 letters, numbers, dots, dashes, or underscores for the username.');
  }
  return username;
}

function validatePassword(value) {
  const password = String(value || '');
  if (password.length < 12 || password.length > 64) {
    throw new Error('Use a password between 12 and 64 characters.');
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('The password is too long for bcrypt. Use 72 bytes or fewer.');
  }
  if (!/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(password)) {
    throw new Error('Include at least one uppercase letter, one lowercase letter, and one number.');
  }
  return password;
}

/**
 * The Personal Cloud backend is supervised by the standalone Server Controller
 * (127.0.0.1:3102). The desktop app never spawns its own copy: it asks that
 * controller to start, stop and report the backend, so exactly one process owns
 * the backend and it keeps running when this window closes.
 *
 * The separate Server Manager app (manager-desktop/main.js) uses the same
 * client, so both windows see identical ports, keys and spawn flags.
 */
const controller = createControllerClient({
  appDataDir: userDataDir,
  appRoot,
  projectRoot,
  serverRoot: serverRootPath,
  storageRoot: () => getPaths().storageRoot,
  version: () => app.getVersion(),
  log: (level, message) => appendLog(desktopLog, level, message),
});

const controllerHealthy = (timeoutMs = 1_500) => controller.healthy(timeoutMs);
const controllerRequest = (pathname, options) => controller.request(pathname, options);

/** Start the detached controller when it is not already running. */
function ensureControllerRunning(timeoutMs = CONTROLLER_START_TIMEOUT_MS) {
  return controller.ensureRunning(timeoutMs);
}

/** Mirror what the controller reports into the desktop status/tray state. */
async function refreshBackendStateFromController({ silent = true } = {}) {
  if (!(await controllerHealthy(1_200))) {
    if (backendState.status === 'running' || backendState.status === 'starting') {
      backendState = {
        ...backendState,
        status: 'failed',
        lastError: 'The Server Manager controller is not running.',
      };
    }
    return backendState;
  }
  try {
    const data = await controllerRequest('/api/status', { timeoutMs: 25_000 });
    const backend = data?.status?.backend || {};
    backendState = {
      status: String(backend.status || 'stopped'),
      startedAt: backend.startedAt || null,
      lastError: String(backend.lastError || ''),
    };
  } catch (error) {
    if (!silent) throw error;
    logWarn(`Could not read the controller status: ${error.message}`);
  }
  return backendState;
}

function formatBackendFailure(message) {
  if (/EADDRINUSE|port .* already in use/i.test(String(message))) {
    return 'Port 3000 is already in use. Close the other Personal Cloud or web-server process, then try again.';
  }
  if (/Could not read the setup credential/i.test(String(message))) {
    return 'The setup credential expired before the server started. Run setup again.';
  }
  if (/No administrator exists yet/i.test(String(message))) {
    return 'Setup has not finished. Run the Personal Cloud setup wizard again.';
  }
  return String(message || 'The Personal Cloud server stopped unexpectedly.');
}

function waitForHealth(timeoutMs = HEALTH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const response = await fetch(`${BASE_URL}/api/health`, {
          signal: AbortSignal.timeout(2_500),
          cache: 'no-store',
        });
        if (response.ok) {
          resolve(await response.json());
          return;
        }
      } catch {
        /* not listening yet */
      }
      if (Date.now() >= deadline) {
        reject(new Error('The server did not respond in time. See the backend log for details.'));
        return;
      }
      setTimeout(attempt, 500);
    };
    attempt();
  });
}

/**
 * Ask the controller to start the backend. `extraEnv` is kept for call-site
 * compatibility; the controller builds the backend environment itself so the
 * server always runs with the same storage and logging configuration.
 */
async function startBackend(extraEnv = {}) {
  if (backendStartPromise) return backendStartPromise;
  if (backendStoppingPromise) await backendStoppingPromise;
  void extraEnv;

  backendStartPromise = (async () => {
    backendState = { status: 'starting', startedAt: null, lastError: '' };
    refreshTrayMenu();
    try {
      await ensureControllerRunning();
      const data = await controllerRequest('/api/start', { method: 'POST', body: {}, timeoutMs: 120_000 });
      const backend = data?.status?.backend || {};
      const health = backend.health || (await waitForHealth(HEALTH_TIMEOUT_MS));
      backendState = {
        status: String(backend.status || 'running'),
        startedAt: backend.startedAt || new Date().toISOString(),
        lastError: '',
      };
      logInfo(`The Server Manager controller reports the backend as ${backendState.status}.`);
      refreshTrayMenu();
      return health;
    } catch (error) {
      const failure = formatBackendFailure(error.message);
      backendState = { status: 'failed', startedAt: null, lastError: failure };
      logError('Starting the backend through the controller failed', error);
      refreshTrayMenu();
      throw new Error(failure);
    }
  })().finally(() => {
    backendStartPromise = null;
  });

  return backendStartPromise;
}

async function stopBackend(reason = 'stop') {
  if (backendStoppingPromise) return backendStoppingPromise;

  backendStoppingPromise = (async () => {
    backendState = { ...backendState, status: 'stopping' };
    refreshTrayMenu();
    const quitting = reason === 'application quit';
    // Never launch a controller just to shut something down.
    if (!(await controllerHealthy(quitting ? 800 : 2_000))) {
      backendState = { status: 'stopped', startedAt: null, lastError: '' };
      logInfo(`No Server Manager controller is running, so nothing needs stopping (${reason}).`);
      refreshTrayMenu();
      return;
    }
    logInfo(`Asking the Server Manager controller to stop the backend (${reason}).`);
    try {
      await controllerRequest('/api/stop', {
        method: 'POST',
        body: {},
        timeoutMs: quitting ? 20_000 : 60_000,
      });
      backendState = { status: 'stopped', startedAt: null, lastError: '' };
      logInfo('The Server Manager controller stopped the backend.');
    } catch (error) {
      const failure = formatBackendFailure(error.message);
      backendState = { status: 'failed', startedAt: null, lastError: failure };
      logError('Stopping the backend through the controller failed', error);
      throw new Error(failure);
    } finally {
      refreshTrayMenu();
    }
  })().finally(() => {
    backendStoppingPromise = null;
  });

  return backendStoppingPromise;
}

async function ensureBackendRunning() {
  if (await controllerHealthy(1_000)) {
    const state = await refreshBackendStateFromController();
    if (state.status === 'running') return;
  }
  await startBackend();
}

function tailscaleExecutable() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Tailscale', 'tailscale.exe'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  const where = spawnSync('where.exe', ['tailscale.exe'], { windowsHide: true, encoding: 'utf8' });
  if (where.status === 0) {
    const first = String(where.stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (first && fs.existsSync(first)) return first;
  }
  return '';
}

function parseJsonOutput(output) {
  const trimmed = String(output || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function detectTailscale(force = false) {
  if (!force && lastTailscale.installed && trayRefreshPromise) return lastTailscale;
  const exe = tailscaleExecutable();
  if (!exe) {
    lastTailscale = { installed: false, connected: false, serveConfigured: false, funnelEnabled: false, remoteUrl: '' };
    return lastTailscale;
  }

  const status = await runCommand(exe, ['status', '--json'], 10_000);
  const parsed = parseJsonOutput(status.stdout);
  const connected = Boolean(parsed && parsed.BackendState === 'Running');
  const self = parsed?.Self || {};
  const dnsName = String(self.DNSName || '').replace(/\.$/, '');
  let serveConfigured = readConfig().remoteAccess?.mode === 'serve';
  let funnelEnabled = false;

  if (connected) {
    const [serve, funnel] = await Promise.all([
      runCommand(exe, ['serve', 'status'], 8_000),
      runCommand(exe, ['funnel', 'status'], 8_000),
    ]);
    const serveText = `${serve.stdout}\n${serve.stderr}`;
    serveConfigured = serve.ok && /https:\/\//i.test(serveText) && !/no serve config/i.test(serveText);
    const funnelText = `${funnel.stdout}\n${funnel.stderr}`;
    funnelEnabled = /funnel on|funnel enabled/i.test(funnelText);
  }

  const savedRemoteUrl = readConfig().remoteAccess?.remoteUrl || '';
  lastTailscale = {
    installed: true,
    connected,
    serveConfigured,
    funnelEnabled,
    remoteUrl: savedRemoteUrl || (dnsName ? `https://${dnsName}/` : ''),
  };
  return lastTailscale;
}

async function configureTailscaleServe(paths) {
  const exe = tailscaleExecutable();
  if (!exe) throw new Error('Tailscale is not installed. Install it, sign in, then enable private access again.');
  const primary = await detectTailscale(true);
  if (!primary.connected) {
    throw new Error('Tailscale is installed but not connected. Sign in to Tailscale on this PC and try again.');
  }

  const script = path.join(scriptsPath(), 'configure-tailscale-serve.ps1');
  if (!fs.existsSync(script)) throw new Error('The Tailscale helper script is missing. Reinstall Personal Cloud.');
  const result = await runCommand(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-ProjectRoot',
      serverRootPath(),
      '-Port',
      String(APP_PORT),
      '-TailscaleExe',
      exe,
      '-DataDir',
      paths.dataDir,
    ],
    120_000,
  );
  if (!result.ok) {
    const detail = `${result.stderr}\n${result.stdout}`.trim();
    if (/access.*denied|elevat|administrator/i.test(detail)) {
      throw new Error(
        'Windows needs permission to publish the private tailnet address. Run this command once in an elevated PowerShell window, then return here:\n' +
          `powershell -ExecutionPolicy Bypass -File "${script}" -ProjectRoot "${serverRootPath()}" -Port ${APP_PORT} -TailscaleExe "${exe}" -DataDir "${paths.dataDir}"`,
      );
    }
    throw new Error(`Tailscale Serve could not be configured. ${detail.split(/\r?\n/).slice(-2).join(' ')}`);
  }

  const status = await detectTailscale(true);
  if (status.funnelEnabled) {
    throw new Error(
      'Tailscale Funnel is enabled on this machine. Personal Cloud never uses Funnel. Turn it off before continuing.',
    );
  }
  const remoteUrl = status.remoteUrl || `https://${os.hostname().toLowerCase()}/`;
  writeConfig({ remoteAccess: { mode: 'serve', remoteUrl } });
  return { ok: true, remoteUrl, ...status };
}

function psLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function startupShortcutPath() {
  return path.join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    'Personal Cloud.lnk',
  );
}

function setStartupShortcut(enabled) {
  const shortcut = startupShortcutPath();
  if (!enabled) {
    try {
      if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
      return { ok: true, enabled: false };
    } catch (error) {
      throw new Error(`Could not remove the Windows startup shortcut: ${error.message}`);
    }
  }
  if (isDev) return { ok: true, enabled: false, note: 'Startup shortcuts are created by the installed app.' };

  ensureDirectory(path.dirname(shortcut));
  const exe = process.execPath;
  const script = [
    '$ErrorActionPreference = "Stop"',
    'try {',
    '  $w = New-Object -ComObject WScript.Shell',
    `  $s = $w.CreateShortcut(${psLiteral(shortcut)})`,
    `  $s.TargetPath = ${psLiteral(exe)}`,
    `  $s.WorkingDirectory = ${psLiteral(path.dirname(exe))}`,
    `  $s.IconLocation = ${psLiteral(`${exe},0`)}`,
    '  $s.Arguments = "--hidden"',
    '  $s.Description = "Personal Cloud"',
    '  $s.Save()',
    '  Write-Output "ok"',
    '} catch { Write-Error $_.Exception.Message; exit 1 }',
  ].join('; ');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.status !== 0) {
    throw new Error(`Could not create the Windows startup shortcut: ${String(result.stderr || result.stdout).trim()}`);
  }
  return { ok: true, enabled: true };
}

function applyStartupPreference(enabled) {
  try {
    return setStartupShortcut(Boolean(enabled));
  } catch (error) {
    logWarn(error.message);
    return { ok: false, enabled: false, message: error.message };
  }
}

/**
 * Keep %APPDATA%\...\Startup\Personal Cloud.lnk in step with the saved
 * preference at every launch. The shortcut - not the Run registry key - is what
 * starts Personal Cloud with Windows, so an update that replaces the executable
 * or deletes the shortcut used to silently turn "Start with Windows" off while
 * the tray still showed it as on.
 */
function reconcileStartupPreference() {
  const wanted = readConfig().startAtLogin !== false;
  const shortcutExists = fs.existsSync(startupShortcutPath());

  if (!wanted) {
    if (shortcutExists) applyStartupPreference(false);
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: false });
    return;
  }
  if (!app.isPackaged || !isSetupClaimed() || shortcutExists) return;
  const result = applyStartupPreference(true);
  if (!result.ok) {
    logWarn(`The Windows startup shortcut could not be restored: ${result.message || result.note || ''}`);
  }
}

function htmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readLogTail(maxBytes = 8_192) {
  try {
    const stat = fs.statSync(backendLog);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(backendLog, 'r');
    const buffer = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    fs.closeSync(fd);
    return redact(buffer.toString('utf8'));
  } catch {
    return '';
  }
}

function statusDocument(title, message, detail = '') {
  const tail = readLogTail(6_000);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${htmlEscape(title)} - Personal Cloud</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif; color: #e8eefc;
    background: radial-gradient(circle at 15% 10%, #17335f 0%, #0b1424 45%, #070b13 100%); }
  main { width: min(760px, 100%); }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; color: #93b4ea; font-weight: 600; letter-spacing: .02em; }
  .mark { width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center;
    background: linear-gradient(145deg, #2f7df6, #22c6b6); color: white; font-size: 20px; font-weight: 800; }
  h1 { margin: 0 0 12px; font-size: 28px; letter-spacing: -.02em; }
  p { margin: 0 0 16px; color: #b9c7dd; line-height: 1.6; font-size: 15px; }
  pre { max-height: 190px; overflow: auto; padding: 14px; border-radius: 10px; border: 1px solid #263955;
    background: #0a111d; color: #a9bad3; font: 12px/1.5 Consolas, "Cascadia Mono", monospace; white-space: pre-wrap; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
  button { border: 1px solid #33517e; background: #15243b; color: #e8eefc; border-radius: 9px;
    padding: 10px 16px; font-size: 14px; font-weight: 600; cursor: pointer; }
  button.primary { background: linear-gradient(135deg, #2f7df6, #1f9fe8); border-color: #4a93ff; }
  button:hover { filter: brightness(1.12); }
</style></head>
<body><main>
  <div class="brand"><div class="mark">PC</div><span>PERSONAL CLOUD &middot; THE LOGIC FORGE</span></div>
  <h1>${htmlEscape(title)}</h1>
  <p>${htmlEscape(message)}</p>
  ${detail ? `<pre>${htmlEscape(detail)}</pre>` : ''}
  ${tail ? `<details><summary>Recent server log</summary><pre>${htmlEscape(tail)}</pre></details>` : ''}
  <div class="actions">
    <button class="primary" onclick="window.personalCloud.retryBackend()">Retry</button>
    <button onclick="window.personalCloud.openLogs()">Open Logs</button>
    <button onclick="window.personalCloud.openSetup()">Setup / Change Storage</button>
    <button onclick="window.personalCloud.quit()">Quit</button>
  </div>
</main></body></html>`;
}

function appIconPath() {
  const candidates = [
    path.join(projectRoot, 'build', 'icon.ico'),
    path.join(process.resourcesPath, 'build', 'icon.ico'),
    path.join(appRoot, 'build', 'icon.ico'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function trayStatusLabel() {
  switch (backendState.status) {
    case 'running':
      return 'Server running';
    case 'starting':
      return 'Server starting...';
    case 'stopping':
      return 'Server stopping...';
    case 'reconnecting':
      return 'Reconnecting...';
    case 'failed':
      return 'Server stopped - action needed';
    default:
      return 'Server stopped';
  }
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const config = readConfig();
  const paths = getPaths(config);
  const running = backendState.status === 'running';
  const remoteUrl = lastTailscale.serveConfigured ? lastTailscale.remoteUrl : config.remoteAccess?.remoteUrl || '';
  const privateLabel = remoteUrl ? `Private: ${truncateMiddle(remoteUrl, 48)}` : 'Private: local network only';

  const menu = Menu.buildFromTemplate([
    { label: 'Personal Cloud', enabled: false },
    { label: trayStatusLabel(), enabled: false },
    { type: 'separator' },
    {
      label: 'Open Personal Cloud',
      click: () => openMainWindow().catch((error) => logError('Could not open Personal Cloud', error)),
    },
    {
      label: 'Open Server Manager',
      click: () => {
        openServerManager().catch((error) => {
          logError('Could not open the Server Manager', error);
          showNotification('The Server Manager could not open', formatBackendFailure(error.message));
        });
      },
    },
    {
      label: 'Open Storage Folder',
      click: async () => {
        try {
          ensureDirectory(paths.storageRoot);
          const error = await shell.openPath(paths.storageRoot);
          if (error) throw new Error(error);
        } catch (error) {
          showNotification('Could not open the storage folder', error.message);
        }
      },
    },
    { type: 'separator' },
    {
      label: remoteUrl ? `Copy Remote Address` : 'Enable Private Remote Access',
      click: () => {
        if (remoteUrl) {
          clipboard.writeText(remoteUrl);
          showNotification('Remote address copied', remoteUrl);
        } else {
          openSetupWindow({ fresh: true }).catch((error) => {
            logError('Could not open setup for remote access', error);
            showNotification('Setup could not open', error.message);
          });
        }
      },
    },
    { label: privateLabel, enabled: false },
    ...(lastTailscale.funnelEnabled ? [{ label: 'Funnel is ON - turn it off in Tailscale', enabled: false }] : []),
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: config.startAtLogin !== false,
      click: (item) => {
        const enabled = Boolean(item.checked);
        writeConfig({ startAtLogin: enabled });
        const result = applyStartupPreference(enabled);
        if (!result.ok || (enabled && result.enabled !== true)) {
          writeConfig({ startAtLogin: false });
          showNotification(
            'Startup setting could not be changed',
            result.message || result.note || 'Check the desktop log.',
          );
        }
        refreshTrayMenu();
      },
    },
    {
      label: 'Restart Server',
      enabled: running || backendState.status === 'failed',
      click: () => {
        restartBackendFromUi().catch((error) => {
          logError('Manual restart failed', error);
          showBackendError('Personal Cloud could not restart', formatBackendFailure(error.message), '');
        });
      },
    },
    {
      label: 'Open Logs',
      click: async () => {
        ensureDirectory(logsDir);
        const error = await shell.openPath(logsDir);
        if (error) showNotification('Could not open the logs folder', error);
      },
    },
    {
      label: 'Setup / Change Storage...',
      click: () => {
        openSetupWindow({ fresh: true }).catch((error) => {
          logError('Could not open setup', error);
          showNotification('Setup could not open', error.message);
        });
      },
    },
    { type: 'separator' },
    { label: `Version ${app.getVersion()}  |  The Logic Forge`, enabled: false },
    {
      label: 'Exit Personal Cloud',
      click: () => quitApplication(),
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Personal Cloud - ${trayStatusLabel()}`);
}

function truncateMiddle(value, limit) {
  const text = String(value || '');
  if (text.length <= limit) return text;
  const half = Math.floor((limit - 3) / 2);
  return `${text.slice(0, half)}...${text.slice(-half)}`;
}

function refreshTailscaleInBackground() {
  if (trayRefreshPromise) return trayRefreshPromise;
  trayRefreshPromise = detectTailscale(true)
    .catch((error) => {
      logWarn(`Tailscale status unavailable: ${error.message}`);
      return lastTailscale;
    })
    .finally(() => {
      trayRefreshPromise = null;
      refreshTrayMenu();
    });
  return trayRefreshPromise;
}

function createTray() {
  if (tray) return tray;
  const iconPath = appIconPath();
  let image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (image.isEmpty()) {
    image = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    );
    image = image.resize({ width: 16, height: 16 });
  }
  tray = new Tray(image);
  tray.setToolTip('Personal Cloud');
  tray.on('click', () => {
    openMainWindow().catch((error) => {
      logError('Could not open Personal Cloud from the tray', error);
      showNotification('Personal Cloud could not open', formatBackendFailure(error.message));
    });
  });
  tray.on('double-click', () => openMainWindow().catch((error) => logError('Tray double-click failed', error)));
  refreshTrayMenu();
  refreshTailscaleInBackground();
  trayRefreshTimer = setInterval(refreshTailscaleInBackground, 180_000);
  trayRefreshTimer.unref?.();
  return tray;
}

function setupSender(event) {
  if (!setupWindow || setupWindow.isDestroyed() || event.sender !== setupWindow.webContents) {
    throw new Error('This action is only available from the Personal Cloud setup wizard.');
  }
  return setupWindow;
}

async function retryBackendFromStatusPage() {
  try {
    await stopBackend('retry');
    await openMainWindow();
    return { ok: true };
  } catch (error) {
    logError('Retry failed', error);
    return { ok: false, error: formatBackendFailure(error.message) };
  }
}

function registerIpcHandlers() {
  ipcMain.handle('setup:begin', async (event) => {
    setupSender(event);
    return beginSetup();
  });

  ipcMain.handle('setup:get-state', async (event) => {
    setupSender(event);
    const state = publicSetupState();
    if (!lastTailscale.installed) {
      detectTailscale(true)
        .then(() => {
          if (setupWindow && !setupWindow.isDestroyed()) {
            setupWindow.webContents.send('setup:tailscale-state', lastTailscale);
          }
        })
        .catch(() => {});
    }
    return state;
  });

  ipcMain.handle('setup:pick-folder', async (event) => {
    setupSender(event);
    const paths = getPaths();
    const result = await dialog.showOpenDialog(setupWindow, {
      title: 'Choose the Personal Cloud storage folder',
      defaultPath: fs.existsSync(paths.storageRoot) ? paths.storageRoot : os.homedir(),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Use this folder',
    });
    return { canceled: result.canceled, path: result.canceled ? '' : result.filePaths[0] || '' };
  });

  ipcMain.handle('setup:validate-storage', async (event, storagePath) => {
    setupSender(event);
    return inspectStoragePath(storagePath);
  });

  ipcMain.handle('setup:test-tailscale', async (event) => {
    setupSender(event);
    const state = await detectTailscale(true);
    return { ...state, downloadUrl: TAILSCALE_DOWNLOAD_URL };
  });

  ipcMain.handle('setup:open-tailscale-download', async (event) => {
    setupSender(event);
    await shell.openExternal(TAILSCALE_DOWNLOAD_URL);
    return { ok: true };
  });

  ipcMain.handle('setup:open-tailscale-admin', async (event) => {
    setupSender(event);
    await shell.openExternal('https://login.tailscale.com/admin/machines');
    return { ok: true };
  });

  ipcMain.handle('setup:finish', async (event, payload) => {
    setupSender(event);
    if (!payload || typeof payload !== 'object') throw new Error('The setup request was not valid.');
    return finishSetup(payload);
  });

  ipcMain.handle('setup:open-app', async (event) => {
    setupSender(event);
    if (!isSetupClaimed()) throw new Error('Finish setup before opening the application.');
    await openMainWindow();
    return { ok: true };
  });

  ipcMain.handle('setup:open-logs', async (event) => {
    setupSender(event);
    ensureDirectory(logsDir);
    const error = await shell.openPath(logsDir);
    if (error) throw new Error(error);
    return { ok: true };
  });

  ipcMain.handle('setup:open-storage', async (event, requestedPath) => {
    setupSender(event);
    const target = requestedPath ? normalizedStoragePath(requestedPath) : getPaths().storageRoot;
    ensureDirectory(target);
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return { ok: true };
  });

  ipcMain.handle('setup:close', async (event) => {
    setupSender(event);
    setupWindow?.close();
    return { ok: true };
  });

  ipcMain.handle('setup:quit', async (event) => {
    setupSender(event);
    quitApplication();
    return { ok: true };
  });

  ipcMain.handle('app:retry-backend', async () => retryBackendFromStatusPage());

  ipcMain.handle('app:open-logs', async () => {
    ensureDirectory(logsDir);
    const error = await shell.openPath(logsDir);
    return error ? { ok: false, error } : { ok: true };
  });

  ipcMain.handle('app:open-setup', async () => {
    await openSetupWindow({ fresh: true });
    return { ok: true };
  });

  ipcMain.handle('app:quit', async () => {
    quitApplication();
    return { ok: true };
  });

  ipcMain.handle('app:status', async () => {
    await refreshBackendStateFromController().catch((error) =>
      logWarn(`Controller status unavailable: ${error.message}`),
    );
    return {
      backend: backendState,
      tailscale: lastTailscale,
      paths: getPaths(),
      version: app.getVersion(),
    };
  });
}

function createMainWindow({ show = false } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Personal Cloud',
    backgroundColor: windowBackground(),
    autoHideMenuBar: true,
    icon: appIconPath() || undefined,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'status-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      devTools: isDev,
    },
  });
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    if (show) mainWindow?.show();
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      event.preventDefault();
      return;
    }
    if (parsed.origin !== BASE_URL) {
      event.preventDefault();
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(parsed.toString()).catch((error) => logWarn(`Could not open link: ${error.message}`));
      }
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') shell.openExternal(parsed.toString());
    } catch {
      /* ignore malformed URLs */
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow?.hide();
    if (!readConfig().trayHintShown) {
      writeConfig({ trayHintShown: true });
      showNotification(
        'Personal Cloud is still running',
        'The server keeps running in the tray. Right-click the tray icon and choose Exit to stop it.',
      );
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    logError(`Main window failed to load ${validatedUrl}: ${description} (${code})`);
    showBackendError(
      'Personal Cloud could not open',
      `The local server did not respond (${description}).`,
      String(code),
    );
  });

  return mainWindow;
}

async function loadMainView() {
  const window = createMainWindow();
  try {
    await ensureBackendRunning();
    await window.loadURL(BASE_URL);
    window.setTitle('Personal Cloud');
  } catch (error) {
    logError('Unable to open the Personal Cloud interface', error);
    await showBackendError('Personal Cloud could not start', formatBackendFailure(error.message), '');
  }
  return window;
}

async function showBackendError(title, message, detail = '') {
  const window = createMainWindow();
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(statusDocument(title, message, detail))}`);
  } catch (error) {
    logError('Could not display the error page', error);
  }
}

function createSetupWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) return setupWindow;
  setupWindow = new BrowserWindow({
    width: 980,
    height: 780,
    minWidth: 840,
    minHeight: 660,
    show: false,
    title: 'Personal Cloud Setup',
    backgroundColor: windowBackground(),
    autoHideMenuBar: true,
    resizable: true,
    maximizable: false,
    icon: appIconPath() || undefined,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'setup-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: isDev,
    },
  });
  setupWindow.setMenuBarVisibility(false);
  setupWindow.once('ready-to-show', () => setupWindow?.show());
  setupWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  setupWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') shell.openExternal(parsed.toString());
    } catch {
      /* ignore malformed URLs */
    }
    return { action: 'deny' };
  });
  setupWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  setupWindow.on('closed', () => {
    setupWindow = null;
    logInfo('Setup window closed.');
    if (isQuitting) return;
    if (isSetupClaimed()) {
      openMainWindow().catch((error) => logError('Could not reopen the main window', error));
    } else {
      quitApplication();
    }
  });
  return setupWindow;
}

async function openSetupWindow({ fresh = true } = {}) {
  if (fresh) await beginSetup();
  const window = createSetupWindow();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  window.show();
  window.focus();
  const setupHtml = path.join(appRoot, 'electron', 'setup.html');
  if (!fs.existsSync(setupHtml)) {
    throw new Error('The setup wizard is missing from this installation. Reinstall Personal Cloud.');
  }
  if (window.webContents.getURL() !== pathToFileURL(setupHtml).href) {
    await window.loadFile(setupHtml);
  }
  return window;
}

let launchPromise = null;
let openingMainWindow = false;

async function openMainWindow() {
  if (openingMainWindow) return launchPromise || mainWindow;
  if (!isSetupClaimed()) {
    await openSetupWindow({ fresh: true });
    return null;
  }
  openingMainWindow = true;
  try {
    if (setupWindow && !setupWindow.isDestroyed()) {
      setupWindow.close();
      setupWindow = null;
    }
    if (launchPromise) return launchPromise;
    launchPromise = (async () => {
      const window = createMainWindow();
      window.show();
      try {
        await ensureBackendRunning();
        const current = window.webContents.getURL();
        if (!current.startsWith(BASE_URL)) await window.loadURL(BASE_URL);
        window.setTitle('Personal Cloud');
      } catch (error) {
        logError('Could not open Personal Cloud', error);
        await showBackendError('Personal Cloud could not start', formatBackendFailure(error.message), '');
      }
      return window;
    })().finally(() => {
      launchPromise = null;
    });
    return await launchPromise;
  } finally {
    openingMainWindow = false;
  }
}

function quitApplication() {
  app.quit();
}

/** Installed Server Manager executable(s), newest install location first. */
function findServerManagerExecutable() {
  const exeName = 'Personal Cloud Server Manager.exe';
  const localPrograms = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '';
  const candidates = [
    localPrograms ? path.join(localPrograms, 'Personal Cloud Server Manager', exeName) : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Personal Cloud Server Manager', exeName) : '',
    process.env['ProgramFiles(x86)']
      ? path.join(process.env['ProgramFiles(x86)'], 'Personal Cloud Server Manager', exeName)
      : '',
  ];
  return candidates.filter(Boolean).find((candidate) => fs.existsSync(candidate)) || '';
}

/**
 * The Server Manager is a separate desktop application. Prefer launching it,
 * fall back to the development entry, and finally to the web manager page the
 * controller serves on 127.0.0.1:3101.
 */
async function openServerManager() {
  try {
    await ensureControllerRunning(8_000);
  } catch (error) {
    logWarn(`The Server Manager controller is not ready yet: ${error.message}`);
  }

  const executable = findServerManagerExecutable();
  if (executable) {
    try {
      spawn(executable, [], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(executable),
        windowsHide: false,
      }).unref();
      logInfo(`Opened the Server Manager desktop app (${executable}).`);
      return;
    } catch (error) {
      logWarn(`Could not launch the Server Manager app: ${error.message}`);
    }
  }

  if (isDev) {
    const entry = path.join(projectRoot, 'manager-desktop', 'main.js');
    if (fs.existsSync(entry)) {
      try {
        spawn(process.execPath, [entry], { detached: true, stdio: 'ignore', cwd: projectRoot }).unref();
        logInfo('Opened the Server Manager desktop app from the development tree.');
        return;
      } catch (error) {
        logWarn(`Could not launch the development Server Manager: ${error.message}`);
      }
    }
  }

  const url = controller.managerUrl();
  await shell.openExternal(url);
  logInfo(`Opened the Server Manager web page at ${url}.`);
}

function showNotification(title, body) {
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body, silent: false }).show();
    }
  } catch (error) {
    logWarn(`Notification unavailable: ${error.message}`);
  }
}

async function restartBackendFromUi() {
  await stopBackend('manual restart');
  await startBackend();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  await loadMainView();
  return { ok: true };
}

let setupBusy = false;

function publicSetupState() {
  const config = readConfig();
  const paths = getPaths(config);
  let database = { exists: false, valid: true, hasUsers: false, adminUsername: '' };
  try {
    database = databaseSummary(paths.dbFile);
  } catch {
    /* the wizard reports database problems from inspectStoragePath */
  }
  return {
    completed: isSetupClaimed(),
    paths,
    storagePath: paths.storageRoot,
    adminExists: Boolean(database.hasUsers),
    adminUsername: database.adminUsername,
    startAtLogin: config.startAtLogin !== false,
    startMinimized: config.startMinimized !== false,
    remoteAccess: config.remoteAccess || { mode: 'local', remoteUrl: '' },
    tailscale: lastTailscale,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    isPackaged: app.isPackaged,
    logPath: backendLog,
    desktopLogPath: desktopLog,
    configFile,
  };
}

async function beginSetup() {
  if (setupBusy) throw new Error('Setup is already running.');
  await stopBackend('setup');
  return publicSetupState();
}

async function createAdminAccount(dbFile, username, password) {
  const utilsPath = path.join(serverRootPath(), 'server', 'security-utils.js');
  if (!fs.existsSync(utilsPath))
    throw new Error('The Personal Cloud account helper is missing. Reinstall the application.');
  const utils = await import(pathToFileURL(utilsPath).href);
  return utils.ensureAdminAccount(dbFile, username, password);
}

async function finishSetup(payload = {}) {
  if (setupBusy) throw new Error('Setup is already saving.');
  setupBusy = true;
  try {
    const inspected = inspectStoragePath(payload.storagePath);
    const paths = {
      ...getPaths({
        storageRoot: inspected.path,
        dataDir: inspected.dataDir,
        importDir: path.join(inspected.path, 'db'),
      }),
    };
    ensureStorageLayout(paths);

    let adminUsername = inspected.adminUsername;
    if (!inspected.database.hasUsers) {
      if (inspected.database.exists && inspected.database.valid && !inspected.database.hasUsers) {
        throw new Error(
          'The selected database is empty or incomplete. Choose a new folder, or remove that cloud.db only after backing it up.',
        );
      }
      adminUsername = validateUsername(payload.adminUsername);
      validatePassword(payload.adminPassword);
      const created = await createAdminAccount(paths.dbFile, adminUsername, payload.adminPassword);
      if (!created?.created) {
        throw new Error('The administrator account could not be created. See the desktop log for details.');
      }
      logInfo(`Administrator '${adminUsername}' created in ${paths.dbFile}.`);
    } else {
      logInfo(`Existing administrator '${adminUsername || '(unknown)'}' preserved in ${paths.dbFile}.`);
    }

    const verification = databaseSummary(paths.dbFile);
    if (!verification.valid || !verification.hasUsers) {
      throw new Error(
        verification.error
          ? `The database could not be verified: ${verification.error}`
          : 'The database does not contain an administrator account.',
      );
    }

    const startAtLogin = Boolean(payload.startAtLogin);
    const startMinimized = payload.startMinimized !== false;
    const startup = applyStartupPreference(startAtLogin);
    const startupEnabled = startAtLogin && startup.ok && startup.enabled === true;
    const warningParts = [];
    if (startAtLogin && !startupEnabled) {
      warningParts.push(
        `Windows startup could not be enabled (${startup.message || startup.note || 'the shortcut could not be created'}). You can retry from the tray menu.`,
      );
    }
    writeConfig({
      setupComplete: false,
      storageRoot: paths.storageRoot,
      dataDir: paths.dataDir,
      importDir: paths.importDir,
      startAtLogin: startupEnabled,
      startMinimized,
      updatedAt: new Date().toISOString(),
    });

    let warning = '';
    await startBackend();

    if (payload.remoteAccess === 'serve') {
      try {
        const remote = await configureTailscaleServe(paths);
        writeConfig({ remoteAccess: { mode: 'serve', remoteUrl: remote.remoteUrl } });
      } catch (error) {
        warningParts.push(error.message);
        writeConfig({ remoteAccess: { mode: 'local', remoteUrl: '' } });
        logWarn(`Tailscale setup skipped: ${error.message}`);
      }
    } else {
      writeConfig({ remoteAccess: { mode: 'local', remoteUrl: '' } });
    }
    warning = warningParts.join(' ');

    writeConfig({ setupComplete: true, completedAt: new Date().toISOString() });
    ensureDirectory(userDataDir);
    fs.writeFileSync(setupFile, `${new Date().toISOString()}\n`, 'utf8');
    logInfo('Setup completed successfully.');
    return {
      ok: true,
      username: adminUsername,
      paths,
      warning,
      remoteUrl: readConfig().remoteAccess?.remoteUrl || '',
      startAtLogin: startupEnabled,
      startMinimized,
    };
  } catch (error) {
    logError('Setup failed', error);
    throw new Error(error.message);
  } finally {
    setupBusy = false;
  }
}

function configureSessionPermissions(ses) {
  try {
    ses.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write' || permission === 'fullscreen');
    });
    ses.setPermissionCheckHandler((_webContents, permission) => {
      return permission === 'clipboard-sanitized-write' || permission === 'fullscreen';
    });
    ses.setDevicePermissionHandler(() => false);
  } catch (error) {
    logWarn(`Could not configure browser permissions: ${error.message}`);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!app.isReady() || isQuitting) return;
    if (!isSetupClaimed()) {
      openSetupWindow({ fresh: false })
        .then((window) => {
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
        })
        .catch((error) => logError('Could not show setup from the second instance', error));
      return;
    }
    openMainWindow()
      .then((window) => {
        if (!window) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      })
      .catch((error) => logError('Could not focus the main window', error));
  });

  app.on('web-contents-created', (_event, contents) => {
    configureSessionPermissions(contents.session);
  });

  app.on('window-all-closed', () => {
    // The tray owns the application lifetime; Exit stops the backend and quits.
  });

  app.on('activate', () => {
    if (isQuitting) return;
    if (isSetupClaimed()) {
      openMainWindow().catch((error) => logError('Could not reactivate the main window', error));
    } else {
      openSetupWindow({ fresh: false }).catch((error) => logError('Could not reactivate setup', error));
    }
  });

  app.on('before-quit', (event) => {
    if (quitReady) return;
    event.preventDefault();
    if (quitPromise) return;
    isQuitting = true;
    quitPromise = (async () => {
      logInfo('Personal Cloud is quitting; stopping the local server.');
      if (trayRefreshTimer) {
        clearInterval(trayRefreshTimer);
        trayRefreshTimer = null;
      }
      try {
        await stopBackend('application quit');
      } catch (error) {
        logError('Backend shutdown during quit failed', error);
      }
      quitReady = true;
      app.quit();
    })();
  });

  app.on('render-process-gone', (_event, contents, details) => {
    logError(
      `Renderer process gone (${details.reason}, exitCode=${details.exitCode}) for ${contents.getType()} window`,
    );
    if (isQuitting) return;
    // A crashed renderer leaves an empty window behind and openMainWindow()
    // would only re-show it, because its URL already points at the backend.
    // Drop the window so the next "Open Personal Cloud" rebuilds it cleanly.
    if (mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents) {
      mainWindow.destroy();
      mainWindow = null;
    }
    showNotification('Personal Cloud window encountered a problem', 'Reopen the window from the tray icon.');
  });

  app.on('child-process-gone', (_event, details) => {
    logWarn(`Chromium child process gone: ${details.type} (${details.reason})`);
  });

  app.whenReady().then(async () => {
    ensureDirectory(userDataDir);
    ensureDirectory(logsDir);
    // Keep the pre-paint chrome in step when the OS flips Light/Dark.
    nativeTheme.on('updated', applyWindowBackgroundToAll);
    logInfo(
      `Personal Cloud ${app.getVersion()} starting (Electron ${process.versions.electron}, packaged=${app.isPackaged}).`,
    );
    if (!app.isPackaged) logInfo(`Development root: ${projectRoot}`);
    registerIpcHandlers();
    createTray();
    reconcileStartupPreference();

    try {
      if (!isSetupClaimed()) {
        await openSetupWindow({ fresh: true });
      } else {
        const startHidden = process.argv.includes('--hidden') && readConfig().startMinimized !== false;
        if (startHidden) {
          try {
            await startBackend();
            logInfo('Personal Cloud started hidden in the notification area.');
          } catch (error) {
            logError('Background start failed', error);
            showNotification('Personal Cloud could not start', formatBackendFailure(error.message));
          }
          refreshTrayMenu();
        } else {
          await openMainWindow();
        }
      }
    } catch (error) {
      logError('Startup failed', error);
      await dialog
        .showMessageBox({
          type: 'error',
          title: 'Personal Cloud could not start',
          message: 'Personal Cloud could not finish starting.',
          detail: `${error.message}\n\nLogs: ${logsDir}`,
          buttons: ['Open Logs', 'Quit'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        .then(async (result) => {
          if (result.response === 0) await shell.openPath(logsDir);
          app.quit();
        });
    }
  });

  process.on('uncaughtException', (error) => {
    logError('Uncaught exception in the desktop process', error);
  });
  process.on('unhandledRejection', (error) => {
    logError('Unhandled rejection in the desktop process', error);
  });
}
