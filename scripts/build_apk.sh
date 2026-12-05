#!/bin/bash
set -e

PROJECT_ROOT="$(pwd)"

# The Android client must talk to the real RARE backend. Without an injected
# URL the WebView falls back to the virtual `rare.local` origin and every API
# call fails, so the build refuses to produce an APK that cannot reach a server.
RARE_BACKEND_URL="${RARE_BACKEND_URL:-https://rareproject.vercel.app}"
if [ -z "$RARE_BACKEND_URL" ]; then
  echo "ERROR: RARE_BACKEND_URL is empty; refusing to build an APK with no backend." >&2
  exit 1
fi
case "$RARE_BACKEND_URL" in
  http://localhost*|http://127.0.0.1*|*localhost:*)
    echo "ERROR: RARE_BACKEND_URL points at localhost ($RARE_BACKEND_URL); a shipped APK must use the deployed backend." >&2
    exit 1
    ;;
esac
echo "=== Backend for this APK: $RARE_BACKEND_URL ==="

# Version identity. Android refuses to install an update whose versionCode is
# not strictly greater than the installed one, so a hardcoded 1 makes every
# future release uninstallable over the last. Both values are overridable and
# default to a monotonically increasing value derived from the build date
# (YYMMDDnn), which is always greater than any previous calendar day.
APP_VERSION_NAME="${RARE_APP_VERSION_NAME:-1.5.0}"
if [ -n "$RARE_APP_VERSION_CODE" ]; then
  APP_VERSION_CODE="$RARE_APP_VERSION_CODE"
else
  APP_VERSION_CODE="$(date -u +%y%m%d)01"
fi
case "$APP_VERSION_CODE" in
  ''|*[!0-9]*)
    echo "ERROR: RARE_APP_VERSION_CODE must be a positive integer, got '$APP_VERSION_CODE'." >&2
    exit 1
    ;;
esac
if [ "$APP_VERSION_CODE" -lt 1 ]; then
  echo "ERROR: RARE_APP_VERSION_CODE must be >= 1, got $APP_VERSION_CODE." >&2
  exit 1
fi
echo "=== Version: ${APP_VERSION_NAME} (versionCode ${APP_VERSION_CODE}) ==="

echo "=== [1/8] Building Web Production Assets with Vite ==="
npm run build:web

# Inject the backend URL into the packaged index.html so the WebView knows which
# server to call before any JavaScript runs.
if [ -f "dist/index.html" ]; then
  python3 - "$RARE_BACKEND_URL" <<'PY'
import sys, pathlib
url = sys.argv[1]
p = pathlib.Path("dist/index.html")
html = p.read_text(encoding="utf-8")
inject = f'<script>window.__RARE_BACKEND_URL__ = {url!r};</script>'
if "__RARE_BACKEND_URL__" not in html:
    html = html.replace("</head>", f"  {inject}\n  </head>", 1)
    p.write_text(html, encoding="utf-8")
    print(f"Injected backend URL into dist/index.html: {url}")
else:
    print("Backend URL already present in dist/index.html")
PY
fi

BUILD_DIR="/tmp/android_apk_build"
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/src/com/rare/ai/intelligence"
mkdir -p "$BUILD_DIR/bin/classes"
mkdir -p "$BUILD_DIR/res/values"
mkdir -p "$BUILD_DIR/res/xml"
mkdir -p "$BUILD_DIR/res/mipmap-mdpi"
mkdir -p "$BUILD_DIR/res/mipmap-hdpi"
mkdir -p "$BUILD_DIR/res/mipmap-xhdpi"
mkdir -p "$BUILD_DIR/res/mipmap-xxhdpi"
mkdir -p "$BUILD_DIR/res/mipmap-xxxhdpi"
mkdir -p "$BUILD_DIR/assets/www"

