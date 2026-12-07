import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { applyRuntimePaths, applySessionDays, applyUploadLimit, config } from './config.js';
import { getAppSetting, q, isStorageWritable, closeDatabase } from './db.js';
import { HttpError } from './lib/errors.js';
import { ensureAutoFolders } from './lib/autoFolders.js';
import {
  cleanupLockerCache,
  ensureLockerPin,
  lockerNeedsRepair,
  recoverLockerFiles,
  warmLockerVault,
} from './lib/locker.js';
import { migrateStorageLayout } from './lib/storage.js';
import { servePrecompressed } from './lib/precompressed.js';
import authRoutes from './routes/auth.js';
import browseRoutes from './routes/browse.js';
import uploadRoutes from './routes/upload.js';
import fileRoutes from './routes/files.js';
import folderRoutes from './routes/folders.js';
import trashRoutes from './routes/trash.js';
import systemRoutes from './routes/system.js';
import lockerRoutes from './routes/locker.js';
import notesRoutes from './routes/notes.js';

const app = express();

app.disable('x-powered-by');
// Tailscale Serve terminates TLS on the tailnet and connects to this server
// from loopback. Trusting only loopback lets Express honor Serve's
// X-Forwarded-Proto/X-Forwarded-For headers without trusting arbitrary clients.
app.set('trust proxy', 'loopback');

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'self'"],
        frameSrc: ["'self'"],
        frameAncestors: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: { maxAge: 15552000, includeSubDomains: false },
  }),
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());

function normalizeHostname(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
}

function hostnameFromHeader(value) {
  const first = String(value || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!first) return '';
  try {
    return normalizeHostname(new URL(`http://${first}`).hostname);
  } catch {
    return '';
  }
}

function logBlockedOrigin(req, detail) {
  try {
    const logDir = path.join(config.dataDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(
      path.join(logDir, 'origin-blocked.log'),
      `${JSON.stringify({ at: new Date().toISOString(), ...detail })}\n`,
      'utf8',
    );
  } catch {
    /* diagnostics must never break the request */
  }
}

// Basic CSRF hardening: mutating requests must come from the same origin.
// Behind Tailscale Serve, the public hostname can arrive in X-Forwarded-Host
// while the proxied Host header points at 127.0.0.1:3000.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();

  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    originUrl = null;
  }

  const expectedHosts = new Set([req.get('host'), req.get('x-forwarded-host')].map(hostnameFromHeader).filter(Boolean));
  const originHost = normalizeHostname(originUrl?.hostname);
  const expectedProtocol = req.secure ? 'https:' : 'http:';
  const headersMatch = Boolean(
    originHost && expectedHosts.has(originHost) && originUrl && originUrl.protocol === expectedProtocol,
  );

  // Sec-Fetch-Site is a browser-controlled header, so it cannot be forged by
  // cross-site JavaScript. Trust it when a proxy rewrites Host/X-Forwarded-Host
  // or the forwarded protocol in a way that does not match the browser Origin.
  const browserDeclaresSameOrigin =
    String(req.get('sec-fetch-site') || '')
      .trim()
      .toLowerCase() === 'same-origin';

  if (!headersMatch && !browserDeclaresSameOrigin) {
    logBlockedOrigin(req, {
      method: req.method,
      path: req.originalUrl,
      origin,
      host: req.get('host') || '',
      forwardedHost: req.get('x-forwarded-host') || '',
      forwardedProto: req.get('x-forwarded-proto') || '',
      secure: Boolean(req.secure),
      secFetchSite: req.get('sec-fetch-site') || '',
      userAgent: req.get('user-agent') || '',
    });
    return res.status(403).json({
      error: { message: 'Cross-origin request blocked.', code: 'origin_blocked' },
    });
  }
  return next();
});

