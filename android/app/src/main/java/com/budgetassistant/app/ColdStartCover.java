package com.budgetassistant.app;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import android.view.animation.PathInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;

/**
 * Cold-start cover: the app's own splash (splash.html), drawn natively so it can
 * appear the moment the activity draws instead of ~2s later when the WebView has
 * started. The layers (background + glow, mark, wordmark/tagline) are renders of
 * splash.html itself (res/drawable-nodpi/coldstart_*.png, 2.625x, CSS px = dp).
 *
 * It starts exactly where the system splash leaves off (same colour, the mark at
 * the screen centre at the system icon's size), then plays splash.html's entrance:
 * the mark settles into place, the glow and texts fade in, the loader sweeps.
 * It never blocks drawing; the WebView loads underneath and the cover fades out
 * when the web app reports it is ready (NativeApp.onColdStartReady).
 */
final class ColdStartCover {
    private static final String TAG = "ColdStartCover";

    // Geometry of splash.html at 412x915 CSS px (see the layer renders).
    private static final float MARK_BOX_W = 280f, MARK_BOX_H = 267.61f, MARK_DY = -47.51f;
    private static final float TEXT_BOX_W = 266.45f, TEXT_BOX_H = 83f, TEXT_DY = 99.80f;
    private static final float MARK_START_SCALE = 132f / 184f; // system splash icon size / final size
    private static final float LOADER_W = 56f, LOADER_H = 4f, LOADER_BOTTOM = 64f;
    private static final int BASE = Color.parseColor("#171B26");

    private final Activity activity;
    private final float dp;
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private ValueAnimator sweep;

    ColdStartCover(Activity activity) {
        this.activity = activity;
        this.dp = activity.getResources().getDisplayMetrics().density;
    }

    private int px(float v) { return Math.round(v * dp); }

    void show() {
        ViewGroup decor = (ViewGroup) activity.getWindow().getDecorView();
        root = new FrameLayout(activity);
        root.setBackgroundColor(BASE);
        root.setClickable(true); // swallow touches until the app is ready

        // Background (gradient + glow): decoded off the main thread, faded in.
        final ImageView bg = new ImageView(activity);
        bg.setScaleType(ImageView.ScaleType.CENTER_CROP);
        bg.setAlpha(0f);
        root.addView(bg, new FrameLayout.LayoutParams(-1, -1));

        // Mark: needed on the very first frame, so decoded right away.
        final ImageView mark = new ImageView(activity);
        mark.setImageResource(R.drawable.coldstart_mark);
        mark.setScaleType(ImageView.ScaleType.FIT_XY);
        mark.setScaleX(MARK_START_SCALE);
        mark.setScaleY(MARK_START_SCALE);
        root.addView(mark, new FrameLayout.LayoutParams(px(MARK_BOX_W), px(MARK_BOX_H), Gravity.CENTER));

        // Wordmark + tagline.
        final ImageView text = new ImageView(activity);
        text.setScaleType(ImageView.ScaleType.FIT_XY);
        text.setAlpha(0f);
        text.setTranslationY(px(TEXT_DY) + px(10));
        root.addView(text, new FrameLayout.LayoutParams(px(TEXT_BOX_W), px(TEXT_BOX_H), Gravity.CENTER));

        // Loader: 56x4 track with a sweeping cyan->blue bar (splash.html .loader).
        FrameLayout track = new FrameLayout(activity);
        GradientDrawable trackBg = new GradientDrawable();
        trackBg.setColor(Color.argb(20, 255, 255, 255));
        trackBg.setCornerRadius(px(LOADER_H));
        track.setBackground(trackBg);
        track.setClipToOutline(true);
        track.setAlpha(0f);
        View bar = new View(activity);
        GradientDrawable barBg = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                new int[]{Color.parseColor("#45E0D6"), Color.parseColor("#4FA8F5")});
        barBg.setCornerRadius(px(LOADER_H));
        bar.setBackground(barBg);
        track.addView(bar, new FrameLayout.LayoutParams(px(LOADER_W * 0.4f), -1));
        FrameLayout.LayoutParams tl = new FrameLayout.LayoutParams(px(LOADER_W), px(LOADER_H),
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        tl.bottomMargin = px(LOADER_BOTTOM);
        root.addView(track, tl);

        decor.addView(root, new ViewGroup.LayoutParams(-1, -1));

        // Entrance, same timing as splash.html.
        mark.animate().translationY(px(MARK_DY)).scaleX(1f).scaleY(1f)
                .setStartDelay(80).setDuration(500)
                .setInterpolator(new PathInterpolator(0.22f, 1f, 0.36f, 1f)).start();
        text.animate().alpha(1f).translationY(px(TEXT_DY))
                .setStartDelay(400).setDuration(260)
                .setInterpolator(new DecelerateInterpolator()).start();
        track.animate().alpha(1f).setStartDelay(700).setDuration(200).start();
        sweep = ValueAnimator.ofFloat(-0.4f, 1f);
        sweep.setDuration(500);
        sweep.setStartDelay(850);
        sweep.setRepeatCount(ValueAnimator.INFINITE);
        sweep.setInterpolator(new LinearInterpolator());
        sweep.addUpdateListener(a -> bar.setTranslationX((float) a.getAnimatedValue() * px(LOADER_W)));
        sweep.start();

        new Thread(() -> {
            try {
                final Bitmap b = BitmapFactory.decodeResource(activity.getResources(), R.drawable.coldstart_bg);
                final Bitmap t = BitmapFactory.decodeResource(activity.getResources(), R.drawable.coldstart_text);
                main.post(() -> {
                    if (root == null) return;
                    bg.setImageBitmap(b);
                    bg.animate().alpha(1f).setDuration(500).start();
                    text.setImageBitmap(t);
                });
            } catch (Throwable e) {
                Log.w(TAG, "Layer decode failed", e);
            }
        }, "coldstart-cover").start();
    }

    /** Fade out over the ready app and remove. Safe to call more than once. */
    void dismiss(long fadeMs) {
        final FrameLayout r = root;
        if (r == null) return;
        root = null;
        r.animate().alpha(0f).setStartDelay(0).setDuration(fadeMs).withEndAction(() -> {
            if (sweep != null) sweep.cancel();
            if (r.getParent() instanceof ViewGroup) ((ViewGroup) r.getParent()).removeView(r);
        }).start();
    }
}
