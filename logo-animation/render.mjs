// Deterministic frame renderer for scene.html (Chrome DevTools Protocol + ffmpeg).
// usage:  node render.mjs stills     -> writes ./stills/*.png
//         node render.mjs video      -> writes ./logo-reveal.mp4 (1920x1080, 60fps, 8s)
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FFMPEG = path.join(ROOT, 'tools', 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');
const PAGE = 'file:///D:/The%20Logic%20Forge/logo-animation/scene.html?capture=1';
const PORT = 9333;
const W = 1920;
const H = 1080;
const FPS = 60;
const DUR = 8;
const MODE = process.argv[2] || 'stills';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = (e) => reject(new Error('CDP socket error: ' + (e.message || 'unknown')));
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* the socket is already gone */
    }
  }
}

async function waitForBrowser() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* not listening yet; keep polling until the deadline */
    }
    await sleep(250);
  }
  throw new Error('Chrome DevTools endpoint did not come up');
}

async function openSession(profileName, size = [W, H]) {
  const profile = path.join(ROOT, profileName);
  fs.rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--force-device-scale-factor=1',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      `--window-size=${size[0]},${size[1]}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const wsUrl = await waitForBrowser();
  const cdp = new CDP(wsUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: size[0],
    height: size[1],
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', { url: PAGE });

  for (let i = 0; i < 80; i++) {
    await sleep(150);
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: 'String(document.readyState) + "|" + (document.documentElement.dataset.ready || "")',
      returnByValue: true,
    });
    if (result.value === 'complete|1') break;
  }
  return { cdp, chrome };
}

async function shoot(cdp, t, format = 'png', quality = 90) {
  await cdp.send('Runtime.evaluate', { expression: `window.__renderFrame(${t})`, returnByValue: true });
  const { data } = await cdp.send('Page.captureScreenshot', {
    format,
    quality: format === 'jpeg' ? quality : undefined,
    captureBeyondViewport: false,
    optimizeForSpeed: true,
  });
  return Buffer.from(data, 'base64');
}

async function stills(
  ext = 'png',
  size = [W, H],
  times = [0, 0.7, 1.4, 2.1, 2.8, 3.6, 4.3, 5.0, 5.6, 6.2, 6.9, 7.6, 7.95],
) {
  const { cdp, chrome } = await openSession('profile-stills', size);
  const dir = path.join(ROOT, 'stills');
  fs.mkdirSync(dir, { recursive: true });
  for (const t of times) {
    const buf = await shoot(cdp, t, ext === 'jpg' ? 'jpeg' : 'png', 88);
    fs.writeFileSync(path.join(dir, `t${t.toFixed(2)}.${ext}`), buf);
    console.log('still', t, buf.length);
  }
  cdp.close();
  chrome.kill();
}

async function video() {
  const out = path.join(ROOT, 'logo-reveal.mp4');
  const ff = spawn(
    FFMPEG,
    [
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(FPS),
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '16',
      '-pix_fmt',
      'yuv420p',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      '-movflags',
      '+faststart',
      '-r',
      String(FPS),
      out,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let ffErr = '';
  ff.stderr.on('data', (d) => {
    ffErr += d.toString();
  });
  const ffDone = new Promise((resolve, reject) => {
    ff.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error('ffmpeg exit ' + code + '\n' + ffErr.slice(-4000))),
    );
  });

  const { cdp, chrome } = await openSession('profile-video');
  const total = DUR * FPS;
  for (let i = 0; i < total; i++) {
    const png = await shoot(cdp, i / FPS);
    if (!ff.stdin.write(png)) await once(ff.stdin, 'drain');
    if (i % 60 === 0) console.log('frame', i, '/', total);
  }
  ff.stdin.end();
  await ffDone;
  console.log('wrote', out, fs.statSync(out).size, 'bytes');
  cdp.close();
  chrome.kill();
}

if (MODE === 'video') await video();
else if (MODE === 'preview') await stills('jpg', [1280, 720]);
else await stills();