# 2. Copy web assets to assets/www
echo "=== [2/8] Packaging Web Application Bundle ==="
cp -r dist/* "$BUILD_DIR/assets/www/"
rm -f "$BUILD_DIR/assets/www/"*.apk

# 3. Bundle Offline Knowledge Corpus & Assets
echo "=== [3/8] Packaging Knowledge Corpus and Assets ==="
python3 scripts/prepare_apk_assets.py "$BUILD_DIR/assets"

# 4. App Launcher Icons
echo "=== [4/8] Installing High-Density Launcher Icons ==="
cp public/pwa-192x192.png "$BUILD_DIR/res/mipmap-mdpi/ic_launcher.png"
cp public/pwa-192x192.png "$BUILD_DIR/res/mipmap-hdpi/ic_launcher.png"
cp public/pwa-192x192.png "$BUILD_DIR/res/mipmap-xhdpi/ic_launcher.png"
cp public/pwa-512x512.png "$BUILD_DIR/res/mipmap-xxhdpi/ic_launcher.png"
cp public/pwa-512x512.png "$BUILD_DIR/res/mipmap-xxxhdpi/ic_launcher.png"

# 5. Strings & XML
cat << 'EOF' > "$BUILD_DIR/res/values/strings.xml"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">RARE</string>
    <string name="accessibility_summary">Lets RARE read the screen and perform taps, typing and navigation on your behalf.</string>
    <string name="accessibility_description">RARE uses this service to operate the phone for you: it reads the current screen, taps controls, types text, scrolls and opens apps. It never reads password fields, and it only acts when you ask it to. You can turn it off at any time in Settings.</string>
</resources>
EOF

# Device-control layer sources. These are real, reviewable Java files under
# android/device/ rather than heredocs, so the accessibility service, the
# notification listener, the overlay and the bridge can be audited in the repo.
cp android/device/*.java "$BUILD_DIR/src/com/rare/ai/intelligence/"
cp android/device/res/xml/rare_accessibility_service.xml "$BUILD_DIR/res/xml/"

# -----------------------------------------------------------------------------
# Optional offline hotword engine: Vosk (Apache-2.0) + JNA (Apache-2.0).
#
# The Vosk AAR ships the Java bindings (classes.jar) and the native libvosk.so
# for each ABI; JNA ships libjnidispatch.so, which Vosk's bindings load. Both are
# extracted here and packaged into the APK so the offline engine can run. The
# MODEL is NOT bundled — the user downloads it from inside the app.
# -----------------------------------------------------------------------------
echo "=== [3b/8] Bundling Vosk + JNA (offline hotword engine) ==="
VOSK_AAR="${VOSK_AAR:-}"
JNA_AAR="${JNA_AAR:-}"
VOSK_AAR_URL="https://repo1.maven.org/maven2/com/alphacephei/vosk-android/0.3.47/vosk-android-0.3.47.aar"
JNA_AAR_URL="https://repo1.maven.org/maven2/net/java/dev/jna/jna/5.14.0/jna-5.14.0.aar"
mkdir -p "$BUILD_DIR/libs" "$BUILD_DIR/lib"
if [ -z "$VOSK_AAR" ] || [ ! -f "$VOSK_AAR" ]; then
  VOSK_AAR="$BUILD_DIR/vosk-android.aar"
  curl -fsSL -o "$VOSK_AAR" "$VOSK_AAR_URL"
fi
if [ -z "$JNA_AAR" ] || [ ! -f "$JNA_AAR" ]; then
  JNA_AAR="$BUILD_DIR/jna.aar"
  curl -fsSL -o "$JNA_AAR" "$JNA_AAR_URL"
fi
# Extract the Java bindings and the native libraries from each AAR.
for aar in "$VOSK_AAR" "$JNA_AAR"; do
  tmp="$BUILD_DIR/$(basename "$aar" .aar)-x"
  rm -rf "$tmp"; mkdir -p "$tmp"
  unzip -q "$aar" -d "$tmp"
  if [ -f "$tmp/classes.jar" ]; then
    cp "$tmp/classes.jar" "$BUILD_DIR/libs/$(basename "$aar" .aar)-classes.jar"
  fi
  if [ -d "$tmp/jni" ]; then
    for abi in "$tmp"/jni/*; do
      [ -d "$abi" ] || continue
      abi_name="$(basename "$abi")"
      mkdir -p "$BUILD_DIR/lib/$abi_name"
      cp "$abi"/*.so "$BUILD_DIR/lib/$abi_name/" 2>/dev/null || true
    done
  fi
done
VOSK_CLASSPATH="$(ls "$BUILD_DIR"/libs/*.jar | tr '\n' ':' | sed 's/:$//')"
echo "Vosk/JNA classpath: $VOSK_CLASSPATH"
echo "Native ABIs: $(ls "$BUILD_DIR/lib" | tr '\n' ' ')"

# -----------------------------------------------------------------------------
# Distribution flavours.
#
#   PLAY_BUILD=0 (default) -> direct-distribution APK: includes the in-app
#                             updater (REQUEST_INSTALL_PACKAGES) and the
#                             AccessibilityService device-control layer.
#   PLAY_BUILD=1           -> Google Play build: the in-app self-updater and the
#                             AccessibilityService are EXCLUDED. RARE is a
#                             general device-automation assistant, not an
#                             accessibility tool, so shipping the accessibility
#                             service to Play would be a policy violation. The
#                             Java classes still compile; only the manifest
#                             declarations are removed, so the service can never
#                             be bound at runtime in the Play build.
#
# Both flavours keep: chat, research, documents, voice, wake word, notification
# listener, overlay and the foreground device service.
# -----------------------------------------------------------------------------
TARGET_SDK="${RARE_TARGET_SDK:-36}"
# set_flavour <0|1> — 1 = Google Play build.
set_flavour() {
  if [ "$1" = "1" ]; then
    INSTALL_PACKAGES_PERMISSION=""
    ACCESSIBILITY_SERVICE_DECL=""
  else
    INSTALL_PACKAGES_PERMISSION='    <!--
      Required for the in-app updater. Without this declaration the
      PackageInstaller session is created but the system refuses to commit it,
      so an in-app update silently fails. It also lets Android show the
      "Install unknown apps" toggle for RARE itself.
    -->
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />'
    ACCESSIBILITY_SERVICE_DECL='        <service
            android:name="com.rare.ai.intelligence.RareAccessibilityService"
            android:exported="true"
            android:label="@string/app_name"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/rare_accessibility_service" />
        </service>'
  fi
}
set_flavour "${PLAY_BUILD:-0}"
if [ "${PLAY_BUILD:-0}" = "1" ]; then
  echo "=== Flavour: Google Play (no self-updater, no AccessibilityService) ==="
else
  echo "=== Flavour: direct distribution (self-updater + AccessibilityService) ==="
fi

render_manifest() {
cat << EOF
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.rare.ai.intelligence"
    android:versionCode="${APP_VERSION_CODE}"
    android:versionName="${APP_VERSION_NAME}">

    <uses-sdk android:minSdkVersion="21" android:targetSdkVersion="${TARGET_SDK}" />

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
${INSTALL_PACKAGES_PERMISSION}
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
    <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
    <uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
    <!-- Device-control layer. SYSTEM_ALERT_WINDOW is the floating status pill;
         FOREGROUND_SERVICE keeps the device layer alive during a task;
         POST_NOTIFICATIONS lets the foreground service show its notice. -->
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:hardwareAccelerated="true"
        android:extractNativeLibs="true"
        android:usesCleartextTraffic="false">

        <activity
            android:name="com.rare.ai.intelligence.MainActivity"
            android:label="@string/app_name"
            android:configChanges="orientation|screenSize|keyboardHidden|screenLayout"
            android:windowSoftInputMode="adjustResize"
            android:theme="@android:style/Theme.NoTitleBar"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <!-- Device-control layer: accessibility service, notification listener,
             foreground service. All three are user-enabled from Settings; none
             is granted automatically. -->
${ACCESSIBILITY_SERVICE_DECL}

        <service
            android:name="com.rare.ai.intelligence.RareNotificationListener"
            android:exported="true"
            android:label="@string/app_name"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
            <intent-filter>
                <action android:name="android.service.notification.NotificationListenerService" />
            </intent-filter>
        </service>

        <service
            android:name="com.rare.ai.intelligence.RareDeviceService"
            android:exported="false"
            android:foregroundServiceType="specialUse" />

        <!-- Wake word ("Hey Rae"): a foreground service that keeps Android's own
             SpeechRecognizer listening in short cycles. It is user-started and
             user-stopped from the Assistant panel; it does not run when the app
             is force-stopped or the phone is locked. -->
        <service
            android:name="com.rare.ai.intelligence.RareWakeWordService"
            android:exported="false"
            android:foregroundServiceType="specialUse" />
    </application>
</manifest>
EOF
}
render_manifest > "$BUILD_DIR/AndroidManifest.xml"
cat << 'EOF' > "$BUILD_DIR/src/com/rare/ai/intelligence/MainActivity.java"
package com.rare.ai.intelligence;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.IntentSender;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import android.os.SystemClock;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String TAG = "RARE_APP";
    private static final String APP_SCHEME_HOST = "https://rare.local";
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final int SYSTEM_PERMISSIONS_REQUEST_CODE = 2001;
    private static final int INSTALL_SESSION_REQUEST_CODE = 3001;
    private static final String ACTION_INSTALL_RESULT = "com.rare.ai.intelligence.INSTALL_RESULT";

    private WebView mWebView;
    /** Exposed so the voice bridge can deliver async transcripts to the page. */
    static volatile WebView currentWebView;
    private FrameLayout mRootLayout;
    private LinearLayout mSplashLayout;
    private ProgressBar mProgressBar;
    private TextView mStatusText;
    private boolean mHasLoadedSuccessfully = false;
    private Handler mHandler = new Handler(Looper.getMainLooper());
    private ValueCallback<Uri[]> mFilePathCallback = null;
    private PermissionRequest mHeldPermissionRequest = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        Window window = getWindow();
        window.setFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED, WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.parseColor("#03040A"));
            window.setNavigationBarColor(Color.parseColor("#03040A"));
        }

        mRootLayout = new FrameLayout(this);
        mRootLayout.setBackgroundColor(Color.parseColor("#03040A"));

        setupWebView();
        // Expose the native package installer so an in-app update can actually be
        // applied. The web layer downloads and SHA-256-verifies the APK itself;
        // this bridge only streams the verified bytes into a PackageInstaller
        // session and hands control to Android's own confirmation dialog.
        mWebView.addJavascriptInterface(new InstallerBridge(), "RareInstaller");
        // Device-control bridge: screen reading, taps, typing, notifications,
        // overlay and the background service. Every call reports the real
        // result of the platform action, never an assumed one.
        mWebView.addJavascriptInterface(new DeviceBridge(this), "RareDevice");
        // On-device speech: Android's own recogniser and TTS, which work offline
        // when the device has an offline language pack.
        mWebView.addJavascriptInterface(new VoiceBridge(this), "RareVoice");
        // Wake-word bridge: start/stop the "Hey Rae" foreground service and read
        // its real state. It never reports listening unless the service runs.
        mWebView.addJavascriptInterface(new WakeWordBridge(this), "RareWake");
        currentWebView = mWebView;
        mRootLayout.addView(mWebView);

        setupSplashScreen();
        mRootLayout.addView(mSplashLayout);

        setContentView(mRootLayout);

        registerInstallResultReceiver();

        // Load entry point under virtual secure domain
        mWebView.loadUrl(APP_SCHEME_HOST + "/index.html");

        // Watchdog fallback: Reveal WebView after timeout if needed
        mHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                revealWebView();
            }
        }, 5000);
    }

    /**
     * JavaScript bridge for the in-app updater.
     *
     * The web layer has already downloaded the release and checked its SHA-256
     * against the published manifest. It then passes the verified bytes here.
     * This class only moves those bytes into a PackageInstaller session; it
     * never decides whether an update is legitimate.
     *
     * Note on Android's rules: a normal sideloaded app can NEVER install
     * silently. The session commit opens the system confirmation dialog and the
     * user must accept it. This bridge deliberately does not attempt to bypass
     * that.
     */
    private class InstallerBridge {
        /** True when this device/build allows RARE to request package installs. */
        @JavascriptInterface
        public boolean canInstall() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                return getPackageManager().canRequestPackageInstalls();
            }
            return true;
        }

        /** Version name/code of the build that is currently installed. */
        @JavascriptInterface
        public String installedVersionName() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public int installedVersionCode() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        /**
         * Open the system "Install unknown apps" screen for RARE so the user can
         * grant the one permission Android requires for self-updates.
         */
        @JavascriptInterface
        public void openInstallPermissionSettings() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            try {
                Intent intent = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception e) {
                Log.e(TAG, "Unable to open install-permission settings", e);
            }
        }

        /**
         * Stream a base64-encoded, already-verified APK into an install session.
         * Runs off the UI thread; the commit is dispatched back to it.
         *
         * @return "started" on success, otherwise an error token the caller
         *         can surface verbatim instead of a generic failure.
         */
        @JavascriptInterface
        public String installVerifiedApk(final String base64Apk) {
            if (base64Apk == null || base64Apk.length() == 0) return "error:empty-payload";
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return "error:unsupported-sdk";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !getPackageManager().canRequestPackageInstalls()) {
                // Caller should route the user to openInstallPermissionSettings().
                return "error:install-permission-required";
            }

            new Thread(new Runnable() {
                @Override
                public void run() {
                    PackageInstaller.Session session = null;
                    try {
                        byte[] apk;
                        try {
                            apk = android.util.Base64.decode(base64Apk, android.util.Base64.DEFAULT);
                        } catch (IllegalArgumentException badEncoding) {
                            Log.e(TAG, "APK payload is not valid base64", badEncoding);
                            return;
                        }

                        PackageInstaller installer = getPackageManager().getPackageInstaller();
                        PackageInstaller.SessionParams params =
                                new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                        // Android 12+ requires an explicit byte count up front.
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            params.setAppPackageName(getPackageName());
                            params.setSize(apk.length);
                        }

                        int sessionId = installer.createSession(params);
                        session = installer.openSession(sessionId);
                        OutputStream out = session.openWrite("rare-update.apk", 0, apk.length);
                        try {
                            out.write(apk);
                            session.fsync(out);
                        } finally {
                            try { out.close(); } catch (IOException ignored) {}
                        }

                        Intent resultIntent = new Intent(ACTION_INSTALL_RESULT).setPackage(getPackageName());
                        PendingIntent pending = PendingIntent.getBroadcast(
                                MainActivity.this,
                                INSTALL_SESSION_REQUEST_CODE,
                                resultIntent,
                                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                        session.commit(pending.getIntentSender());
                        Log.i(TAG, "Install session " + sessionId + " committed (" + apk.length + " bytes)");
                    } catch (Exception e) {
                        Log.e(TAG, "Failed to stage the update for installation", e);
                    } finally {
                        if (session != null) {
                            try { session.close(); } catch (Exception ignored) {}
                        }
                    }
                }
            }).start();

            return "started";
        }
    }

    /** Registers the callback BroadcastReceiver used by the install session. */
    private void registerInstallResultReceiver() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        IntentFilter filter = new IntentFilter(ACTION_INSTALL_RESULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(mInstallResultReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(mInstallResultReceiver, filter);
        }
    }

    private final BroadcastReceiver mInstallResultReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!ACTION_INSTALL_RESULT.equals(intent.getAction())) return;
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            // Log the real status so adb logcat always shows the true outcome.
            if (status == PackageInstaller.STATUS_SUCCESS) {
                Log.i(TAG, "Update installed successfully");
            } else {
                Log.e(TAG, "Update install failed: status=" + status + " message=" + message);
            }
            // Tell the web layer so it can show the genuine result. Values are
            // JSON-escaped to keep the injected call well-formed.
            String safeMessage = message == null ? "" : message.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
            final String js = "window.dispatchEvent(new CustomEvent('rare:install-result',{detail:{ok:"
                    + (status == PackageInstaller.STATUS_SUCCESS ? "true" : "false")
                    + ",status:" + status + ",message:'" + safeMessage + "'}}));";
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    if (mWebView != null) mWebView.evaluateJavascript(js, null);
                }
            });
        }
    };

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try { unregisterReceiver(mInstallResultReceiver); } catch (IllegalArgumentException ignored) {}
        }
        super.onDestroy();
    }

    private void revealWebView() {
        if (!mHasLoadedSuccessfully) {
            mHasLoadedSuccessfully = true;
            if (mWebView != null && mSplashLayout != null) {
                mSplashLayout.setVisibility(View.GONE);
                mWebView.setVisibility(View.VISIBLE);
            }
        }
    }

    private void setupWebView() {
        mWebView = new WebView(this);
        mWebView.setBackgroundColor(Color.parseColor("#03040A"));
        mWebView.setVisibility(View.INVISIBLE);

        WebSettings settings = mWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setSupportZoom(false);

        mWebView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (mStatusText != null) {
                    mStatusText.setText("Initializing RARE Intelligence...");
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                revealWebView();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    WebResourceResponse resp = handleAssetIntercept(request.getUrl());
                    if (resp != null) return resp;
                }
                return super.shouldInterceptRequest(view, request);
            }

            @SuppressWarnings("deprecation")
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                if (url != null) {
                    WebResourceResponse resp = handleAssetIntercept(Uri.parse(url));
                    if (resp != null) return resp;
                }
                return super.shouldInterceptRequest(view, url);
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                revealWebView();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && (url.startsWith(APP_SCHEME_HOST) || url.startsWith("file:///android_asset/"))) {
                    return false;
                }
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(intent);
                    return true;
                } catch (Exception e) {
                    return false;
                }
            }
        });

        mWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                super.onProgressChanged(view, newProgress);
                if (mProgressBar != null) {
                    mProgressBar.setProgress(newProgress);
                }
                if (newProgress >= 80) {
                    revealWebView();
                }
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (mFilePathCallback != null) {
                    mFilePathCallback.onReceiveValue(null);
                    mFilePathCallback = null;
                }
                mFilePathCallback = filePathCallback;

                Intent chooserIntent = null;
                if (fileChooserParams != null) {
                    try {
                        chooserIntent = fileChooserParams.createIntent();
                    } catch (Exception ignored) {}
                }
                if (chooserIntent == null) {
                    chooserIntent = new Intent(Intent.ACTION_GET_CONTENT);
                    chooserIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    chooserIntent.setType("*/*");
                }
                try {
                    startActivityForResult(chooserIntent, FILE_CHOOSER_REQUEST_CODE);
                    return true;
                } catch (Exception e) {
                    Log.e(TAG, "Cannot start system file chooser", e);
                    if (mFilePathCallback != null) {
                        mFilePathCallback.onReceiveValue(null);
                        mFilePathCallback = null;
                    }
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;

                String[] resources = request.getResources();
                List<String> neededSysPerms = new ArrayList<String>();

                for (String r : resources) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
                            checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                            neededSysPerms.add(android.Manifest.permission.RECORD_AUDIO);
                        }
                    } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
                            checkSelfPermission(android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                            neededSysPerms.add(android.Manifest.permission.CAMERA);
                        }
                    }
                }

                if (neededSysPerms.isEmpty()) {
                    request.grant(resources);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    mHeldPermissionRequest = request;
                    requestPermissions(neededSysPerms.toArray(new String[0]), SYSTEM_PERMISSIONS_REQUEST_CODE);
                } else {
                    request.grant(resources);
                }
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                Log.d(TAG, "Console [" + consoleMessage.messageLevel() + "]: " + consoleMessage.message()
                    + " (" + consoleMessage.sourceId() + ":" + consoleMessage.lineNumber() + ")");
                return super.onConsoleMessage(consoleMessage);
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (mFilePathCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null) {
                    String dataString = data.getDataString();
                    if (dataString != null) {
                        results = new Uri[]{ Uri.parse(dataString) };
                    } else if (data.getClipData() != null) {
                        int numSelected = data.getClipData().getItemCount();
                        results = new Uri[numSelected];
                        for (int i = 0; i < numSelected; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    }
                }
                mFilePathCallback.onReceiveValue(results);
                mFilePathCallback = null;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == SYSTEM_PERMISSIONS_REQUEST_CODE && mHeldPermissionRequest != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                List<String> grantedResources = new ArrayList<String>();
                for (String r : mHeldPermissionRequest.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
                            checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            grantedResources.add(r);
                        }
                    } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
                            checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                            grantedResources.add(r);
                        }
                    }
                }
                if (!grantedResources.isEmpty()) {
                    mHeldPermissionRequest.grant(grantedResources.toArray(new String[0]));
                } else {
                    mHeldPermissionRequest.deny();
                }
            }
            mHeldPermissionRequest = null;
        }
    }

    private WebResourceResponse handleAssetIntercept(Uri uri) {
        String uriStr = uri.toString();
        if (!uriStr.startsWith(APP_SCHEME_HOST)) {
            return null; // External network requests proceed normally
        }

        String path = uri.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) {
            path = "/index.html";
        }
        if (path.startsWith("/")) {
            path = path.substring(1);
        }

        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Access-Control-Allow-Methods", "GET, POST, OPTIONS, PUT, DELETE");
        headers.put("Access-Control-Allow-Headers", "*");
        headers.put("Cache-Control", "no-cache");

        // Allow API requests to proceed naturally to local or remote endpoints
        if (path.startsWith("api/")) {
            return null;
        }

        String assetPath = "www/" + path;
        String mime = getMimeType(assetPath);

        try {
            InputStream is = getAssets().open(assetPath);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, is);
            } else {
                return new WebResourceResponse(mime, "UTF-8", is);
            }
        } catch (IOException e) {
            // SPA fallback: ONLY for client-side HTML routes, NEVER for assets or API
            if (!assetPath.startsWith("www/assets/") && !assetPath.startsWith("www/api/")) {
                try {
                    InputStream is = getAssets().open("www/index.html");
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", headers, is);
                    } else {
                        return new WebResourceResponse("text/html", "UTF-8", is);
                    }
                } catch (IOException ignored) {}
            }
            byte[] notFound = "Asset Not Found".getBytes();
            InputStream emptyIs = new ByteArrayInputStream(notFound);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, emptyIs);
            } else {
                return new WebResourceResponse("text/plain", "UTF-8", emptyIs);
            }
        }
    }

    private static String getMimeType(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    private void setupSplashScreen() {
        mSplashLayout = new LinearLayout(this);
        mSplashLayout.setOrientation(LinearLayout.VERTICAL);
        mSplashLayout.setGravity(Gravity.CENTER);
        mSplashLayout.setBackgroundColor(Color.parseColor("#03040A"));
        mSplashLayout.setLayoutParams(new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));

        TextView titleText = new TextView(this);
        titleText.setText("RARE");
        titleText.setTextSize(38);
        titleText.setTextColor(Color.WHITE);
        titleText.setGravity(Gravity.CENTER);
        titleText.setPadding(0, 0, 0, 8);
        mSplashLayout.addView(titleText);

        TextView subTitle = new TextView(this);
        subTitle.setText("Personal AI Core & VisionCraft");
        subTitle.setTextSize(14);
        subTitle.setTextColor(Color.parseColor("#818CF8"));
        subTitle.setGravity(Gravity.CENTER);
        subTitle.setPadding(0, 0, 0, 32);
        mSplashLayout.addView(subTitle);

        mProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        mProgressBar.setIndeterminate(true);
        LinearLayout.LayoutParams pbParams = new LinearLayout.LayoutParams(400, 14);
        pbParams.setMargins(0, 0, 0, 16);
        mProgressBar.setLayoutParams(pbParams);
        mSplashLayout.addView(mProgressBar);

        mStatusText = new TextView(this);
        mStatusText.setText("Loading Intelligence Core...");
        mStatusText.setTextSize(12);
        mStatusText.setTextColor(Color.parseColor("#94A3B8"));
        mStatusText.setGravity(Gravity.CENTER);
        mSplashLayout.addView(mStatusText);
    }

    /**
     * Back handling for the hosted SPA.
     *
     * The web app owns an in-app navigation stack (viewer → department → root,
     * plus modals). The old implementation only asked the WebView
     * `canGoBack()`, which was permanently false because the SPA never pushes
     * `history` entries — so Back fell through to `super.onBackPressed()` and
     * finished the activity on every press, closing RARE from deep inside a
     * screen.
     *
     * The page now exposes `window.RareHandleBack`, which pops one in-app entry
     * and returns true when it consumed the event. We evaluate it on the UI
     * thread and only act on an explicit boolean, so a page that has not loaded
     * yet cannot accidentally swallow or forward a Back press.
     *
     * Order of precedence:
     *   1. In-app entry to pop (viewer / sub-screen / modal) -> pop it.
     *   2. WebView history we did not create (external navigation) -> goBack.
     *   3. Root reached -> require a second Back within 2s to exit, so a single
     *      stray press never terminates the app or its running tasks.
     */
    private static final long EXIT_CONFIRM_WINDOW_MS = 2000L;
    private long mLastRootBackAt = 0L;

    private void performBack() {
        if (mWebView == null) {
            finishAfterRootBack();
            return;
        }
        // An anonymous class, not a lambda: this project's build path failed
        // desugaring lambdas (LambdaMetafactory.java:102 cannot find symbol).
        mWebView.evaluateJavascript(
            "(function(){try{"
                + "if(typeof window.RareHandleBack==='function'){"
                + "return window.RareHandleBack()===true;}"
                + "return false;}catch(e){return false;}})()",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    boolean consumed = value != null && value.contains("true");
                    if (consumed) {
                        return;
                    }
                    if (mWebView != null && mWebView.canGoBack()) {
                        mWebView.goBack();
                        return;
                    }
                    finishAfterRootBack();
                }
            });
    }

    /** At the root: the first Back arms an exit prompt, the second exits. */
    private void finishAfterRootBack() {
        long now = SystemClock.elapsedRealtime();
        if (now - mLastRootBackAt <= EXIT_CONFIRM_WINDOW_MS) {
            super.onBackPressed();
            return;
        }
        mLastRootBackAt = now;
        Toast.makeText(this, "Press back again to exit RARE", Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onBackPressed() {
        performBack();
    }
}
EOF

# Toolchain locations. ANDROID_HOME may point at a full SDK (recommended); the
# Debian-packaged build-tools are used as a fallback for aapt/zipalign/apksigner.
ANDROID_HOME="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/usr/lib/android-sdk}}"
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
  ANDROID_HOME="$(cygpath -u "$ANDROID_HOME")"
fi
ANDROID_PLATFORM="${ANDROID_COMPILE_SDK:-}"
if [ -z "$ANDROID_PLATFORM" ]; then
  for candidate in "$ANDROID_HOME"/platforms/android-*; do
    [ -f "$candidate/android.jar" ] || continue
    api="${candidate##*android-}"
    case "$api" in *[!0-9]*|'') continue ;; esac
    if [ -z "${ANDROID_PLATFORM:-}" ] || [ "$api" -gt "$ANDROID_PLATFORM" ]; then
      ANDROID_PLATFORM="$api"
    fi
  done
