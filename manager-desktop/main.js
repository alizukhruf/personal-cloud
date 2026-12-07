/**
 * Personal Cloud Server Manager - the standalone manager desktop app.
 *
 * This is a second Electron application, separate from the Personal Cloud front
 * end (electron/main.js):
 *
 *   Personal Cloud     the cloud app window (127.0.0.1:3000)
 *   Server Manager     this app: the control room window (127.0.0.1:3101)
 *
 * Both talk to the same detached Server Controller through
 * electron/controller-client.js. This app keeps its own Chromium profile in
 * %APPDATA%\PersonalCloudServerManager while sharing the controller state in
 * %APPDATA%\PersonalCloud (controller.json, desktop.json, logs), so the two
 * desktop apps can run at the same time without fighting over the
 * single-instance lock.
 *
 * The window is the Web Manager page served by the controller. Because the
 * request arrives from this PC over loopback, the page signs itself in with
 * /api/local-key - no access key has to be pasted into the desktop app.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, nativeTheme, shell } from 'electron';
import { createControllerClient } from '../electron/controller-client.js';

const CONTROLLER_START_TIMEOUT_MS = 20_000;
const STATUS_POLL_MS = 10_000;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const LOGIN_ARGS = ['--hidden'];

app.setName('Personal Cloud Server Manager');
app.setAppUserModelId('com.personalcloud.manager');

const isDev = !app.isPackaged;
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = isDev ? projectRoot : app.getAppPath();
const sharedDataDir = path.join(app.getPath('appData'), 'PersonalCloud');
const managerDataDir = path.join(app.getPath('appData'), 'PersonalCloudServerManager');
const sharedLogsDir = path.join(sharedDataDir, 'logs');
const managerLogFile = path.join(sharedLogsDir, 'manager-desktop.log');
const desktopConfigFile = path.join(sharedDataDir, 'desktop.json');
const startedHidden = process.argv.includes('--hidden');

app.setPath('userData', managerDataDir);

let mainWindow = null;
let tray = null;
let pollTimer = null;
let statusPromise = null;
let isQuitting = false;
let hiddenNoticeShown = false;
let backendState = {
  status: 'unknown',
  localUrl: '',
  lastError: '',
  adopted: false,
  health: null,
};

function ensureDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
  try {
    ensureDirectory(sharedLogsDir);
    if (fs.existsSync(managerLogFile) && fs.statSync(managerLogFile).size > LOG_ROTATE_BYTES) {
      const previous = `${managerLogFile}.1`;
      fs.rmSync(previous, { force: true });
      fs.renameSync(managerLogFile, previous);
    }
    fs.appendFileSync(managerLogFile, line, 'utf8');
  } catch {
    /* logging must never stop the app */
  }
  if (level === 'ERROR') console.error(`[manager] ${message}`);
  else console.log(`[manager] ${message}`);
}

const logInfo = (message) => log('INFO', message);
const logWarn = (message) => log('WARN', message);
const logError = (message, error = null) =>
  log('ERROR', error ? `${message}: ${error.stack || error.message || error}` : message);

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * `app.getVersion()` is Electron's version when the app is started from a file
 * (npm run manager), so the development run reads the repository package.json.
 */
function appVersion() {
  if (app.isPackaged) return app.getVersion();
  const version = String(readJsonFile(path.join(projectRoot, 'package.json')).version || '');
  return version || app.getVersion();
}

/** The backend folder (server/index.js) this app can hand to the controller. */
function serverRootPath() {
  const candidates = isDev ? [projectRoot] : [path.join(process.resourcesPath || '', 'app.asar.unpacked'), appRoot];
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'server', 'index.js'))) || '';
}

/** The storage root the user configured in the Personal Cloud desktop app. */
function storageRootPath() {
  const config = readJsonFile(desktopConfigFile);
  return path.resolve(config.storageRoot || process.env.STORAGE_ROOT || path.join(os.homedir(), 'PersonalCloud'));
}

const controller = createControllerClient({
  appDataDir: sharedDataDir,
  appRoot,
  projectRoot,
  serverRoot: serverRootPath,
  storageRoot: storageRootPath,
  version: appVersion,
  log: (level, message) => log(level, message),
});

