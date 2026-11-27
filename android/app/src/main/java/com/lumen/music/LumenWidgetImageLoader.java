package com.lumen.music;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.Rect;
import android.graphics.RectF;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.widget.RemoteViews;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class LumenWidgetImageLoader {
    private static final String USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

    private static final int MAX_MEMORY = (int) (Runtime.getRuntime().maxMemory() / 1024);
    private static final int CACHE_SIZE = Math.max(2048, MAX_MEMORY / 8);

    private static final LruCache<String, Bitmap> BITMAP_CACHE = new LruCache<String, Bitmap>(CACHE_SIZE) {
        @Override
        protected int sizeOf(String key, Bitmap bitmap) {
            return bitmap.getByteCount() / 1024;
        }
    };

    private static final LruCache<String, Bitmap> RAW_BITMAP_CACHE = new LruCache<String, Bitmap>(CACHE_SIZE) {
        @Override
        protected int sizeOf(String key, Bitmap bitmap) {
            return bitmap.getByteCount() / 1024;
        }
    };

    private static final ConcurrentHashMap<String, Object> URL_LOCKS = new ConcurrentHashMap<>();
    private static final ExecutorService EXECUTOR = Executors.newFixedThreadPool(2);
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());

    public static String normalizeArtworkUrl(String rawUrl) {
        if (rawUrl == null) return "";
        String clean = rawUrl.trim();
        if (clean.isEmpty() || "null".equals(clean) || "undefined".equals(clean)) return "";
        if (clean.startsWith("http://is") || clean.startsWith("http://c.saavncdn.com") || clean.startsWith("http://a10.")) {
            return "https://" + clean.substring(7);
        }
        return clean;
    }

    private static Object lockFor(String url) {
        Object lock = URL_LOCKS.get(url);
        if (lock == null) {
            Object candidate = new Object();
            Object prev = URL_LOCKS.putIfAbsent(url, candidate);
            lock = prev != null ? prev : candidate;
        }
        return lock;
    }

    /**
     * Downloads or decodes a bitmap with browser User-Agent, manual cross-scheme redirect following,
     * and data:/file: URI support.
     */
    public static Bitmap downloadBitmapWithRedirects(String rawUrl, int timeoutMs) {
        String currentUrl = normalizeArtworkUrl(rawUrl);
        if (currentUrl.isEmpty()) return null;

        // 1. Inline Base64 data URL (e.g. custom playlist covers)
        if (currentUrl.startsWith("data:image")) {
            try {
                int comma = currentUrl.indexOf(',');
                if (comma > 0) {
                    byte[] bytes = Base64.decode(currentUrl.substring(comma + 1), Base64.DEFAULT);
                    return decodeSampledBytes(bytes, 512, 512);
                }
            } catch (Exception ignored) {}
            return null;
        }

        // 2. Local file URI
        if (currentUrl.startsWith("file://")) {
            try {
                Uri uri = Uri.parse(currentUrl);
                String path = uri.getPath();
                if (path != null) {
                    BitmapFactory.Options opts = new BitmapFactory.Options();
                    opts.inJustDecodeBounds = true;
                    BitmapFactory.decodeFile(path, opts);
                    opts.inSampleSize = calculateInSampleSize(opts, 512, 512);
                    opts.inJustDecodeBounds = false;
                    opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
                    return BitmapFactory.decodeFile(path, opts);
                }
            } catch (Exception ignored) {}
            return null;
        }

        // 3. HTTP / HTTPS with full 5-hop redirect handling (including HTTP <-> HTTPS)
        for (int hop = 0; hop < 5; hop++) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setRequestProperty("User-Agent", USER_AGENT);
                conn.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
                conn.setDoInput(true);
                conn.connect();

                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.trim().isEmpty()) return null;
                    currentUrl = new URL(url, location.trim()).toString();
                    continue;
                }

                if (code < 200 || code >= 300) {
                    conn.disconnect();
                    return null;
                }

                try (InputStream is = conn.getInputStream();
                     ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = is.read(buffer)) != -1) {
                        baos.write(buffer, 0, read);
                    }
                    return decodeSampledBytes(baos.toByteArray(), 512, 512);
                }
            } catch (Exception ignored) {
                return null;
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {}
                }
            }
        }
        return null;
    }

    private static Bitmap decodeSampledBytes(byte[] bytes, int reqW, int reqH) {
        if (bytes == null || bytes.length == 0) return null;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        if (opts.outWidth <= 0 || opts.outHeight <= 0) return null;
        opts.inSampleSize = calculateInSampleSize(opts, reqW, reqH);
        opts.inJustDecodeBounds = false;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
    }

    /**
     * Single-flight shared loader used by BOTH the notification and all widgets so we never
     * duplicate network traffic or corrupt temp files during concurrent fetches.
     */
    public static Bitmap fetchSharedBitmap(Context context, String rawUrl, int targetPx) {
        String cleanUrl = normalizeArtworkUrl(rawUrl);
        if (cleanUrl.isEmpty()) return null;

        Bitmap mem = RAW_BITMAP_CACHE.get(cleanUrl);
        if (mem != null && !mem.isRecycled()) {
            return mem;
        }

        synchronized (lockFor(cleanUrl)) {
            mem = RAW_BITMAP_CACHE.get(cleanUrl);
            if (mem != null && !mem.isRecycled()) {
                return mem;
            }
            if (context != null) {
                Bitmap disk = loadFromDiskCache(context, cleanUrl, Math.max(256, targetPx));
                if (disk != null && !disk.isRecycled()) {
                    RAW_BITMAP_CACHE.put(cleanUrl, disk);
                    return disk;
                }
            }
            Bitmap fresh = downloadBitmapWithRedirects(cleanUrl, 8000);
            if (fresh != null && !fresh.isRecycled()) {
                if (context != null) {
                    putCachedArtwork(context, cleanUrl, fresh);
                } else {
                    RAW_BITMAP_CACHE.put(cleanUrl, fresh);
                }
                return fresh;
            }
        }
        return null;
    }

    /**
     * Atomically writes bitmap to disk cache with unique thread temp file and strict 3 MB / 15-file cap.
     */
    public static void putCachedArtwork(Context context, String artworkUrl, Bitmap rawBitmap) {
        String cleanUrl = normalizeArtworkUrl(artworkUrl);
        if (cleanUrl.isEmpty() || rawBitmap == null || rawBitmap.isRecycled()) {
            return;
        }
        RAW_BITMAP_CACHE.put(cleanUrl, rawBitmap);
        if (context == null) return;
        synchronized (lockFor(cleanUrl)) {
            try {
                File cacheDir = new File(context.getCacheDir(), "widget_artwork");
                if (!cacheDir.exists()) cacheDir.mkdirs();
                String hash = hashUrl(cleanUrl);
                File finalFile = new File(cacheDir, hash + ".bin");
                if (!finalFile.exists() || finalFile.length() < 128) {
                    File tempFile = new File(cacheDir, hash + "_" + Thread.currentThread().getId() + ".tmp");
                    boolean ok = false;
                    try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                        ok = rawBitmap.compress(Bitmap.CompressFormat.JPEG, 82, fos);
                        fos.flush();
                    }
                    if (ok && tempFile.exists() && tempFile.length() >= 128) {
                        if (finalFile.exists()) finalFile.delete();
                        if (!tempFile.renameTo(finalFile)) {
                            tempFile.delete();
                        }
                    } else if (tempFile.exists()) {
                        tempFile.delete();
                    }
                } else {
                    finalFile.setLastModified(System.currentTimeMillis());
                }
                pruneWidgetDiskCache(cacheDir, 15, 3L * 1024L * 1024L);
            } catch (Exception ignored) {}
        }
    }

    /**
     * Strictly caps widget_artwork disk cache to at most maxFiles / maxBytes (evicting oldest first).
     */
    public static long pruneWidgetDiskCache(File cacheDir, int maxFiles, long maxBytes) {
        long freed = 0L;
        if (cacheDir == null || !cacheDir.exists() || !cacheDir.isDirectory()) return 0L;
        try {
            File[] files = cacheDir.listFiles();
            if (files == null || files.length == 0) return 0L;
            java.util.Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
            long keptBytes = 0L;
            for (int i = 0; i < files.length; i++) {
                File f = files[i];
                long len = f.length();
                if (i >= maxFiles || keptBytes + len > maxBytes || f.getName().endsWith(".tmp") || len < 128) {
                    if (f.delete()) freed += len;
                } else {
                    keptBytes += len;
                }
            }
        } catch (Exception ignored) {}
        return freed;
    }

    /**
     * Loads album artwork into RemoteViews with instant memory/disk cache hit and reliable
     * full-widget refresh on single-flight download completion.
     */
    public static void loadArtwork(
            Context context,
            AppWidgetManager appWidgetManager,
            int appWidgetId,
            RemoteViews views,
            int imageViewId,
            String artworkUrl,
            int targetSizeDp,
            int cornerRadiusDp
    ) {
        final String cleanUrl = normalizeArtworkUrl(artworkUrl);
        if (cleanUrl.isEmpty()) {
            views.setImageViewResource(imageViewId, R.drawable.ic_widget_disc);
            return;
        }

        final float density = context.getResources().getDisplayMetrics().density;
        final int targetPx = Math.max(64, Math.min(360, Math.round(targetSizeDp * density)));
        final int cornerPx = Math.round(cornerRadiusDp * density);
        final String sizedKey = cleanUrl + "@" + targetPx + "_" + cornerPx;

        Bitmap cached = BITMAP_CACHE.get(sizedKey);
        if (cached != null && !cached.isRecycled()) {
            views.setImageViewBitmap(imageViewId, cached);
            return;
        }

        Bitmap rawCached = RAW_BITMAP_CACHE.get(cleanUrl);
        if (rawCached != null && !rawCached.isRecycled()) {
            Bitmap squared = getRoundedSquareBitmap(rawCached, targetPx, cornerPx);
            if (squared != null) {
                BITMAP_CACHE.put(sizedKey, squared);
                views.setImageViewBitmap(imageViewId, squared);
                return;
            }
        }

        Bitmap diskCached = loadFromDiskCache(context, cleanUrl, targetPx);
        if (diskCached != null && !diskCached.isRecycled()) {
            RAW_BITMAP_CACHE.put(cleanUrl, diskCached);
            Bitmap squared = getRoundedSquareBitmap(diskCached, targetPx, cornerPx);
            if (squared != null) {
                BITMAP_CACHE.put(sizedKey, squared);
                views.setImageViewBitmap(imageViewId, squared);
                return;
            }
        }

        // Placeholder while single-flight download fetches the cover off the UI thread
        views.setImageViewResource(imageViewId, R.drawable.ic_widget_disc);

        final Context appCtx = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            try {
                Bitmap bitmap = fetchSharedBitmap(appCtx, cleanUrl, targetPx);
                if (bitmap != null && !bitmap.isRecycled()) {
                    Bitmap squared = getRoundedSquareBitmap(bitmap, targetPx, cornerPx);
                    if (squared != null) {
                        BITMAP_CACHE.put(sizedKey, squared);
                    }
                    LumenPlaybackState latest = LumenPlaybackState.get();
                    if ((latest.artworkUrl == null || latest.artworkUrl.isEmpty()) && latest.trackId.isEmpty()) {
                        latest.load(appCtx);
                    }
                    if (cleanUrl.equals(normalizeArtworkUrl(latest.artworkUrl))) {
                        MAIN_HANDLER.post(() -> {
                            CompactWidgetProvider.updateAllWidgets(appCtx);
                            NowPlayingWidgetProvider.updateAllWidgets(appCtx);
                        });
                    }
                }
            } catch (Exception ignored) {}
        });
    }

    private static Bitmap loadFromDiskCache(Context context, String url, int targetPx) {
        try {
            File cacheDir = new File(context.getCacheDir(), "widget_artwork");
            if (!cacheDir.exists()) return null;

            String hash = hashUrl(url);
            File file = new File(cacheDir, hash + ".bin");
            if (!file.exists() || file.length() < 128) return null;

            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
            if (opts.outWidth <= 0 || opts.outHeight <= 0) return null;

            opts.inSampleSize = calculateInSampleSize(opts, targetPx, targetPx);
            opts.inJustDecodeBounds = false;
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;

            return BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
        } catch (Exception e) {
            return null;
        }
    }

    private static int calculateInSampleSize(BitmapFactory.Options options, int reqWidth, int reqHeight) {
        final int height = options.outHeight;
        final int width = options.outWidth;
        int inSampleSize = 1;

        if (height > reqHeight || width > reqWidth) {
            final int halfHeight = height / 2;
            final int halfWidth = width / 2;
            while ((halfHeight / inSampleSize) >= reqHeight && (halfWidth / inSampleSize) >= reqWidth) {
                inSampleSize *= 2;
            }
        }
        return Math.max(1, inSampleSize);
    }

    private static Bitmap getRoundedSquareBitmap(Bitmap src, int targetSize, int cornerRadius) {
        if (src == null || src.isRecycled()) return null;
        try {
            int width = src.getWidth();
            int height = src.getHeight();
            int size = Math.min(width, height);
            if (size <= 0) return null;
            int x = (width - size) / 2;
            int y = (height - size) / 2;

            Bitmap cropped = (x == 0 && y == 0 && width == size && height == size)
                    ? src
                    : Bitmap.createBitmap(src, x, y, size, size);
            Bitmap scaled = (cropped.getWidth() == targetSize && cropped.getHeight() == targetSize)
                    ? cropped
                    : Bitmap.createScaledBitmap(cropped, targetSize, targetSize, true);
            if (cropped != src && cropped != scaled && !cropped.isRecycled()) cropped.recycle();

            Bitmap output = Bitmap.createBitmap(targetSize, targetSize, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(output);

            final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            paint.setColor(0xFF000000);

            final Rect rect = new Rect(0, 0, targetSize, targetSize);
            final RectF rectF = new RectF(rect);

            canvas.drawRoundRect(rectF, cornerRadius, cornerRadius, paint);
            paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_IN));
            canvas.drawBitmap(scaled, rect, rect, paint);

            if (scaled != src && !scaled.isRecycled()) scaled.recycle();
            return output;
        } catch (Throwable t) {
            return null;
        }
    }

    private static String hashUrl(String url) {
        try {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            byte[] hash = digest.digest(url.getBytes("UTF-8"));
            StringBuilder hexString = new StringBuilder();
            for (byte b : hash) {
                String hex = Integer.toHexString(0xff & b);
                if (hex.length() == 1) hexString.append('0');
                hexString.append(hex);
            }
            return hexString.toString();
        } catch (Exception e) {
            return String.valueOf(url.hashCode());
        }
    }
}
