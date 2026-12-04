/**
 * Personal Cloud Server Controller - configuration and logging helpers.
 *
 * The controller is intentionally dependency free: it runs with plain Node
 * (or Electron in ELECTRON_RUN_AS_NODE mode) and never imports Express. It must
 * keep working when the Personal Cloud backend on port 3000 is stopped.
 *
 * Files used (all inside the existing %APPDATA%\PersonalCloud folder):
 *   desktop.json     - owned by the Personal Cloud desktop app (read only here)
 *   controller.json  - owned by this controller (token + preferences)
 *   controller.pid   - runtime metadata for the PowerShell helper scripts
 *   logs\*.log       - controller, backend and desktop log files
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'Personal Cloud Server Manager';
export const BACKEND_APP_NAME = 'Personal Cloud';
export const DEFAULT_BACKEND_PORT = 3000;
export const DEFAULT_MANAGER_PORT = 3101;
/** Tailscale Serve mount for the Web Manager (`--set-path=/manager`). */
export const MANAGER_MOUNT = '/manager';
export const DEFAULT_CONTROLLER_PORT = 3102;

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
/** <project root> in development, <resources/app.asar.unpacked> when packaged. */
export const CONTROLLER_ROOT = path.resolve(moduleDir, '..');

/**
 * The installed application version shown by /healthz, /api/status and the
 * manager window. The desktop apps pass it through PERSONAL_CLOUD_VERSION; a
 * source checkout falls back to package.json, and a packaged install (where
 * package.json only lives inside app.asar) to the built-in default. Without
 * this the version was frozen at 1.0.0 and updates looked like they had not
 * been applied.
 */
function readControllerVersion() {
  const fromEnvironment = String(process.env.PERSONAL_CLOUD_VERSION || '').trim();
  if (fromEnvironment) return fromEnvironment;
  const candidates = [path.join(CONTROLLER_ROOT, 'package.json'), path.resolve(CONTROLLER_ROOT, '..', 'package.json')];
  for (const candidate of candidates) {
    try {
      const version = String(JSON.parse(fs.readFileSync(candidate, 'utf8')).version || '').trim();
      if (version) return version;
    } catch {
      /* keep looking: a packaged install hides package.json in app.asar */
    }
  }
  return '1.0.1';
}

export const CONTROLLER_VERSION = readControllerVersion();

const appDataRoot = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
export const APP_DATA_DIR = path.join(appDataRoot, 'PersonalCloud');
export const DESKTOP_CONFIG_FILE = path.join(APP_DATA_DIR, 'desktop.json');
export const SETUP_MARKER_FILE = path.join(APP_DATA_DIR, 'setup.complete');
export const CONTROLLER_CONFIG_FILE = path.join(APP_DATA_DIR, 'controller.json');
export const CONTROLLER_PID_FILE = path.join(APP_DATA_DIR, 'controller.pid');
export const LOGS_DIR = path.join(APP_DATA_DIR, 'logs');
export const CONTROLLER_LOG_FILE = path.join(LOGS_DIR, 'controller.log');
export const BACKEND_LOG_FILE = path.join(LOGS_DIR, 'backend.log');
export const DESKTOP_LOG_FILE = path.join(LOGS_DIR, 'desktop.log');
export const MANAGER_WEB_ROOT = path.join(CONTROLLER_ROOT, 'manager-web');

const MAX_LOG_BYTES = 2 * 1024 * 1024;

export function ensureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeJsonFile(file, value, options = {}) {
  ensureDirectory(path.dirname(file));
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: 'utf8',
    mode: options.mode ?? 0o600,
  });
  try {
    fs.renameSync(temporary, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(temporary, file);
  }
  return value;
}
/** Existing desktop preferences. Never written by the controller. */
export function readDesktopConfig() {
  return readJsonFile(DESKTOP_CONFIG_FILE);
}

export function readControllerConfig() {
  return readJsonFile(CONTROLLER_CONFIG_FILE);
}

