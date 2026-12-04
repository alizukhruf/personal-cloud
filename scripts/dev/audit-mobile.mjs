// Temporary audit harness: signed-in mobile screenshots over CDP.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import jwt from 'jsonwebtoken';

const OUT = 'd:\\pc-audit';
const DB = 'D:\\MyCloudStorage\\data\\cloud.db';
const SECRET = fs.readFileSync('D:\\MyCloudStorage\\data\\.jwt-secret', 'utf8').trim();
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
fs.mkdirSync(OUT, { recursive: true });

const db = new DatabaseSync(DB);
const user = db.prepare('SELECT id, username FROM users ORDER BY id LIMIT 1').get();
if (!user) throw new Error('no user');
const sid = crypto.randomUUID();
const now = new Date().toISOString();
db.prepare(
  'INSERT INTO sessions (id, user_id, ip, user_agent, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
).run(sid, user.id, '127.0.0.1', 'mobile-audit', now, now);
const token = jwt.sign({ sub: user.id, sid }, SECRET, { expiresIn: '1h' });

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--remote-debugging-port=9333',
    `--user-data-dir=${path.join(OUT, 'profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--disable-gpu',
    '--force-device-scale-factor=1',
    'about:blank',
  ],
  { stdio: 'ignore', detached: false },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targetUrl() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await fetch('http://127.0.0.1:9333/json/list').then((r) => r.json());
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* still booting */
    }
    await sleep(250);
  }
  throw new Error('devtools not reachable');
}

const ws = new WebSocket(await targetUrl());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let seq = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error.message}`));
    else resolve(msg.result);
  } else if (msg.method) {
    events.push(msg);
  }
});

function send(method, params = {}) {
  const id = (seq += 1);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 20000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.setCookie', {
  name: 'mpc_session',
  value: token,
  domain: '127.0.0.1',
  path: '/',
  httpOnly: true,
});

const shots = JSON.parse(fs.readFileSync(process.env.SHOTS_FILE || path.join(OUT, 'shots.json'), 'utf8'));

for (const shot of shots) {
  const {
    name,
    url,
    width,
    height,
    wait = 1500,
    scroll = 0,
    action = '',
    actionWait = 700,
    guest = false,
    full = false,
    probe = '',
  } = shot;
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: true,
    screenWidth: width,
    screenHeight: height,
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (guest) {
    await send('Network.clearBrowserCookies');
  }
  await send('Page.navigate', { url: `http://127.0.0.1:3000${url}` });
  await sleep(wait);
  if (guest) {
    await send('Network.setCookie', {
      name: 'mpc_session',
      value: token,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
    });
  }
  if (action) {
    await send('Runtime.evaluate', { expression: action, awaitPromise: true });
    await sleep(actionWait);
  }
  if (scroll) {
    await send('Runtime.evaluate', {
      expression: `window.scrollTo(0, ${scroll}); document.querySelector('.app-scroll')?.scrollTo(0, ${scroll});`,
    });
    await sleep(400);
  }
  const metrics = await send('Runtime.evaluate', {
    expression: `(() => {
      const vw = window.innerWidth;
      const wide = [...document.querySelectorAll('body *')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > vw + 1 || r.left < -1);
        })
        .slice(0, 12)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 3).join('.') : el.tagName) +
            ' [' + Math.round(r.left) + ',' + Math.round(r.right) + ']';
        });
      const hero = document.querySelector('.dash-hero__visual');
      const heroRect = hero ? hero.getBoundingClientRect() : null;
      const bar = document.querySelector('.topbar');
      const barRect = bar ? bar.getBoundingClientRect() : null;
      return JSON.stringify({
        vw,
        vh: window.innerHeight,
        docScrollW: document.documentElement.scrollWidth,
        docScrollH: document.documentElement.scrollHeight,
        bodyScrollW: document.body.scrollWidth,
        topbarBg: bar ? getComputedStyle(bar).backgroundColor : 'none',
        topbarPos: bar ? getComputedStyle(bar).position + ' ' + Math.round(barRect.top) + 'x' + Math.round(barRect.height) : 'none',
        heroDisplay: hero ? getComputedStyle(hero).display : 'none',
        heroRect: heroRect ? [Math.round(heroRect.width), Math.round(heroRect.height)] : null,
        wide,
      });
    })()`,
    returnByValue: true,
  });
  const metricsData = JSON.parse(metrics.result.value);
  if (probe) {
    const probed = await send('Runtime.evaluate', { expression: probe, awaitPromise: true, returnByValue: true });
    fs.writeFileSync(
      path.join(OUT, `${name}.probe.json`),
      JSON.stringify(probed.result?.value ?? probed, null, 2),
      'utf8',
    );
  }
  let clip;
  if (full) {
    const layout = await send('Page.getLayoutMetrics');
    const contentHeight = Math.min(4000, Math.ceil(layout.cssContentSize.height));
    clip = { x: 0, y: 0, width, height: contentHeight, scale: 1 };
  }
  const data = await send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: full,
    clip,
  });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data.data, 'base64'));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(metricsData, null, 2), 'utf8');
}

const errors = events
  .filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded')
  .map((e) => JSON.stringify(e.params).slice(0, 400));
fs.writeFileSync(path.join(OUT, 'console.txt'), errors.join('\n'), 'utf8');

ws.close();
chrome.kill();
setTimeout(() => process.exit(0), 300);
