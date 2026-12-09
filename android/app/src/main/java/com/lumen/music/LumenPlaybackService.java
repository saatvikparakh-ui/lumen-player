package com.lumen.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.view.KeyEvent;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.core.app.NotificationCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.MediaStyleNotificationHelper;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

@OptIn(markerClass = UnstableApi.class)
public class LumenPlaybackService extends MediaSessionService {
    public static final String NOTIFICATION_CHANNEL_ID = "lumen_playback_channel";
    public static final int NOTIFICATION_ID = 1001;
    private static LumenPlaybackService instance;
    private ExoPlayer player;
    private ForwardingPlayer forwardingPlayer;
    private Player.Listener primaryPlayerListener;
    private AudioAttributes musicAudioAttributes;
    private LumenAutoMixCoordinator autoMixCoordinator;
    private LumenDjAudioProcessor primaryDjProcessor = new LumenDjAudioProcessor();
    private float masterUserVolume = 1.0f;
    private MediaSession mediaSession;
    private PendingIntent sessionActivityPendingIntent;
    private Bitmap currentArtworkBitmap = null;
    private String lastArtworkUrlLoaded = "";
    private final java.util.concurrent.atomic.AtomicLong artworkRequestGen = new java.util.concurrent.atomic.AtomicLong(0);
    private android.media.audiofx.Equalizer studioEq = null;
    private android.media.audiofx.LoudnessEnhancer studioLoudness = null;
    private boolean studioClarityEnabled = true;
    private final IBinder binder = new LocalBinder();
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private void acquireWakeLocks() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(180 * 60 * 1000L); // 3-hour safety timeout
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void updateWakeLockState() {
        if (player == null) {
            releaseWakeLocks();
            return;
        }
        boolean isBufferingOrReady = player.getPlaybackState() == Player.STATE_READY || player.getPlaybackState() == Player.STATE_BUFFERING;
        boolean wantsToPlay = player.getPlayWhenReady();
        if (wantsToPlay && isBufferingOrReady) {
            acquireWakeLocks();
        } else if (player.getPlaybackState() == Player.STATE_ENDED) {
            // Screen-off background playback guarantee: keep CPU awake for 45s on track completion
            // so WebView JS has ample time to resolve & play next song while in pocket/bag
            try {
                if (wakeLock != null && !wakeLock.isHeld()) {
                    wakeLock.acquire(45 * 1000L);
                }
            } catch (Exception ignored) {}
        } else if (!wantsToPlay || player.getPlaybackState() == Player.STATE_IDLE) {
            releaseWakeLocks();
        }
    }

    public class LocalBinder extends Binder {
        public LumenPlaybackService getService() {
            return LumenPlaybackService.this;
        }
    }

    public static LumenPlaybackService getInstance() {
        return instance;
    }

    private long lastSeekAtMs = 0L;
    private int progressWidgetTick = 0;
    private volatile long lastSpectrumEmitMs = 0L;
    private float agcPeak = 0.08f;
    private float smoothBass = 0f;
    private float smoothMid = 0f;
    private float smoothTreble = 0f;

    // Native foreground-service background AutoMix / Saved Mix scheduler (runs even with screen locked!)
    private String bgOutgoingTrackId = null;
    private long bgExitPositionMs = -1L;
    private boolean bgPrewarmed = false;
    private boolean bgTriggered = false;
    private String bgTrackId = "";
    private String bgUrl = "";
    private String bgTitle = "";
    private String bgArtist = "";
    private String bgAlbum = "Lumen Mix";
    private String bgArtworkUrl = "";
    private long bgEntryPositionMs = 0L;
    private long bgDurationMs = 6000L;
    private float bgTempoRatio = 1.0f;
    private boolean bgPreservePitch = true;
    private float bgGainComp = 1.0f;
    private boolean bgEnableBassSwap = true;
    private String bgCurveShape = "build_to_cue";

    public void scheduleBackgroundAutoMix(
            String outgoingTrackId,
            long exitPositionMs,
            String trackId,
            String url,
            String title,
            String artist,
            String album,
            String artworkUrl,
            long entryPositionMs,
            long durationMs,
            float tempoRatio,
            boolean preservePitch,
            float gainComp,
            boolean enableBassSwap,
            String curveShape
    ) {
        this.bgOutgoingTrackId = outgoingTrackId;
        this.bgExitPositionMs = Math.max(1500L, exitPositionMs);
        this.bgPrewarmed = false;
        this.bgTriggered = false;
        this.bgTrackId = trackId != null ? trackId : "";
        this.bgUrl = url != null ? url : "";
        this.bgTitle = title != null ? title : "Unknown Title";
        this.bgArtist = artist != null ? artist : "Unknown Artist";
        this.bgAlbum = album != null ? album : "Lumen Mix";
        this.bgArtworkUrl = artworkUrl != null ? artworkUrl : "";
        this.bgEntryPositionMs = Math.max(0L, entryPositionMs);
        this.bgDurationMs = Math.max(800L, Math.min(30000L, durationMs));
        this.bgTempoRatio = tempoRatio;
        this.bgPreservePitch = preservePitch;
        this.bgGainComp = gainComp;
        this.bgEnableBassSwap = enableBassSwap;
        this.bgCurveShape = curveShape != null ? curveShape : "build_to_cue";
    }

    public void clearBackgroundAutoMix() {
        this.bgOutgoingTrackId = null;
        this.bgExitPositionMs = -1L;
        this.bgPrewarmed = false;
        this.bgTriggered = false;
        this.bgUrl = "";
    }

