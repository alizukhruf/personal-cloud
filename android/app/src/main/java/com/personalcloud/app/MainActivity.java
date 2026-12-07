package com.personalcloud.app;

import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

/**
 * The Android shell.
 *
 * <p>{@link BridgeActivity} never looks at the system Back gesture, so a press closed the whole app
 * from any page. The interface behind the WebView is the real app, so the page gets the first say
 * through a small hook (web/src/lib/shell.js -> window.pcHandleAndroidBack):
 *
 * <ul>
 *   <li>{@code handled} - the page closed the drawer or an open dialog, or opened the previous page.
 *   <li>{@code exit} - the page is the first one of the session, so the app closes.
 *   <li>{@code fallback} - the hook is not installed (the bundled connect screen), so the WebView's
 *       own history decides; when that is empty as well, the app closes.
 * </ul>
 */
public class MainActivity extends BridgeActivity {

    /**
     * Runs in the page and returns one of the three answers above. A hook that throws counts as
     * {@code fallback}: a broken script must not trap the user inside the app.
     */
    private static final String BACK_JS =
        "(function () {"
            + "  try {"
            + "    if (typeof window.pcHandleAndroidBack === 'function') {"
            + "      return String(window.pcHandleAndroidBack());"
            + "    }"
            + "  } catch (error) {"
            + "    return 'fallback';"
            + "  }"
            + "  return 'fallback';"
            + "})()";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                handleBack();
            }
        });
    }

    /**
     * Asks the page what Back means here, then falls back to the WebView history and finally to
     * closing the app. The answer arrives on the UI thread, and the WebView is only touched from
     * there.
     */
    private void handleBack() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            finish();
            return;
        }

        webView.evaluateJavascript(BACK_JS, answer -> {
            if (answer != null && answer.contains("handled")) {
                return;
            }
            if (answer != null && answer.contains("fallback") && webView.canGoBack()) {
                webView.goBack();
                return;
            }
            finish();
        });
    }
}
