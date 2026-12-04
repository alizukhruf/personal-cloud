/**
 * Tailscale Serve helpers for the Web Manager.
 *
 * The controller only ever configures a private `--set-path=/manager` Serve
 * mount that points at the local manager port. It never enables Tailscale
 * Funnel and never touches the existing root Serve route used by the Personal
 * Cloud web app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

import { MANAGER_MOUNT, logInfo, logWarn, managerPort } from './config.js';

const SERVE_PATH = MANAGER_MOUNT;
const STATUS_TTL_MS = 8_000;

let cached = { at: 0, value: null };

function run(file, args, timeout = 20_000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: typeof error?.code === 'number' ? error.code : 0,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
        text: `${String(stdout || '')}\n${String(stderr || '')}`.trim(),
      });
    });
  });
}

/** Locate tailscale.exe the same way scripts/configure-tailscale-serve.ps1 does. */
export function findTailscaleExe() {
  const candidates = [];
  if (process.env.TAILSCALE_EXE) candidates.push(process.env.TAILSCALE_EXE);
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  candidates.push(path.join(programFiles, 'Tailscale', 'tailscale.exe'));
  candidates.push(path.join(programFilesX86, 'Tailscale', 'tailscale.exe'));
  if (localAppData) {
    candidates.push(path.join(localAppData, 'Tailscale', 'tailscale.exe'));
    candidates.push(path.join(localAppData, 'Programs', 'Tailscale', 'tailscale.exe'));
  }
  for (const entry of String(process.env.PATH || '').split(';')) {
    if (entry.trim()) candidates.push(path.join(entry.trim(), 'tailscale.exe'));
  }
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return '';
}

function needsElevation(text) {
  return /access is denied|requires elevated|elevation|administrator|access denied/i.test(String(text || ''));
}

function failure(result, action) {
  const detail = result.text || `tailscale exited with code ${result.code}`;
  if (needsElevation(detail)) {
    const error = new Error(
      `${action} needs an elevated session. Open PowerShell as Administrator and run:\n` +
        `& "${findTailscaleExe() || 'tailscale.exe'}" serve --bg --https=443 --set-path=${SERVE_PATH} http://127.0.0.1:${managerPort()}`,
    );
    error.code = 'needs_elevation';
    return error;
  }
  const error = new Error(`${action} failed: ${detail}`);
  error.code = 'tailscale_failed';
  return error;
}

function normalizeMountPath(value) {
  const cleaned = String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  return cleaned || '/';
}

/**
 * Read `tailscale serve status --json` into host -> (mount path -> proxy target).
 *
 * Example payload (Tailscale 1.104):
 *   { "Web": { "host.ts.net:443": { "Handlers": {
 *       "/": { "Proxy": "http://127.0.0.1:3000" },
 *       "/manager": { "Proxy": "http://127.0.0.1:3101" } } } } }
 */
function mountsFromServeConfig(config) {
  const mounts = new Map();
  const web = config && typeof config === 'object' && config.Web && typeof config.Web === 'object' ? config.Web : {};
  for (const [hostKey, entry] of Object.entries(web)) {
    const host = String(hostKey || '')
      .replace(/:\d+$/, '')
      .toLowerCase();
    if (!host) continue;
    const map = mounts.get(host) || new Map();
    const handlers = entry && typeof entry.Handlers === 'object' && entry.Handlers ? entry.Handlers : {};
    for (const [handlerPath, handler] of Object.entries(handlers)) {
      map.set(normalizeMountPath(handlerPath), String(handler?.Proxy || '').trim());
    }
    mounts.set(host, map);
  }
  return mounts;
}

/**
 * Read the human-readable Serve output into the same shape.
 *
 * `tailscale serve status` prints a host header followed by one mount per line:
 *   https://host.ts.net (tailnet only)
 *   |-- /        proxy http://127.0.0.1:3000
 *   |-- /manager proxy http://127.0.0.1:3101
 *
 * The output of `tailscale serve --bg ...` puts the mount path in the header
 * instead, so a `|-- proxy ...` line inherits the path above it:
 *   https://host.ts.net/manager
 *   |-- proxy http://127.0.0.1:3101
 */