app.get('/api/health', (req, res) => {
  // The phone app is a Capacitor shell: its connect screen runs on
  // https://localhost and probes this endpoint before navigating anywhere, so
  // the request is cross-origin. Helmet's default Cross-Origin-Resource-Policy
  // of "same-origin" makes Chromium reject exactly that probe, which the shell
  // then reports as "the server is not reachable" even when it is up. This
  // endpoint only exposes the app name, version and clock, so it is safe to
  // share with any origin. Everything else keeps the strict policy.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    app: config.appName,
    version: config.version,
    storageWritable: isStorageWritable(),
    time: new Date().toISOString(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/browse', browseRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/trash', trashRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/locker', lockerRoutes);
app.use('/api/notes', notesRoutes);

app.use('/api', (req, res) => {
  res.status(404).json({ error: { message: 'API endpoint not found.', code: 'not_found' } });
});

// Compressed twins of the built assets (scripts/precompress.mjs) are served
// first, so the browser downloads ~80% fewer bytes. The middleware falls
// through whenever a twin is missing, so this is safe without a build.
app.use(servePrecompressed(config.distDir));

const assetsDir = path.join(config.distDir, 'assets');
if (fs.existsSync(assetsDir)) {
  app.use('/assets', express.static(assetsDir, { immutable: true, maxAge: '365d' }));
}
if (fs.existsSync(config.distDir)) {
  app.use(express.static(config.distDir, { index: false, maxAge: '1h' }));
}

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const indexFile = path.join(config.distDir, 'index.html');
  if (!fs.existsSync(indexFile)) {
    return res
      .status(503)
      .type('text/plain')
      .send('The web interface has not been built yet. Run "npm run build" (production) or "npm run dev".');
  }
  res.setHeader('Cache-Control', 'no-cache');
  return res.sendFile(indexFile);
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  let status = Number(error.status) || 500;
  let message = error.message || 'Something went wrong.';
  let code = error.code || 'server_error';

  if (error.name === 'MulterError') {
    status = 400;
    code = 'upload_error';
  }

  if (status >= 500 && !(error instanceof HttpError)) {
    console.error('Unhandled error:', error);
    message = 'Something went wrong on the server. Please try again.';
  } else if (status >= 500) {
    console.error('Request failed:', message);
  }

  if (res.headersSent) {
    return res.destroy();
  }
  return res.status(status).json({ error: { message, code } });
});

// Apply installation preferences saved from the admin Settings page (storage
// location, drop folder, limits). Runs after the database is open, so the
// choices travel with cloud.db and survive restarts.
try {
  const savedRoot = getAppSetting('storageRoot');
  const savedImport = getAppSetting('importDir');
  if (savedRoot) {
    // Keep an IMPORT_DIR from .env when the saved location is the same root;
    // otherwise default to <newRoot>\db.
    const sameRoot = path.resolve(savedRoot).toLowerCase() === path.resolve(config.storageRoot).toLowerCase();
    const fallbackImport = sameRoot ? config.importDir : path.join(savedRoot, 'db');
    applyRuntimePaths({ storageRoot: savedRoot, importDir: savedImport || fallbackImport });
  }
  const savedUpload = Number(getAppSetting('maxUploadMb'));
  if (Number.isFinite(savedUpload) && savedUpload > 0) applyUploadLimit(savedUpload);
  const savedSession = Number(getAppSetting('sessionDays'));
  if (Number.isFinite(savedSession) && savedSession > 0) applySessionDays(savedSession);
  if (savedRoot) console.log(`  Storage preference: ${config.storageRoot}`);
} catch (error) {
  console.error('Could not apply saved storage preferences:', error.message);
}

// Make sure the library folders (Photos, Videos, Documents, Audio) exist in
// the database and on the storage drive for every existing account.
try {
  for (const user of q.all('SELECT id FROM users')) {
    ensureAutoFolders(user.id);
    warmLockerVault(user.id);
  }
} catch (error) {
  console.error('Could not prepare library folders:', error.message);
}

try {
  ensureLockerPin();
  cleanupLockerCache();
} catch (error) {
  console.error('Could not prepare the locker:', error.message);
}

// Older vault files (and databases restored from a backup) can carry a guessed
// name and an unknown type. Repair those entries in the background so the
// Locker shows the real files without the owner pressing Update first.
{
  const timer = setTimeout(async () => {
    for (const user of q.all('SELECT id FROM users')) {
      try {
        if (!lockerNeedsRepair(user.id)) continue;
        const summary = await recoverLockerFiles(user.id);
        const changed = summary.recovered.length + summary.refreshed.length;
        if (changed) {
          console.log(`  Locker: restored ${changed} encrypted file entr${changed === 1 ? 'y' : 'ies'}.`);
        }
      } catch (error) {
        console.error('Locker repair failed:', error.message);
      }
    }
  }, 1200);
  timer.unref?.();
}

// Mirror every stored file into the friendly folder layout shown in the UI
// (Photos, Videos, Documents, Audio, ...). Idempotent: only stale paths move.
try {
  const relocated = migrateStorageLayout();
  if (relocated > 0) {
    console.log(`  Storage: filed ${relocated} existing file(s) into their folders.`);
  }
} catch (error) {
  console.error('Storage layout migration failed:', error.message);
}

// Remove abandoned upload fragments older than 6 hours.
try {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(config.tempDir)) {
    const filePath = path.join(config.tempDir, name);
    try {
      if (fs.statSync(filePath).mtimeMs < cutoff) fs.unlinkSync(filePath);
    } catch {
      /* ignore */
    }
  }
} catch {
  /* temp directory not accessible */
}

