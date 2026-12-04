/**
 * Backend process supervisor.
 *
 * Owns exactly one Personal Cloud backend (server/index.js) at a time:
 *  - adopts a backend that is already healthy instead of spawning a duplicate,
 *  - starts the backend from the existing installation on demand,
 *  - stops it gracefully through the DESKTOP_SUPERVISED stdin channel,
 *  - restarts it after unexpected crashes (bounded backoff),
 *  - never touches the SQLite database or uploaded files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';

import {
  BACKEND_APP_NAME,
  BACKEND_LOG_FILE,
  CONTROLLER_VERSION,
  LOGS_DIR,
  backendPort,
  ensureDirectory,
  findServerRoot,
  logError,
  logInfo,
  logWarn,
  readLogTail,
  resolveCloudPaths,
} from './config.js';

const HEALTH_TIMEOUT_MS = 25_000;
const STOP_TIMEOUT_MS = 9_000;
const MAX_RESTARTS = 5;

function runExe(file, args, timeout = 15_000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error?.code || 0,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve(true);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, timeoutMs);
    child.once('exit', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    });
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when a command line refers to this project's backend entry point. */
export function isBackendCommandLine(commandLine) {
  return /server[\\/]index\.js/i.test(String(commandLine || ''));
}

export class BackendManager {
  constructor() {
    this.child = null;
    this.owner = 'none';
    this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
    this.starting = null;
    this.stopping = null;
    this.restartTimer = null;
    this.restartAttempts = 0;
    this.intentionalStop = false;
    this.disposed = false;
    this.healthyForCurrentRun = false;
    this.logStream = null;
    this.serverRootInfo = null;
    this.listenerCache = { at: 0, value: null };
  }

  get port() {
    return backendPort();
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }

