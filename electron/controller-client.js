/**
 * Shared Server Controller client for the Electron main processes.
 *
 * Two desktop applications talk to the same dependency-free controller on
 * 127.0.0.1:3102:
 *
 *   Personal Cloud        electron/main.js         the cloud app window
 *   Server Manager        manager-desktop/main.js  the control room window
 *
 * The controller owns the backend process, the Web Manager on 127.0.0.1:3101
 * and the 64-hex access key in %APPDATA%\PersonalCloud\controller.json. Keeping
 * the client in one module means both apps agree on the ports, the token, the
 * detached spawn flags and the error messages, and the controller is only ever
 * started once (it refuses a second copy anyway).
 *
 * Node built-ins only - no Electron imports - so scripts and tests can use it
 * too. When called from Electron, `process.execPath` is electron.exe and the
 * controller is spawned with ELECTRON_RUN_AS_NODE=1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_CONTROLLER_PORT = 3102;
export const DEFAULT_MANAGER_PORT = 3101;
export const DEFAULT_BACKEND_PORT = 3000;
export const DEFAULT_CONTROLLER_START_TIMEOUT_MS = 20_000;

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizePort(value, fallback) {
  const port = Number(value || 0);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {object} options
 * @param {string} options.appDataDir    %APPDATA%\PersonalCloud (shared state folder)
 * @param {string} [options.appRoot]     app.getAppPath() when packaged
 * @param {string} [options.projectRoot] repository root (development)
 * @param {string|(() => string)} [options.serverRoot]  folder holding server/index.js
 * @param {string|(() => string)} [options.storageRoot] fallback storage root
 * @param {string|(() => string)} [options.version]     installed app version (PERSONAL_CLOUD_VERSION)
 * @param {(level: string, message: string) => void} [options.log]
 */
export function createControllerClient(options = {}) {
  if (!options.appDataDir) throw new Error('createControllerClient needs appDataDir.');

  const appDataDir = path.resolve(options.appDataDir);
  const appRoot = options.appRoot ? path.resolve(options.appRoot) : '';
  const projectRoot = options.projectRoot ? path.resolve(options.projectRoot) : '';
  const resolveServerRoot =
    typeof options.serverRoot === 'function' ? options.serverRoot : () => options.serverRoot || '';
  const resolveStorageRoot =
    typeof options.storageRoot === 'function' ? options.storageRoot : () => options.storageRoot || '';
  const resolveVersion = typeof options.version === 'function' ? options.version : () => options.version || '';
  const log = typeof options.log === 'function' ? options.log : () => {};

  const configFile = path.join(appDataDir, 'controller.json');
  const settings = () => readJsonFile(configFile);

  const ports = () => {
    const current = settings();
    return {
      controller: normalizePort(process.env.controllerPort || current.controllerPort, DEFAULT_CONTROLLER_PORT),
      manager: normalizePort(process.env.managerPort || current.managerPort, DEFAULT_MANAGER_PORT),
      backend: normalizePort(process.env.backendPort || current.backendPort, DEFAULT_BACKEND_PORT),
    };
  };

  const baseUrl = () => `http://127.0.0.1:${ports().controller}`;
  const managerUrl = () => `http://127.0.0.1:${ports().manager}/`;

  /** The 256-bit controller key created by the Server Controller on first run. */
  const token = () => {
    const value = String(settings().token || '');
    return TOKEN_PATTERN.test(value) ? value.toLowerCase() : '';
  };

  async function healthy(timeoutMs = 1_500) {
    try {
      const response = await fetch(`${baseUrl()}/healthz`, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
      if (!response.ok) return false;
      const data = await response.json().catch(() => null);
      return data?.ok !== false;
    } catch {
      return false;
    }
  }

  /** Call the controller API (127.0.0.1 only) with its bearer token. */
  async function request(pathname, { method = 'GET', body, timeoutMs = 30_000 } = {}) {
    const key = token();
    if (!key) {
      throw Object.assign(
        new Error('The Server Manager access key is missing. Start the Server Manager once, then try again.'),
        { status: 401, code: 'missing_token' },
      );
    }
    const headers = { accept: 'application/json', authorization: `Bearer ${key}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${baseUrl()}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw Object.assign(new Error(data?.error?.message || `The Server Manager returned HTTP ${response.status}.`), {
        status: response.status,
        code: data?.error?.code || '',
      });
    }
    return data || {};
  }

  /** The controller's /api/status payload (controller, backend, storage, tailnet). */
  async function status() {
    const data = await request('/api/status', { timeoutMs: 25_000 });
    return data?.status || {};
  }

  const start = () => request('/api/start', { method: 'POST', body: {}, timeoutMs: 120_000 });
  const stop = () => request('/api/stop', { method: 'POST', body: {}, timeoutMs: 120_000 });
  const restart = () => request('/api/restart', { method: 'POST', body: {}, timeoutMs: 120_000 });

  /** The controller entry inside the installed app or the development tree. */
  function entryPath() {
    const candidates = [
      path.join(process.resourcesPath || '', 'app.asar.unpacked', 'controller', 'index.js'),
      appRoot ? path.join(appRoot, 'controller', 'index.js') : '',
      projectRoot ? path.join(projectRoot, 'controller', 'index.js') : '',
    ];
    return candidates.filter(Boolean).find((candidate) => fs.existsSync(candidate)) || '';
  }

  function spawnController(entry) {
    const serverRoot = String(resolveServerRoot() || '');
    const storageRoot = String(resolveStorageRoot() || '');
    const version = String(resolveVersion() || '');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    if (serverRoot) env.PERSONAL_CLOUD_ROOT = serverRoot;
    if (storageRoot) env.STORAGE_ROOT = storageRoot;
    if (version) env.PERSONAL_CLOUD_VERSION = version;
    log('INFO', `Starting the Server Manager controller from ${entry}.`);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], {
      cwd: serverRoot && fs.existsSync(serverRoot) ? serverRoot : path.dirname(entry),
      env,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('error', (error) => log('ERROR', `The controller process could not start: ${error.message}`));
    child.unref();
  }

  let startPromise = null;

  /**
   * Start the Server Controller when it is not running. It is detached, so it
   * keeps supervising the backend after the window closes. Concurrent callers
   * share one spawn attempt.
   */
  async function ensureRunning(timeoutMs = DEFAULT_CONTROLLER_START_TIMEOUT_MS) {
    if (await healthy(1_200)) return true;
    if (startPromise) return startPromise;

    startPromise = (async () => {
      const entry = entryPath();
      if (!entry) {
        throw new Error('The Server Manager controller is missing. Reinstall Personal Cloud or the Server Manager.');
      }
      try {
        spawnController(entry);
      } catch (error) {
        throw new Error(`The Server Manager controller could not be launched: ${error.message}`);
      }
      const deadline = Date.now() + Math.max(Number(timeoutMs) || 0, 1_000);
      while (Date.now() < deadline) {
        await sleep(300);
        if (await healthy()) return true;
      }
      throw new Error('The Server Manager controller did not start. Open the logs folder for details.');
    })().finally(() => {
      startPromise = null;
    });

    return startPromise;
  }

  return {
    appDataDir,
    configFile,
    settings,
    token,
    ports,
    baseUrl,
    managerUrl,
    healthy,
    request,
    status,
    start,
    stop,
    restart,
    entryPath,
    ensureRunning,
  };
}