export function writeControllerConfig(patch) {
  const next = {
    ...readControllerConfig(),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  writeJsonFile(CONTROLLER_CONFIG_FILE, next);
  return next;
}

/** 256-bit random bearer token, generated once and reused across restarts. */
export function ensureControllerToken() {
  const current = readControllerConfig();
  const existing = String(current.token || '');
  if (/^[a-f0-9]{64}$/i.test(existing)) return existing.toLowerCase();
  const token = crypto.randomBytes(32).toString('hex');
  writeControllerConfig({ token, tokenCreatedAt: new Date().toISOString() });
  return token;
}

function configuredPort(name, fallback) {
  const value = Number(process.env[name] || readControllerConfig()[name] || 0);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : fallback;
}

export const controllerPort = () => configuredPort('controllerPort', DEFAULT_CONTROLLER_PORT);
export const managerPort = () => configuredPort('managerPort', DEFAULT_MANAGER_PORT);
export const backendPort = () => configuredPort('backendPort', DEFAULT_BACKEND_PORT);

/**
 * The Personal Cloud paths, mirroring electron/main.js getPaths() so the
 * controller starts exactly the same backend the desktop app would start.
 */
export function resolveCloudPaths(config = readDesktopConfig()) {
  const storageRoot = path.resolve(
    config.storageRoot || process.env.STORAGE_ROOT || path.join(os.homedir(), 'PersonalCloud'),
  );
  const dataDir = path.resolve(config.dataDir || path.join(storageRoot, 'data'));
  const importDir = path.resolve(config.importDir || path.join(storageRoot, 'db'));
  return {
    storageRoot,
    dataDir,
    importDir,
    dbFile: path.join(dataDir, 'cloud.db'),
    jwtSecretFile: path.join(dataDir, '.jwt-secret'),
    configured: Boolean(config.storageRoot || config.dataDir),
  };
}

function looksLikeProjectRoot(candidate) {
  if (!candidate) return false;
  try {
    return fs.existsSync(path.join(candidate, 'server', 'index.js'));
  } catch {
    return false;
  }
}

/**
 * Locate the existing Personal Cloud backend. The controller never copies or
 * rebuilds the backend: it runs the installed (or source) server/index.js.
 */
export function findServerRoot(preferred = '') {
  const candidates = [];
  const push = (candidate, source) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    if (!candidates.some((entry) => entry.path === resolved)) candidates.push({ path: resolved, source });
  };

  push(preferred, 'requested');
  push(readControllerConfig().serverRoot, 'saved');
  push(process.env.PERSONAL_CLOUD_ROOT, 'environment');
  push(CONTROLLER_ROOT, 'controller-root');

  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  for (const base of [localAppData ? path.join(localAppData, 'Programs') : '', programFiles, programFilesX86]) {
    if (!base) continue;
    push(path.join(base, 'Personal Cloud', 'resources', 'app.asar.unpacked'), 'installed');
    push(path.join(base, 'Personal Cloud', 'resources', 'app'), 'installed');
  }

  const match = candidates.find((entry) => looksLikeProjectRoot(entry.path));
  return match || { path: '', source: 'missing', searched: candidates.map((entry) => entry.path) };
}

export function persistServerRoot(serverRoot) {
  if (!serverRoot) return;
  if (readControllerConfig().serverRoot === serverRoot) return;
  writeControllerConfig({ serverRoot });
}

function rotateLog(file) {
  try {
    if (fs.statSync(file).size < MAX_LOG_BYTES) return;
    const previous = `${file}.1`;
    fs.rmSync(previous, { force: true });
    fs.renameSync(file, previous);
  } catch {
    /* missing file or locked log - keep appending */
  }
}

export function appendLog(file, level, message) {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`;
  try {
    ensureDirectory(path.dirname(file));
    rotateLog(file);
    fs.appendFileSync(file, line, 'utf8');
  } catch {
    /* logging must never crash the controller */
  }
  if (file === CONTROLLER_LOG_FILE) {
    try {
      (level === 'ERROR' ? process.stderr : process.stdout).write(line);
    } catch {
      /* ignore closed stdio */
    }
  }
}

export const logInfo = (message) => appendLog(CONTROLLER_LOG_FILE, 'INFO', message);
export const logWarn = (message) => appendLog(CONTROLLER_LOG_FILE, 'WARN', message);
export const logError = (message, error = null) => {
  const detail = error ? `${message}: ${error.stack || error.message || error}` : message;
  appendLog(CONTROLLER_LOG_FILE, 'ERROR', detail);
};

export function readLogTail(file, maxLines = 120) {
  const limit = Math.min(Math.max(Number(maxLines) || 120, 1), 500);
  try {
    const stats = fs.statSync(file);
    const bytesToRead = Math.min(stats.size, 256 * 1024);
    const handle = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(bytesToRead);
      fs.readSync(handle, buffer, 0, bytesToRead, stats.size - bytesToRead);
      const lines = buffer.toString('utf8').split(/\r?\n/);
      if (lines[lines.length - 1] === '') lines.pop();
      return lines.slice(-limit);
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return [];
  }
}
