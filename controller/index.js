/**
 * Personal Cloud Server Controller.
 *
 * One dependency-free Node process that hosts two loopback HTTP servers:
 *
 *   127.0.0.1:3102  Controller API  - bearer-token API for the desktop manager
 *                                     window and the PowerShell helper scripts.
 *   127.0.0.1:3101  Web Manager     - browser UI with session-cookie login,
 *                                     meant to be mounted on a tailnet through
 *                                     `tailscale serve --set-path=/manager`.
 *
 * The controller starts, stops and supervises the existing backend on port 3000
 * and keeps working while that backend is down. It never edits, migrates or
 * reads the SQLite database or the stored files.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import {
  APP_NAME,
  BACKEND_LOG_FILE,
  CONTROLLER_CONFIG_FILE,
  CONTROLLER_LOG_FILE,
  CONTROLLER_PID_FILE,
  CONTROLLER_VERSION,
  DESKTOP_CONFIG_FILE,
  MANAGER_MOUNT,
  MANAGER_WEB_ROOT,
  SETUP_MARKER_FILE,
  backendPort,
  controllerPort,
  ensureControllerToken,
  logError,
  logInfo,
  logWarn,
  managerPort,
  readControllerConfig,
  readLogTail,
  resolveCloudPaths,
  writeControllerConfig,
  writeJsonFile,
} from './config.js';
import { BackendManager } from './backend.js';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  getSession,
  hostHeaderName,
  isAllowedOrigin,
  isDirectLoopbackRequest,
  isLoopbackAddress,
  isLoopbackHostname,
  isTailnetHostname,
  limiters,
  requestHostnames,
  sessionCookie,
  verifyToken,
} from './security.js';
import { disableManagerServe, enableManagerServe, tailscaleStatus } from './tailscale.js';

const STARTED_AT = new Date().toISOString();
const backend = new BackendManager();

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

let shuttingDown = false;
function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, statusCode, message, code = '', extraHeaders = {}) {
  sendJson(res, statusCode, { ok: false, error: { message, code: code || undefined } }, extraHeaders);
}

function methodNotAllowed(res, allowed) {
  sendJson(
    res,
    405,
    { ok: false, error: { message: `Use ${allowed} for this endpoint.`, code: 'method_not_allowed' } },
    { Allow: allowed },
  );
}

/** Read a small JSON body. Anything larger than `limit` is rejected. */
function readJsonBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (!type.startsWith('application/json')) {
      reject(Object.assign(new Error('Send this request as application/json.'), { statusCode: 415 }));
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('The request body is too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(Object.assign(new Error('The request body is not valid JSON.'), { statusCode: 400 }));
      }
    });
    req.on('error', (error) => reject(Object.assign(error, { statusCode: 400 })));
  });
}

function bearerToken(req) {
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '').trim());
  return match ? match[1].trim() : '';
}

function isAuthenticated(req) {
  return Boolean(getSession(req)) || verifyToken(bearerToken(req));
}

function tooManyRequests(res, result) {
  sendJson(
    res,
    429,
    { ok: false, error: { message: 'Too many requests. Wait a moment and try again.', code: 'rate_limited' } },
    { 'Retry-After': String(result.retryAfterSeconds || 30) },
  );
}

/** Host header allow-list: this PC or a tailnet name served by Tailscale. */
function hostAllowed(req) {
  const names = requestHostnames(req);
  if (!names.length) return false;
  return names.every((name) => isLoopbackHostname(name) || isTailnetHostname(name));
}

/** Strip the Tailscale Serve mount prefix so routes work at / and /manager/. */
function routePath(url) {
  let pathname = url.pathname || '/';
  if (pathname === MANAGER_MOUNT) pathname = '/';
  else if (pathname.startsWith(`${MANAGER_MOUNT}/`)) pathname = pathname.slice(MANAGER_MOUNT.length);
  return pathname || '/';
}