function showNotification(title, body) {
  try {
    if (!Notification.isSupported()) return;
    new Notification({ title, body, silent: false }).show();
  } catch (error) {
    logWarn(`Notification unavailable: ${error.message}`);
  }
}

function appIconPath() {
  const candidates = [
    path.join(projectRoot, 'build', 'icon-manager.ico'),
    path.join(process.resourcesPath || '', 'build', 'icon-manager.ico'),
    path.join(appRoot, 'build', 'icon-manager.ico'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function statusLabel() {
  switch (backendState.status) {
    case 'running':
      return backendState.adopted ? 'Backend running (adopted)' : 'Backend running';
    case 'starting':
      return 'Backend starting...';
    case 'stopping':
      return 'Backend stopping...';
    case 'reconnecting':
      return 'Backend restarting...';
    case 'failed': {
      const reason = backendState.lastError ? ` - ${backendState.lastError}` : '';
      return `Backend needs attention${reason.length > 70 ? `${reason.slice(0, 70)}...` : reason}`;
    }
    case 'offline':
      return 'Controller not running';
    case 'stopped':
      return 'Backend stopped';
    default:
      return 'Checking the backend...';
  }
}

function windowTitle() {
  if (backendState.status === 'running') {
    return `Personal Cloud Server Manager  |  Backend running on 127.0.0.1:${controller.ports().backend}`;
  }
  return `Personal Cloud Server Manager  |  ${statusLabel()}`;
}

function updateWindowTitle() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(windowTitle());
}

/** Read /api/status and mirror the controller's verdict into the tray. */
async function refreshStatus({ quiet = true } = {}) {
  if (!(await controller.healthy(1_500))) {
    backendState = {
      status: 'offline',
      localUrl: '',
      lastError: 'The Server Manager controller is not running.',
      adopted: false,
      health: null,
    };
    refreshTray();
    updateWindowTitle();
    return backendState;
  }
  try {
    const status = await controller.status();
    const backend = status.backend || {};
    const ports = status.controller?.ports || controller.ports();
    backendState = {
      status: String(backend.status || 'stopped'),
      localUrl: String(backend.localUrl || `http://127.0.0.1:${ports.backend}/`),
      lastError: String(backend.lastError || ''),
      adopted: Boolean(backend.adopted),
      health: backend.health || null,
    };
  } catch (error) {
    if (!quiet) throw error;
    logWarn(`Could not read the controller status: ${error.message}`);
    backendState = { ...backendState, status: 'failed', lastError: error.message };
  }
  refreshTray();
  updateWindowTitle();
  return backendState;
}

function pollStatus() {
  if (isQuitting || statusPromise) return;
  statusPromise = refreshStatus()
    .catch((error) => logWarn(`Status refresh failed: ${error.message}`))
    .finally(() => {
      statusPromise = null;
    });
}

let actionPromise = null;

/** Start, stop or restart the backend through the controller. */
async function runBackendAction(action) {
  if (actionPromise) return actionPromise;
  backendState = { ...backendState, status: action === 'stop' ? 'stopping' : 'starting', lastError: '' };
  refreshTray();
  updateWindowTitle();
  actionPromise = (async () => {
    try {
      await controller.ensureRunning(CONTROLLER_START_TIMEOUT_MS);
      const data = await controller.request(`/api/${action}`, { method: 'POST', body: {}, timeoutMs: 120_000 });
      const backend = data?.status?.backend || {};
      backendState = {
        status: String(backend.status || (action === 'stop' ? 'stopped' : 'running')),
        localUrl: String(
          backend.localUrl || backendState.localUrl || `http://127.0.0.1:${controller.ports().backend}/`,
        ),
        lastError: String(backend.lastError || ''),
        adopted: Boolean(backend.adopted),
        health: backend.health || null,
      };
      logInfo(`The backend is now ${backendState.status} (${action} from the Server Manager window).`);
      showNotification(
        'Personal Cloud Server Manager',
        String(data?.message || `The backend is ${backendState.status}.`),
      );
    } catch (error) {
      backendState = { ...backendState, status: 'failed', lastError: error.message };
      logError(`The ${action} request failed`, error);
      showNotification(`The backend could not ${action}`, error.message);
    } finally {
      actionPromise = null;
      refreshTray();
      updateWindowTitle();
    }
  })();
  return actionPromise;
}

async function startController() {
  try {
    await controller.ensureRunning(CONTROLLER_START_TIMEOUT_MS);
    logInfo(`The Server Manager controller is answering on ${controller.baseUrl()}.`);
    await refreshStatus();
    reloadWindow();
  } catch (error) {
    logError('The Server Manager controller did not start', error);
    showNotification('The Server Manager controller did not start', error.message);
  }
}

async function openCloudApp() {
  const exeName = 'Personal Cloud.exe';
  const localPrograms = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '';
  const executable = [
    localPrograms ? path.join(localPrograms, 'Personal Cloud', exeName) : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Personal Cloud', exeName) : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Personal Cloud', exeName) : '',
  ]
    .filter(Boolean)
    .find((candidate) => fs.existsSync(candidate));
  if (executable) {
    try {
      spawn(executable, [], { detached: true, stdio: 'ignore', cwd: path.dirname(executable) }).unref();
      logInfo(`Opened the Personal Cloud desktop app (${executable}).`);
      return;
    } catch (error) {
      logWarn(`Could not launch the Personal Cloud app: ${error.message}`);
    }
  }
  const url = backendState.localUrl || `http://127.0.0.1:${controller.ports().backend}/`;
  await shell.openExternal(url);
}

async function openLogs() {
  try {
    ensureDirectory(sharedLogsDir);
    const failure = await shell.openPath(sharedLogsDir);
    if (failure) throw new Error(failure);
  } catch (error) {
    showNotification('Could not open the logs folder', error.message);
  }
}

function startAtLoginEnabled() {
  if (!app.isPackaged) return false;
  try {
    return Boolean(app.getLoginItemSettings({ path: process.execPath, args: LOGIN_ARGS }).openAtLogin);
  } catch {
    return false;
  }
}

function setStartAtLogin(enabled) {
  if (!app.isPackaged) {
    showNotification(
      'Start with Windows needs the installed app',
      'Install the Server Manager, then switch this on again.',
    );
    return;
  }
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: process.execPath, args: LOGIN_ARGS });
    logInfo(`Start with Windows is now ${enabled ? 'enabled' : 'disabled'}.`);
  } catch (error) {
    logError('Could not change the Windows startup entry', error);
    showNotification('Startup setting could not be changed', error.message);
  }
  refreshTray();
}

function htmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Loading and failure pages shown inside the manager window. */
function documentPage({ title, message, detail = '', retry = false }) {
  const target = htmlEscape(controller.managerUrl());
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${htmlEscape(title)} - Personal Cloud Server Manager</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px;
    font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif; color: #eef4ff;
    background: radial-gradient(circle at 84% 4%, rgba(35, 82, 170, 0.3), transparent 36%),
      radial-gradient(circle at 8% 92%, rgba(56, 189, 248, 0.16), transparent 38%), #070b13; }
  main { width: min(720px, 100%); }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; color: #8f9db5;
    font-weight: 600; letter-spacing: .06em; font-size: 12px; }
  .mark { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center;
    background: linear-gradient(135deg, #168bff, #38bdf8); color: #fff; font-size: 14px; font-weight: 800; }
  h1 { margin: 0 0 12px; font-size: 26px; letter-spacing: -.02em; }
  p { margin: 0 0 16px; color: #b3c0d6; line-height: 1.6; font-size: 15px; }
  pre { max-height: 220px; overflow: auto; padding: 14px; border-radius: 10px; border: 1px solid rgba(148, 174, 214, 0.2);
    background: #0a111d; color: #a9bad3; font: 12px/1.5 Consolas, "Cascadia Mono", monospace; white-space: pre-wrap; }
  .fine { color: #71818f; font-size: 12px; line-height: 1.7; }
  .actions { display: flex; gap: 10px; margin-top: 20px; }
  button { border: 1px solid rgba(148, 174, 214, 0.32); background: #15243b; color: #eef4ff;
    border-radius: 9px; padding: 10px 18px; font-size: 14px; font-weight: 600; cursor: pointer; }
  button.primary { background: linear-gradient(135deg, #168bff, #1f9fe8); border-color: #4a93ff; }
  button:hover { filter: brightness(1.12); }
</style></head>
<body><main>
  <div class="brand"><span class="mark">PC</span><span>PERSONAL CLOUD &middot; SERVER MANAGER</span></div>
  <h1>${htmlEscape(title)}</h1>
  <p>${htmlEscape(message)}</p>
  ${detail ? `<pre>${htmlEscape(detail)}</pre>` : ''}
  <p class="fine">Controller ${htmlEscape(controller.baseUrl())}<br>Logs ${htmlEscape(sharedLogsDir)}</p>
  ${
    retry
      ? `<div class="actions"><button class="primary" onclick="location.replace('${target}')">Retry</button><button onclick="window.close()">Close</button></div>`
      : ''
  }
</main></body></html>`;
}

/** Chromium needs a data: URL, never a raw HTML string, for these pages. */
function documentUrl(page) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`;
}

function openExternalUrl(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') shell.openExternal(parsed.toString());
  } catch {
    /* ignore malformed URLs */
  }
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 940,
    minHeight: 640,
    show: false,
    title: 'Personal Cloud Server Manager',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#070b13' : '#f4f7fc',
    autoHideMenuBar: true,
    resizable: true,
    icon: appIconPath() || undefined,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: isDev,
    },
  });
  window.setMenuBarVisibility(false);

  window.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    window.hide();
    if (!hiddenNoticeShown) {
      hiddenNoticeShown = true;
      showNotification(
        'Server Manager is still running',
        'The window is hidden in the notification area; the Personal Cloud server keeps running.',
      );
    }
  });

  window.on('closed', () => {
    mainWindow = null;
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (String(url).startsWith(controller.managerUrl())) return;
    event.preventDefault();
    openExternalUrl(url);
  });

  window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    // Only real page loads can fail here; data: documents are ours.
    if (!/^https?:/i.test(String(url))) return;
    logWarn(`The Server Manager window could not load ${url}: ${description} (${code}).`);
    window
      .loadURL(
        documentUrl(
          documentPage({
            title: 'The Server Manager is not answering',
            message:
              'The controller did not serve the manager page. Retry, or start the controller from the tray menu.',
            detail: `${description} (${code})\n${url}`,
            retry: true,
          }),
        ),
      )
      .catch((error) => logWarn(`Could not show the error page: ${error.message}`));
  });

  return window;
}

