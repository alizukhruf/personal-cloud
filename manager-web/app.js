'use strict';

/**
 * Personal Cloud Web Manager.
 *
 * Talks to the controller through the same origin it was served from, so it
 * works both at http://127.0.0.1:3101/ and at https://<node>.ts.net/manager/.
 */
const state = {
  status: null,
  source: 'backend',
  busy: false,
  keyVisible: false,
  timer: null,
  toastTimer: null,
  authenticated: false,
};

const $ = (id) => document.getElementById(id);
const endpoint = (name) => new URL(name, document.baseURI).href;

async function request(name, options = {}) {
  const init = { cache: 'no-store', credentials: 'same-origin', ...options };
  if (init.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  }
  const response = await fetch(endpoint(name), init);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(
      (data && data.error && data.error.message) || `The manager returned HTTP ${response.status}.`,
    );
    error.status = response.status;
    error.code = (data && data.error && data.error.code) || '';
    throw error;
  }
  return data || {};
}

const get = (name) => request(name);
const post = (name, body) => request(name, { method: 'POST', body: JSON.stringify(body === undefined ? {} : body) });

function showToast(message, kind) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('good', 'bad');
  if (kind) toast.classList.add(kind);
  toast.classList.add('show');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 6000);
}

function setChip(id, label, tone) {
  const chip = $(id);
  chip.classList.remove('good', 'warn', 'bad');
  if (tone) chip.classList.add(tone);
  const text = chip.querySelector('span');
  if (text) text.textContent = label;
}

function setState(id, label, tone) {
  const element = $(id);
  element.textContent = label;
  element.classList.remove('good', 'warn', 'bad');
  if (tone) element.classList.add(tone);
}

function setText(id, value) {
  const element = $(id);
  const text = value === 0 ? '0' : String(value || '').trim();
  element.textContent = text || '—';
}

function setLink(id, href, label) {
  const element = $(id);
  element.textContent = '';
  if (!href) {
    element.textContent = '—';
    return;
  }
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noreferrer';
  link.textContent = label || href;
  element.appendChild(link);
}

