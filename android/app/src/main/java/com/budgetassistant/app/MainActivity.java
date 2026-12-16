package com.budgetassistant.app;

import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.ActionMode;
import android.view.Gravity;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "BA-ResumeOverlay";
    private static final String PREFS_NAME = "NativeThemePrefs";
    private static final String KEY_BG_COLOR = "bg_color";
    private static final String KEY_STATUS_BAR_COLOR = "status_bar_color";
    private static final String KEY_NAV_BAR_COLOR = "nav_bar_color";
    private static final String KEY_IS_LIGHT = "is_light";
    private static final String KEY_SECURE_MODE = "secure_mode";

    // INSTANT-RESUME OVERLAY: Instead of showing a plain solid color (which the
    // user perceives as a "flash"), we capture a bitmap snapshot of the WebView
    // in onPause() and set it as the overlay's background. When the user returns,
    // the overlay shows the EXACT last frame of the app — identical to what they
    // saw before backgrounding. The overlay then fades out smoothly once the
    // WebView has recomposited the real content, making the resume feel instant.
    //
    // We add the overlay as a SEPARATE WINDOW via WindowManager
    // (TYPE_APPLICATION_PANEL) so it is composited ABOVE the WebView surface by
    // the system compositor, regardless of hardware acceleration quirks.
    private FrameLayout resumeOverlay;
    private ImageView snapshotImageView;
    private Bitmap lastSnapshot;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    // Fallback: hides overlay if JS content-painted signal never arrives.
    private static final long RESUME_OVERLAY_HIDE_DELAY_MS = 1000;
    // Minimum time the overlay stays visible after resume. With
    // setRendererPriorityPolicy() keeping the renderer alive, the surface
    // recompositing gap is minimal, so 80ms is enough to avoid blank flicker.
    private static final long MIN_RESUME_OVERLAY_VISIBLE_MS = 80;
    // Smooth fade-out duration. Short enough to feel instant.
    private static final long OVERLAY_FADE_OUT_MS = 100;
    private long resumeTimestamp = 0;

    // LONG-BACKGROUND RESUME (anti one-time flash):
    // After the app has been backgrounded for a long time (deep sleep, hours),
    // the WebView surface can take noticeably longer to recomposite than after
    // a quick app switch. Hiding the snapshot overlay after the usual 80ms (or
    // the 1000ms fallback) can reveal a blank/stale frame for a moment → the
    // "small one-time flicker" on resume. When the background was long, hold
    // the snapshot overlay longer so the first real frame is guaranteed to be
    // on screen before we reveal it. For quick switches the timing is unchanged.
    private static final long LONG_BACKGROUND_THRESHOLD_MS = 60_000;
    private static final long MIN_RESUME_OVERLAY_VISIBLE_MS_LONG = 350;
    private static final long RESUME_OVERLAY_HIDE_DELAY_MS_LONG = 2500;
    private long backgroundStartTime = 0;
    private boolean longBackgroundResume = false;
    // RENDER-STATE-LOST RESUME (anti black flash):
    // Elapsed time alone is a poor proxy. Opening a heavy app (Facebook video,
    // Instagram) makes Android send onTrimMemory(TRIM_MEMORY_BACKGROUND) and
    // destroy this app's rendering context within seconds. On return the WebView
    // must re-raster everything, and revealing it after the short-background
    // timing showed the dark window background (field log: trimmed 17s after
    // pause, overlay hidden 380ms after resume -> black flash). Set from
    // onTrimMemory() while backgrounded; consumed by the next onResume().
    private volatile boolean renderStateTrimmedInBackground = false;
    // Invalidates WebView visual-state callbacks from an earlier resume cycle,
    // so a late callback can never hide the overlay of a newer pause.
    private long visualStateRequestId = 0;
    private volatile boolean isLaunchingChildActivity = false;

    // TEXT SELECTION TOOLBAR GUARD:
    // The AI chat sheet enables real text selection on its message bubbles. When
    // Android tries to inflate the floating ActionMode (the «Αντιγραφή /
    // Επιλογή όλων» toolbar) for that selection, some OEM WebView builds throw
    // while creating it and the renderer process dies — the app then reloads and
    // replays the branded splash, which looks like a crash. The web layer flips
    // this flag while the chat sheet is visible (NativeApp.setTextActionModeSuppressed);
    // the ActionMode overrides below then return null instead of ever attempting
    // to build that toolbar. The chat supplies its own in-app copy bar
    // (js/aiCoachService.js) so copying still works.
    private volatile boolean suppressTextActionMode = false;

    // COLD-START LAUNCH WINDOW GUARD:
    // While true, applySavedTheme() must NOT replace the branded splash PNG
    // (android:windowBackground = @drawable/splash) with a solid color. If it
    // did, the user would see a flat color instead of the glow during the whole
    // launch window (the time between the native splash dismissal and the
    // WebView first paint). It is flipped to false after the first real draw of
    // the decor view, i.e. once the WebView content is on screen.
    private volatile boolean coldStartInProgress = true;

    // COLD-START HAND-OVER: the system splash shows the same mark as splash.html
    // (windowSplashScreenAnimatedIcon); ColdStartCover continues from it with the
    // app's own splash until the app is ready (NativeApp.onColdStartReady), so the
    // user never sees an empty dark window while the WebView starts.
    private ColdStartCover coldStartCover;
    private static final long SPLASH_HOLD_MAX_MS = 4000;
    private static final long SPLASH_EXIT_FADE_MS = 150;

    // LAUNCH-DONE SIGNAL GUARD: Sent exactly once from the first
    // onWindowFocusChanged(true) so the web layer can anchor the HTML splash
    // countdown to when the launch window is actually gone and the splash is
    // visible to the user (instead of the iframe onload, which fires while the
    // native window still covers the screen).
    private volatile boolean launchSignalSent = false;

    // DIAGNOSTIC MODE: When true, the overlay uses bright magenta so you can
    // VISUALLY confirm whether the overlay is covering the WebView on resume.
    // Set to false for production.
    private static final boolean DIAGNOSTIC_OVERLAY_COLOR = false;
    private static final String DIAGNOSTIC_COLOR = "#FF00FF";

    private void addColdStartCover() {
        try {
            ColdStartCover cover = new ColdStartCover(this);
            cover.show();
            coldStartCover = cover;
            mainHandler.postDelayed(this::releaseNativeSplash, SPLASH_HOLD_MAX_MS);
        } catch (Throwable t) {
            Log.w(TAG, "Cold-start cover failed", t);
        }
    }

    private void releaseNativeSplash() {
        final ColdStartCover cover = coldStartCover;
        if (cover == null) return;
        coldStartCover = null;
        cover.dismiss(SPLASH_EXIT_FADE_MS);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Apply secure mode flags immediately at the start of onCreate
        applySecureMode();

        // CRITICAL: app-local Capacitor plugins MUST be registered BEFORE
        // super.onCreate(). BridgeActivity.onCreate() creates the Bridge, and the
        // Bridge only instantiates the plugins that were added to the builder up
        // to that point. Registering them afterwards (the previous behaviour)
        // silently did nothing: "Capacitor.Plugins.BankNotification" was never
        // injected into the WebView, so the JS side could not read the queue or
        // request Notification Access — making "Αυτόματη Καταγραφή" a no-op.
        registerPlugin(NativeThemePlugin.class);
        registerPlugin(SecurityPlugin.class);
        registerPlugin(ReliableNotificationPlugin.class);
        registerPlugin(QuickAddNotificationPlugin.class);
        registerPlugin(BankNotificationPlugin.class);
        registerPlugin(PlayPurchasesPlugin.class);

        try {
            androidx.core.splashscreen.SplashScreen.installSplashScreen(this);
        } catch (Throwable t) {
            Log.w(TAG, "SplashScreen.installSplashScreen failed, falling back to standard theme", t);
        }
        super.onCreate(savedInstanceState);
        addColdStartCover();
        SharedPreferences earlyPrefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String earlyBg = earlyPrefs.getString(KEY_BG_COLOR, "#181b22");
        int initialBgColor = Color.parseColor("#181b22");
        try {
            initialBgColor = Color.parseColor(earlyBg);
        } catch (Exception e) {
            // Ignore
        }
        try {
            getWindow().setBackgroundDrawable(new ColorDrawable(initialBgColor));
        } catch (Exception e) {
            // Ignore
        }
        handleIncomingQuickAction(getIntent());

        try {
            SharedPreferences quickPrefs = getSharedPreferences(QuickAddNotificationPlugin.PREFS_NAME, Context.MODE_PRIVATE);
            if (quickPrefs.getBoolean(QuickAddNotificationPlugin.KEY_ENABLED, false)) {
                QuickAddNotificationPlugin.showNotification(this);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to restore quick add notification on startup", e);
        }

        // Lock WebView text zoom and prevent Android autofill/system font scaling issues
        lockWebViewSettings();

        if (bridge != null) {
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    Log.e(TAG, "WebView renderer process gone (" + detail + ") — recovering without crash");
                    try {
                        if (webView != null) {
                            webView.post(() -> {
                                try {
                                    webView.loadUrl("https://localhost");
                                } catch (Exception e) {
                                    Log.e(TAG, "Failed to reload webview after renderer crash", e);
                                }
                            });
                        }
                    } catch (Exception e) {
                        Log.e(TAG, "Error in onRenderProcessGone recovery", e);
                    }
                    return true; // Prevents the OS from killing the host app process!
                }
            });
        }

        if (bridge != null && bridge.getWebView() != null) {
            // INSTANT-RESUME: Keep the WebView renderer process alive when the app
            // is backgrounded. This prevents the surface recreation gap that causes
            // blank frames on resume — the renderer stays in memory so the content
            // is ready immediately when the user returns (like native apps).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                bridge.getWebView().setRendererPriorityPolicy(
                        WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }

            try {
                bridge.getWebView().setBackground(null);
                bridge.getWebView().setBackgroundColor(initialBgColor);
                // The WebView's container views may have been inflated while the
                // launch theme's android:background (the splash PNG) was still in
                // effect. Clear them so nothing but the theme colour can ever show
                // behind a WebView that has not drawn yet.
                View content = findViewById(android.R.id.content);
                android.view.ViewParent parent = bridge.getWebView().getParent();
                while (parent instanceof View) {
                    ((View) parent).setBackground(null);
                    if (parent == content) break;
                    parent = parent.getParent();
                }
            } catch (Exception e) {
                // Ignore
            }

            // Expose a JS→Native bridge so JS can hide the overlay as soon as the
            // WebView has painted its first frame after resume (faster than any timer).
            bridge.getWebView().addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void onFirstPaint() {
                    Log.d(TAG, "JS onFirstPaint signal received");
                    mainHandler.post(() -> {
                        coldStartInProgress = false;
                        applySavedTheme();
                    });
                    // Enforce a minimum visible time so the WebView surface has
                    // fully recomposited and painted the real content before we
                    // reveal it. If the signal arrived too early, defer the hide
                    // until the minimum window has elapsed. After a LONG
                    // background the surface recomposite takes longer, so the
                    // minimum is raised for that resume cycle.
                    final long minVisible = longBackgroundResume
                            ? MIN_RESUME_OVERLAY_VISIBLE_MS_LONG
                            : MIN_RESUME_OVERLAY_VISIBLE_MS;
                    // The JS double-rAF only proves the renderer ran a frame, not
                    // that the WebView can draw real content (after a trim it must
                    // re-raster first). Reveal only once the WebView itself reports
                    // its current state is ready to draw; the fallback timer posted
                    // in onResume() still bounds the wait.
                    mainHandler.post(() -> hideOverlayWhenWebViewReady(minVisible));
                    longBackgroundResume = false;
                }

                @JavascriptInterface
                public void setTextActionModeSuppressed(boolean suppressed) {
                    suppressTextActionMode = suppressed;
                    Log.d(TAG, "setTextActionModeSuppressed: " + suppressed);
                }

                @JavascriptInterface
                public void setSecureMode(boolean enabled) {
                    try {
                        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                        prefs.edit().putBoolean(KEY_SECURE_MODE, enabled).commit();
                        // This bridge method runs on the JavaBridge thread, but window
                        // flags may only change on the UI thread. Wait (bounded) for the
                        // UI thread to finish so the JS read-back that follows sees the
                        // real FLAG_SECURE bit instead of racing the main looper.
                        if (Looper.myLooper() == Looper.getMainLooper()) {
                            applySecureMode();
                        } else {
                            final CountDownLatch applied = new CountDownLatch(1);
                            mainHandler.post(() -> {
                                try {
                                    applySecureMode();
                                } finally {
                                    applied.countDown();
                                }
                            });
                            applied.await(500, TimeUnit.MILLISECONDS);
                        }
                        Log.d(TAG, "NativeApp.setSecureMode applied: " + enabled);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        Log.w(TAG, "NativeApp.setSecureMode interrupted waiting for UI thread");
                    } catch (Exception e) {
                        Log.e(TAG, "Error in NativeApp.setSecureMode", e);
                    }
                }

                // Report the native state back to the web layer so JS can verify
                // that FLAG_SECURE was really applied (securityPinService reads it
                // via getNativeSecureModeState).
                // The web app calls this when the cold-start splash is dismissed (the
                // app is ready to show), releasing the native splash on top of it.
                @JavascriptInterface
                public void onColdStartReady() {
                    Log.d(TAG, "JS onColdStartReady signal received");
                    mainHandler.post(MainActivity.this::releaseNativeSplash);
                }

                @JavascriptInterface
                public String getSecureModeState() {
                    boolean enabled = false;
                    try {
                        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                        enabled = prefs.getBoolean(KEY_SECURE_MODE, false);
                    } catch (Exception e) {
                        Log.e(TAG, "Error reading secure mode pref", e);
                    }
                    return "{\"enabled\":" + enabled + ",\"windowSecure\":" + isWindowSecure() + "}";
                }
            }, "NativeApp");
        }

        // Apply saved theme colors immediately on create
        applySavedTheme();

        // Apply secure mode flags
        applySecureMode();

        // Create the native resume overlay as a top-level window. Deferred until the
        // decor view is attached so the window token is valid for TYPE_APPLICATION_PANEL.
        // On cold start, the overlay starts GONE so it NEVER blocks or covers the
        // branded HTML splash screen (splash.html).
        // It is only shown on onPause() -> onResume() with the captured bitmap snapshot.
        getWindow().getDecorView().post(() -> {
            createResumeOverlay();
        });

        // NOTE: The launch-window-done signal that anchors the web-side HTML
        // splash countdown (window._markLaunchWindowGone) is sent from the first
        // onWindowFocusChanged(true) below — a safe, well-established callback —
        // instead of a ViewTreeObserver.OnDrawListener, which is unnecessary and
        // adds a risky extra lifecycle hook on some OEM builds.
    }

    @Override
    public void startActivityForResult(Intent intent, int requestCode, Bundle options) {
        isLaunchingChildActivity = true;
        super.startActivityForResult(intent, requestCode, options);
    }

    @Override
    public void startActivity(Intent intent) {
        isLaunchingChildActivity = true;
        super.startActivity(intent);
    }

    @Override
    public void startActivity(Intent intent, Bundle options) {
        isLaunchingChildActivity = true;
        super.startActivity(intent, options);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        isLaunchingChildActivity = false;
        hideResumeOverlayFast();
    }

    @Override
    public void onResume() {
        super.onResume();
        Log.d(TAG, "onResume");
        if (isLaunchingChildActivity) {
            isLaunchingChildActivity = false;
            hideResumeOverlayFast();
            return;
        }

        // Record when this resume started so onFirstPaint() can enforce the
        // minimum visible time for the overlay.
        resumeTimestamp = SystemClock.uptimeMillis();
        // Detect a LONG background (deep sleep / hours away). In that case the
        // WebView surface needs longer to recomposite, so the snapshot overlay
        // is held longer to avoid the small one-time flash on resume.
        longBackgroundResume = ((backgroundStartTime > 0)
                && (SystemClock.uptimeMillis() - backgroundStartTime) > LONG_BACKGROUND_THRESHOLD_MS)
                || renderStateTrimmedInBackground;
        renderStateTrimmedInBackground = false;
        // Apply secure mode flags on resume.
        applySecureMode();
        // Re-apply the saved theme background on every resume.
        applySavedTheme();

        try {
            SharedPreferences quickPrefs = getSharedPreferences(QuickAddNotificationPlugin.PREFS_NAME, Context.MODE_PRIVATE);
            if (quickPrefs.getBoolean(QuickAddNotificationPlugin.KEY_ENABLED, false)) {
                QuickAddNotificationPlugin.showNotification(this);
            }
        } catch (Exception ignored) {}

        // The overlay was shown (with bitmap snapshot) in onPause() and is already
        // covering the WebView. Start the fallback timer. The JS onFirstPaint
        // signal normally hides it much sooner.
        mainHandler.removeCallbacks(hideResumeOverlayRunnable);
        long hideDelay = longBackgroundResume
                ? RESUME_OVERLAY_HIDE_DELAY_MS_LONG
                : RESUME_OVERLAY_HIDE_DELAY_MS;
        mainHandler.postDelayed(hideResumeOverlayRunnable, hideDelay);
    }

    @Override
    protected void onPostResume() {
        super.onPostResume();
        // A few OEM ROMs reset the window flags when the activity window is
        // re-attached (multi-window, split screen, PiP, display changes). Re-assert
        // the screenshot protection AFTER the window is fully resumed so the
        // switch can never be "on" while the window is screen-capturable.
        applySecureMode();
    }

    @Override
    public void onPause() {
        super.onPause();
        Log.d(TAG, "onPause");
        backgroundStartTime = SystemClock.uptimeMillis();
        // A hide still pending from the previous resume (fallback timer, delayed
        // min-visible hide, or a WebView visual-state callback) must not remove
        // the overlay this pause is about to show, or the next return would have
        // no cover at all.
        mainHandler.removeCallbacks(hideResumeOverlayRunnable);
        visualStateRequestId++;
        applySecureMode();
        // If an internal child activity (e.g. Camera, File Picker, Share) is launching,
        // do NOT show any overlay. The WebView remains intact underneath and Android's
        // native window transition handles the visual layering seamlessly.
        if (isLaunchingChildActivity) {
            Log.d(TAG, "onPause — child activity launching, skipping overlay");
            return;
        }
        captureWebViewSnapshot();
    }

    private void hideResumeOverlayFast() {
        mainHandler.removeCallbacks(hideResumeOverlayRunnable);
        if (resumeOverlay != null) {
            resumeOverlay.animate().cancel();
            resumeOverlay.setVisibility(View.GONE);
            recycleSnapshot();
        }
    }

    private final Runnable hideResumeOverlayRunnable = () -> {
        Log.d(TAG, "Fallback timer fired — hiding overlay");
        hideResumeOverlay();
    };

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        // TRIM_MEMORY_BACKGROUND is when HWUI drops this app's rendering context
        // (logcat: "CacheManager::trimMemory(40)" + "destroyRenderingContext").
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            renderStateTrimmedInBackground = true;
            Log.d(TAG, "onTrimMemory(" + level + ") — next resume uses the long cover");
        }
    }

    /**
     * Hide the resume overlay only after the WebView reports that its current
     * content is ready to be drawn (WebView.postVisualStateCallback, the platform
     * API meant for flicker-free reveals), then wait one more frame so that draw
     * has happened. Still honours the minimum visible time. Must run on the UI
     * thread. The fallback timer from onResume() remains the upper bound.
     */
    private void hideOverlayWhenWebViewReady(final long minVisible) {
        final WebView wv = (bridge != null) ? bridge.getWebView() : null;
        if (wv == null || resumeOverlay == null || resumeOverlay.getVisibility() != View.VISIBLE) {
            scheduleOverlayHideRespectingMin(minVisible);
            return;
        }
        final long requestId = ++visualStateRequestId;
        try {
            wv.postVisualStateCallback(requestId, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long completedId) {
                    if (completedId != visualStateRequestId) {
                        return; // superseded by a newer pause/resume cycle
                    }
                    Log.d(TAG, "WebView visual state ready");
                    getWindow().getDecorView().postOnAnimation(() -> {
                        if (completedId == visualStateRequestId) {
                            scheduleOverlayHideRespectingMin(minVisible);
                        }
                    });
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "postVisualStateCallback failed — hiding on timing only", t);
            scheduleOverlayHideRespectingMin(minVisible);
        }
    }

    private void scheduleOverlayHideRespectingMin(long minVisible) {
        long elapsed = SystemClock.uptimeMillis() - resumeTimestamp;
        if (elapsed < minVisible) {
            mainHandler.postDelayed(hideResumeOverlayRunnable, minVisible - elapsed);
        } else {
            hideResumeOverlay();
        }
    }

    // =========================================================================
    // BITMAP SNAPSHOT CAPTURE
    // =========================================================================
    // Captures the current WebView content and sets it as the overlay's
    // background. Uses PixelCopy (API 26+) for accurate hardware-accelerated
    // capture, with Canvas fallback for older devices.
    // =========================================================================

    /**
     * Capture the current screen content and set it as the overlay's background.
     * Uses PixelCopy (API 26+) for the most accurate capture of hardware-
     * accelerated content. Falls back to Canvas draw for older APIs.
     * If all capture methods fail, the solid theme color remains as fallback.
     */
    private void captureWebViewSnapshot() {
        if (DIAGNOSTIC_OVERLAY_COLOR)
            return;

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (prefs.getBoolean(KEY_SECURE_MODE, false)) {
            Log.d(TAG, "captureWebViewSnapshot skipped because secure mode is active");
            recycleSnapshot();
            return;
        }

        // Try PixelCopy first (API 26+): captures the Window's Surface directly,
        // using exact WebView bounds and window coordinates for a pixel-perfect match.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                if (bridge != null && bridge.getWebView() != null) {
                    WebView wv = bridge.getWebView();
                    int w = wv.getWidth();
                    int h = wv.getHeight();
                    if (w > 0 && h > 0) {
                        recycleSnapshot();
                        lastSnapshot = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);

                        int[] location = new int[2];
                        wv.getLocationInWindow(location);
                        final int posX = location[0];
                        final int posY = location[1];
                        Rect rect = new Rect(
                                posX,
                                posY,
                                posX + w,
                                posY + h);

                        PixelCopy.request(getWindow(), rect, lastSnapshot, (result) -> {
                            if (result == PixelCopy.SUCCESS && snapshotImageView != null) {
                                FrameLayout.LayoutParams imgLp = new FrameLayout.LayoutParams(w, h);
                                imgLp.leftMargin = posX;
                                imgLp.topMargin = posY;
                                snapshotImageView.setLayoutParams(imgLp);
                                snapshotImageView.setImageBitmap(lastSnapshot);
                                snapshotImageView.setVisibility(View.VISIBLE);
                                showResumeOverlay();
                                Log.d(TAG, "Snapshot captured via PixelCopy (" + w + "x" + h + " at " + posX
                                        + "," + posY + ")");
                            } else {
                                Log.w(TAG, "PixelCopy failed (result=" + result + "), trying Canvas");
                                captureViaCanvas();
                            }
                        }, mainHandler);
                        return;
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "PixelCopy exception, trying Canvas fallback", e);
            }
        }
        // Fallback for API < 26 or PixelCopy failure
        captureViaCanvas();
    }

    /**
     * Fallback capture method: draws the WebView content to a software Canvas.
     * Works on all API levels but may produce partial results on some devices
     * with hardware-accelerated WebViews.
     */
    private void captureViaCanvas() {
        if (bridge == null || bridge.getWebView() == null)
            return;

        WebView wv = bridge.getWebView();
        int w = wv.getWidth();
        int h = wv.getHeight();
        if (w <= 0 || h <= 0)
            return;

        int[] location = new int[2];
        wv.getLocationInWindow(location);
        final int posX = location[0];
        final int posY = location[1];

        try {
            recycleSnapshot();
            lastSnapshot = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(lastSnapshot);
            wv.draw(canvas);

            if (snapshotImageView != null) {
                FrameLayout.LayoutParams imgLp = new FrameLayout.LayoutParams(w, h);
                imgLp.leftMargin = posX;
                imgLp.topMargin = posY;
                snapshotImageView.setLayoutParams(imgLp);
                snapshotImageView.setImageBitmap(lastSnapshot);
                snapshotImageView.setVisibility(View.VISIBLE);
                showResumeOverlay();
                Log.d(TAG, "Snapshot captured via Canvas (" + w + "x" + h + " at " + posX + "," + posY + ")");
            }
        } catch (OutOfMemoryError | Exception e) {
            Log.w(TAG, "Canvas capture failed, keeping solid color fallback", e);
            recycleSnapshot();
        }
    }

    /** Safely recycle the previous snapshot bitmap to prevent memory leaks. */
    private void recycleSnapshot() {
        if (snapshotImageView != null) {
            snapshotImageView.setImageDrawable(null);
            snapshotImageView.setVisibility(View.GONE);
        }
        if (lastSnapshot != null && !lastSnapshot.isRecycled()) {
            lastSnapshot.recycle();
        }
        lastSnapshot = null;
    }

    // =========================================================================
    // OVERLAY LIFECYCLE
    // =========================================================================

    private void createResumeOverlay() {
        try {
            resumeOverlay = new FrameLayout(this);
            ViewGroup.LayoutParams lp = new ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT);
            resumeOverlay.setLayoutParams(lp);

            // Transparent background ensures zero black/flash box when attached
            resumeOverlay.setBackgroundColor(Color.TRANSPARENT);

            // Dedicated snapshot image view positioned with exact WebView bounds (x, y, w, h)
            snapshotImageView = new ImageView(this);
            // Never inherit a theme-level background (the launch theme's splash
            // PNG): if the bitmap is not drawable for a frame, show nothing.
            snapshotImageView.setBackground(null);
            snapshotImageView.setScaleType(ImageView.ScaleType.FIT_XY);
            snapshotImageView.setVisibility(View.GONE);
            resumeOverlay.addView(snapshotImageView);

            // Start GONE for cold start so it NEVER blocks or covers the HTML splash screen (splash.html).
            // It is only shown on onPause() -> onResume() with the captured bitmap snapshot.
            resumeOverlay.setVisibility(View.GONE);

            // Add overlay directly to the activity's DecorView hierarchy (safe on ALL Android OEMs including Xiaomi/HyperOS)
            ViewGroup decor = (ViewGroup) getWindow().getDecorView();
            if (decor != null) {
                decor.addView(resumeOverlay);
                Log.d(TAG, "Resume overlay added to DecorView (GONE for cold start)");
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to create resume overlay", t);
            resumeOverlay = null;
            snapshotImageView = null;
        }
    }

    private void showResumeOverlay() {
        if (resumeOverlay != null) {
            Log.d(TAG, "showResumeOverlay()");
            // Cancel any in-progress fade-out animation from a previous hide
            resumeOverlay.animate().cancel();
            resumeOverlay.setAlpha(1f);
            resumeOverlay.setVisibility(View.VISIBLE);
            resumeOverlay.bringToFront();
        }
    }

    private void hideResumeOverlay() {
        if (resumeOverlay == null || resumeOverlay.getVisibility() != View.VISIBLE)
            return;
        Log.d(TAG, "hideResumeOverlay() — fading out");

        // Cancel any existing animation to prevent conflicts (e.g. if both the
        // JS signal and fallback timer try to hide simultaneously).
        resumeOverlay.animate().cancel();

        // Smooth fade-out: the bitmap snapshot matches the real content, so the
        // fade is barely perceptible — it just smooths over any sub-pixel
        // rendering differences between the snapshot and the live WebView.
        resumeOverlay.animate()
                .alpha(0f)
                .setDuration(OVERLAY_FADE_OUT_MS)
                .withEndAction(() -> {
                    resumeOverlay.setVisibility(View.GONE);
                    resumeOverlay.setAlpha(1f); // Reset for next showResumeOverlay()

                    // Restore solid color background (for next cold-start-like
                    // scenario) and recycle the bitmap to free memory.
                    restoreOverlaySolidColor();
                    recycleSnapshot();
                    Log.d(TAG, "Overlay hidden and snapshot recycled");
                })
                .start();
    }

    /** Reset the overlay background to transparent. Never use solid color or splash. */
    private void restoreOverlaySolidColor() {
        if (snapshotImageView != null) {
            snapshotImageView.setImageDrawable(null);
            snapshotImageView.setVisibility(View.GONE);
        }
        if (resumeOverlay == null)
            return;
        resumeOverlay.setBackgroundColor(Color.TRANSPARENT);
    }

    // =========================================================================
    // SECURITY & THEME
    // =========================================================================

    private void applySecureMode() {
        Runnable r = () -> {
            try {
                SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                boolean secureMode = prefs.getBoolean(KEY_SECURE_MODE, false);
                Window window = getWindow();
                if (window != null) {
                    if (secureMode) {
                        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
                        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                        // Some OEMs ignore the request while the window is still being
                        // attached (cold start, multi-window, PiP). Verify it stuck and
                        // retry once, otherwise the toggle could be "on" while the
                        // window is still screen-capturable.
                        if (!isWindowSecure()) {
                            window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
                            Log.w(TAG, "FLAG_SECURE did not stick on first attempt - re-applied"
                                    + (isWindowSecure() ? " (ok)" : " (still not set!)"));
                        }
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    }
                }
            } catch (Exception e) {
                // Fail silently
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            r.run();
        } else {
            mainHandler.post(r);
        }
    }

    private boolean isWindowSecure() {
        try {
            Window window = getWindow();
            return window != null
                    && (window.getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
        } catch (Exception e) {
            return false;
        }
    }

    private void applySavedTheme() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String bgColor = prefs.getString(KEY_BG_COLOR, "#181b22"); // default dark bg-main
        String statusBarColor = prefs.getString(KEY_STATUS_BAR_COLOR, "#181b22"); // Phase 3: status bar = bg-main
        String navBarColor = prefs.getString(KEY_NAV_BAR_COLOR, "#181b22");
        boolean isLight = prefs.getBoolean(KEY_IS_LIGHT, false);

        try {
            Window window = getWindow();
            View decorView = window.getDecorView();
            int bgVal = Color.parseColor(bgColor);
            int statusVal = Color.parseColor(statusBarColor);
            int navVal = Color.parseColor(navBarColor);

            // Apply window background using ColorDrawable — but ONLY after the
            // cold-start launch window is over. During cold start the window
            // keeps the branded splash PNG (theme android:windowBackground =
            // @drawable/splash) so the glow is visible while the WebView loads;
            // replacing it here would show a flat color instead of the PNG.
            window.setBackgroundDrawable(new ColorDrawable(bgVal));

            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().setBackground(null);
                bridge.getWebView().setBackgroundColor(bgVal);
            }

            // Only update the overlay's solid-color background when no bitmap
            // snapshot is set. When a bitmap IS set (resume in progress), we
            // keep it because it shows the exact app state — overwriting with
            // a solid color would cause the very flash we're trying to prevent.
            if (resumeOverlay != null && !DIAGNOSTIC_OVERLAY_COLOR && lastSnapshot == null) {
                resumeOverlay.setBackgroundColor(bgVal);
            }

            // Apply Status bar & Nav bar colors
            window.setStatusBarColor(statusVal);
            window.setNavigationBarColor(navVal);

            // Apply system bar icon appearance
            WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, decorView);
            controller.setAppearanceLightStatusBars(isLight);
            controller.setAppearanceLightNavigationBars(isLight);

        } catch (Exception e) {
            // Ignore color parsing errors
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        applySecureMode();
        if (hasFocus) {
            lockWebViewSettings();
            // After Samsung Pass or any overlay dismisses and focus returns,
            // force-reset the WebView zoom to 100% via JavaScript.
            resetWebViewZoom();

            // LAUNCH-WINDOW-DONE SIGNAL (fixes the HTML splash being cut short):
            // The first time the window gains focus, the native launch window
            // (system splash on Android 12+ / launch window on older APIs) is
            // gone and the user can actually SEE the WebView. Tell the web layer
            // so the HTML splash countdown (fadeOutColdStartOverlay) starts from
            // when the splash is really visible — not from the iframe onload,
            // which fires while the native window still covers the screen. The
            // same moment ends the cold-start phase so applySavedTheme() may
            // re-apply the solid theme color on subsequent resumes.
            if (!launchSignalSent) {
                launchSignalSent = true;
                coldStartInProgress = false;
                applySavedTheme();
                mainHandler.post(() -> {
                    try {
                        if (bridge != null && bridge.getWebView() != null) {
                            bridge.getWebView().evaluateJavascript(
                                    "window._markLaunchWindowGone&&window._markLaunchWindowGone()", null);
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "Could not signal launch window done to JS", e);
                    }
                });
            }
        }
    }

    private void lockWebViewSettings() {
        try {
            if (bridge != null && bridge.getWebView() != null) {
                android.webkit.WebView wv = bridge.getWebView();
                WebSettings settings = wv.getSettings();
                settings.setTextZoom(100);
                settings.setSupportZoom(false);
                settings.setBuiltInZoomControls(false);
                settings.setDisplayZoomControls(false);
                settings.setUseWideViewPort(true);
                settings.setLoadWithOverviewMode(true);
                settings.setDefaultFontSize(16);
                settings.setMinimumFontSize(1);
                settings.setMinimumLogicalFontSize(1);
                // Force initial scale to 100% — prevents Samsung Pass autofill zoom
                wv.setInitialScale(100);
                // SAMSUNG PASS & LONG-PRESS FIX:
                // Set IMPORTANT_FOR_AUTOFILL_YES (or keep child accessibility/autofill enabled).
                // Using IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS stripped the virtual DOM
                // hierarchy from Samsung's SemClipboardManager / SemFloatingToolbar on long-press,
                // causing an uncaught exception in the framework and crashing the WebView renderer!
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    wv.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
                }
                // Clear any native context menu to avoid unwanted native popups / inflation crashes
                wv.setOnCreateContextMenuListener((menu, v, menuInfo) -> {
                    if (menu != null) {
                        try {
                            menu.clear();
                        } catch (Throwable ignored) {}
                    }
                });
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not lock WebView settings", e);
        }
    }

    /**
     * Force-resets the WebView zoom/scale back to 1.0 after Samsung Pass
     * or any system overlay that may have caused an unwanted zoom.
     * Uses both WebView.zoomOut() calls and JavaScript meta-viewport reset.
     */
    private void resetWebViewZoom() {
        try {
            if (bridge != null && bridge.getWebView() != null) {
                android.webkit.WebView wv = bridge.getWebView();
                // Force scale back to 100%
                wv.setInitialScale(100);
                // Use JS to forcefully reset the viewport meta tag without resetting page scroll
                wv.evaluateJavascript(
                    "(function(){" +
                    "  var vp = document.querySelector('meta[name=viewport]');" +
                    "  if(vp){" +
                    "    vp.setAttribute('content','width=device-width,initial-scale=1.0,minimum-scale=1.0,maximum-scale=1.0,user-scalable=no,shrink-to-fit=no,viewport-fit=cover');" +
                    "  }" +
                    "  if(window.visualViewport && window.visualViewport.scale !== 1){" +
                    "    document.body.style.zoom='1';" +
                    "  }" +
                    "})();",
                    null
                );
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not reset WebView zoom", e);
        }
    }

    // =========================================================================
    // ACTION MODE SAFETY (Crash prevention on Samsung / Android long-press)
    // =========================================================================
    // When a user long-presses in an input/textarea, Android/Samsung attempts to
    // start a floating ActionMode toolbar. On some OEM builds / Chromium versions,
    // this can throw InflateException, Resources$NotFoundException, or BadTokenException
    // which kills the WebView renderer process. These overrides safely intercept
    // and degrade gracefully to primary ActionMode or null instead of crashing.
    // =========================================================================

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback, int type) {
        if (suppressTextActionMode) {
            Log.d(TAG, "onWindowStartingActionMode(type=" + type + ") suppressed by chat guard");
            return null;
        }
        try {
            return super.onWindowStartingActionMode(callback, type);
        } catch (Throwable t) {
            Log.w(TAG, "Suppressed crash in onWindowStartingActionMode(type=" + type + ")", t);
            try {
                return super.onWindowStartingActionMode(callback, ActionMode.TYPE_PRIMARY);
            } catch (Throwable t2) {
                return null;
            }
        }
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback) {
        if (suppressTextActionMode) {
            Log.d(TAG, "onWindowStartingActionMode suppressed by chat guard");
            return null;
        }
        try {
            return super.onWindowStartingActionMode(callback);
        } catch (Throwable t) {
            Log.w(TAG, "Suppressed crash in onWindowStartingActionMode", t);
            return null;
        }
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback) {
        if (suppressTextActionMode) return null;
        try {
            return super.startActionMode(callback);
        } catch (Throwable t) {
            Log.w(TAG, "Suppressed crash in startActionMode", t);
            return null;
        }
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (suppressTextActionMode) return null;
        try {
            return super.startActionMode(callback, type);
        } catch (Throwable t) {
            Log.w(TAG, "Suppressed crash in startActionMode(type=" + type + ")", t);
            try {
                return super.startActionMode(callback, ActionMode.TYPE_PRIMARY);
            } catch (Throwable t2) {
                return null;
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingQuickAction(intent);
    }

    private void handleIncomingQuickAction(Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(QuickAddNotificationPlugin.EXTRA_QUICK_ACTION);
        if (action != null && !action.isEmpty()) {
            Log.d(TAG, "handleIncomingQuickAction: " + action);
            QuickAddNotificationPlugin.setPendingAction(action);
            dispatchQuickAction(action);
        }
    }

    public void dispatchQuickAction(String action) {
        if (action == null || action.isEmpty()) return;
        mainHandler.postDelayed(() -> {
            try {
                if (bridge != null && bridge.getWebView() != null) {
                    String js = "window.handleQuickAction && window.handleQuickAction('" + action + "');";
                    bridge.getWebView().evaluateJavascript(js, null);
                }
            } catch (Exception e) {
                Log.w(TAG, "Error dispatching quick action to WebView", e);
            }
        }, 150);
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        try {
            if (resumeOverlay != null) {
                ViewGroup decor = (ViewGroup) getWindow().getDecorView();
                if (decor != null) {
                    decor.removeView(resumeOverlay);
                }
                resumeOverlay = null;
                snapshotImageView = null;
            }
            recycleSnapshot();
        } catch (Throwable t) {
            Log.w(TAG, "Error cleaning up resume overlay in onDestroy", t);
        }
    }
}