fi
if [ -z "$ANDROID_PLATFORM" ]; then
  echo "ERROR: no installed Android platform found under $ANDROID_HOME/platforms." >&2
  exit 1
fi
ANDROID_JAR="${ANDROID_JAR:-$ANDROID_HOME/platforms/android-$ANDROID_PLATFORM/android.jar}"
if [ ! -f "$ANDROID_JAR" ]; then
  echo "ERROR: android.jar not found at $ANDROID_JAR" >&2
  echo "       Install the Android SDK platform (sdkmanager 'platforms;android-34') or set ANDROID_JAR." >&2
  exit 1
fi
ANDROID_BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-}"
if [ -z "$ANDROID_BUILD_TOOLS" ]; then
  for candidate in "$ANDROID_HOME"/build-tools/*; do
    [ -d "$candidate" ] || continue
    version="${candidate##*/}"
    if [ -z "$ANDROID_BUILD_TOOLS" ] || [ "$(printf '%s\n%s\n' "$version" "${ANDROID_BUILD_TOOLS##*/}" | sort -V | tail -1)" = "$version" ]; then
      ANDROID_BUILD_TOOLS="$candidate"
    fi
  done
fi
if [ -z "$ANDROID_BUILD_TOOLS" ]; then
  echo "ERROR: no installed Android build-tools found under $ANDROID_HOME/build-tools." >&2
  exit 1
fi
export PATH="$ANDROID_BUILD_TOOLS:$PATH"
if [ -z "${D8:-}" ]; then
  if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]] && [ -f "$ANDROID_BUILD_TOOLS/lib/d8.jar" ]; then
    D8="$ANDROID_BUILD_TOOLS/lib/d8.jar"
  else
    D8="$ANDROID_BUILD_TOOLS/d8"
  fi