function mountsFromServeText(text) {
  const mounts = new Map();
  let host = '';
  let currentPath = '/';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!/^[|`]--/.test(line)) {
      const url = line.match(/https:\/\/([a-z0-9][a-z0-9.-]*\.ts\.net)(\/\S*)?/i);
      if (!url) continue;
      host = url[1].toLowerCase();
      currentPath = normalizeMountPath(url[2] || '/');
      if (!mounts.has(host)) mounts.set(host, new Map());
      continue;
    }
    if (!host) continue;
    const body = line.replace(/^[|`]--\s*/, '');
    const withPath = body.match(/^(\/\S*)\s+(.*)$/);
    const mountPath = withPath ? normalizeMountPath(withPath[1]) : currentPath;
    const target = String(withPath ? withPath[2] : body)
      .replace(/^(?:proxy|text|file|path)\s+/i, '')
      .trim();
    mounts.get(host).set(mountPath, target);
  }
  return mounts;
}

/** Pick the mounts that belong to this node, preferring the MagicDNS name. */
function serveMounts(serveConfig, serveText, dnsName) {
  const wanted = String(dnsName || '').toLowerCase();
  const candidates = [serveConfig ? mountsFromServeConfig(serveConfig) : new Map(), mountsFromServeText(serveText)];
  for (const byHost of candidates) {
    if (!byHost.size) continue;
    if (wanted && byHost.has(wanted)) return byHost.get(wanted);
    if (!wanted) return byHost.values().next().value;
  }
  const merged = new Map();
  for (const byHost of candidates) {
    for (const map of byHost.values()) {
      for (const [mountPath, target] of map) {
        if (!merged.has(mountPath)) merged.set(mountPath, target);
      }
    }
  }
  return merged;
}

function funnelEnabled(serveConfig, funnelText) {
  const flags = [];
  if (serveConfig && typeof serveConfig === 'object') {
    flags.push(serveConfig.AllowFunnel);
    const web = serveConfig.Web && typeof serveConfig.Web === 'object' ? serveConfig.Web : {};
    for (const entry of Object.values(web)) {
      if (entry && typeof entry === 'object') flags.push(entry.AllowFunnel);
    }
  }
  if (flags.some((value) => value && typeof value === 'object' && Object.values(value).some((flag) => flag === true))) {
    return true;
  }
  return /Funnel on/i.test(String(funnelText || ''));
}

/**
 * @returns {Promise<{installed:boolean, exe:string, connected:boolean,
 *   backendState:string, deviceName:string, dnsName:string, managerServeConfigured:boolean,
 *   managerServeCorrect:boolean, managerTarget:string, managerUrl:string, cloudRemoteUrl:string,
 *   funnelOn:boolean, serveText:string, error:string}>}
 */
export async function tailscaleStatus({ force = false } = {}) {
  if (!force && cached.value && Date.now() - cached.at < STATUS_TTL_MS) return cached.value;

  const base = {
    installed: false,
    exe: '',
    connected: false,
    backendState: 'unknown',
    deviceName: '',
    dnsName: '',
    managerServeConfigured: false,
    managerServeCorrect: false,
    managerTarget: '',
    managerUrl: '',
    cloudRemoteUrl: '',
    funnelOn: false,
    serveText: '',
    error: '',
  };

  const exe = findTailscaleExe();
  if (!exe) {
    const value = { ...base, backendState: 'not-installed' };
    cached = { at: Date.now(), value };
    return value;
  }
  base.installed = true;
  base.exe = exe;

  const [statusResult, serveResult, serveJsonResult, funnelResult] = await Promise.all([
    run(exe, ['status', '--json']),
    run(exe, ['serve', 'status']),
    run(exe, ['serve', 'status', '--json']),
    run(exe, ['funnel', 'status']),
  ]);

  let status = null;
  if (statusResult.ok && statusResult.stdout) {
    try {
      status = JSON.parse(statusResult.stdout);
    } catch {
      status = null;
    }
  }

  let serveConfig = null;
  if (serveJsonResult.ok && serveJsonResult.stdout) {
    try {
      serveConfig = JSON.parse(serveJsonResult.stdout);
    } catch {
      serveConfig = null;
    }
  }

  const deviceName = String(status?.Self?.HostName || status?.Self?.DNSName || '').replace(/\.$/, '');
  const dnsName = String(status?.Self?.DNSName || '')
    .trim()
    .replace(/\.$/, '');
  const backendState = String(status?.BackendState || (status ? 'unknown' : 'not-connected'));
  const serveText = serveResult.text;

  const mounts = serveMounts(serveConfig, serveText, dnsName);
  const managerTarget = mounts.get(SERVE_PATH) || '';
  const rootTarget = mounts.get('/') || '';
  const managerServeConfigured = mounts.has(SERVE_PATH);
  const managerOrigin = new RegExp(`(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${managerPort()}(?:/|$)`);
  const managerServeCorrect = managerServeConfigured && managerOrigin.test(managerTarget);

  const value = {
    ...base,
    connected: backendState === 'Running',
    backendState,
    deviceName: deviceName || dnsName,
    dnsName,
    managerServeConfigured,
    managerServeCorrect,
    managerTarget,
    managerUrl: dnsName ? `https://${dnsName}${SERVE_PATH}/` : '',
    cloudRemoteUrl: dnsName && rootTarget ? `https://${dnsName}/` : '',
    funnelOn: funnelEnabled(serveConfig, funnelResult.text),
    serveText,
    error: statusResult.ok ? '' : statusResult.text.split(/\r?\n/)[0] || '',
  };

  cached = { at: Date.now(), value };
  return value;
}