/**
 * Tailscale Serve strips the mount prefix before proxying, so a tailnet request
 * arrives here as "/" whether the browser asked for .../manager or .../manager/.
 * Give the page an explicit <base> so its relative asset and API URLs stay inside
 * the mount instead of falling through to the Personal Cloud app at "/".
 */
function renderManagerHtml(req, html) {
  if (!requestHostnames(req).some((name) => isTailnetHostname(name))) return html;
  if (/<base\s/i.test(html)) return html;
  return html.replace(/<head>/i, `<head>\n  <base href="${MANAGER_MOUNT}/">`);
}

function respondWithFile(req, res, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  const normalized = path.normalize(requested).replace(/^([/\\])+/, '');
  const target = path.join(MANAGER_WEB_ROOT, normalized);
  const rootWithSep = MANAGER_WEB_ROOT.endsWith(path.sep) ? MANAGER_WEB_ROOT : `${MANAGER_WEB_ROOT}${path.sep}`;
  if (!target.startsWith(rootWithSep)) {
    sendError(res, 403, 'That file is outside the manager folder.', 'forbidden');
    return true;
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const extension = path.extname(target).toLowerCase();
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': STATIC_TYPES[extension] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': extension === '.html' ? 'no-store' : 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow',
  };
  let html = null;
  if (extension === '.html') {
    headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
    try {
      html = Buffer.from(renderManagerHtml(req, fs.readFileSync(target, 'utf8')), 'utf8');
      headers['Content-Length'] = html.length;
    } catch {
      html = null;
    }
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return true;
  }
  res.writeHead(200, headers);
  if (html) res.end(html);
  else fs.createReadStream(target).pipe(res);
  return true;
}
function sessionInfo(req) {
  const session = getSession(req);
  return {
    authenticated: Boolean(session) || verifyToken(bearerToken(req)),
    local: isDirectLoopbackRequest(req),
    hostnames: requestHostnames(req),
    sessionExpiresAt: session ? new Date(session.lastSeenAt).toISOString() : '',
  };
}

async function buildStatus(req) {
  const [backendStatus, tailscale] = await Promise.all([
    backend.snapshot(),
    tailscaleStatus().catch((error) => ({ installed: false, error: error.message })),
  ]);
  const paths = resolveCloudPaths();
  const controllerConfig = readControllerConfig();
  const setupComplete = fs.existsSync(SETUP_MARKER_FILE);

  return {
    app: APP_NAME,
    version: CONTROLLER_VERSION,
    now: new Date().toISOString(),
    controller: {
      pid: process.pid,
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round(process.uptime()),
      ports: { manager: managerPort(), controller: controllerPort(), backend: backendPort() },
      logFile: CONTROLLER_LOG_FILE,
      configFile: CONTROLLER_CONFIG_FILE,
      autostartBackend: controllerConfig.autostartBackend !== false,
      node: process.versions.node,
    },
    backend: {
      ...backendStatus,
      location: backend.location(),
      logFile: BACKEND_LOG_FILE,
    },
    storage: {
      root: paths.storageRoot,
      dataDir: paths.dataDir,
      importDir: paths.importDir,
      dbFile: paths.dbFile,
      configured: paths.configured,
    },
    desktop: {
      setupComplete,
      configFile: DESKTOP_CONFIG_FILE,
    },
    tailscale,
    manager: {
      localUrl: `http://127.0.0.1:${managerPort()}/`,
      remoteUrl: tailscale?.managerServeConfigured ? tailscale.managerUrl : '',
      accessKeyFile: CONTROLLER_CONFIG_FILE,
    },
    session: sessionInfo(req),
  };
}