fi
if [ ! -x "$D8" ] && [ ! -f "$D8" ]; then
  D8="$(command -v d8 || true)"
fi
if [ -z "$D8" ] || { [ ! -x "$D8" ] && [ ! -f "$D8" ]; }; then
  echo "ERROR: d8 (Dalvik compiler) not found in $ANDROID_BUILD_TOOLS." >&2
  exit 1
fi
echo "=== Toolchain: android.jar=$ANDROID_JAR d8=$D8 ==="

# The Android SDK ships .exe tools on Windows and .bat launchers for Java
# tools. Git Bash does not resolve PATHEXT entries, so dispatch those explicitly.
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
  aapt() { "$ANDROID_BUILD_TOOLS/aapt.exe" "$@"; }
  zipalign() { "$ANDROID_BUILD_TOOLS/zipalign.exe" "$@"; }
  apksigner() { java -jar "$ANDROID_BUILD_TOOLS/lib/apksigner.jar" "$@"; }
fi

echo "=== [5/8] Generating R.java with AAPT ==="
aapt package -m -J "$BUILD_DIR/src" \
  -M "$BUILD_DIR/AndroidManifest.xml" \
  -S "$BUILD_DIR/res" \
  -I "$ANDROID_JAR"

echo "=== [6/8] Compiling Java Bytecode with ECJ ==="
# ecj is not part of the Android SDK and is not installed by default on CI
# runners, so resolve it explicitly and fall back to javac (which ships with the
# JDK the build already requires). Both produce Java 8 bytecode that d8 accepts.
ECJ="${ECJ:-$(command -v ecj || true)}"
if [ -n "$ECJ" ] && [ -x "$ECJ" ]; then
  "$ECJ" -proc:none -cp "$ANDROID_JAR" -source 1.8 -target 1.8 -d "$BUILD_DIR/bin/classes" \
    $(find "$BUILD_DIR/src" -name '*.java')
