import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');

/**
 * Verify that a packaged Personal Cloud build carries the desktop fixes.
 *
 *   npm run verify:bundle
 *   node scripts/verify-bundle.mjs release\win-unpacked\resources
 *
 * Any extracted `resources` folder works, for example an installer unpacked
 * with 7-Zip: 7z x Personal-Cloud-Setup-<version>-x64.exe -o_verify
 */
const resources = process.argv[2];
if (!resources) {
  console.error('Usage: node scripts/verify-bundle.mjs <resources folder>');
  process.exit(2);
}

const asarPath = path.join(resources, 'app.asar');
const unpacked = path.join(resources, 'app.asar.unpacked');
const entries = new Set(asar.listPackage(asarPath).map((entry) => entry.replace(/^[\\/]+/, '').replace(/\\/g, '/')));

function read(relative) {
  const key = relative.replace(/\\/g, '/');
  const onDisk = path.join(unpacked, key);
  if (fs.existsSync(onDisk)) return fs.readFileSync(onDisk, 'utf8');
  return asar.extractFile(asarPath, key).toString('utf8');
}

const results = [];
const check = (label, actual, expected = true) => {
  results.push(`${actual === expected ? 'PASS' : 'FAIL'}  ${label}  [${actual}]`);
};

const isManager = entries.has('manager-desktop/main.js');
const isDesktop = entries.has('electron/main.js');
check('the bundle is one of the two desktop apps', isDesktop || isManager);
check('controller/config.js is packaged', entries.has('controller/config.js'));
check('controller client is packaged', entries.has('electron/controller-client.js'));
check('the dead preload bridge is gone', entries.has('electron/preload.js'), false);

const pkg = JSON.parse(read('package.json'));
check('package.json carries a version', typeof pkg.version === 'string' && pkg.version.length > 0);

const controllerConfig = read('controller/config.js');
check('controller resolves the version at runtime', controllerConfig.includes('readControllerVersion()'));
check('controller accepts PERSONAL_CLOUD_VERSION', controllerConfig.includes('process.env.PERSONAL_CLOUD_VERSION'));
check(
  'controller forwards APP_VERSION to the backend',
  read('controller/backend.js').includes('APP_VERSION: CONTROLLER_VERSION'),
);
check(
  'the controller client forwards the version',
  read('electron/controller-client.js').includes('env.PERSONAL_CLOUD_VERSION = version'),
);

if (isDesktop) {
  check('server/config.js is packaged', entries.has('server/config.js'));
  const serverConfig = read('server/config.js');
  check('server resolves the version at runtime', serverConfig.includes('readAppVersion()'));
  check('server no longer hardcodes 1.0.0', serverConfig.includes("version: '1.0.0'"), false);
  check('server reads APP_VERSION from the environment', serverConfig.includes('process.env.APP_VERSION'));

  const main = read('electron/main.js');
  check('main passes app.getVersion() to the controller', main.includes('version: () => app.getVersion()'));
  check('tray refresh tolerates a destroyed tray', main.includes('tray.isDestroyed()'));
  check('a crashed renderer window is rebuilt', main.includes('mainWindow.destroy();'));
  check('the startup shortcut is reconciled on launch', main.includes('reconcileStartupPreference();'));
}

if (isManager) {
  const main = read('manager-desktop/main.js');
  check('manager passes app.getVersion() to the controller', main.includes('version: appVersion'));
  check(
    'manager reads the packaged version from Electron',
    main.includes('if (app.isPackaged) return app.getVersion();'),
  );
  check('manager window is the packaged main entry', pkg.main === 'manager-desktop/main.js');
}

console.log(`Resources: ${resources}`);
console.log(`App:       ${isManager ? 'Personal Cloud Server Manager' : 'Personal Cloud'} ${pkg.version}`);
console.log(results.join('\n'));
process.exitCode = results.some((line) => line.startsWith('FAIL')) ? 1 : 0;