    private final Handler progressHandler = new Handler(Looper.getMainLooper());
    private final Runnable progressRunnable = new Runnable() {
        @Override
        public void run() {
            if (player != null && player.isPlaying()) {
                long now = System.currentTimeMillis();
                long pos = player.getCurrentPosition();
                long dur = player.getDuration();
                if (now - lastSeekAtMs >= 350) {
                    if (LumenAudioPlugin.getInstance() != null) {
                        LumenAudioPlugin.getInstance().notifyStateChange(true, pos, dur > 0 ? dur : 0);
                    }
                }
                // Execute scheduled Saved Mix / AutoMix natively in foreground service (works with screen off!)
                if (bgOutgoingTrackId != null && bgExitPositionMs > 0 && bgUrl != null && !bgUrl.isEmpty()) {
                    String activeId = LumenPlaybackState.get().trackId;
                    if (activeId != null && activeId.equals(bgOutgoingTrackId)) {
                        long effectiveExit = dur > 4000 ? Math.min(bgExitPositionMs, dur - Math.min(bgDurationMs, dur / 2)) : bgExitPositionMs;
                        if (!bgPrewarmed && pos >= Math.max(0L, effectiveExit - 18000L)) {
                            bgPrewarmed = true;
                            prepareAutoMixDeck(bgTrackId, bgUrl, bgTitle, bgArtist, bgAlbum, bgArtworkUrl, bgEntryPositionMs, bgTempoRatio, bgPreservePitch);
                        }
                        if (!bgTriggered && pos >= Math.max(1000L, effectiveExit - 150L)) {
                            bgTriggered = true;
                            String tId = bgTrackId;
                            String tUrl = bgUrl;
                            String tTitle = bgTitle;
                            String tArtist = bgArtist;
                            String tAlbum = bgAlbum;
                            String tArt = bgArtworkUrl;
                            long tEntry = bgEntryPositionMs;
                            long tDur = bgDurationMs;
                            float tTempo = bgTempoRatio;
                            boolean tPitch = bgPreservePitch;
                            float tGain = bgGainComp;
                            boolean tBass = bgEnableBassSwap;
                            String tCurve = bgCurveShape;
                            clearBackgroundAutoMix();
                            executeAutoMixTransition(tId, tUrl, tTitle, tArtist, tAlbum, tArt, tEntry, tDur, tTempo, tPitch, tGain, tBass, tCurve);
                        }
                    }
                }
                progressWidgetTick++;
                if (progressWidgetTick >= 10) {
                    progressWidgetTick = 0;
                    LumenPlaybackState state = LumenPlaybackState.get();
                    state.positionMs = pos;
                    if (dur > 0) state.durationMs = dur;
                    updateWidgetsThrottled();
                }
                progressHandler.postDelayed(this, 250);
            }
        }
    };

    private long lastWidgetUpdateTime = 0;
    private void updateWidgetsThrottled() {
        long now = System.currentTimeMillis();
        if (now - lastWidgetUpdateTime < 500) {
            return;
        }
        lastWidgetUpdateTime = now;
        CompactWidgetProvider.updateAllWidgets(getApplicationContext());
        NowPlayingWidgetProvider.updateAllWidgets(getApplicationContext());
    }

    private void updateWidgetsImmediate() {
        lastWidgetUpdateTime = System.currentTimeMillis();
        CompactWidgetProvider.updateAllWidgets(getApplicationContext());
        NowPlayingWidgetProvider.updateAllWidgets(getApplicationContext());
    }

