# Android app

The Android build is a **thin native shell** around your own Personal Cloud server: the shell knows
how to reach the server, and everything you see (file browser, dashboard, Locker, Notepad, settings)
is the same React app the desktop and browser use. That means:

- one interface to maintain, with the same features on every platform;
- the Light / Dark / System switch, every theme preset and every accent colour work on the phone
  exactly as they do on the desktop;
- sign-in uses the same session cookie, because the shell loads the server's own origin (no
  cross-site cookie problems).

## What is in the repo

| Path | Purpose |
| --- | --- |
| `mobile/www/` | The connect screen that ships inside the app (bundled assets). |
| `capacitor.config.json` | App id, app name, web directory, in-app navigation allow-list. |
| `android/` | Generated Gradle project (Capacitor 9, `minSdk 26`, `compileSdk/targetSdk 37`). |

The generated `android/` tree is a normal Android project — open it in Android Studio, or build it
from the command line.

## Requirements

Building the APK needs tooling that is **not** part of this repository:

1. **JDK 21+** (Android Gradle Plugin 9 targets 21; JDK 25 works in this workspace).
2. **Android SDK** with platform 37 and build-tools, plus `ANDROID_HOME` pointing at it
   (Android Studio installs both). Note that API 37 ships as minor versions - the package to
   install is `platforms/android-37.0`, `platforms;android-37` does not exist.
3. A phone or emulator for the debug build (`adb` comes with the SDK).

This workspace already has the SDK under `%LOCALAPPDATA%\Android\Sdk`
(`platform-tools`, `build-tools`, `platforms/android-37.0`), and `android/local.properties`
points Gradle at it, so `npm run android:build` works from a plain terminal here.

## Build

```powershell
npm run android:sync     # copy mobile/www into android/app/src/main/assets/public
npm run android:open     # open the project in Android Studio
# or, once the SDK is installed:
npm run android:build    # gradlew.bat assembleDebug -> android/app/build/outputs/apk/debug
```

The debug APK lands in `android/app/build/outputs/apk/debug/app-debug.apk`. Install it with
`adb install -r <apk>`.

## First run on the phone

1. Start Personal Cloud on the PC and make it reachable - Tailscale Serve (`docs/TAILSCALE_SETUP.md`)
   for use outside your home network, or `http://<lan-ip>:3000` while you are on the same Wi-Fi (that
   needs `HOST=0.0.0.0` on the server, because the default `127.0.0.1` only listens to the PC itself).
2. Open the app, type the address - for example `https://my-pc.tailnet-name.ts.net` or
   `http://192.168.1.20:3000` - and press **Open my cloud**. A bare address is expanded for you:
   `my-pc.tailnet-name.ts.net` becomes `https`, `192.168.1.20:3000` becomes `http`, and a `:443`
   address stays `https`.
3. The app checks `<address>/api/health` before navigating. If nothing answers, the form comes back
   with the address still in it (plus **Open anyway** for the rare case where the check is wrong),
   so a typo never leaves the app stuck on a dead page. That check is a cross-origin request - it
   comes from the shell's own origin, `https://localhost` - so the server has to allow it, which
   `/api/health` does (see *Troubleshooting* below).
4. Sign in with the account created during desktop setup. The address is remembered, so later
   launches go straight to the app.

## Where the address is stored, and how to change it

`window.localStorage['pc.android.server']` inside the app's WebView (origin `https://localhost`).
There are two ways to change it:

- **From inside the app**: Settings → *Phone app server* → **Change address**. That section only
  appears in the Android build (it is detected through the `PersonalCloudShell` user agent) and it
  returns to the connect screen with `?change=1`, which keeps the current address in the field for
  editing. Pick a different server and sign in again - sessions belong to the server you were on.
- **From Android itself**: Settings → Apps → Personal Cloud → Storage → *Clear storage*, then enter
  the new address on the next launch.

`web/src/lib/shell.js` holds the small amount of shell knowledge the React app needs (user-agent
marker, shell origin, and the `?change=1` navigation), so no page hard-codes it.

## Which hosts may stay inside the app

`capacitor.config.json` → `server.allowNavigation` is `["*"]`: any address you type stays inside the
app, which is what makes LAN IPs, MagicDNS names, `*.ts.net` and custom hostnames all work.
`server.cleartext` is `true` as well, so plain `http://` servers are usable (`cap sync` writes the
matching `network_security_config.xml` and manifest reference). Tighten the list here if you only
ever serve Personal Cloud from one hostname.

## Back button, camera cutout and gesture bar

The shell is a single activity, so Android's Back gesture used to close the whole app from any
page. `MainActivity` now registers an `OnBackPressedCallback` and asks the page what Back means
before it decides anything:

| Answer from the page | What happens |
| --- | --- |
| `handled` | The page closed the navigation drawer, closed an open dialog or menu, or opened the previous page. The app stays open. |
| `exit` | The page is the first one of the session (nothing left to go back to). The app closes. |
| `fallback` | The page has no handler installed - the bundled connect screen - so the WebView's own history decides, and if that is empty the app closes. |