function formatUptime(startedAt) {
  const started = Date.parse(startedAt || '');
  if (!Number.isFinite(started)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

const BACKEND_LABELS = {
  running: ['Running', 'good'],
  starting: ['Starting…', 'warn'],
  stopping: ['Stopping…', 'warn'],
  reconnecting: ['Restarting…', 'warn'],
  stopped: ['Stopped', ''],
  failed: ['Needs attention', 'bad'],
};

const OWNER_LABELS = {
  controller: 'Started by this controller',
  external: 'Already running (adopted)',
  none: 'Not supervised',
};

function renderBackend(backend, controller) {
  const [label, tone] = BACKEND_LABELS[backend.status] || ['Unknown', ''];
  setState('backend-state', label, tone);
  setChip('chip-backend', backend.status === 'running' ? 'Backend up' : `Backend ${label.toLowerCase()}`, tone);

  let note = 'The Personal Cloud service is answering on its local port.';
  if (backend.status === 'running' && backend.adopted) {
    note = 'This backend was already running, so the controller adopted it instead of starting a second copy.';
  } else if (backend.status === 'stopped') {
    note = 'The backend is stopped. Start it to open your library from this PC or your tailnet.';
  } else if (backend.status === 'failed' || backend.status === 'reconnecting') {
    note = backend.lastError || 'The backend is not healthy right now.';
  } else if (backend.status === 'starting') {
    note = 'Waiting for the backend health check to pass.';
  }
  $('backend-note').textContent = note;

  setLink('fact-address', backend.localUrl, backend.localUrl ? backend.localUrl.replace('http://', '') : '');
  setText('fact-pid', backend.pid);
  setText('fact-uptime', backend.startedAt ? formatUptime(backend.startedAt) : '');
  setText('fact-version', backend.health && backend.health.version);
  setText('fact-owner', OWNER_LABELS[backend.owner] || '');
  setText(
    'fact-health',
    backend.health
      ? `Healthy on ${backend.localUrl}/api/health`
      : backend.status === 'running'
        ? 'No health response'
        : 'Not answering',
  );

  const appLink = $('open-app');
  appLink.href = `${backend.localUrl || 'http://127.0.0.1:3000'}/`;
  appLink.classList.toggle('disabled', backend.status !== 'running');
  appLink.setAttribute('aria-disabled', backend.status === 'running' ? 'false' : 'true');

  const running = backend.status === 'running';
  const moving = backend.status === 'starting' || backend.status === 'stopping' || state.busy;
  $('btn-start').disabled = running || moving;
  $('btn-stop').disabled = !running || moving;
  $('btn-restart').disabled = moving;

  const autostart = $('autostart');
  autostart.checked = Boolean(controller && controller.autostartBackend);
}

function renderTailscale(tailscale) {
  const info = tailscale || {};
  if (!info.installed) {
    setState('tailnet-state', 'Not installed', '');
    setChip('chip-tailnet', 'No Tailscale', '');
    $('tailnet-note').textContent =
      'Tailscale is not installed on this PC. The manager still works at http://127.0.0.1:3101/.';
    setText('fact-device', '');
    setLink('fact-manager-url', '', '');
    setLink('fact-cloud-url', '', '');
    setText('fact-funnel', '—');
    $('btn-tailnet-on').disabled = true;
    $('btn-tailnet-off').disabled = true;
    return;
  }
  if (!info.connected) {
    setState('tailnet-state', 'Offline', 'bad');
    setChip('chip-tailnet', 'Tailnet offline', 'bad');
    $('tailnet-note').textContent = 'Tailscale is installed but not connected. Open Tailscale, sign in, then refresh.';
  } else if (info.managerServeConfigured && !info.managerServeCorrect) {
    setState('tailnet-state', 'Wrong target', 'warn');
    setChip('chip-tailnet', 'Check /manager', 'warn');
    $('tailnet-note').textContent =
      `The /manager route currently points at ${info.managerTarget || 'an unknown target'} instead of ` +
      'http://127.0.0.1:3101. Press Expose /manager to point it back at this manager.';
  } else if (info.managerServeConfigured) {
    setState('tailnet-state', 'Shared', 'good');
    setChip('chip-tailnet', 'Tailnet on', 'good');
    $('tailnet-note').textContent =
      'This manager answers on your tailnet at the /manager path. Only your own devices can reach it.';
  } else {
    setState('tailnet-state', 'Private', 'warn');
    setChip('chip-tailnet', info.deviceName || 'Tailnet', 'warn');
    $('tailnet-note').textContent =
      'Tailscale is connected. Expose /manager to reach this page from your other devices.';
  }
  setText('fact-device', info.deviceName || info.dnsName);
  setLink('fact-manager-url', info.managerServeConfigured ? info.managerUrl : '', info.managerUrl);
  setLink('fact-cloud-url', info.cloudRemoteUrl, info.cloudRemoteUrl);
  setText('fact-funnel', info.funnelOn ? 'On (Personal Cloud never needs Funnel)' : 'Off');

  const busy = state.busy;
  $('btn-tailnet-on').disabled = busy || !info.connected || Boolean(info.managerServeCorrect);
  $('btn-tailnet-off').disabled = busy || !info.managerServeConfigured;
}

function renderStorage(storage, backend) {
  setText('fact-storage', storage.root);
  setText('fact-data', storage.dataDir);
  setText('fact-import', storage.importDir);
  setText('fact-db', storage.dbFile);
  const location = backend.location || {};
  setText('fact-source', location.root ? `${location.root} (${location.source})` : 'Not found');
  setText('fact-setup', storage.configured ? 'Storage configured' : 'Not configured yet');
}

function renderStatus(status) {
  renderBackend(status.backend, status.controller);
  renderTailscale(status.tailscale);
  renderStorage(status.storage, status.backend);

  const controller = status.controller;
  setChip('chip-controller', `Controller ${controller.version || ''}`.trim(), 'good');
  const footnote = $('footnote');
  footnote.textContent = '';
  const parts = [
    `${status.app} ${status.version}`,
    `controller PID ${controller.pid}`,
    `ports ${controller.ports.manager}/${controller.ports.controller}/${controller.ports.backend}`,
    `Node ${controller.node}`,
    `config ${controller.configFile}`,
  ];
  parts.forEach((part, index) => {
    if (index) footnote.appendChild(document.createTextNode(' · '));
    footnote.appendChild(document.createTextNode(part));
  });
  setText('fact-setup', status.desktop.setupComplete ? 'Setup completed' : 'Setup not completed yet');

  state.status = status;
}

async function refreshStatus({ silent = false } = {}) {
  try {
    const data = await get('api/status');
    renderStatus(data.status);
    return true;
  } catch (error) {
    if (error.status === 401) {
      showLogin('Your session expired. Enter the access key again.');
      return false;
    }
    if (!silent) showToast(error.message, 'bad');
    return false;
  }
}

async function refreshLogs() {
  const output = $('logs');
  try {
    const data = await get(`api/logs?source=${encodeURIComponent(state.source)}&lines=400`);
    const lines = Array.isArray(data.lines) ? data.lines : [];
    output.textContent = lines.length ? lines.join('\n') : 'No log lines yet.';
    $('logs-meta').textContent = `${data.file || 'log'} · ${lines.length} lines`;
    if ($('logs-auto').checked) output.scrollTop = output.scrollHeight;
  } catch (error) {
    if (error.status === 401) {
      showLogin('Your session expired. Enter the access key again.');
      return;
    }
    output.textContent = error.message;
    $('logs-meta').textContent = 'Could not read the log';
  }
}

function setBusy(value) {
  state.busy = value;
  if (state.status) {
    renderStatus(state.status);
    return;
  }
  ['btn-start', 'btn-stop', 'btn-restart', 'btn-tailnet-on', 'btn-tailnet-off'].forEach((id) => {
    $(id).disabled = value;
  });
}

async function runBackendAction(action) {
  if (state.busy) return;
  const questions = {
    stop: 'Stop the Personal Cloud backend? Your files and database stay exactly as they are, and the manager stays online.',
    restart: 'Restart the Personal Cloud backend now? Anyone using it will be disconnected for a few seconds.',
  };
  if (questions[action] && !window.confirm(questions[action])) return;
  setBusy(true);
  try {
    const data = await post(`api/${action}`);
    if (data.status) renderStatus(data.status);
    else await refreshStatus({ silent: true });
    showToast(data.message || 'Done.', 'good');
    await refreshLogs();
  } catch (error) {
    if (error.status === 401) {
      showLogin('Your session expired. Enter the access key again.');
    } else {
      showToast(error.message, 'bad');
      await refreshStatus({ silent: true });
    }
  } finally {
    setBusy(false);
  }
}

async function runTailscaleAction(action) {
  if (state.busy) return;
  setBusy(true);
  try {
    const data = await post(`api/tailscale/${action}`);
    showToast(data.message || 'Tailscale updated.', 'good');
    await refreshStatus({ silent: true });
    await refreshLogs();
  } catch (error) {
    if (error.status === 401) showLogin('Your session expired. Enter the access key again.');
    else showToast(error.message, 'bad');
  } finally {
    setBusy(false);
  }
}

async function saveAutostart(enabled) {
  try {
    const data = await post('api/settings', { autostartBackend: enabled });
    if (data.status) renderStatus(data.status);
    showToast(data.message || 'Preference saved.', 'good');
  } catch (error) {
    $('autostart').checked = !enabled;
    if (error.status === 401) showLogin('Your session expired. Enter the access key again.');
    else showToast(error.message, 'bad');
  }
}

function startPolling() {
  stopPolling();
  state.timer = setInterval(() => {
    if (document.hidden || state.busy || !state.authenticated) return;
    refreshStatus({ silent: true }).then((ok) => {
      if (ok && $('logs-auto').checked) refreshLogs();
    });
  }, 5000);
}

function stopPolling() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

const DEFAULT_LEDE =
  'The manager only answers to the person who runs this PC. Paste the access key that the desktop app created, ' +
  'then start or stop your Personal Cloud backend from any device on your tailnet.';

function showLogin(message) {
  state.authenticated = false;
  stopPolling();
  $('app-view').classList.add('hidden');
  $('login-view').classList.remove('hidden');
  $('signout').classList.add('hidden');
  $('key-hint').textContent = '';
  $('login-lede').textContent = message || DEFAULT_LEDE;
  window.setTimeout(() => $('key-input').focus(), 40);
}

async function enterApp() {
  state.authenticated = true;
  $('login-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');
  $('signout').classList.remove('hidden');
  $('key-input').value = '';
  startPolling();
  const ok = await refreshStatus();
  if (ok) await refreshLogs();
}

async function login(key, { silent = false } = {}) {
  await post('api/login', { token: key });
  await enterApp();
  if (!silent) showToast('Signed in.', 'good');
}

async function signOut() {
  try {
    await post('api/logout');
  } catch {
    /* the session may already be gone */
  }
  showLogin('Signed out. Enter the access key to continue.');
}

function selectLog(source) {
  state.source = source === 'controller' ? 'controller' : 'backend';
  $('log-backend').classList.toggle('active', state.source === 'backend');
  $('log-controller').classList.toggle('active', state.source === 'controller');
  refreshLogs();
}

function wireUi() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('key-input');
    const key = input.value.trim();
    if (!key) {
      $('key-hint').textContent = 'Paste the access key first.';
      input.focus();
      return;
    }
    const button = $('login-submit');
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      await login(key);
    } catch (error) {
      $('key-hint').textContent = error.message;
      input.focus();
      input.select();
    } finally {
      button.disabled = false;
      button.textContent = 'Unlock';
    }
  });

  $('toggle-key').addEventListener('click', () => {
    state.keyVisible = !state.keyVisible;
    $('key-input').type = state.keyVisible ? 'text' : 'password';
    $('toggle-key').textContent = state.keyVisible ? 'Hide' : 'Show';
  });

  $('signout').addEventListener('click', signOut);
  $('btn-start').addEventListener('click', () => runBackendAction('start'));
  $('btn-stop').addEventListener('click', () => runBackendAction('stop'));
  $('btn-restart').addEventListener('click', () => runBackendAction('restart'));
  $('btn-tailnet-on').addEventListener('click', () => runTailscaleAction('enable'));
  $('btn-tailnet-off').addEventListener('click', () => runTailscaleAction('disable'));
  $('btn-tailnet-refresh').addEventListener('click', () => {
    refreshStatus().then((ok) => {
      if (ok) refreshLogs();
    });
  });
  $('log-backend').addEventListener('click', () => selectLog('backend'));
  $('log-controller').addEventListener('click', () => selectLog('controller'));
  $('logs-refresh').addEventListener('click', refreshLogs);
  $('logs-auto').addEventListener('change', () => {
    if ($('logs-auto').checked) refreshLogs();
  });
  $('autostart').addEventListener('change', (event) => saveAutostart(event.target.checked));

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.authenticated && !state.busy) {
      refreshStatus({ silent: true }).then((ok) => {
        if (ok) refreshLogs();
      });
    }
  });
}