const server = app.listen(config.port, config.host, () => {
  console.log('');
  console.log(`  ${config.appName} is running`);
  console.log(`  Local:    http://${config.host}:${config.port}`);
  console.log(`  Storage:  ${config.storageRoot}${isStorageWritable() ? '' : '  (NOT WRITABLE)'}`);
  console.log(`  Database: ${config.dbFile}`);
  console.log('');
  console.log('  Remote access (private, tailnet only, run elevated):');
  console.log(`    tailscale serve --bg --https=443 http://127.0.0.1:${config.port}`);
  console.log('    Never use tailscale funnel for this app.');
  console.log('');
});

let shuttingDown = false;

function finishShutdown(exitCode) {
  closeDatabase();
  process.exit(exitCode);
}

/**
 * Stop accepting requests, drain them, checkpoint SQLite, and exit. The desktop
 * shell asks for this through stdin so Windows never has to force-kill a child
 * that is in the middle of a database write.
 */
function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nShutting down (${reason})...`);

  const forceTimer = setTimeout(() => {
    console.error('Graceful shutdown timed out; closing database.');
    finishShutdown(exitCode);
  }, 8000);

  const finish = () => {
    clearTimeout(forceTimer);
    finishShutdown(exitCode);
  };

  try {
    server.close(finish);
    server.closeIdleConnections?.();
    setTimeout(() => server.closeAllConnections?.(), 1500).unref?.();
  } catch {
    finish();
  }
}

server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`Cannot start: port ${config.port} is already in use.`);
  } else {
    console.error('The Personal Cloud server could not start:', error);
  }
  shutdown('server error', 1);
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (error) => {
  console.error('Unhandled promise rejection:', error);
  shutdown('unhandledRejection', 1);
});

// Desktop supervision channel. "shutdown" requests an orderly stop; closing the
// pipe (for example when the desktop process crashes) also stops the backend so
// it cannot be left orphaned on port 3000.
if (config.desktopSupervised) {
  process.stdin.setEncoding('utf8');
  let inputBuffer = '';
  process.stdin.on('data', (chunk) => {
    inputBuffer += chunk;
    let newlineIndex = inputBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = inputBuffer.slice(0, newlineIndex).trim();
      inputBuffer = inputBuffer.slice(newlineIndex + 1);
      if (line === 'shutdown') shutdown('desktop request');
      newlineIndex = inputBuffer.indexOf('\n');
    }
  });
  process.stdin.on('end', () => shutdown('desktop supervisor closed'));
  process.stdin.on('error', () => shutdown('desktop supervisor pipe error'));
  process.stdin.resume();
}

export default app;
