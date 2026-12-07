/**
 * Writes a Brotli and a gzip twin next to every text asset in the web build.
 *
 * The server (server/lib/precompressed.js) then serves the copy the browser
 * says it accepts, so the first paint downloads ~80% fewer bytes than the raw
 * files - which is what makes the app open quickly over the tailnet or a phone
 * connection. Runs as npm's `postbuild`, so `npm run build`, `npm run desktop`
 * and `npm run dist` all produce compressed output.
 *
 * Usage: node scripts/precompress.mjs [distDir]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_DIR = path.resolve(process.argv[2] || process.env.DIST_DIR || 'web/dist');
// Only text: images, video and archives are already compressed.
const EXTENSIONS = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.xml', '.txt', '.webmanifest']);
// Below this a compressed twin is bigger than the file it replaces.
const MIN_BYTES = 512;

const BROTLI_OPTIONS = {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: 0,
  },
};

async function walk(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** True when a twin already exists and is not older than its source. */
async function isFresh(source, twin) {
  try {
    const [sourceStats, twinStats] = await Promise.all([fs.stat(source), fs.stat(twin)]);
    return twinStats.mtimeMs >= sourceStats.mtimeMs;
  } catch {
    return false;
  }
}

async function compressFile(file) {
  if (!EXTENSIONS.has(path.extname(file).toLowerCase())) return null;

  const source = await fs.readFile(file);
  if (source.length < MIN_BYTES) return null;

  const fresh = await Promise.all([isFresh(file, `${file}.br`), isFresh(file, `${file}.gz`)]);
  if (fresh[0] && fresh[1]) return null;

  if (!fresh[0]) {
    const options = {
      params: {
        ...BROTLI_OPTIONS.params,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    };
    await fs.writeFile(`${file}.br`, zlib.brotliCompressSync(source, options));
  }
  if (!fresh[1]) {
    await fs.writeFile(`${file}.gz`, zlib.gzipSync(source, { level: 9 }));
  }

  const [brotli, gzip] = await Promise.all([
    fs
      .stat(`${file}.br`)
      .then((stats) => stats.size)
      .catch(() => 0),
    fs
      .stat(`${file}.gz`)
      .then((stats) => stats.size)
      .catch(() => 0),
  ]);

  return { file: path.relative(DIST_DIR, file), raw: source.length, brotli, gzip };
}

async function main() {
  try {
    await fs.access(DIST_DIR);
  } catch {
    console.log(`precompress: ${DIST_DIR} does not exist yet, nothing to do.`);
    return;
  }

  const files = await walk(DIST_DIR);
  const results = [];
  for (const file of files) {
    const result = await compressFile(file);
    if (result) results.push(result);
  }

  if (!results.length) {
    console.log('precompress: every text asset is already up to date.');
    return;
  }

  const raw = results.reduce((total, item) => total + item.raw, 0);
  const brotli = results.reduce((total, item) => total + item.brotli, 0);
  const gzip = results.reduce((total, item) => total + item.gzip, 0);

  for (const item of results) {
    console.log(
      `  ${item.file.padEnd(34)} ${formatBytes(item.raw).padStart(9)} -> ` +
        `br ${formatBytes(item.brotli).padStart(9)}  gz ${formatBytes(item.gzip).padStart(9)}`,
    );
  }
  console.log(
    `precompress: ${results.length} file(s), ${formatBytes(raw)} raw -> ` +
      `${formatBytes(brotli)} brotli (${Math.round((1 - brotli / raw) * 100)}% smaller) ` +
      `/ ${formatBytes(gzip)} gzip`,
  );
}

main().catch((error) => {
  console.error(`precompress failed: ${error.message}`);
  process.exitCode = 1;
});