async function runAction(action, req) {
  const source = isDirectLoopbackRequest(req) ? 'this PC' : 'the web manager';
  if (action === 'start') {
    const health = await backend.ensureRunning(`manager request from ${source}`);
    return `The Personal Cloud backend is running${health?.version ? ` (v${health.version})` : ''}.`;
  }
  if (action === 'stop') {
    await backend.stop({ reason: `manager request from ${source}` });
    return 'The Personal Cloud backend was stopped. Your files and database were not touched.';
  }
  if (action === 'restart') {
    await backend.restart({ reason: `manager request from ${source}` });
    return 'The Personal Cloud backend was restarted.';
  }
  throw Object.assign(new Error(`Unknown action: ${action}`), { statusCode: 400 });
}

function errorStatus(error) {
  const statusCode = Number(error?.statusCode) || 500;
  return statusCode >= 400 && statusCode < 600 ? statusCode : 500;
}

async function runSafely(res, label, handler) {
  try {
    await handler();
  } catch (error) {
    const statusCode = errorStatus(error);
    if (statusCode >= 500) logError(`${label} failed`, error);
    else logWarn(`${label} rejected: ${error.message}`);
    if (!res.headersSent) sendError(res, statusCode, error.message || 'The request failed.', error.code || '');
  }
}
async function handleManagerRequest(req, res) {
  if (shuttingDown) {
    sendError(res, 503, 'The Server Manager is shutting down.', 'shutting_down');
    return;
  }
  if (!isLoopbackAddress(req.socket?.remoteAddress)) {
    sendError(res, 403, 'The Web Manager only accepts loopback connections.', 'forbidden');
    return;
  }
  if (!hostAllowed(req)) {
    logWarn(`Rejected Web Manager request for host "${req.headers.host || '(none)'}".`);
    sendError(
      res,
      403,
      'This host name is not allowed. Open the manager from this PC or your tailnet.',
      'host_blocked',
    );
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

  // Tailscale Serve mounts this app at /manager. Without the trailing slash the
  // page's relative asset URLs would resolve against the root mount (the Personal
  // Cloud web app), so the manager would load without its stylesheet or script.
  if ((url.pathname || '/') === MANAGER_MOUNT) {
    res.writeHead(302, {
      ...SECURITY_HEADERS,
      Location: `${MANAGER_MOUNT}/${url.search || ''}`,
      'Cache-Control': 'no-store',
      'Content-Length': 0,
    });
    res.end();
    return;
  }

  const pathname = routePath(url);
  const method = req.method || 'GET';

  if (pathname === '/healthz') {
    sendJson(res, 200, { ok: true, app: APP_NAME, version: CONTROLLER_VERSION, backend: backend.state.status });
    return;
  }

  if (pathname === '/api/session') {
    if (method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    sendJson(res, 200, { ok: true, ...sessionInfo(req) });
    return;
  }

  if (pathname === '/api/local-key') {
    if (method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    if (!isDirectLoopbackRequest(req)) {
      sendError(res, 403, 'The access key is only shown on the PC that runs the manager.', 'key_local_only');
      return;
    }
    const allowance = limiters.read.consume(req.socket?.remoteAddress || 'unknown');
    if (!allowance.allowed) {
      tooManyRequests(res, allowance);
      return;
    }
    sendJson(res, 200, { ok: true, key: ensureControllerToken(), keyFile: CONTROLLER_CONFIG_FILE });
    return;
  }

  if (pathname === '/api/login') {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    if (!isAllowedOrigin(req)) {
      sendError(res, 403, 'Cross-site request blocked.', 'origin_blocked');
      return;
    }
    const allowance = limiters.login.consume(req.socket?.remoteAddress || 'unknown');
    if (!allowance.allowed) {
      tooManyRequests(res, allowance);
      return;
    }
    await runSafely(res, 'Manager login', async () => {
      const body = await readJsonBody(req, 4 * 1024);
      if (!verifyToken(String(body.token || '').trim())) {
        logWarn(`Rejected Web Manager login from ${isDirectLoopbackRequest(req) ? 'this PC' : 'the tailnet'}.`);
        throw Object.assign(new Error('That access key is not correct.'), { statusCode: 401, code: 'bad_key' });
      }
      destroySession(req);
      const id = createSession(req);
      logInfo(`Web Manager session opened for ${isDirectLoopbackRequest(req) ? 'this PC' : 'a tailnet device'}.`);
      sendJson(
        res,
        200,
        {
          ok: true,
          message: 'Signed in.',
          authenticated: true,
          local: isDirectLoopbackRequest(req),
          hostnames: requestHostnames(req),
        },
        { 'Set-Cookie': sessionCookie(req, id) },
      );
    });
    return;
  }

  if (pathname === '/api/logout') {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    if (!isAllowedOrigin(req)) {
      sendError(res, 403, 'Cross-site request blocked.', 'origin_blocked');
      return;
    }
    destroySession(req);
    sendJson(res, 200, { ok: true, message: 'Signed out.' }, { 'Set-Cookie': clearSessionCookie() });
    return;
  }
  if (pathname.startsWith('/api/')) {
    if (!isAuthenticated(req)) {
      sendError(res, 401, 'Sign in with the access key to use the manager.', 'unauthorized');
      return;
    }
    const mutating = method !== 'GET' && method !== 'HEAD';
    if (mutating && !isAllowedOrigin(req)) {
      sendError(res, 403, 'Cross-site request blocked.', 'origin_blocked');
      return;
    }
    const allowance = (mutating ? limiters.mutation : limiters.read).consume(req.socket?.remoteAddress || 'unknown');
    if (!allowance.allowed) {
      tooManyRequests(res, allowance);
      return;
    }

    if (pathname === '/api/status') {
      if (method !== 'GET') {
        methodNotAllowed(res, 'GET');
        return;
      }
      await runSafely(res, 'Manager status', async () => {
        sendJson(res, 200, { ok: true, status: await buildStatus(req) });
      });
      return;
    }

    const action = /^\/api\/(start|stop|restart)$/.exec(pathname);
    if (action) {
      if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return;
      }
      await runSafely(res, `Manager ${action[1]}`, async () => {
        const message = await runAction(action[1], req);
        logInfo(`Web Manager asked the controller to ${action[1]} the backend.`);
        sendJson(res, 200, { ok: true, message, status: await buildStatus(req) });
      });
      return;
    }

    if (pathname === '/api/logs') {
      if (method !== 'GET') {
        methodNotAllowed(res, 'GET');
        return;
      }
      await runSafely(res, 'Manager logs', async () => {
        const requested = Number.parseInt(url.searchParams.get('lines') || '', 10);
        const lines = Number.isFinite(requested) ? Math.min(Math.max(requested, 20), 500) : 300;
        if (url.searchParams.get('source') === 'controller') {
          sendJson(res, 200, {
            ok: true,
            source: 'controller',
            file: CONTROLLER_LOG_FILE,
            lines: readLogTail(CONTROLLER_LOG_FILE, lines),
          });
          return;
        }
        sendJson(res, 200, { ok: true, source: 'backend', file: BACKEND_LOG_FILE, lines: backend.logs(lines) });
      });
      return;
    }

    if (pathname === '/api/tailscale') {
      if (method !== 'GET') {
        methodNotAllowed(res, 'GET');
        return;
      }
      await runSafely(res, 'Manager Tailscale status', async () => {
        const status = await tailscaleStatus({ force: url.searchParams.get('refresh') === '1' });
        sendJson(res, 200, { ok: true, tailscale: status });
      });
      return;
    }

    if (pathname === '/api/tailscale/enable' || pathname === '/api/tailscale/disable') {
      if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return;
      }
      const enabling = pathname.endsWith('/enable');
      await runSafely(res, enabling ? 'Enabling Tailscale Serve' : 'Disabling Tailscale Serve', async () => {
        const tailscale = enabling ? await enableManagerServe() : await disableManagerServe();
        sendJson(res, 200, {
          ok: true,
          message: enabling
            ? `The manager is now available on your tailnet at ${tailscale.managerUrl || 'the Tailscale address'}.`
            : 'The tailnet copy of the manager was turned off. The Personal Cloud app on / is unchanged.',
          tailscale,
        });
      });
      return;
    }

    if (pathname === '/api/settings') {
      if (method !== 'POST') {
        methodNotAllowed(res, 'POST');
        return;
      }
      await runSafely(res, 'Manager settings', async () => {
        const body = await readJsonBody(req, 4 * 1024);
        if (typeof body.autostartBackend !== 'boolean') {
          throw Object.assign(new Error('Send { "autostartBackend": true|false }.'), { statusCode: 400 });
        }
        const config = readControllerConfig();
        writeControllerConfig({ ...config, autostartBackend: body.autostartBackend });
        logInfo(`Web Manager ${body.autostartBackend ? 'enabled' : 'disabled'} backend autostart.`);
        sendJson(res, 200, {
          ok: true,
          message: body.autostartBackend
            ? 'The controller will start the backend the next time it launches.'
            : 'The controller will no longer start the backend on its own.',
          status: await buildStatus(req),
        });
      });
      return;
    }

    sendError(res, 404, 'Unknown manager API endpoint.', 'not_found');
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    methodNotAllowed(res, 'GET');
    return;
  }
  if (respondWithFile(req, res, pathname)) return;
  if (pathname === '/favicon.ico') {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
    return;
  }
  sendError(res, 404, 'That page does not exist. Open the manager home page.', 'not_found');
}
/**
 * Controller API used by the desktop manager window and helper scripts.
 * Loopback socket + loopback Host header + bearer token, all three required.
 */
async function handleControllerRequest(req, res) {
  if (shuttingDown) {
    sendError(res, 503, 'The Server Manager is shutting down.', 'shutting_down');
    return;
  }
  if (!isLoopbackAddress(req.socket?.remoteAddress)) {
    sendError(res, 403, 'The controller API only accepts loopback connections.', 'forbidden');
    return;
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (pathname === '/healthz') {
    sendJson(res, 200, {
      ok: true,
      app: APP_NAME,
      version: CONTROLLER_VERSION,
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      backend: backend.state.status,
    });
    return;
  }

  const host = hostHeaderName(String(req.headers.host || ''));
  if (!isLoopbackHostname(host)) {
    logWarn(`Controller API rejected a request for host "${req.headers.host || '(none)'}".`);
    sendError(res, 403, 'The controller API is only available on 127.0.0.1.', 'host_blocked');
    return;
  }
  if (!verifyToken(bearerToken(req))) {
    logWarn(`Controller API rejected an unauthenticated ${method} ${pathname}.`);
    sendError(
      res,
      401,
      'A valid controller token is required. Copy it from the Server Manager window or from the controller config file.',
      'unauthorized',
    );
    return;
  }

  const mutating = method !== 'GET' && method !== 'HEAD';
  const allowance = (mutating ? limiters.mutation : limiters.read).consume(req.socket?.remoteAddress || 'unknown');
  if (!allowance.allowed) {
    tooManyRequests(res, allowance);
    return;
  }

  if ((pathname === '/api/status' || pathname === '/api/health') && method === 'GET') {
    await runSafely(res, 'Controller status', async () => {
      sendJson(res, 200, { ok: true, status: await buildStatus(req) });
    });
    return;
  }

  if (pathname === '/api/token') {
    if (method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    sendJson(res, 200, { ok: true, token: ensureControllerToken(), keyFile: CONTROLLER_CONFIG_FILE });
    return;
  }

  const action = /^\/api\/(start|stop|restart)$/.exec(pathname);
  if (action) {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    await runSafely(res, `Controller ${action[1]}`, async () => {
      const message = await runAction(action[1], req);
      sendJson(res, 200, { ok: true, message, status: await buildStatus(req) });
    });
    return;
  }

  if (pathname === '/api/logs') {
    if (method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    const requested = Number.parseInt(url.searchParams.get('lines') || '', 10);
    const lines = Number.isFinite(requested) ? Math.min(Math.max(requested, 20), 500) : 300;
    if (url.searchParams.get('source') === 'controller') {
      sendJson(res, 200, {
        ok: true,
        source: 'controller',
        file: CONTROLLER_LOG_FILE,
        lines: readLogTail(CONTROLLER_LOG_FILE, lines),
      });
      return;
    }
    sendJson(res, 200, { ok: true, source: 'backend', file: BACKEND_LOG_FILE, lines: backend.logs(lines) });
    return;
  }

  if (pathname === '/api/tailscale') {
    if (method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    await runSafely(res, 'Controller Tailscale status', async () => {
      const status = await tailscaleStatus({ force: url.searchParams.get('refresh') === '1' });
      sendJson(res, 200, { ok: true, tailscale: status });
    });
    return;
  }

  if (pathname === '/api/tailscale/enable' || pathname === '/api/tailscale/disable') {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    const enabling = pathname.endsWith('/enable');
    await runSafely(res, enabling ? 'Enabling Tailscale Serve' : 'Disabling Tailscale Serve', async () => {
      const tailscale = enabling ? await enableManagerServe() : await disableManagerServe();
      const message = enabling
        ? `Tailscale Serve /manager is on${tailscale.managerUrl ? `: ${tailscale.managerUrl}` : '.'}`
        : 'Tailscale Serve /manager is off.';
      sendJson(res, 200, { ok: true, message, tailscale });
    });
    return;
  }

  if (pathname === '/api/settings') {
    if (method !== 'POST') {
      methodNotAllowed(res, 'POST');
      return;
    }
    await runSafely(res, 'Controller settings', async () => {
      const body = await readJsonBody(req, 4 * 1024);
      if (typeof body.autostartBackend !== 'boolean') {
        throw Object.assign(new Error('Send { "autostartBackend": true|false }.'), { statusCode: 400 });
      }
      const config = readControllerConfig();
      writeControllerConfig({ ...config, autostartBackend: body.autostartBackend });
      sendJson(res, 200, {
        ok: true,
        message: body.autostartBackend ? 'Backend autostart enabled.' : 'Backend autostart disabled.',
        status: await buildStatus(req),
      });
    });
    return;
  }

  sendError(res, 404, 'Unknown controller API endpoint.', 'not_found');
}
function createServer(handler, label) {
  const server = http.createServer((req, res) => {
    req.on('error', (error) => logWarn(`${label} request error: ${error.message}`));
    Promise.resolve(handler(req, res)).catch((error) => {
      logError(`${label} request failed`, error);
      if (res.headersSent) res.destroy();
      else sendError(res, 500, 'The Server Manager hit an unexpected error.', 'internal_error');
    });
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

function listen(server, port, label) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      if (error.code === 'EADDRINUSE') {
        reject(
          new Error(
            `${label} cannot use 127.0.0.1:${port} because another program is already listening there. ` +
              'Close it, or set managerPort/controllerPort in the controller config file.',
          ),
        );
        return;
      }
      reject(new Error(`${label} could not start on 127.0.0.1:${port}: ${error.message}`));
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

function runningControllerPid() {
  try {
    const snapshot = JSON.parse(fs.readFileSync(CONTROLLER_PID_FILE, 'utf8'));
    const pid = Number(snapshot.pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return 0;
    process.kill(pid, 0);
    return pid;
  } catch {
    return 0;
  }
}

function writePidFile() {
  try {
    writeJsonFile(CONTROLLER_PID_FILE, {
      pid: process.pid,
      startedAt: STARTED_AT,
      version: CONTROLLER_VERSION,
      managerPort: managerPort(),
      controllerPort: controllerPort(),
      backendPort: backendPort(),
      managerUrl: `http://127.0.0.1:${managerPort()}/`,
      controllerUrl: `http://127.0.0.1:${controllerPort()}/`,
      node: process.version,
    });
  } catch (error) {
    logWarn(`The controller PID file could not be written: ${error.message}`);
  }
}

function removePidFile() {
  try {
    fs.rmSync(CONTROLLER_PID_FILE, { force: true });
  } catch {
    /* best effort */
  }
}
let managerServer = null;
let controllerServer = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo(`Server Controller shutting down (${signal}).`);
  await Promise.allSettled([closeServer(managerServer), closeServer(controllerServer)]);
  const ownedChild = backend.child;
  if (ownedChild && ownedChild.exitCode === null && backend.owner === 'controller') {
    try {
      await backend.stop({ reason: 'controller shutdown' });
    } catch (error) {
      logWarn(`The backend did not stop cleanly during shutdown: ${error.message}`);
      backend.dispose();
    }
  } else {
    backend.dispose();
    if (backend.owner === 'external') logInfo('The backend was not started by this controller, so it keeps running.');
  }
  removePidFile();
  logInfo('Server Controller stopped.');
  setTimeout(() => process.exit(0), 50).unref();
}

async function start() {
  ensureControllerToken();
  const existingPid = runningControllerPid();
  if (existingPid) {
    logWarn(`A Server Controller is already running (PID ${existingPid}); this instance will exit.`);
    console.log(`The Server Manager is already running (PID ${existingPid}).`);
    process.exit(0);
  }

  managerServer = createServer(handleManagerRequest, 'Web Manager');
  managerServer.on('error', (error) => logError('Web Manager server error', error));
  await listen(managerServer, managerPort(), 'The Web Manager');

  controllerServer = createServer(handleControllerRequest, 'Controller API');
  controllerServer.on('error', (error) => logError('Controller API server error', error));
  await listen(controllerServer, controllerPort(), 'The Controller API');

  writePidFile();
  if (!fs.existsSync(path.join(MANAGER_WEB_ROOT, 'index.html'))) {
    logWarn(`The web manager page is missing from ${MANAGER_WEB_ROOT}. The API still works.`);
  }

  const banner = [
    '==============================================================',
    ` ${APP_NAME} ${CONTROLLER_VERSION}`,
    ` Web Manager    : http://127.0.0.1:${managerPort()}/`,
    ` Controller API : http://127.0.0.1:${controllerPort()}/  (bearer token)`,
    ` Backend        : http://127.0.0.1:${backendPort()}/  (supervised)`,
    ` Controller log : ${CONTROLLER_LOG_FILE}`,
    '==============================================================',
  ].join('\n');
  logInfo(`Server Controller listening.\n${banner}`);

  const autostartDisabled = process.env.PERSONAL_CLOUD_NO_AUTOSTART === '1';
  if (!autostartDisabled && readControllerConfig().autostartBackend !== false) {
    backend.ensureRunning('controller startup').catch((error) => {
      logError('The backend did not start during controller startup', error);
    });
  } else {
    logInfo('Backend autostart is off; use Start in the manager when you need it.');
  }
}
process.on('SIGINT', () => {
  shutdown('SIGINT').catch(() => process.exit(1));
});
process.on('SIGTERM', () => {
  shutdown('SIGTERM').catch(() => process.exit(1));
});
process.on('SIGHUP', () => {
  shutdown('SIGHUP').catch(() => process.exit(1));
});
process.on('uncaughtException', (error) => {
  logError('Uncaught exception', error);
});
process.on('unhandledRejection', (reason) => {
  logError('Unhandled promise rejection', reason instanceof Error ? reason : new Error(String(reason)));
});

start().catch((error) => {
  logError('Server Controller failed to start', error);
  console.error(`\nPersonal Cloud Server Manager could not start:\n${error.message}\n`);
  removePidFile();
  process.exit(1);
});
