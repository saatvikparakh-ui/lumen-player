package com.lumen.music;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.IBinder;
import android.os.Process;
import android.app.PictureInPictureParams;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.TrafficStats;
import android.net.Uri;
import android.util.Rational;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "LumenAudio")
public class LumenAudioPlugin extends Plugin {
    private static LumenAudioPlugin instance;
    private LumenPlaybackService playbackService;
    private boolean isBound = false;
    private Runnable pendingPlayRunnable = null;

    private final ServiceConnection serviceConnection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            LumenPlaybackService.LocalBinder binder = (LumenPlaybackService.LocalBinder) service;
            playbackService = binder.getService();
            isBound = true;
            if (pendingPlayRunnable != null) {
                pendingPlayRunnable.run();
                pendingPlayRunnable = null;
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            playbackService = null;
            isBound = false;
        }
    };

    public static LumenAudioPlugin getInstance() {
        return instance;
    }

    /**
     * Capacitor's PluginCall.getLong() returns null when JSONObject parses small JS numbers
     * (like 90000ms) as Integer instead of Long. Read any JSON Number safely as long/float.
     */
    private static long getNumberLong(PluginCall call, String key, long defaultValue) {
        try {
            Object raw = call.getData().opt(key);
            if (raw instanceof Number) {
                return ((Number) raw).longValue();
            }
            if (raw instanceof String) {
                return (long) Double.parseDouble(((String) raw).trim());
            }
        } catch (Exception ignored) {}
        return defaultValue;
    }

    private static float getNumberFloat(PluginCall call, String key, float defaultValue) {
        try {
            Object raw = call.getData().opt(key);
            if (raw instanceof Number) {
                return ((Number) raw).floatValue();
            }
            if (raw instanceof String) {
                return Float.parseFloat(((String) raw).trim());
            }
        } catch (Exception ignored) {}
        return defaultValue;
    }

    @Override
    public void load() {
        super.load();
        instance = this;
        Context context = getContext();
        try {
            Intent intent = new Intent(context, LumenPlaybackService.class);
            context.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE);
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void play(PluginCall call) {
        String trackId = call.getString("trackId", "");
        String url = call.getString("url");
        String title = call.getString("title", "Unknown Title");
        String artist = call.getString("artist", "Unknown Artist");
        String album = call.getString("album", "Lumen Hi-Fi");
        String artworkUrl = call.getString("artworkUrl", "");
        long durationMs = getNumberLong(call, "duration", 0L);
        long positionMs = getNumberLong(call, "position", 0L);

        if (url == null || url.isEmpty()) {
            call.reject("Audio URL is required");
            return;
        }

        getActivity().runOnUiThread(() -> {
            Context ctx = getContext();
            try {
                Intent intent = new Intent(ctx, LumenPlaybackService.class);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(intent);
                } else {
                    ctx.startService(intent);
                }
            } catch (Exception ignored) {}

            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.playTrack(trackId, url, title, artist, album, artworkUrl, durationMs, positionMs);
                call.resolve();
            } else {
                // Service may still be binding, queue execution safely
                pendingPlayRunnable = () -> {
                    LumenPlaybackService s = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
                    if (s != null) {
                        s.playTrack(trackId, url, title, artist, album, artworkUrl, durationMs, positionMs);
                    }
                };
                call.resolve();
            }
        });
    }

    @PluginMethod
    public void setQueue(PluginCall call) {
        JSArray itemsArray = call.getArray("items");
        int startIndex = call.getInt("startIndex", 0);
        long startPositionMs = getNumberLong(call, "position", 0L);

        if (itemsArray == null || itemsArray.length() == 0) {
            call.resolve();
            return;
        }

        List<MediaItem> mediaItems = new ArrayList<>();
        try {
            for (int i = 0; i < itemsArray.length(); i++) {
                JSONObject obj = itemsArray.getJSONObject(i);
                String trackId = obj.optString("trackId", "");
                String url = obj.optString("url", "");
                String title = obj.optString("title", "Unknown Title");
                String artist = obj.optString("artist", "Unknown Artist");
                String album = obj.optString("album", "Lumen Hi-Fi");
                String artworkUrl = obj.optString("artworkUrl", "");

                if (url.isEmpty()) continue;

                MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                        .setTitle(title)
                        .setArtist(artist)
                        .setAlbumTitle(album);

                if (!artworkUrl.isEmpty()) {
                    try {
                        metaBuilder.setArtworkUri(Uri.parse(artworkUrl));
                    } catch (Exception ignored) {}
                }

                MediaItem item = new MediaItem.Builder()
                        .setUri(Uri.parse(url))
                        .setMediaId(trackId.isEmpty() ? url : trackId)
                        .setMediaMetadata(metaBuilder.build())
                        .build();

                mediaItems.add(item);
            }
        } catch (Exception e) {
            call.reject("Failed to parse queue items: " + e.getMessage());
            return;
        }

        boolean autoPlay = call.getBoolean("autoPlay", false);
        getActivity().runOnUiThread(() -> {
            if (autoPlay) {
                Context ctx = getContext();
                try {
                    Intent intent = new Intent(ctx, LumenPlaybackService.class);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        ctx.startForegroundService(intent);
                    } else {
                        ctx.startService(intent);
                    }
                } catch (Exception ignored) {}
            }
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null && !mediaItems.isEmpty()) {
                service.setNativeQueue(mediaItems, startIndex, startPositionMs, autoPlay);
                call.resolve();
            } else {
                call.resolve();
            }
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.pause();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void resume(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.resume();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        final long positionMs = getNumberLong(call, "position", -1L);
        if (positionMs < 0L) {
            call.reject("Position in ms is required");
            return;
        }
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.seekTo(positionMs);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        final float volume = getNumberFloat(call, "volume", 1.0f);
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.setVolume(volume);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
        JSObject ret = new JSObject();
        if (service != null) {
            ret.put("isPlaying", service.isPlaying());
            ret.put("positionMs", service.getCurrentPosition());
            ret.put("durationMs", service.getDuration());
        } else {
            LumenPlaybackState s = LumenPlaybackState.get();
            ret.put("isPlaying", s.isPlaying);
            ret.put("positionMs", s.positionMs);
            ret.put("durationMs", s.durationMs);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void setRepeatMode(PluginCall call) {
        String modeStr = call.getString("mode", "off");
        int mode = 0;
        if ("all".equalsIgnoreCase(modeStr)) mode = 1;
        else if ("one".equalsIgnoreCase(modeStr)) mode = 2;
        int finalMode = mode;
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.setRepeatMode(finalMode);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setStudioClarity(PluginCall call) {
        final boolean enabled = call.getBoolean("enabled", true);
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.setStudioClarity(enabled);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void updateArtwork(PluginCall call) {
        final String artworkUrl = LumenWidgetImageLoader.normalizeArtworkUrl(call.getString("artworkUrl", ""));
        LumenPlaybackState state = LumenPlaybackState.get();
        state.artworkUrl = artworkUrl;
        state.save(getContext());

        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
                if (service != null) {
                    service.updateCurrentArtwork(artworkUrl);
                } else {
                    CompactWidgetProvider.updateAllWidgets(getContext().getApplicationContext());
                    NowPlayingWidgetProvider.updateAllWidgets(getContext().getApplicationContext());
                }
                call.resolve();
            });
        } else {
            CompactWidgetProvider.updateAllWidgets(getContext().getApplicationContext());
            NowPlayingWidgetProvider.updateAllWidgets(getContext().getApplicationContext());
            call.resolve();
        }
    }

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                boolean isIgnoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                JSObject ret = new JSObject();
                ret.put("isIgnoring", isIgnoring);
                call.resolve(ret);
                return;
            }
        } catch (Exception ignored) {}
        JSObject ret = new JSObject();
        ret.put("isIgnoring", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBackgroundPermission(PluginCall call) {
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null && !pm.isIgnoringBatteryOptimizations(ctx.getPackageName())) {
                    Intent intent = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                    JSObject ret = new JSObject();
                    ret.put("requested", true);
                    call.resolve(ret);
                    return;
                }
            }
        } catch (Exception e) {
            try {
                Context ctx = getContext();
                Intent intent = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception ignored) {}
        }
        JSObject ret = new JSObject();
        ret.put("requested", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void enterPip(PluginCall call) {
        // Disabled by user design
        JSObject res = new JSObject();
        res.put("success", false);
        call.resolve(res);
    }

    @PluginMethod
    public void updateLibraryWidget(PluginCall call) {
        try {
            JSArray playlists = call.getArray("playlists");
            String json = playlists != null ? playlists.toString() : "[]";
            LibraryWidgetProvider.saveAndRefresh(getContext(), json);
            call.resolve();
        } catch (Exception e) {
            call.resolve();
        }
    }

    @PluginMethod
    public void clearAppCache(PluginCall call) {
        new Thread(() -> {
            long freedBytes = 0L;
            try {
                freedBytes += MainActivity.cleanupLegacyStorage(getContext());
                freedBytes += MainActivity.trimWebViewAndAppCaches(getContext(), true);
                java.io.File cacheDir = getContext().getCacheDir();
                if (cacheDir != null && cacheDir.exists()) {
                    java.io.File[] children = cacheDir.listFiles();
                    if (children != null) {
                        for (java.io.File c : children) {
                            freedBytes += MainActivity.deletePathAndMeasure(c);
                        }
                    }
                }
            } catch (Exception ignored) {}

            final double freedMb = Math.round((freedBytes / (1024.0 * 1024.0)) * 10.0) / 10.0;
            if (getActivity() != null) {
                getActivity().runOnUiThread(() -> {
                    try {
                        if (getBridge() != null && getBridge().getWebView() != null) {
                            getBridge().getWebView().clearCache(true);
                        }
                    } catch (Exception ignored) {}
                    JSObject res = new JSObject();
                    res.put("cleared", true);
                    res.put("freedMb", freedMb);
                    call.resolve(res);
                });
            } else {
                JSObject res = new JSObject();
                res.put("cleared", true);
                res.put("freedMb", freedMb);
                call.resolve(res);
            }
        }).start();
    }

    public void notifyStateChange(boolean isPlaying, long positionMs, long durationMs) {
        JSObject data = new JSObject();
        data.put("isPlaying", isPlaying);
        data.put("positionMs", positionMs);
        data.put("durationMs", durationMs);
        notifyListeners("onPlaybackStateChange", data);
    }

    public void notifyTrackEnded() {
        notifyListeners("onTrackEnded", new JSObject());
    }

    public void notifyMediaItemTransition(String trackId, String title, String artist, String album, String artworkUrl) {
        JSObject data = new JSObject();
        data.put("trackId", trackId);
        data.put("title", title);
        data.put("artist", artist);
        data.put("album", album);
        data.put("artworkUrl", artworkUrl);
        notifyListeners("onTrackTransition", data);
    }

    public void notifyNextTrack() {
        notifyListeners("onNextTrack", new JSObject());
    }

    public void notifyPrevTrack() {
        notifyListeners("onPrevTrack", new JSObject());
    }

    @PluginMethod
    public void prepareAutoMixDeck(PluginCall call) {
        final String trackId = call.getString("trackId", "");
        final String url = call.getString("url");
        final String title = call.getString("title", "Unknown Title");
        final String artist = call.getString("artist", "Unknown Artist");
        final String album = call.getString("album", "Lumen Hi-Fi");
        final String artworkUrl = call.getString("artworkUrl", "");
        final long entryPositionMs = getNumberLong(call, "entryPositionMs", 0L);
        final float tempoRatio = getNumberFloat(call, "tempoRatio", 1.0f);
        final boolean preservePitch = Boolean.TRUE.equals(call.getBoolean("preservePitch", true));

        if (url == null || url.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("prepared", false);
            call.resolve(ret);
            return;
        }
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.prepareAutoMixDeck(trackId, url, title, artist, album, artworkUrl, entryPositionMs, tempoRatio, preservePitch);
                JSObject ret = new JSObject();
                ret.put("prepared", true);
                call.resolve(ret);
            } else {
                JSObject ret = new JSObject();
                ret.put("prepared", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void executeAutoMixTransition(PluginCall call) {
        final String trackId = call.getString("trackId", "");
        final String url = call.getString("url");
        final String title = call.getString("title", "Unknown Title");
        final String artist = call.getString("artist", "Unknown Artist");
        final String album = call.getString("album", "Lumen Hi-Fi");
        final String artworkUrl = call.getString("artworkUrl", "");
        final long entryPositionMs = getNumberLong(call, "entryPositionMs", 0L);
        final long durationMs = getNumberLong(call, "durationMs", 4000L);
        final float tempoRatio = getNumberFloat(call, "tempoRatio", 1.0f);
        final boolean preservePitch = Boolean.TRUE.equals(call.getBoolean("preservePitch", true));
        final float gainComp = getNumberFloat(call, "gainCompensationLinear", 1.0f);
        final boolean enableBassSwapEq = Boolean.TRUE.equals(call.getBoolean("enableBassSwapEq", true));
        final String curveShape = call.getString("curveShape", "equal_power");

        if (url == null || url.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            call.resolve(ret);
            return;
        }
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.executeAutoMixTransition(trackId, url, title, artist, album, artworkUrl, entryPositionMs, durationMs, tempoRatio, preservePitch, gainComp, enableBassSwapEq, curveShape);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } else {
                JSObject ret = new JSObject();
                ret.put("started", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void getNetworkAndTrafficStats(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        String networkType = "unknown";
        boolean isMetered = false;
        boolean androidDataSaver = false;
        int downlinkKbps = -1;

        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                isMetered = cm.isActiveNetworkMetered();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    androidDataSaver = cm.getRestrictBackgroundStatus() == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Network active = cm.getActiveNetwork();
                    NetworkCapabilities caps = active != null ? cm.getNetworkCapabilities(active) : null;
                    if (caps == null) {
                        networkType = "offline";
                    } else {
                        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                            networkType = "wifi";
                        } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                            networkType = "cellular";
                        } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                            networkType = "ethernet";
                        } else {
                            networkType = "unknown";
                        }
                        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) {
                            isMetered = true;
                        }
                        downlinkKbps = caps.getLinkDownstreamBandwidthKbps();
                    }
                }
            }
        } catch (Exception ignored) {}

        long uidRxBytes = -1L;
        long uidTxBytes = -1L;
        try {
            int uid = Process.myUid();
            long rx = TrafficStats.getUidRxBytes(uid);
            long tx = TrafficStats.getUidTxBytes(uid);
            if (rx >= 0) uidRxBytes = rx;
            if (tx >= 0) uidTxBytes = tx;
        } catch (Exception ignored) {}

        ret.put("networkType", networkType);
        ret.put("isMetered", isMetered);
        ret.put("androidDataSaver", androidDataSaver);
        ret.put("downlinkKbps", downlinkKbps);
        ret.put("uidRxBytes", uidRxBytes);
        ret.put("uidTxBytes", uidTxBytes);
        call.resolve(ret);
    }

    @PluginMethod
    public void scheduleBackgroundAutoMix(PluginCall call) {
        final String outgoingTrackId = call.getString("outgoingTrackId", "");
        final long exitPositionMs = getNumberLong(call, "exitPositionMs", -1L);
        final String trackId = call.getString("trackId", "");
        final String url = call.getString("url");
        final String title = call.getString("title", "Unknown Title");
        final String artist = call.getString("artist", "Unknown Artist");
        final String album = call.getString("album", "Lumen Mix");
        final String artworkUrl = call.getString("artworkUrl", "");
        final long entryPositionMs = getNumberLong(call, "entryPositionMs", 0L);
        final long durationMs = getNumberLong(call, "durationMs", 6000L);
        final float tempoRatio = getNumberFloat(call, "tempoRatio", 1.0f);
        final boolean preservePitch = Boolean.TRUE.equals(call.getBoolean("preservePitch", true));
        final float gainComp = getNumberFloat(call, "gainCompensationLinear", 1.0f);
        final boolean enableBassSwapEq = Boolean.TRUE.equals(call.getBoolean("enableBassSwapEq", true));
        final String curveShape = call.getString("curveShape", "build_to_cue");

        if (outgoingTrackId == null || outgoingTrackId.isEmpty() || url == null || url.isEmpty() || exitPositionMs <= 0L) {
            JSObject ret = new JSObject();
            ret.put("scheduled", false);
            call.resolve(ret);
            return;
        }
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            boolean ok = false;
            if (service != null) {
                service.scheduleBackgroundAutoMix(
                        outgoingTrackId, exitPositionMs, trackId, url, title, artist, album, artworkUrl,
                        entryPositionMs, durationMs, tempoRatio, preservePitch, gainComp, enableBassSwapEq, curveShape
                );
                ok = true;
            }
            JSObject ret = new JSObject();
            ret.put("scheduled", ok);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void clearBackgroundAutoMix(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.clearBackgroundAutoMix();
            }
            JSObject ret = new JSObject();
            ret.put("cleared", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void cancelAutoMixTransition(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            LumenPlaybackService service = playbackService != null ? playbackService : LumenPlaybackService.getInstance();
            if (service != null) {
                service.cancelAutoMixTransition();
            }
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void analyzeTrackAudio(PluginCall call) {
        final String url = call.getString("url");
        final int maxSeconds = Math.max(8, Math.min(25, (int) getNumberLong(call, "maxSeconds", 18L)));
        final int startOffsetSec = Math.max(0, (int) getNumberLong(call, "startOffsetSec", 0L));
        if (url == null || url.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("sampleRate", 11025);
            ret.put("samples", new JSArray());
            call.resolve(ret);
            return;
        }
        new Thread(() -> {
            LumenAutoMixCoordinator.PcmAnalysisResult pcm =
                    LumenAutoMixCoordinator.decodeWindowedMonoPcm(getContext(), url, maxSeconds, startOffsetSec);
            JSObject ret = new JSObject();
            JSArray arr = new JSArray();
            if (pcm != null && pcm.samples != null) {
                ret.put("sampleRate", pcm.sampleRate);
                try {
                    for (float v : pcm.samples) {
                        arr.put((double) (Math.round(v * 10000.0f) / 10000.0f));
                    }
                } catch (Exception ignored) {
                    // Ignore malformed float serialization
                }
            } else {
                ret.put("sampleRate", 11025);
            }
            ret.put("samples", arr);
            call.resolve(ret);
        }).start();
    }

    public void notifyAutoMixEvent(String stage, float progress, String trackId, String message) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        data.put("progress", progress);
        if (trackId != null) data.put("trackId", trackId);
        if (message != null) data.put("message", message);
        notifyListeners("onAutoMixEvent", data);
    }

    public void notifyAutoMixRequested() {
        notifyListeners("onAutoMixRequested", new JSObject());
    }

    public void notifyAudioSpectrum(int bass, int mid, int treble, int left, int right) {
        JSObject data = new JSObject();
        data.put("bass", bass);
        data.put("mid", mid);
        data.put("treble", treble);
        data.put("left", left);
        data.put("right", right);
        notifyListeners("onAudioSpectrum", data);
    }

    @Override
    protected void handleOnDestroy() {
        if (isBound) {
            getContext().unbindService(serviceConnection);
            isBound = false;
        }
        instance = null;
        super.handleOnDestroy();
    }
}