  async checkHealth(timeoutMs = 1_500) {
    try {
      const response = await fetch(`${this.baseUrl}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) return null;
      const data = await response.json();
      return data && data.app === BACKEND_APP_NAME ? data : null;
    } catch {
      return null;
    }
  }

  /** PID/command line of the process listening on the backend port. */
  async findListener({ fresh = false } = {}) {
    if (!fresh && Date.now() - this.listenerCache.at < 4_000) return this.listenerCache.value;
    const script = [
      `$c = Get-NetTCPConnection -LocalPort ${this.port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1;`,
      'if ($c) {',
      '  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($c.OwningProcess)" -ErrorAction SilentlyContinue;',
      '  [pscustomobject]@{ pid = [int]$c.OwningProcess; name = [string]$p.Name; commandLine = [string]$p.CommandLine } | ConvertTo-Json -Compress',
      '}',
    ].join(' ');
    const result = await runExe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 8_000);
    let value = null;
    if (result.ok && result.stdout) {
      try {
        const parsed = JSON.parse(result.stdout);
        value = {
          pid: Number(parsed.pid) || null,
          name: String(parsed.name || ''),
          commandLine: String(parsed.commandLine || ''),
        };
      } catch {
        value = null;
      }
    }
    this.listenerCache = { at: Date.now(), value };
    return value;
  }

  async _adopt(health) {
    this.owner = 'external';
    const listener = await this.findListener();
    const alreadyAdopted = this.state.adopted && this.state.status === 'running';
    this.state = {
      status: 'running',
      pid: listener?.pid || null,
      startedAt: alreadyAdopted && this.state.startedAt ? this.state.startedAt : new Date().toISOString(),
      lastError: '',
      adopted: true,
    };
    if (!alreadyAdopted) {
      logInfo(
        `Adopted the already-running backend${listener?.pid ? ` (PID ${listener.pid})` : ''}; no duplicate process was started.`,
      );
    }
    return health;
  }
  async ensureRunning(reason = 'ensure') {
    if (this.starting) return this.starting;
    if (this.child && this.child.exitCode === null) {
      const health = await this.checkHealth(3_000);
      if (health) return health;
    }
    const existing = await this.checkHealth(1_200);
    if (existing) return this._adopt(existing);
    return this.start({ reason });
  }

  async start({ reason = 'api request' } = {}) {
    if (this.starting) return this.starting;
    this.starting = this._start(reason).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async _start(reason) {
    this.disposed = false;
    if (this.child && this.child.exitCode === null) {
      const health = await this.checkHealth(5_000);
      if (health) return health;
    }
    // Never create a second backend: adopt whatever already answers on 3000.
    const existing = await this.checkHealth(1_200);
    if (existing) return this._adopt(existing);

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const found = findServerRoot(this.serverRootInfo?.path || '');
    if (!found.path) {
      const searched = (found.searched || []).join(', ') || '(no candidates)';
      throw new Error(
        `The Personal Cloud backend was not found. Install Personal Cloud, or set PERSONAL_CLOUD_ROOT to the project folder. Searched: ${searched}`,
      );
    }
    this.serverRootInfo = found;

    const entry = path.join(found.path, 'server', 'index.js');
    const paths = resolveCloudPaths();
    try {
      ensureDirectory(paths.storageRoot);
      ensureDirectory(paths.dataDir);
      ensureDirectory(paths.importDir);
      ensureDirectory(LOGS_DIR);
    } catch (error) {
      throw new Error(`The Personal Cloud storage folders are not accessible: ${error.message}`);
    }

    const env = {
      ...process.env,
      NODE_ENV: 'production',
      APP_VERSION: CONTROLLER_VERSION,
      DESKTOP_SUPERVISED: '1',
      HOST: '127.0.0.1',
      PORT: String(this.port),
      STORAGE_ROOT: paths.storageRoot,
      DATA_DIR: paths.dataDir,
      IMPORT_DIR: paths.importDir,
      JWT_SECRET_FILE: paths.jwtSecretFile,
      DIST_DIR: path.join(found.path, 'web', 'dist'),
      DESKTOP_LOG_FILE: BACKEND_LOG_FILE,
      NODE_PATH: path.join(found.path, 'node_modules'),
      PERSONAL_CLOUD_CONTROLLER_PID: String(process.pid),
    };
    delete env.DESKTOP_CONTROL_TOKEN;
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';

    this.state = { status: 'starting', pid: null, startedAt: null, lastError: '', adopted: false };
    this.owner = 'controller';
    this.intentionalStop = false;
    this.healthyForCurrentRun = false;
    logInfo(`Starting the Personal Cloud backend (${reason}) from ${entry}.`);

    const logStream = fs.createWriteStream(BACKEND_LOG_FILE, { flags: 'a' });
    logStream.write(`\n===== Controller backend start ${new Date().toISOString()} (${reason}) =====\n`);
    this.logStream = logStream;

    let child;
    try {
      child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry], {
        cwd: found.path,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      logStream.end();
      this.logStream = null;
      this.owner = 'none';
      this.state = { status: 'failed', pid: null, startedAt: null, lastError: error.message, adopted: false };
      throw new Error(`The Personal Cloud backend could not be launched: ${error.message}`);
    }

    this.child = child;
    this.state = { status: 'starting', pid: child.pid || null, startedAt: null, lastError: '', adopted: false };
    child.stdout?.on('data', (data) => logStream.write(data));
    child.stderr?.on('data', (data) => logStream.write(data));
    child.on('error', (error) => {
      logError('Backend process error', error);
      logStream.write(`\n[controller] process error: ${error.stack || error.message}\n`);
    });
    child.on('exit', (code, signal) => {
      const intentional = this.intentionalStop;
      const wasHealthy = this.healthyForCurrentRun;
      if (this.child === child) this.child = null;
      this.intentionalStop = false;
      this.healthyForCurrentRun = false;
      this.listenerCache = { at: 0, value: null };
      try {
        logStream.end();
      } catch {
        /* already closed */
      }
      if (this.logStream === logStream) this.logStream = null;
      if (intentional) {
        this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
        this.owner = 'none';
        logInfo('Backend stopped on request.');
        return;
      }
      const message = `The Personal Cloud backend exited unexpectedly (code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''}).`;
      this.state = { status: 'failed', pid: null, startedAt: null, lastError: message, adopted: false };
      this.owner = 'none';
      logError(message);
      if (wasHealthy) this._scheduleRestart(message);
    });

    const health = await this._waitForHealth(HEALTH_TIMEOUT_MS);
    if (!health) {
      const tail = readLogTail(BACKEND_LOG_FILE, 25).join('\n');
      this.intentionalStop = true;
      try {
        child.stdin.write('shutdown\n');
      } catch {
        child.kill();
      }
      await waitForExit(child, 6_000);
      if (child.exitCode === null) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      }
      const failure = /EADDRINUSE|already in use/i.test(tail)
        ? `Port ${this.port} is already in use by another application.`
        : 'The Personal Cloud backend did not become healthy. See the backend log for details.';
      this.owner = 'none';
      this.state = { status: 'failed', pid: null, startedAt: null, lastError: failure, adopted: false };
      logError(`${failure}\n${tail}`);
      throw new Error(failure);
    }

    this.healthyForCurrentRun = true;
    this.state = {
      status: 'running',
      pid: child.pid || null,
      startedAt: new Date().toISOString(),
      lastError: '',
      adopted: false,
    };
    logInfo(`Backend healthy at ${this.baseUrl}/api/health (PID ${child.pid}).`);
    return health;
  }

  _waitForHealth(timeoutMs) {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const attempt = async () => {
        if (!this.child) {
          resolve(null);
          return;
        }
        const health = await this.checkHealth(1_500);
        if (health) {
          resolve(health);
          return;
        }
        if (Date.now() >= deadline) {
          resolve(null);
          return;
        }
        setTimeout(attempt, 400);
      };
      attempt();
    });
  }

  _scheduleRestart(reason) {
    if (this.restartTimer || this.disposed) return;
    if (this.restartAttempts >= MAX_RESTARTS) {
      this.state = { ...this.state, status: 'failed', lastError: reason };
      logError(`Backend restart limit reached (${MAX_RESTARTS}). Use Start in the Server Manager.`);
      return;
    }
    this.restartAttempts += 1;
    const waitMs = Math.min(1_000 * 2 ** (this.restartAttempts - 1), 15_000);
    this.state = { ...this.state, status: 'reconnecting', lastError: reason };
    logWarn(`Restarting the backend in ${waitMs} ms (attempt ${this.restartAttempts}/${MAX_RESTARTS}).`);
    this.restartTimer = setTimeout(async () => {
      this.restartTimer = null;
      try {
        await this.start({ reason: 'crash recovery' });
      } catch (error) {
        logError('Crash-recovery start failed', error);
        this._scheduleRestart(error.message);
      }
    }, waitMs);
    this.restartTimer.unref?.();
  }
  async stop({ reason = 'api request' } = {}) {
    if (this.stopping) return this.stopping;
    this.stopping = this._stop(reason).finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  async restart({ reason = 'api request' } = {}) {
    if (this.starting) {
      try {
        await this.starting;
      } catch {
        /* a failed start is still worth retrying */
      }
    }
    await this.stop({ reason: `${reason} (restart)` });
    this.restartAttempts = 0;
    return this.start({ reason });
  }

  async _stop(reason) {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.restartAttempts = 0;
    this.state = { ...this.state, status: 'stopping' };
    const child = this.child;

    if (child && child.exitCode === null) {
      this.intentionalStop = true;
      this.healthyForCurrentRun = false;
      logInfo(`Stopping the backend (${reason}).`);
      try {
        child.stdin.write('shutdown\n');
      } catch {
        /* stdin already closed - fall through to taskkill */
      }
      if (!(await waitForExit(child, STOP_TIMEOUT_MS))) {
        logWarn('Graceful shutdown timed out; terminating the backend process tree.');
        spawnSync('taskkill', ['/pid', String(child.pid), '/T'], { windowsHide: true });
        if (!(await waitForExit(child, 3_000))) {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          await waitForExit(child, 3_000);
        }
      }
      if (this.child === child) this.child = null;
      this.listenerCache = { at: 0, value: null };
      this.owner = 'none';
      this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
      logInfo('Backend stopped.');
      return this.state;
    }

    // No child of ours: only stop a process that is really the backend.
    const health = await this.checkHealth(1_200);
    if (!health) {
      this.owner = 'none';
      this.listenerCache = { at: 0, value: null };
      this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
      return this.state;
    }

    const listener = await this.findListener({ fresh: true });
    if (!listener?.pid) {
      this.state = {
        ...this.state,
        status: 'running',
        lastError: `The backend answered on ${this.baseUrl} but its process could not be identified, so it was left running.`,
      };
      throw new Error(this.state.lastError);
    }
    if (!isBackendCommandLine(listener.commandLine)) {
      const message = `Port ${this.port} is used by "${listener.name || 'another process'}" (PID ${listener.pid}), which is not the Personal Cloud backend. Nothing was stopped.`;
      this.state = { ...this.state, status: 'running', lastError: message };
      throw new Error(message);
    }

    logInfo(`Stopping the adopted backend (PID ${listener.pid}) (${reason}).`);
    spawnSync('taskkill', ['/pid', String(listener.pid), '/T'], { windowsHide: true });
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await delay(400);
      if (!(await this.checkHealth(800))) break;
    }
    if (await this.checkHealth(800)) {
      spawnSync('taskkill', ['/pid', String(listener.pid), '/T', '/F'], { windowsHide: true });
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await delay(400);
        if (!(await this.checkHealth(800))) break;
      }
    }
    if (await this.checkHealth(800)) {
      const message = 'The backend did not stop; it may be running with different privileges.';
      this.state = { ...this.state, status: 'running', lastError: message };
      throw new Error(message);
    }

    this.owner = 'none';
    this.listenerCache = { at: 0, value: null };
    this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
    logInfo('Backend stopped.');
    return this.state;
  }
  async snapshot() {
    if (this.state.status === 'stopping' || this.state.status === 'starting') {
      return this._view(null);
    }
    const health = await this.checkHealth(1_200);
    const running = Boolean(health);
    const ownsChild = Boolean(this.child && this.child.exitCode === null);

    if (running && !ownsChild) {
      if (!this.state.adopted) {
        await this._adopt(health);
      } else if (this.state.status !== 'running') {
        this.state = { ...this.state, status: 'running', lastError: '' };
      }
    } else if (running && ownsChild) {
      this.owner = 'controller';
      this.state = { ...this.state, status: 'running', pid: this.child.pid || null, lastError: '' };
    } else if (!running && !ownsChild && this.state.status !== 'failed') {
      this.owner = 'none';
      this.state = { status: 'stopped', pid: null, startedAt: null, lastError: '', adopted: false };
    }

    return this._view(health);
  }

  _view(health) {
    return {
      ...this.state,
      owner: this.owner,
      managed: this.owner === 'controller',
      port: this.port,
      localUrl: this.baseUrl,
      health: health || null,
    };
  }

  /** Where the controller starts the backend from (for the Server Manager). */
  location() {
    const info = this.serverRootInfo || findServerRoot('');
    return {
      root: info.path || '',
      source: info.source || 'missing',
      entry: info.path ? path.join(info.path, 'server', 'index.js') : '',
    };
  }

  logs(maxLines = 120) {
    return readLogTail(BACKEND_LOG_FILE, maxLines);
  }

  /** Stop the owned child when the controller itself shuts down. */
  dispose() {
    this.disposed = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    this.intentionalStop = true;
    this.healthyForCurrentRun = false;
    try {
      child.stdin.write('shutdown\n');
    } catch {
      /* ignore */
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      }
    }, 4_000);
    timer.unref?.();
  }
}
