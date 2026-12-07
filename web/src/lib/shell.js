/*
 * Android shell helpers.
 *
 * The phone build is a thin wrapper around your own server: mobile/www/index.html
 * asks for the server address and then loads that server's own origin, so the app
 * you see on the phone is this same bundle. The connect screen - and the address it
 * remembers - therefore live at the shell's origin (https://localhost), which this
 * page cannot read. Everything the web app needs to point the shell somewhere else
 * is collected here.
 */

/** Marker appended to the WebView user agent (capacitor.config.json -> android.appendUserAgent). */
export const SHELL_USER_AGENT = 'PersonalCloudShell';

/** Origin the bundled connect screen is served from (server.androidScheme + hostname). */
export const SHELL_ORIGIN = 'https://localhost';

/** Path of the bundled connect screen inside the app. */
export const SHELL_CONNECT_PATH = '/index.html';

/** True only while this page runs inside the Android app's WebView. */
export function isAndroidShell() {
  if (typeof navigator === 'undefined') return false;
  return String(navigator.userAgent || '').includes(SHELL_USER_AGENT);
}

/** The server this page was loaded from, e.g. https://my-pc.tailnet-name.ts.net */
export function connectedServer() {
  if (typeof window === 'undefined') return '';
  return window.location.origin;
}

/**
 * Sends the WebView back to the bundled connect screen. `?change=1` keeps the saved
 * address in the field so it can be edited instead of retyped.
 */
export function openServerPicker() {
  if (typeof window === 'undefined') return;
  window.location.assign(`${SHELL_ORIGIN}${SHELL_CONNECT_PATH}?change=1`);
}

/** Global the native Back handler calls; MainActivity.java runs it by name. */
export const ANDROID_BACK_HOOK = 'pcHandleAndroidBack';

/**
 * Hands the phone's hardware Back button to this page.
 *
 * `MainActivity` registers an `OnBackPressedCallback` and, on every press, evaluates
 * `window.pcHandleAndroidBack()` inside the page. Answering `'handled'` keeps the app
 * open (the handler navigated or closed something); any other answer means there was
 * nothing left to go back to, so the shell closes the app. A plain global is used
 * because the native side reaches it with `WebView.evaluateJavascript` - which needs
 * no Capacitor plugin and works on the server's own origin.
 *
 * Returns an uninstall function, so an effect can drop the hook when it unmounts.
 */
export function installAndroidBack(handler) {
  if (typeof window === 'undefined') return () => {};
  const hook = () => {
    try {
      return handler();
    } catch {
      // A throwing handler must not trap the user: let the shell close the app.
      return 'exit';
    }
  };
  window[ANDROID_BACK_HOOK] = hook;
  return () => {
    if (window[ANDROID_BACK_HOOK] === hook) delete window[ANDROID_BACK_HOOK];
  };
}

/**
 * Closes an open dialog or dropdown the way the Escape key does, and reports whether
 * something was open. Dialogs (`Modal`) and menus listen for Escape on `document`, so
 * one dispatched event closes whichever one is on top without knowing which it is.
 */
export function closeTopOverlay() {
  if (typeof document === 'undefined') return false;
  if (!document.querySelector('.modal-backdrop, .menu__panel')) return false;
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return true;
}

/**
 * True while the app itself has a page to step back to. React Router keeps the index
 * of the current entry in `history.state.idx` (0 for the first page of the session),
 * so anything above 0 means `navigate(-1)` stays inside the app.
 */
export function canGoBackInApp() {
  if (typeof window === 'undefined') return false;
  const index = Number(window.history.state?.idx);
  return Number.isFinite(index) && index > 0;
}
