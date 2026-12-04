/**
 * Tiny stand-in for the Personal Cloud backend used by controller-smoke.mjs.
 *
 * It answers GET /api/health with the exact payload shape the controller
 * validates (`app: 'Personal Cloud'`) and exits on the stdin "shutdown"
 * command, so the controller's start/stop/restart/crash-recovery paths can be
 * exercised without touching the real database or port 3000.
 */
import http from 'node:http';

const port = Number(process.env.PORT || 3000);
const startedAt = new Date().toISOString();

const healthBody = () =>
  JSON.stringify({ app: 'Personal Cloud', version: 'smoke', ok: true, startedAt, pid: process.pid });

const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(healthBody());
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"ok":false}');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`fake backend listening on 127.0.0.1:${port} (PID ${process.pid})`);
});

process.stdin.on('data', (chunk) => {
  if (String(chunk).includes('shutdown')) {
    console.log('fake backend received shutdown');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  }
});

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