let openingWindow = null;

/** Make sure the controller runs, then show the manager page in the window. */
async function showManagerWindow() {
  if (openingWindow) return openingWindow;
  openingWindow = (async () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
    mainWindow.show();
    mainWindow.focus();
    const target = controller.managerUrl();
    if (mainWindow.webContents.getURL().startsWith(target)) return mainWindow;
    try {
      await mainWindow.loadURL(
        documentUrl(
          documentPage({
            title: 'Starting the Server Manager',
            message: `Waiting for the Server Manager controller on ${controller.baseUrl()}...`,
          }),
        ),
      );
      await controller.ensureRunning(CONTROLLER_START_TIMEOUT_MS);
      await mainWindow.loadURL(target);
      logInfo(`The Server Manager window is showing ${target}.`);
      pollStatus();
    } catch (error) {
      logError('The Server Manager window could not open', error);
      if (!mainWindow.webContents.getURL().startsWith('data:')) {
        await mainWindow
          .loadURL(
            documentUrl(
              documentPage({
                title: 'The Server Manager could not start',
                message: error.message,
                detail: `Logs: ${managerLogFile}`,
                retry: true,
              }),
            ),
          )
          .catch((pageError) => logWarn(`Could not show the error page: ${pageError.message}`));
      }
    }
    return mainWindow;
  })().finally(() => {
    openingWindow = null;
  });
  return openingWindow;
}

function reloadWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showManagerWindow().catch((error) => logError('Could not open the Server Manager window', error));
    return;
  }
  if (mainWindow.webContents.getURL().startsWith(controller.managerUrl())) mainWindow.webContents.reload();
  else showManagerWindow().catch((error) => logError('Could not reload the Server Manager window', error));
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  const ports = controller.ports();
  const running = backendState.status === 'running';
  const moving = ['starting', 'stopping', 'reconnecting'].includes(backendState.status);
  const offline = backendState.status === 'offline';
  const menu = Menu.buildFromTemplate([
    { label: 'Personal Cloud Server Manager', enabled: false },
    { label: statusLabel(), enabled: false },
    { type: 'separator' },
    {
      label: 'Open Server Manager',
      click: () => showManagerWindow().catch((error) => logError('Could not open the Server Manager window', error)),
    },
    { label: 'Reload Window', click: () => reloadWindow() },
    { type: 'separator' },
    { label: 'Start Backend', enabled: !running && !moving, click: () => runBackendAction('start') },
    { label: 'Stop Backend', enabled: running && !moving, click: () => runBackendAction('stop') },
    { label: 'Restart Backend', enabled: running && !moving, click: () => runBackendAction('restart') },
    { label: 'Start Controller', enabled: offline, click: () => startController() },
    { type: 'separator' },
    {
      label: running ? 'Open Personal Cloud' : 'Open Personal Cloud (backend stopped)',
      enabled: running,
      click: () => openCloudApp(),
    },
    { label: 'Open Logs Folder', click: () => openLogs() },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: startAtLoginEnabled(),
      enabled: app.isPackaged,
      click: (item) => setStartAtLogin(item.checked),
    },
    { type: 'separator' },
    { label: `Version ${appVersion()}  |  The Logic Forge`, enabled: false },
    { label: 'Quit Server Manager (server keeps running)', click: () => quitApplication() },
    { label: 'Stop Server and Quit', click: () => stopServerAndQuit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(
    `Personal Cloud Server Manager - ${statusLabel()} | ports ${ports.manager}/${ports.controller}/${ports.backend}`,
  );
}

function createTray() {
  if (tray && !tray.isDestroyed()) return tray;
  const iconPath = appIconPath();
  let image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (image.isEmpty()) {
    image = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    );
    image = image.resize({ width: 16, height: 16 });
  }
  tray = new Tray(image);
  tray.setToolTip('Personal Cloud Server Manager');
  tray.on('click', () => {
    showManagerWindow().catch((error) => logError('Could not show the Server Manager', error));
  });
  tray.on('double-click', () => {
    showManagerWindow().catch((error) => logError('Could not show the Server Manager', error));
  });
  refreshTray();
  return tray;
}

function quitApplication() {
  isQuitting = true;
  app.quit();
}

/** Explicit "shut the cloud down" action: stop the backend, then quit. */
async function stopServerAndQuit() {
  const options = {
    type: 'warning',
    title: 'Stop the Personal Cloud server?',
    message: 'Stop the backend and quit the Server Manager?',
    detail:
      'Anyone using Personal Cloud from this PC or your tailnet will be disconnected. Your files and database are not touched.',
    buttons: ['Stop Server and Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const answer =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
  if (answer.response !== 0) return;
  try {
    await controller.ensureRunning(8_000);
    await controller.stop();
    logInfo('The backend was stopped from the Server Manager tray.');
  } catch (error) {
    logError('Stopping the backend before quit failed', error);
    showNotification('The backend could not be stopped', error.message);
  }
  quitApplication();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (isQuitting) return;
    showManagerWindow().catch((error) => logError('Could not show the Server Manager from the second instance', error));
  });

  app.on('window-all-closed', () => {
    // The tray owns the lifetime: closing the window only hides it.
  });

  app.on('activate', () => {
    if (isQuitting) return;
    showManagerWindow().catch((error) => logError('Could not reactivate the Server Manager', error));
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    logInfo('The Server Manager window is quitting; the backend keeps running.');
  });

  app.whenReady().then(async () => {
    ensureDirectory(sharedLogsDir);
    ensureDirectory(managerDataDir);
    // Match the window chrome if the OS flips Light/Dark while the app is open.
    nativeTheme.on('updated', () => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#070b13' : '#f4f7fc');
        }
      }
    });
    logInfo(
      `Personal Cloud Server Manager ${appVersion()} starting (Electron ${process.versions.electron}, packaged=${app.isPackaged}).`,
    );
    logInfo(`Controller state: ${sharedDataDir} | profile: ${managerDataDir}`);
    createTray();
    pollStatus();
    pollTimer = setInterval(pollStatus, STATUS_POLL_MS);
    if (startedHidden) {
      logInfo('Started hidden in the notification area.');
      return;
    }
    try {
      await showManagerWindow();
    } catch (error) {
      logError('Could not open the Server Manager window', error);
    }
  });

  process.on('uncaughtException', (error) => logError('Uncaught exception in the Server Manager', error));
  process.on('unhandledRejection', (error) => logError('Unhandled rejection in the Server Manager', error));
}