    private void applyStudioClarityAudioFx() {
        if (player == null) return;
        try {
            int sessionId = player.getAudioSessionId();
            if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId <= 0) {
                return;
            }
            if (!studioClarityEnabled) {
                if (studioEq != null) {
                    try { studioEq.setEnabled(false); } catch (Exception ignored) {}
                }
                if (studioLoudness != null) {
                    try { studioLoudness.setEnabled(false); } catch (Exception ignored) {}
                }
                return;
            }

            if (studioEq == null) {
                studioEq = new android.media.audiofx.Equalizer(0, sessionId);
            }
            short numBands = studioEq.getNumberOfBands();
            short[] range = studioEq.getBandLevelRange();
            short minLvl = range != null && range.length > 0 ? range[0] : (short) -1500;
            short maxLvl = range != null && range.length > 1 ? range[1] : (short) 1500;

            for (short band = 0; band < numBands; band++) {
                int centerHz = studioEq.getCenterFreq(band) / 1000;
                int targetMb;
                if (centerHz <= 120) {
                    targetMb = 180;       // Warm sub-bass punch (+1.8 dB)
                } else if (centerHz <= 320) {
                    targetMb = 80;        // Clean upper-bass body (+0.8 dB)
                } else if (centerHz <= 1400) {
                    targetMb = 0;         // Transparent uncolored midrange
                } else if (centerHz <= 5500) {
                    targetMb = 120;       // Crisp vocal & instrument presence (+1.2 dB)
                } else {
                    targetMb = 180;       // Silky air & treble sparkle (+1.8 dB)
                }
                short clamped = (short) Math.max(minLvl, Math.min(maxLvl, targetMb));
                studioEq.setBandLevel(band, clamped);
            }
            studioEq.setEnabled(true);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                if (studioLoudness == null) {
                    studioLoudness = new android.media.audiofx.LoudnessEnhancer(sessionId);
                }
                studioLoudness.setTargetGain(150); // +1.5 dB transparent mastering headroom
                studioLoudness.setEnabled(true);
            }
        } catch (Throwable ignored) {
            // Gracefully fall back if a device ROM restricts hardware AudioFX
        }
    }

    private void releaseStudioClarityAudioFx() {
        try {
            if (studioEq != null) {
                studioEq.release();
                studioEq = null;
            }
        } catch (Exception ignored) {}
        try {
            if (studioLoudness != null) {
                studioLoudness.release();
                studioLoudness = null;
            }
        } catch (Exception ignored) {}
    }

    public void setStudioClarity(boolean enabled) {
        studioClarityEnabled = enabled;
        applyStudioClarityAudioFx();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;

        // 1. Initialize PowerManager WakeLock & WifiLock to keep audio streaming alive when screen is off
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Lumen:PlaybackWakeLock");
                wakeLock.setReferenceCounted(false);
            }
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Lumen:PlaybackWifiLock");
                wifiLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {}

        // 2. Create Dedicated Notification Channel for Spotify-Style Media Controls
        createNotificationChannel();

        // 3. Initialize ExoPlayer with fast-start/fast-seek LoadControl for zero-lag playback & scrubbing
        musicAudioAttributes = new AudioAttributes.Builder()
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .setUsage(C.USAGE_MEDIA)
                .build();
        autoMixCoordinator = new LumenAutoMixCoordinator(this);

        // Data-efficient fast-start LoadControl paired with 160MB SimpleCache disk reuse
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(
                        2500,   // minBufferMs (low skip overhead)
                        9000,   // maxBufferMs (9s lookahead minimizes cellular/Wi-Fi waste; SimpleCache handles repeats)
                        200,    // bufferForPlaybackMs
                        150     // bufferForPlaybackAfterRebufferMs
                )
                .setBackBuffer(10000, true)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();

        // Zero-permission real-time PCM beat analyzer inside ExoPlayer audio pipeline
        final TeeAudioProcessor.AudioBufferSink beatSink = new TeeAudioProcessor.AudioBufferSink() {
            private int channels = 2;
            private int encoding = C.ENCODING_PCM_16BIT;
            private float lpState = 0f;
            private float prevMono = 0f;

            @Override
            public void flush(int sampleRateHz, int channelCount, int enc) {
                channels = Math.max(1, channelCount);
                encoding = enc;
                lpState = 0f;
                prevMono = 0f;
            }

            @Override
            public void handleBuffer(ByteBuffer buffer) {
                if (encoding != C.ENCODING_PCM_16BIT || buffer == null || buffer.remaining() < 8) return;
                LumenAudioPlugin plugin = LumenAudioPlugin.getInstance();
                if (plugin == null) return;
                long now = System.currentTimeMillis();
                if (now - lastSpectrumEmitMs < 65) return;
                lastSpectrumEmitMs = now;

                try {
                    ByteBuffer dup = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN);
                    int stepBytes = channels * 2 * 4; // downsample 1/4 frames (~0.1% CPU)
                    int pos = dup.position();
                    int limit = dup.limit();
                    double bassAcc = 0;
                    double midAcc = 0;
                    double trebAcc = 0;
                    double leftAcc = 0;
                    double rightAcc = 0;
                    int count = 0;

                    for (int off = pos; off + channels * 2 <= limit && count < 180; off += stepBytes) {
                        float l = dup.getShort(off) / 32768f;
                        float r = channels > 1 ? (dup.getShort(off + 2) / 32768f) : l;
                        float mono = (l + r) * 0.5f;
                        lpState += 0.14f * (mono - lpState);
                        float midVal = mono - lpState;
                        float trebVal = mono - prevMono;
                        prevMono = mono;

                        bassAcc += lpState * lpState;
                        midAcc += midVal * midVal;
                        trebAcc += trebVal * trebVal;
                        leftAcc += l * l;
                        rightAcc += r * r;
                        count++;
                    }
                    if (count == 0) return;
                    float bassRms = (float) Math.sqrt(bassAcc / count);
                    float midRms = (float) Math.sqrt(midAcc / count);
                    float trebRms = (float) Math.sqrt(trebAcc / count);
                    float leftRms = (float) Math.sqrt(leftAcc / count);
                    float rightRms = (float) Math.sqrt(rightAcc / count);

                    float framePeak = Math.max(0.22f, Math.max(bassRms, Math.max(leftRms, rightRms)));
                    agcPeak = Math.max(framePeak, agcPeak * 0.985f);

                    smoothBass = smoothBass * 0.76f + Math.min(1f, (bassRms / agcPeak) * 0.88f) * 0.24f;
                    smoothMid = smoothMid * 0.76f + Math.min(1f, (midRms * 1.15f / agcPeak) * 0.88f) * 0.24f;
                    smoothTreble = smoothTreble * 0.76f + Math.min(1f, (trebRms * 1.25f / agcPeak) * 0.88f) * 0.24f;
                    float lNorm = Math.min(1f, Math.max(smoothBass * 0.82f, (leftRms / agcPeak) * 0.82f));
                    float rNorm = Math.min(1f, Math.max(smoothMid * 0.82f, (rightRms / agcPeak) * 0.82f));

                    plugin.notifyAudioSpectrum(
                            Math.round(smoothBass * 255f),
                            Math.round(smoothMid * 255f),
                            Math.round(smoothTreble * 255f),
                            Math.round(lNorm * 255f),
                            Math.round(rNorm * 255f)
                    );
                } catch (Exception ignored) {}
            }
        };

        DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this) {
            @Nullable
            @Override
            protected AudioSink buildAudioSink(
                    Context context,
                    boolean enableFloatOutput,
                    boolean enableAudioTrackPlaybackParams
            ) {
                return new DefaultAudioSink.Builder(context)
                        .setEnableFloatOutput(enableFloatOutput)
                        .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                        .setAudioProcessors(new AudioProcessor[] { primaryDjProcessor, new TeeAudioProcessor(beatSink) })
                        .build();
            }
        };

        player = new ExoPlayer.Builder(this, renderersFactory)
                .setMediaSourceFactory(LumenMediaCacheHolder.createMediaSourceFactory(this))
                .setLoadControl(loadControl)
                .setAudioAttributes(musicAudioAttributes, true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build();
        player.setSeekParameters(SeekParameters.CLOSEST_SYNC);
        player.setPlayWhenReady(false);

        // 3. Wrap Player with ForwardingPlayer so Media3 Notification and Bluetooth Earbuds Always Have Next/Prev Available
        forwardingPlayer = createForwardingPlayer(player);

        // 4. Session PendingIntent
        Intent sessionActivityIntent = new Intent(this, MainActivity.class);
        sessionActivityIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent sessionActivityPendingIntent = PendingIntent.getActivity(
                this, 0, sessionActivityIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        this.sessionActivityPendingIntent = sessionActivityPendingIntent;

        // 5. Custom MediaSession Callback for Headset / Bluetooth Earbud Double-Clicks & Media KeyEvents
        MediaSession.Callback mediaSessionCallback = new MediaSession.Callback() {
            private long lastClickTime = 0;
            private int clickCount = 0;
            private final android.os.Handler clickHandler = new android.os.Handler(android.os.Looper.getMainLooper());
            private final Runnable singleClickRunnable = new Runnable() {
                @Override
                public void run() {
                    clickCount = 0;
                    togglePlay();
                }
            };

            @Override
            public boolean onMediaButtonEvent(MediaSession session, MediaSession.ControllerInfo controllerInfo, Intent intent) {
                if (intent != null && Intent.ACTION_MEDIA_BUTTON.equals(intent.getAction())) {
                    KeyEvent event = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                    if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
                        int keyCode = event.getKeyCode();
                        if (keyCode == KeyEvent.KEYCODE_MEDIA_NEXT) {
                            next();
                            return true;
                        } else if (keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
                            prev();
                            return true;
                        } else if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || keyCode == KeyEvent.KEYCODE_HEADSETHOOK) {
                            long now = System.currentTimeMillis();
                            if (now - lastClickTime < 380) {
                                clickCount++;
                                clickHandler.removeCallbacks(singleClickRunnable);
                                if (clickCount == 2) {
                                    clickHandler.postDelayed(() -> {
                                        if (clickCount == 2) {
                                            clickCount = 0;
                                            next();
                                        }
                                    }, 200);
                                    return true;
                                } else if (clickCount >= 3) {
                                    clickCount = 0;
                                    prev();
                                    return true;
                                }
                            } else {
                                clickCount = 1;
                                lastClickTime = now;
                                clickHandler.postDelayed(singleClickRunnable, 380);
                                return true;
                            }
                        } else if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY) {
                            resume();
                            return true;
                        } else if (keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                            pause();
                            return true;
                        }
                    }
                }
                return false;
            }
        };

        // 6. Build MediaSession
        mediaSession = new MediaSession.Builder(this, forwardingPlayer)
                .setSessionActivity(sessionActivityPendingIntent)
                .setCallback(mediaSessionCallback)
                .build();

        // 7. Configure Rich MediaStyle Notification Provider
        try {
            DefaultMediaNotificationProvider notificationProvider = new DefaultMediaNotificationProvider.Builder(this)
                    .setChannelId(NOTIFICATION_CHANNEL_ID)
                    .setChannelName(R.string.title_activity_main)
                    .build();
            setMediaNotificationProvider(notificationProvider);
        } catch (Exception e) {
            // Safe fallback to system defaults
        }

        // 8. Player Listeners for State, Widgets, and App Bridge
        primaryPlayerListener = new Player.Listener() {
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                updateWakeLockState();

                LumenPlaybackState state = LumenPlaybackState.get();
                state.isPlaying = isPlaying;
                state.positionMs = player.getCurrentPosition();
                state.durationMs = Math.max(state.durationMs, player.getDuration() > 0 ? player.getDuration() : 0);
                state.save(getApplicationContext());

                updateWidgetsThrottled();
                updateNotification();

                if (isPlaying) {
                    progressHandler.removeCallbacks(progressRunnable);
                    progressHandler.post(progressRunnable);
                } else {
                    progressHandler.removeCallbacks(progressRunnable);
                }

                if (LumenAudioPlugin.getInstance() != null) {
                    LumenAudioPlugin.getInstance().notifyStateChange(isPlaying, state.positionMs, state.durationMs);
                }
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                updateWakeLockState();
            }

            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                releaseStudioClarityAudioFx();
                applyStudioClarityAudioFx();
            }

            @Override
            public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
                if (mediaItem != null) {
                    MediaMetadata meta = mediaItem.mediaMetadata;
                    String title = meta.title != null ? meta.title.toString() : "Unknown Title";
                    String artist = meta.artist != null ? meta.artist.toString() : "Unknown Artist";
                    String album = meta.albumTitle != null ? meta.albumTitle.toString() : "Lumen Hi-Fi";
                    String artworkUrl = meta.artworkUri != null ? meta.artworkUri.toString() : "";

                    LumenPlaybackState state = LumenPlaybackState.get();
                    state.trackId = mediaItem.mediaId;
                    state.title = title;
                    state.artist = artist;
                    state.album = album;
                    state.artworkUrl = artworkUrl;
                    state.isPlaying = player.isPlaying();
                    state.positionMs = player.getCurrentPosition();
                    state.durationMs = player.getDuration() > 0 ? player.getDuration() : state.durationMs;
                    state.save(getApplicationContext());

                    updateWidgetsImmediate();
                    loadArtworkForNotification(artworkUrl);
                    updateNotification();

                    if (LumenAudioPlugin.getInstance() != null) {
                        LumenAudioPlugin.getInstance().notifyStateChange(state.isPlaying, state.positionMs, state.durationMs);
                        LumenAudioPlugin.getInstance().notifyMediaItemTransition(state.trackId, state.title, state.artist, state.album, state.artworkUrl);
                    }
                }
            }

            private int retryAttempts = 0;
            private long lastErrorTime = 0;
            private long lastTrackEndedTime = 0;

            @Override
            public void onPlayerError(androidx.media3.common.PlaybackException error) {
                long now = System.currentTimeMillis();
                if (now - lastErrorTime > 5000) {
                    retryAttempts = 0;
                }
                lastErrorTime = now;

                if (retryAttempts < 2 && player != null) {
                    retryAttempts++;
                    long curPos = player.getCurrentPosition();
                    player.prepare();
                    if (curPos > 0) {
                        player.seekTo(curPos);
                    }
                    player.play();
                } else {
                    retryAttempts = 0;
                    if (player != null && player.hasNextMediaItem()) {
                        // Advance to the next item so a single network/stream error does not kill background playback!
                        player.seekToNextMediaItem();
                        player.prepare();
                        player.play();
                    } else if (LumenAudioPlugin.getInstance() != null) {
                        LumenAudioPlugin.getInstance().notifyStateChange(false, player != null ? player.getCurrentPosition() : 0, player != null ? player.getDuration() : 0);
                    }
                }
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                updateWakeLockState();
                if (playbackState == Player.STATE_ENDED) {
                    long now = System.currentTimeMillis();
                    // Prevent runaway loops: Debounce track ended triggers within 1500ms
                    if (now - lastTrackEndedTime < 1500) {
                        return;
                    }
                    lastTrackEndedTime = now;

                    // Guard against failed/empty streams: If track ended with < 2 seconds position,
                    // it is an unbuffered network/source error, NOT a legitimately completed track!
                    long curPos = player != null ? player.getCurrentPosition() : 0;
                    long dur = player != null ? player.getDuration() : 0;
                    if (curPos < 2000 && dur <= 0) {
                        android.util.Log.w("LumenPlayback", "Track reached STATE_ENDED in <2000ms. Halting runaway skip loop.");
                        if (player != null) {
                            player.pause();
                        }
                        if (LumenAudioPlugin.getInstance() != null) {
                            LumenAudioPlugin.getInstance().notifyStateChange(false, curPos, dur);
                        }
                        return;
                    }

                    if (player != null && player.hasNextMediaItem()) {
                        player.seekToNextMediaItem();
                        player.play();
                    } else if (player != null && (player.getRepeatMode() == Player.REPEAT_MODE_ALL || player.getMediaItemCount() > 1)) {
                        // Loop back to start of playlist so playback never stops in pocket or bag
                        player.seekToDefaultPosition(0);
                        player.play();
                    } else if (LumenAudioPlugin.getInstance() != null) {
                        LumenAudioPlugin.getInstance().notifyTrackEnded();
                    }
                }
            }
        };
        player.addListener(primaryPlayerListener);
    }

    private ForwardingPlayer createForwardingPlayer(ExoPlayer target) {
        return new ForwardingPlayer(target) {
            @Override
            public Commands getAvailableCommands() {
                return super.getAvailableCommands()
                        .buildUpon()
                        .add(Player.COMMAND_SEEK_TO_NEXT)
                        .add(Player.COMMAND_SEEK_TO_PREVIOUS)
                        .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                        .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                        .build();
            }

            @Override
            public boolean isCommandAvailable(int command) {
                if (command == Player.COMMAND_SEEK_TO_NEXT || command == Player.COMMAND_SEEK_TO_PREVIOUS
                        || command == Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM || command == Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM) {
                    return true;
                }
                return super.isCommandAvailable(command);
            }

            @Override
            public void seekToNext() {
                next();
            }

            @Override
            public void seekToNextMediaItem() {
                next();
            }

            @Override
            public void seekToPrevious() {
                prev();
            }

            @Override
            public void seekToPreviousMediaItem() {
                prev();
            }
        };
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    NOTIFICATION_CHANNEL_ID,
                    "Lumen Music Playback",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Shows currently playing song and playback controls");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return mediaSession;
    }

    @Override
    public IBinder onBind(Intent intent) {
        if (MediaSessionService.SERVICE_INTERFACE.equals(intent.getAction())) {
            return super.onBind(intent);
        }
        return binder;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.getAction() != null) {
            String action = intent.getAction();
            if (CompactWidgetProvider.ACTION_PLAY_PAUSE.equals(action) || NowPlayingWidgetProvider.ACTION_PLAY_PAUSE.equals(action)) {
                togglePlay();
            } else if (CompactWidgetProvider.ACTION_PREV.equals(action) || NowPlayingWidgetProvider.ACTION_PREV.equals(action)) {
                prev();
            } else if (CompactWidgetProvider.ACTION_NEXT.equals(action) || NowPlayingWidgetProvider.ACTION_NEXT.equals(action)) {
                next();
            } else if (NowPlayingWidgetProvider.ACTION_SHUFFLE.equals(action) && player != null) {
                player.setShuffleModeEnabled(!player.getShuffleModeEnabled());
                updateWidgetsImmediate();
            } else if (NowPlayingWidgetProvider.ACTION_REPEAT.equals(action) && player != null) {
                int nextMode = (player.getRepeatMode() + 1) % 3;
                player.setRepeatMode(nextMode);
                updateWidgetsImmediate();
            } else if (NowPlayingWidgetProvider.ACTION_MIX_NEXT.equals(action)
                    || CompactWidgetProvider.ACTION_MIX_NEXT.equals(action)) {
                triggerWidgetMixNext();
            }
        }
        return super.onStartCommand(intent, flags, startId);
    }

    @Override
    public void onUpdateNotification(MediaSession session, boolean startInForegroundRequired) {
        super.onUpdateNotification(session, startInForegroundRequired);
        updateNotification();
    }

    private void loadArtworkForNotification(String artworkUrl) {
        final String cleanUrl = LumenWidgetImageLoader.normalizeArtworkUrl(artworkUrl);
        if (!cleanUrl.isEmpty() && cleanUrl.equals(lastArtworkUrlLoaded)
                && currentArtworkBitmap != null && !currentArtworkBitmap.isRecycled()) {
            LumenWidgetImageLoader.putCachedArtwork(getApplicationContext(), cleanUrl, currentArtworkBitmap);
            updateNotification();
            updateWidgetsImmediate();
            return;
        }
        // Avoid spawning duplicate overlapping downloads for the exact same in-flight artwork URL
        if (!cleanUrl.isEmpty() && cleanUrl.equals(lastArtworkUrlLoaded)) {
            return;
        }

        final long reqGen = artworkRequestGen.incrementAndGet();
        // Immediately clear previous song's bitmap so a stale cover NEVER lingers on the new track!
        currentArtworkBitmap = null;
        lastArtworkUrlLoaded = cleanUrl;

        if (cleanUrl.isEmpty()) {
            updateNotification();
            updateWidgetsImmediate();
            return;
        }

        new Thread(() -> {
            try {
                Bitmap bmp = LumenWidgetImageLoader.fetchSharedBitmap(getApplicationContext(), cleanUrl, 512);
                if (artworkRequestGen.get() != reqGen) {
                    return; // A newer song started while this cover was downloading
                }
                if (bmp != null && !bmp.isRecycled()) {
                    currentArtworkBitmap = bmp;
                    new Handler(Looper.getMainLooper()).post(() -> {
                        if (artworkRequestGen.get() != reqGen) return;
                        updateNotification();
                        updateWidgetsImmediate();
                    });
                }
            } catch (Exception ignored) {}
        }).start();
    }

    public void updateCurrentArtwork(String artworkUrl) {
        String cleanUrl = LumenWidgetImageLoader.normalizeArtworkUrl(artworkUrl);
        LumenPlaybackState state = LumenPlaybackState.get();
        state.artworkUrl = cleanUrl;
        state.save(getApplicationContext());
        // Keep active ExoPlayer MediaMetadata synced so media item refreshes never wipe artwork
        try {
            if (player != null && !cleanUrl.isEmpty()) {
                int idx = player.getCurrentMediaItemIndex();
                MediaItem cur = player.getCurrentMediaItem();
                if (cur != null) {
                    MediaMetadata updatedMeta = cur.mediaMetadata.buildUpon()
                            .setArtworkUri(Uri.parse(cleanUrl))
                            .build();
                    player.replaceMediaItem(idx, cur.buildUpon().setMediaMetadata(updatedMeta).build());
                }
            }
        } catch (Exception ignored) {}
        loadArtworkForNotification(cleanUrl);
        updateNotification();
        updateWidgetsImmediate();
    }

    public void updateNotification() {
        if (player == null || mediaSession == null) return;

        LumenPlaybackState state = LumenPlaybackState.get();
        String title = (state.title != null && !state.title.isEmpty()) ? state.title : "Lumen Music";
        String artist = (state.artist != null && !state.artist.isEmpty()) ? state.artist : "Playing on this device";
        String album = (state.album != null && !state.album.isEmpty()) ? state.album : "Lumen Hi-Fi";
        boolean isPlaying = player.isPlaying();

        Intent prevIntent = new Intent(this, LumenPlaybackService.class).setAction(CompactWidgetProvider.ACTION_PREV);
        PendingIntent prevPendingIntent = PendingIntent.getService(this, 1, prevIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent playPauseIntent = new Intent(this, LumenPlaybackService.class).setAction(CompactWidgetProvider.ACTION_PLAY_PAUSE);
        PendingIntent playPausePendingIntent = PendingIntent.getService(this, 2, playPauseIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent nextIntent = new Intent(this, LumenPlaybackService.class).setAction(CompactWidgetProvider.ACTION_NEXT);
        PendingIntent nextPendingIntent = PendingIntent.getService(this, 3, nextIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_lumen)
                .setContentTitle(title)
                .setContentText(artist)
                .setSubText(album)
                .setContentIntent(sessionActivityPendingIntent)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setOngoing(isPlaying)
                .setSilent(true)
                .setShowWhen(false)
                .addAction(R.drawable.ic_widget_prev, "Previous", prevPendingIntent)
                .addAction(isPlaying ? R.drawable.ic_widget_pause : R.drawable.ic_widget_play, isPlaying ? "Pause" : "Play", playPausePendingIntent)
                .addAction(R.drawable.ic_widget_next, "Next", nextPendingIntent);

        try {
            MediaStyleNotificationHelper.MediaStyle mediaStyle = new MediaStyleNotificationHelper.MediaStyle(mediaSession)
                    .setShowActionsInCompactView(0, 1, 2);
            builder.setStyle(mediaStyle);
        } catch (Exception ignored) {}

        if (currentArtworkBitmap != null && !currentArtworkBitmap.isRecycled()) {
            builder.setLargeIcon(currentArtworkBitmap);
        }

        Notification notification = builder.build();

        try {
            if (isPlaying) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
            } else {
                stopForeground(false);
                NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) {
                    manager.notify(NOTIFICATION_ID, notification);
                }
            }
        } catch (Exception ignored) {}
    }

    public void playTrack(String trackId, String url, String title, String artist, String album, String artworkUrl, long durationMs, long startPositionMs) {
        if (player == null || url == null || url.isEmpty()) return;
        cancelAutoMixIfActive();
        player.setVolume(masterUserVolume);

        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .setTitle(title != null ? title : "Unknown Title")
                .setArtist(artist != null ? artist : "Unknown Artist")
                .setAlbumTitle(album != null ? album : "Lumen Hi-Fi");

        if (artworkUrl != null && !artworkUrl.isEmpty()) {
            try {
                metaBuilder.setArtworkUri(Uri.parse(artworkUrl));
            } catch (Exception ignored) {}
        }

        MediaItem mediaItem = new MediaItem.Builder()
                .setUri(Uri.parse(url))
                .setMediaId(trackId != null ? trackId : url)
                .setMediaMetadata(metaBuilder.build())
                .build();

        player.setMediaItem(mediaItem, Math.max(0, startPositionMs));
        player.prepare();
        player.play();

        LumenPlaybackState state = LumenPlaybackState.get();
        state.trackId = trackId != null ? trackId : "";
        state.title = title != null ? title : "";
        state.artist = artist != null ? artist : "";
        state.album = album != null ? album : "";
        state.artworkUrl = artworkUrl != null ? artworkUrl : "";
        state.durationMs = durationMs;
        state.positionMs = startPositionMs;
        state.isPlaying = true;
        state.save(getApplicationContext());

        applyStudioClarityAudioFx();
        loadArtworkForNotification(artworkUrl);
        updateNotification();
        updateWidgetsImmediate();
    }

    public void togglePlay() {
        if (player == null) return;
        if (player.isPlaying()) {
            player.pause();
        } else {
            player.play();
        }
        updateNotification();
    }

    public void pause() {
        cancelAutoMixIfActive();
        if (player != null) {
            player.pause();
            if (LumenAudioPlugin.getInstance() != null) {
                long dur = player.getDuration();
                LumenAudioPlugin.getInstance().notifyStateChange(false, player.getCurrentPosition(), dur > 0 ? dur : 0);
            }
        }
    }

    public void resume() {
        if (player != null) {
            player.play();
            if (LumenAudioPlugin.getInstance() != null) {
                long dur = player.getDuration();
                LumenAudioPlugin.getInstance().notifyStateChange(true, player.getCurrentPosition(), dur > 0 ? dur : 0);
            }
        }
    }

    public void seekTo(long positionMs) {
        cancelAutoMixIfActive();
        if (player != null) {
            long dur = player.getDuration();
            long safePos = Math.max(0L, positionMs);
            if (dur > 0 && safePos > dur) {
                safePos = dur;
            }
            lastSeekAtMs = System.currentTimeMillis();
            player.seekTo(safePos);
            LumenPlaybackState state = LumenPlaybackState.get();
            state.positionMs = safePos;
            if (LumenAudioPlugin.getInstance() != null) {
                LumenAudioPlugin.getInstance().notifyStateChange(player.getPlayWhenReady(), safePos, dur > 0 ? dur : state.durationMs);
            }
            updateNotification();
        }
    }

    public void setVolume(float volume) {
        masterUserVolume = Math.max(0f, Math.min(1f, volume));
        if (player != null) {
            player.setVolume(masterUserVolume);
        }
    }

    private long lastControlSkipTime = 0;

    public void prev() {
        cancelAutoMixIfActive();
        long now = System.currentTimeMillis();
        if (now - lastControlSkipTime < 250) return;
        lastControlSkipTime = now;

        if (player != null && player.getCurrentPosition() > 3000) {
            player.seekTo(0);
            return;
        }
        if (player != null && player.hasPreviousMediaItem()) {
            player.seekToPreviousMediaItem();
            player.play();
        } else if (LumenAudioPlugin.getInstance() != null) {
            LumenAudioPlugin.getInstance().notifyPrevTrack();
        } else if (player != null) {
            player.seekTo(0);
        }
    }

    public void next() {
        cancelAutoMixIfActive();
        long now = System.currentTimeMillis();
        if (now - lastControlSkipTime < 250) return;
        lastControlSkipTime = now;

        if (player != null && player.hasNextMediaItem()) {
            player.seekToNextMediaItem();
            player.play();
        } else if (LumenAudioPlugin.getInstance() != null) {
            LumenAudioPlugin.getInstance().notifyNextTrack();
        }
    }

    /**
     * Triggered when user taps the Mix pill on Home-Screen Widgets.
     * Asks JS DSP engine to run full AutoMix if alive; falls back seamlessly to native dual-ExoPlayer
     * equal-power + Equalizer bass-swap mixing when WebView is suspended or screen is off.
     */
    public void triggerWidgetMixNext() {
        if (autoMixCoordinator != null && autoMixCoordinator.isTransitionActive()) {
            cancelAutoMixIfActive();
            return;
        }
        if (LumenAudioPlugin.getInstance() != null) {
            LumenAudioPlugin.getInstance().notifyAutoMixRequested();
        }
        progressHandler.postDelayed(() -> {
            if (autoMixCoordinator != null && !autoMixCoordinator.isTransitionActive() && player != null) {
                int nextIdx = player.getNextMediaItemIndex();
                if (nextIdx != C.INDEX_UNSET && nextIdx >= 0 && nextIdx < player.getMediaItemCount()) {
                    MediaItem nextItem = player.getMediaItemAt(nextIdx);
                    androidx.media3.common.MediaMetadata meta = nextItem.mediaMetadata;
                    String title = meta.title != null ? meta.title.toString() : "Next Track";
                    String artist = meta.artist != null ? meta.artist.toString() : "";
                    String album = meta.albumTitle != null ? meta.albumTitle.toString() : "Lumen Hi-Fi";
                    String art = meta.artworkUri != null ? meta.artworkUri.toString() : "";
                    String uri = nextItem.localConfiguration != null ? nextItem.localConfiguration.uri.toString() : "";
                    if (!uri.isEmpty()) {
                        executeAutoMixTransition(
                                nextItem.mediaId,
                                uri,
                                title,
                                artist,
                                album,
                                art,
                                0L,
                                4200L,
                                1.0f,
                                true,
                                1.0f,
                                true,
                                "equal_power"
                        );
                    }
                }
            }
        }, 420L);
    }

    public void setRepeatMode(int mode) {
        if (player != null) {
            int exoMode = Player.REPEAT_MODE_OFF;
            if (mode == 1) exoMode = Player.REPEAT_MODE_ALL;
            else if (mode == 2) exoMode = Player.REPEAT_MODE_ONE;
            player.setRepeatMode(exoMode);
        }
    }

    public void setNativeQueue(java.util.List<MediaItem> items, int startIndex, long startPositionMs) {
        setNativeQueue(items, startIndex, startPositionMs, false);
    }

    public void setNativeQueue(java.util.List<MediaItem> items, int startIndex, long startPositionMs, boolean autoPlay) {
        if (player == null || items == null || items.isEmpty()) return;
        MediaItem current = player.getCurrentMediaItem();

        // When syncing queue in the background (!autoPlay), NEVER interrupt or reset current playback!
        if (!autoPlay && current != null && current.mediaId != null) {
            int foundIndex = -1;
            for (int i = 0; i < items.size(); i++) {
                MediaItem mi = items.get(i);
                if (mi != null && current.mediaId.equals(mi.mediaId)) {
                    foundIndex = i;
                    break;
                }
            }
            if (foundIndex != -1) {
                // Current track matches an entry in incoming queue;
                // Seamlessly update upcoming items without resetting playback or re-buffering!
                int curIndex = player.getCurrentMediaItemIndex();
                int total = player.getMediaItemCount();
                if (total > curIndex + 1) {
                    player.removeMediaItems(curIndex + 1, total);
                }
                if (foundIndex + 1 < items.size()) {
                    java.util.List<MediaItem> futureItems = items.subList(foundIndex + 1, items.size());
                    player.addMediaItems(futureItems);
                }
                return;
            } else {
                // Current track was not included; append incoming items as future tracks
                player.addMediaItems(items);
                return;
            }
        }

        int validIndex = Math.max(0, Math.min(startIndex, items.size() - 1));
        MediaItem target = items.get(validIndex);
        // On explicit autoPlay=true, ALWAYS stop prior media and load the requested track cleanly
        // so selecting a new song can NEVER leave the previous song playing!
        if (autoPlay) {
            player.stop();
        }
        player.setMediaItems(items, validIndex, Math.max(0, startPositionMs));
        player.setPlayWhenReady(autoPlay);
        player.prepare();
        if (autoPlay) {
            acquireWakeLocks();
            player.play();
            if (target != null && target.mediaMetadata != null) {
                LumenPlaybackState state = LumenPlaybackState.get();
                state.trackId = target.mediaId != null ? target.mediaId : "";
                state.title = target.mediaMetadata.title != null ? target.mediaMetadata.title.toString() : "";
                state.artist = target.mediaMetadata.artist != null ? target.mediaMetadata.artist.toString() : "";
                state.album = target.mediaMetadata.albumTitle != null ? target.mediaMetadata.albumTitle.toString() : "";
                state.artworkUrl = target.mediaMetadata.artworkUri != null ? target.mediaMetadata.artworkUri.toString() : "";
                state.positionMs = Math.max(0, startPositionMs);
                state.isPlaying = true;
                state.save(getApplicationContext());
                applyStudioClarityAudioFx();
                loadArtworkForNotification(state.artworkUrl);
                updateNotification();
                updateWidgetsImmediate();
            }
        }
    }

    public long getCurrentPosition() {
        return player != null ? player.getCurrentPosition() : 0;
    }

    public long getDuration() {
        return player != null ? player.getDuration() : 0;
    }

    public boolean isPlaying() {
        return player != null && player.isPlaying();
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // Only keep the player notification alive if music is actively playing!
        // When the app is closed and NOT playing, immediately dismiss the player notification.
        if (player == null || !player.isPlaying()) {
            try {
                stopForeground(true);
                NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) {
                    manager.cancel(NOTIFICATION_ID);
                }
            } catch (Exception ignored) {}
            releaseWakeLocks();
            stopSelf();
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        try {
            stopForeground(true);
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                manager.cancel(NOTIFICATION_ID);
            }
        } catch (Exception ignored) {}
        releaseStudioClarityAudioFx();
        releaseWakeLocks();
        if (autoMixCoordinator != null) {
            autoMixCoordinator.release();
        }
        instance = null;
        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        super.onDestroy();
    }

    private MediaItem buildMediaItem(String trackId, String url, String title, String artist, String album, String artworkUrl) {
        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .setTitle(title != null ? title : "Unknown Title")
                .setArtist(artist != null ? artist : "Unknown Artist")
                .setAlbumTitle(album != null ? album : "Lumen Hi-Fi");
        if (artworkUrl != null && !artworkUrl.isEmpty()) {
            try {
                metaBuilder.setArtworkUri(Uri.parse(artworkUrl));
            } catch (Exception ignored) {}
        }
        return new MediaItem.Builder()
                .setUri(Uri.parse(url))
                .setMediaId(trackId != null && !trackId.isEmpty() ? trackId : url)
                .setMediaMetadata(metaBuilder.build())
                .build();
    }

    private void cancelAutoMixIfActive() {
        if (autoMixCoordinator != null && autoMixCoordinator.isTransitionActive()) {
            autoMixCoordinator.cancel(player, masterUserVolume);
            if (LumenAudioPlugin.getInstance() != null) {
                LumenAudioPlugin.getInstance().notifyAutoMixEvent("cancelled", 0f, "", "Cancelled");
            }
        }
    }

    public void cancelAutoMixTransition() {
        if (autoMixCoordinator != null) {
            autoMixCoordinator.cancel(player, masterUserVolume);
        }
    }

    public void prepareAutoMixDeck(
            String trackId,
            String url,
            String title,
            String artist,
            String album,
            String artworkUrl,
            long entryPositionMs,
            float tempoRatio,
            boolean preservePitch
    ) {
        if (autoMixCoordinator == null || url == null || url.isEmpty()) return;
        MediaItem item = buildMediaItem(trackId, url, title, artist, album, artworkUrl);
        autoMixCoordinator.prepareDeck(item, entryPositionMs, tempoRatio, preservePitch);
    }

    public void executeAutoMixTransition(
            String trackId,
            String url,
            String title,
            String artist,
            String album,
            String artworkUrl,
            long entryPositionMs,
            long durationMs,
            float tempoRatio,
            boolean preservePitch,
            float gainCompensationLinear,
            boolean enableBassSwapEq,
            String curveShape
    ) {
        if (autoMixCoordinator == null || url == null || url.isEmpty()) {
            if (LumenAudioPlugin.getInstance() != null) {
                LumenAudioPlugin.getInstance().notifyAutoMixEvent("error", 0f, trackId, "Invalid incoming stream");
            }
            return;
        }
        // Only release system Equalizer if inline LumenDjAudioProcessor is unavailable
        // (avoids tearing down Android audio effects mid-stream, which causes a 0.3-0.5s glitch!)
        if (enableBassSwapEq && primaryDjProcessor == null) {
            releaseStudioClarityAudioFx();
        }
        final MediaItem incomingItem = buildMediaItem(trackId, url, title, artist, album, artworkUrl);
        autoMixCoordinator.executeTransition(
                player,
                primaryDjProcessor,
                masterUserVolume,
                incomingItem,
                entryPositionMs,
                durationMs,
                tempoRatio,
                preservePitch,
                gainCompensationLinear,
                enableBassSwapEq,
                curveShape != null ? curveShape : "equal_power",
                new LumenAutoMixCoordinator.Callback() {
                    @Override
                    public void onProgress(float progress) {
                        if (LumenAudioPlugin.getInstance() != null) {
                            LumenAudioPlugin.getInstance().notifyAutoMixEvent("mixing", progress, trackId, null);
                        }
                    }

                    @Override
                    public void onCompleted(ExoPlayer incomingPlayer, MediaItem item) {
                        promoteAutoMixDeck(incomingPlayer, item, title, artist, album, artworkUrl);
                    }

                    @Override
                    public void onCancelled() {
                        applyStudioClarityAudioFx();
                        if (LumenAudioPlugin.getInstance() != null) {
                            LumenAudioPlugin.getInstance().notifyAutoMixEvent("cancelled", 0f, trackId, "Cancelled");
                        }
                    }

                    @Override
                    public void onError(String message) {
                        applyStudioClarityAudioFx();
                        if (LumenAudioPlugin.getInstance() != null) {
                            LumenAudioPlugin.getInstance().notifyAutoMixEvent("error", 0f, trackId, message);
                        }
                    }
                }
        );
    }

    private void promoteAutoMixDeck(
            ExoPlayer incomingPlayer,
            MediaItem item,
            String title,
            String artist,
            String album,
            String artworkUrl
    ) {
        if (incomingPlayer == null) return;
        int prevRepeatMode = Player.REPEAT_MODE_OFF;
        boolean prevShuffle = false;
        ExoPlayer oldPlayer = player;
        if (oldPlayer != null) {
            prevRepeatMode = oldPlayer.getRepeatMode();
            prevShuffle = oldPlayer.getShuffleModeEnabled();
            if (primaryPlayerListener != null) {
                try { oldPlayer.removeListener(primaryPlayerListener); } catch (Exception ignored) {}
            }
        }

        player = incomingPlayer;
        if (autoMixCoordinator != null) {
            LumenDjAudioProcessor promotedProc = autoMixCoordinator.consumeIncomingDjProcessor();
            if (promotedProc != null) {
                primaryDjProcessor = promotedProc;
                primaryDjProcessor.resetToNeutral();
            }
        }
        if (musicAudioAttributes != null) {
            player.setAudioAttributes(musicAudioAttributes, true);
        }
        player.setRepeatMode(prevRepeatMode);
        player.setShuffleModeEnabled(prevShuffle);
        player.setVolume(masterUserVolume);
        if (primaryPlayerListener != null) {
            player.addListener(primaryPlayerListener);
        }
        forwardingPlayer = createForwardingPlayer(player);
        if (mediaSession != null) {
            mediaSession.setPlayer(forwardingPlayer);
        }

        if (oldPlayer != null && oldPlayer != player) {
            try {
                oldPlayer.stop();
                oldPlayer.clearMediaItems();
                oldPlayer.release();
            } catch (Exception ignored) {}
        }

        LumenPlaybackState state = LumenPlaybackState.get();
        state.trackId = item.mediaId;
        state.title = title != null ? title : "Unknown Title";
        state.artist = artist != null ? artist : "Unknown Artist";
        state.album = album != null ? album : "Lumen Hi-Fi";
        state.artworkUrl = artworkUrl != null ? artworkUrl : "";
        state.positionMs = player.getCurrentPosition();
        state.durationMs = Math.max(0L, player.getDuration());
        state.isPlaying = true;
        state.save(getApplicationContext());

        applyStudioClarityAudioFx();
        loadArtworkForNotification(state.artworkUrl);
        updateNotification();
        updateWidgetsImmediate();

        progressHandler.removeCallbacks(progressRunnable);
        progressHandler.post(progressRunnable);

        if (LumenAudioPlugin.getInstance() != null) {
            LumenAudioPlugin.getInstance().notifyStateChange(true, state.positionMs, state.durationMs);
            LumenAudioPlugin.getInstance().notifyAutoMixEvent("completed", 1.0f, item.mediaId, null);
        }
    }
}