export async function enableManagerServe() {
  const status = await tailscaleStatus({ force: true });
  if (!status.installed) {
    const error = new Error('Tailscale is not installed on this PC.');
    error.code = 'tailscale_missing';
    throw error;
  }
  if (!status.connected) {
    const error = new Error('Tailscale is installed but not connected. Open Tailscale, sign in, then try again.');
    error.code = 'tailscale_offline';
    throw error;
  }
  if (status.funnelOn) logWarn('Tailscale Funnel is enabled for this node; Personal Cloud never uses Funnel.');

  const target = `http://127.0.0.1:${managerPort()}`;
  if (status.managerServeCorrect) {
    logInfo(`Tailscale Serve ${SERVE_PATH} is already mapped to ${target}.`);
    return status;
  }

  const args = ['serve', '--bg', '--https=443', `--set-path=${SERVE_PATH}`, target];
  const result = await run(status.exe, args);
  if (!result.ok) {
    logWarn(`Enabling Tailscale Serve ${SERVE_PATH} failed: ${result.text}`);
    throw failure(result, 'Enabling the remote manager');
  }

  const verified = await tailscaleStatus({ force: true });
  if (!verified.managerServeCorrect) {
    const detail = verified.serveText || '(`tailscale serve status` printed nothing)';
    logWarn(`Tailscale Serve ${SERVE_PATH} could not be verified:\n${detail}`);
    const error = new Error(
      `Tailscale ran "tailscale ${args.join(' ')}" but ${SERVE_PATH} is not mapped to ${target}. Current Serve status:\n${detail}`,
    );
    error.code = 'serve_unverified';
    throw error;
  }
  logInfo(`Tailscale Serve ${SERVE_PATH} -> ${target} enabled (${verified.managerUrl || 'URL pending'}).`);
  return verified;
}

export async function disableManagerServe() {
  const status = await tailscaleStatus({ force: true });
  if (!status.installed) {
    const error = new Error('Tailscale is not installed on this PC.');
    error.code = 'tailscale_missing';
    throw error;
  }
  if (!status.managerServeConfigured) return status;

  const result = await run(status.exe, ['serve', '--https=443', `--set-path=${SERVE_PATH}`, 'off']);
  if (!result.ok) throw failure(result, 'Disabling the remote manager');

  const verified = await tailscaleStatus({ force: true });
  if (verified.managerServeConfigured) {
    const detail = verified.serveText || '(`tailscale serve status` printed nothing)';
    logWarn(`Tailscale Serve ${SERVE_PATH} is still listed after disabling:\n${detail}`);
    const error = new Error(
      `Tailscale ran "tailscale serve --https=443 --set-path=${SERVE_PATH} off" but ${SERVE_PATH} is still listed. Current Serve status:\n${detail}`,
    );
    error.code = 'serve_unverified';
    throw error;
  }
  logInfo('Tailscale Serve /manager route disabled.');
  return verified;
}