else
  JAVAC="${JAVAC:-$(command -v javac || true)}"
  if [ -z "$JAVAC" ]; then
    echo "ERROR: neither ecj nor javac is available; a JDK is required to compile the Android sources." >&2
    exit 1
  fi
  echo "ecj not found; using javac at $JAVAC"
  "$JAVAC" -source 8 -target 8 -bootclasspath "$ANDROID_JAR" -classpath "$ANDROID_JAR:$VOSK_CLASSPATH" \
    -d "$BUILD_DIR/bin/classes" \
    $(find "$BUILD_DIR/src" -name '*.java')
fi

echo "=== [7/8] Converting Bytecode to Dalvik classes.dex ==="
# d8 is the current Dalvik compiler; dalvik-exchange/dx are long removed from
# the Android SDK, so the previous script could not run on a modern toolchain.
if [[ "$D8" == *.jar ]]; then
  JAVA="${JAVA:-$(command -v java || true)}"
  if [ -z "$JAVA" ]; then
    echo "ERROR: java is required to run $D8." >&2
    exit 1
  fi
  "$JAVA" -cp "$D8" com.android.tools.r8.D8 --lib "$ANDROID_JAR" --min-api 21 --output "$BUILD_DIR/bin" \
    $(find "$BUILD_DIR/bin/classes" -name '*.class') $(ls "$BUILD_DIR"/libs/*.jar)
else
  "$D8" --lib "$ANDROID_JAR" --min-api 21 --output "$BUILD_DIR/bin" \
    $(find "$BUILD_DIR/bin/classes" -name '*.class') $(ls "$BUILD_DIR"/libs/*.jar)
fi

echo "=== [8/8] Packaging, Aligning & Signing Standalone Release APK ==="
aapt package -f \
  -M "$BUILD_DIR/AndroidManifest.xml" \
  -S "$BUILD_DIR/res" \
  -A "$BUILD_DIR/assets" \
  -I "$ANDROID_JAR" \
  -F "$BUILD_DIR/bin/unaligned.apk"

# Inject classes.dex into the APK
cd "$BUILD_DIR/bin"
aapt add unaligned.apk classes.dex

# Inject the native libraries (Vosk + JNA) under lib/<abi>/ so the offline
# hotword engine can load them at runtime. `zip` stores the exact path given,
# so we add them from a staging dir that mirrors the APK layout.
if [ -d "$BUILD_DIR/lib" ]; then
  ( cd "$BUILD_DIR" && zip -q -r "bin/unaligned.apk" lib )
  echo "Native libraries packaged:"
  unzip -l unaligned.apk | grep -E "lib/.*\.so" || true
fi

# 16 KB page-size compatibility: -P 16 pads shared libraries to 16 KB
# boundaries so the APK loads on 16 KB-page devices (Android 15+).
zipalign -P 16 -f -v 4 "$BUILD_DIR/bin/unaligned.apk" "$BUILD_DIR/bin/aligned.apk"

# Verify every native library is 16 KB-aligned at the ELF segment level too.
if [ -d "$BUILD_DIR/lib" ]; then
  echo "=== Native library ELF alignment (must be 0x4000 for 16 KB) ==="
  bad=0
  while IFS= read -r so; do
    align=$(readelf -lW "$so" 2>/dev/null | awk '/LOAD/{print $NF; exit}')
    echo "  $so -> $align"
    case "$align" in 0x4000|0x10000) ;; *) bad=1 ;; esac
  done < <(find "$BUILD_DIR/lib" -name '*.so')
  if [ "$bad" = "1" ]; then
    echo "WARNING: at least one .so is not 16 KB-aligned; it will fail on 16 KB-page devices." >&2
  fi
fi

# Keytool and Apksigner (v1 + v2 + v3)
#
# The signing identity MUST be stable: Android refuses to install an update
# signed by a different key than the installed app. The previous script created
# a fresh keystore in /tmp on every run, so every build produced a new identity
# and no update could ever be installed over an existing RARE install.
#
# The keystore is therefore read from RARE_ANDROID_KEYSTORE (default
# .rare/android/rare-release.keystore, gitignored) and its passwords from the
# environment. If no keystore exists the build FAILS rather than silently
# minting a new identity that would break update compatibility.
KEYSTORE="${RARE_ANDROID_KEYSTORE:-$PROJECT_ROOT/.rare/android/rare-release.keystore}"
KEY_ALIAS="${RARE_ANDROID_KEY_ALIAS:-rarekey}"
STORE_PASS="${RARE_ANDROID_STORE_PASS:-}"
KEY_PASS="${RARE_ANDROID_KEY_PASS:-$STORE_PASS}"

if [ ! -f "$KEYSTORE" ]; then
  echo "ERROR: release keystore not found at $KEYSTORE" >&2
  echo "       A new key would break update compatibility with installed RARE apps." >&2
  echo "       Restore the existing keystore, or set RARE_ANDROID_KEYSTORE to it." >&2
  exit 1
fi
if [ -z "$STORE_PASS" ]; then
  echo "ERROR: RARE_ANDROID_STORE_PASS is not set; cannot sign the release APK." >&2
  exit 1
fi

apksigner sign --ks "$KEYSTORE" --ks-pass "env:RARE_ANDROID_STORE_PASS" --key-pass "env:RARE_ANDROID_KEY_PASS" \
  --ks-key-alias "$KEY_ALIAS" --out "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk" "$BUILD_DIR/bin/aligned.apk"

echo "=== Verifying APK Signature Schemes ==="
apksigner verify --verbose "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk"

# Record the signing certificate so update compatibility can be checked against
# the certificate of an already-installed build.
echo "=== Signing certificate (must match the installed app) ==="
apksigner verify --print-certs "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk" | head -5

# Export APK to standard release locations
mkdir -p "$PROJECT_ROOT/exports" "$PROJECT_ROOT/public" "$PROJECT_ROOT/dist"
cp "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk" "$PROJECT_ROOT/exports/rare-v${APP_VERSION_NAME}-release.apk"
cp "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk" "$PROJECT_ROOT/public/rare-v${APP_VERSION_NAME}-release.apk"
cp "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.apk" "$PROJECT_ROOT/dist/rare-v${APP_VERSION_NAME}-release.apk" 2>/dev/null || true

echo "=== Android APK Successfully Created and Exported! ==="
ls -lh "$PROJECT_ROOT/exports/rare-v${APP_VERSION_NAME}-release.apk"

# -----------------------------------------------------------------------------
# Android App Bundle (AAB) for Google Play.
#
# Built from the SAME compiled classes, resources, assets and native libraries
# as the APK, so both artifacts originate from one source commit. aapt2 emits a
# proto-format base module, which bundletool packages into a signed .aab.
# -----------------------------------------------------------------------------
echo "=== [9/9] Building signed Android App Bundle (AAB) ==="
AAPT2="${AAPT2:-$(command -v aapt2 || true)}"
if [ -z "$AAPT2" ] && [ -x "$ANDROID_BUILD_TOOLS/aapt2" ]; then AAPT2="$ANDROID_BUILD_TOOLS/aapt2"; fi
if [ -z "$AAPT2" ]; then
  echo "ERROR: aapt2 is required to build the AAB." >&2
  exit 1
fi
BUNDLETOOL_JAR="${BUNDLETOOL_JAR:-$BUILD_DIR/bundletool.jar}"
if [ ! -f "$BUNDLETOOL_JAR" ]; then
  curl -fsSL -o "$BUNDLETOOL_JAR" \
    "https://github.com/google/bundletool/releases/download/1.17.2/bundletool-all-1.17.2.jar"
fi
AAB_DIR="$BUILD_DIR/aab"
rm -rf "$AAB_DIR"; mkdir -p "$AAB_DIR/base"
# The AAB is the Google Play artifact, so it is ALWAYS rendered with the Play
# flavour regardless of PLAY_BUILD: no self-updater, no AccessibilityService.
set_flavour 1
render_manifest > "$AAB_DIR/AndroidManifest.xml"
echo "=== AAB manifest flavour: Google Play ==="
# 1. Compile resources to a flat archive.
"$AAPT2" compile --dir "$BUILD_DIR/res" -o "$AAB_DIR/res.zip"
# 2. Link into a proto-format APK (manifest + resources.pb + res/).
"$AAPT2" link --proto-format -o "$AAB_DIR/base-proto.apk" \
  -I "$ANDROID_JAR" --manifest "$AAB_DIR/AndroidManifest.xml" \
  -R "$AAB_DIR/res.zip" --auto-add-overlay
# 3. Unpack the proto APK into bundletool's module layout:
#      manifest/AndroidManifest.xml, resources.pb, res/, dex/, assets/, lib/
unzip -q "$AAB_DIR/base-proto.apk" -d "$AAB_DIR/base"
mkdir -p "$AAB_DIR/base/manifest" "$AAB_DIR/base/dex"
mv "$AAB_DIR/base/AndroidManifest.xml" "$AAB_DIR/base/manifest/AndroidManifest.xml"
cp "$BUILD_DIR/bin/classes.dex" "$AAB_DIR/base/dex/classes.dex"
if [ -d "$BUILD_DIR/assets" ]; then cp -r "$BUILD_DIR/assets" "$AAB_DIR/base/assets"; fi
if [ -d "$BUILD_DIR/lib" ]; then cp -r "$BUILD_DIR/lib" "$AAB_DIR/base/lib"; fi
# 4. Zip the base module (manifest/ and dex/ at the archive root).
( cd "$AAB_DIR/base" && zip -q -r -X "../base.zip" . )
# 5. Bundle it.
java -jar "$BUNDLETOOL_JAR" build-bundle \
  --modules="$AAB_DIR/base.zip" \
  --output="$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.aab"
# 6. Sign the AAB with the same release identity (jarsigner, v1 scheme).
jarsigner -keystore "$KEYSTORE" -storetype PKCS12 \
  -storepass:env RARE_ANDROID_STORE_PASS -keypass:env RARE_ANDROID_KEY_PASS \
  "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.aab" "$KEY_ALIAS" >/dev/null
echo "=== Verifying AAB signature ==="
jarsigner -verify -verbose:summary "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.aab" | tail -3
cp "$BUILD_DIR/bin/rare-v${APP_VERSION_NAME}-release.aab" "$PROJECT_ROOT/exports/rare-v${APP_VERSION_NAME}-release.aab"
echo "=== Android App Bundle Successfully Created and Exported! ==="
ls -lh "$PROJECT_ROOT/exports/rare-v${APP_VERSION_NAME}-release.aab"