The page side lives in `web/src/lib/shell.js` (`installAndroidBack`, `closeTopOverlay`,
`canGoBackInApp`) and is wired up once, in `web/src/components/AppShell.jsx`. Order of precedence
is drawer, then dialog or menu, then the previous page. Whether a previous page exists is read from
`history.state.idx`, the entry index React Router keeps, so the app only ever navigates back inside
itself - it never walks out to a page it did not open. There is no Capacitor plugin involved: the
native side reaches the hook with `WebView.evaluateJavascript`, which works on the server's own
origin as well as on the bundled screen.

The activity runs edge-to-edge (`EdgeToEdge.enable`), so the WebView paints under the status bar,
the camera cutout and the gesture bar. Both entry points (`web/index.html` and
`mobile/www/index.html`) therefore set `viewport-fit=cover`, and `web/src/mobile.css` - loaded last,
after `theme.css` and `perf.css` - spends the insets reported by `env(safe-area-inset-*)`:

- the navigation drawer is pushed below the top inset and shortened by the bottom one, so the brand,
  the close button and the last navigation item are never under the camera or the gesture bar;
- the sticky app bar adds the top inset on every phone layout, not only below 640px wide.

Every value is written as `base + inset`, so the arithmetic collapses to the numbers the theme
already used on hardware without a cutout.


**"No answer from `<address>` yet" although the same address opens in Chrome on the phone.**
The connect screen checks `<address>/api/health` from the app's own origin (`https://localhost`),
which makes it a cross-origin request. Chromium then enforces `Cross-Origin-Resource-Policy` on the
response, and helmet's default of `same-origin` rejects it - so the shell reports "no answer" for a
server that is perfectly healthy. `/api/health` therefore sets `Cross-Origin-Resource-Policy:
cross-origin` and `Access-Control-Allow-Origin: *` (it exposes only the app name, version and
clock). Seeing this message with a correct address means the server in front of the phone is older
than that change: update Personal Cloud, restart it, and press **Open my cloud** again. **Open
anyway** skips the check entirely and remembers the address, so it is not asked about again.

**Open anyway**: tapping it not only opens the app, it also remembers that this address works from
this phone (`pc.android.verified`). From then on **Open my cloud** - and the automatic start-up
connection - open that address directly instead of failing the check first, so an older server can
still be used without tapping through the warning every time. Changing the address, or tapping
*Clear this address*, forgets it.

**"Webpage not available - net::ERR_NAME_NOT_RESOLVED" for a `*.ts.net` address.**
`my-pc.tailnet-name.ts.net` is a MagicDNS name and has **no public DNS record** (8.8.8.8 and 1.1.1.1
both answer NXDOMAIN), so only the DNS server Tailscale installs can resolve it. Chrome and the app
can therefore disagree about the same address. Check, in this order:

1. The Tailscale app on the phone says **Connected** (VPN key in the status bar). Toggle it off and on
   if it already looks connected.
2. Open Personal Cloud **after** Tailscale is up. If the app was already running, force-stop it
   (Settings -> Apps -> Personal Cloud -> *Force stop*) and start it again: a process that started
   before the VPN has no resolver or route for the tailnet. Rebooting the phone clears the same state.
3. Android Settings -> Network & internet -> **Private DNS** must stay on **Automatic**. A fixed
   DNS-over-TLS hostname takes lookups around the VPN, which breaks every `*.ts.net` name.
4. In the Tailscale app menu, **Use Tailscale DNS settings** must be on, and MagicDNS has to be
   enabled for the tailnet (Tailscale admin console -> DNS).

A quick way to tell this case apart from a broken app network: type `https://example.com` on the
connect screen. A public name that loads proves the WebView has a working resolver and that only
`*.ts.net` lookups are going around the VPN; if that address fails as well, the app itself has no
network at all.

The connect screen prints the reason under the error (`Check failed after N ms ...; the phone says it
is online`), which is how this case is told apart from the `/api/health` header problem above; a
`.ts.net` address adds the Tailscale hint there as well. The same Wi-Fi fallback, `http://<lan-ip>:3000`,
only works when the server listens beyond localhost: set `HOST=0.0.0.0` (see `docs/TAILSCALE_SETUP.md`)
and allow port 3000 through Windows Firewall.

### Connect by Tailscale IP (no name lookup at all)

When MagicDNS will not resolve inside the app, a raw TCP forward gets the phone in without touching
DNS, certificates or the Windows Firewall, because Tailscale answers on its own interface:

```powershell
tailscale serve --bg --tcp=3000 tcp://127.0.0.1:3000
tailscale ip -4                      # prints the PC's own tailnet address, e.g. 100.76.201.24
```

Then use `http://100.76.201.24:3000` on the connect screen: the port is not 443, so the shell keeps
`http://` and the app's cleartext setting allows it. The server keeps listening on `127.0.0.1` only,
nothing is exposed to the internet or to the LAN, and no header is rewritten, so origin checks and the
login cookie behave exactly as they do through `tailscale serve --https`. It stays off again with
`tailscale serve --tcp=3000 off`. Keep using the HTTPS name when a browser is what opens the app -
this address is a fallback for the app only.

## Theme on Android

Nothing extra to wire up. The server serves the same `web/dist` bundle as the desktop app, so the
top-bar sun/moon button and Settings → Appearance → *Light or dark* work identically. `System`
follows the phone's dark-mode setting through `prefers-color-scheme`, and the connect screen itself
also follows the phone (it has its own two-tone stylesheet, because it has to render before the
server is known).