async function boot() {
  wireUi();
  try {
    const session = await get('api/session');
    if (session.authenticated) {
      await enterApp();
      return;
    }
    if (session.local) {
      try {
        const local = await get('api/local-key');
        if (local && local.ok && local.key) {
          await login(local.key, { silent: true });
          showToast("Signed in with this PC's access key.", 'good');
          return;
        }
      } catch (error) {
        $('login-file').textContent = error.message;
      }
    }
    showLogin(
      session.local
        ? 'This PC can normally unlock the manager automatically, but the access key could not be read. Paste it below.'
        : 'This manager is reachable from your tailnet. Enter the access key that was created on the PC running Personal Cloud.',
    );
  } catch (error) {
    showLogin(`The Server Manager controller did not answer: ${error.message}`);
  }
}

/* Theme ------------------------------------------------------------------ */

/**
 * The manager is its own window with its own storage, so it keeps its own
 * choice. `system` follows the OS and repaints when the OS flips; an explicit
 * Light or Dark wins until the user changes it again.
 */
const THEME_KEY = 'pc.manager.theme';
const LIGHT_QUERY = '(prefers-color-scheme: light)';

function storedTheme() {
  try {
    return window.localStorage.getItem(THEME_KEY) || 'system';
  } catch {
    return 'system';
  }
}

function paintTheme(theme) {
  const resolved =
    theme === 'light' || theme === 'dark' ? theme : window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  const button = document.getElementById('theme-toggle');
  if (button) {
    const next = resolved === 'light' ? 'dark' : 'light';
    button.textContent = resolved === 'light' ? 'Dark mode' : 'Light mode';
    button.title = `Switch to the ${next} theme`;
    button.setAttribute('aria-label', `Switch to the ${next} theme`);
  }
}

function initTheme() {
  paintTheme(storedTheme());
  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      /* private mode: the choice simply does not persist */
    }
    paintTheme(next);
  });
  window.matchMedia(LIGHT_QUERY).addEventListener('change', () => {
    if (storedTheme() === 'system') paintTheme('system');
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  boot();
});
