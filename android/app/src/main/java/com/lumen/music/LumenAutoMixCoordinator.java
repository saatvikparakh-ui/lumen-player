package com.lumen.music;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.audiofx.Equalizer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Coordinates dual-ExoPlayer overlapping playback, equal-power gain envelopes,
 * pitch-preserving tempo matching, and bounded in-memory PCM analysis for Lumen AutoMix on Android.
 */
@OptIn(markerClass = UnstableApi.class)
public class LumenAutoMixCoordinator {

    public interface Callback {
        void onProgress(float progress);
        void onCompleted(ExoPlayer incomingPlayer, MediaItem item);
        void onCancelled();
        void onError(String message);
    }

    public static class PcmAnalysisResult {
        public final int sampleRate;
        public final float[] samples;

        public PcmAnalysisResult(int sampleRate, float[] samples) {
            this.sampleRate = sampleRate;
            this.samples = samples;
        }
    }

    private final Context context;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicInteger opGen = new AtomicInteger(0);

    @Nullable
    private ExoPlayer incomingPlayer = null;
    @Nullable
    private MediaItem preparedMediaItem = null;
    private String preparedTrackId = "";
    private Runnable mixTickRunnable = null;
    private Runnable waitReadyTimeoutRunnable = null;
    @Nullable
    private Equalizer outgoingMixEq = null;
    @Nullable
    private Equalizer incomingMixEq = null;
    @Nullable
    private LumenDjAudioProcessor incomingDjProcessor = null;
    @Nullable
    private LumenDjAudioProcessor activeOutgoingDjProcessor = null;

    public LumenAutoMixCoordinator(@NonNull Context context) {
        this.context = context.getApplicationContext();
    }

    @Nullable
    public LumenDjAudioProcessor consumeIncomingDjProcessor() {
        LumenDjAudioProcessor p = incomingDjProcessor;
        incomingDjProcessor = null;
        return p;
    }

    private ExoPlayer buildSecondaryPlayer() {
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .setUsage(C.USAGE_MEDIA)
                .build();

        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(2500, 6000, 180, 150)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();

        final LumenDjAudioProcessor djProc = new LumenDjAudioProcessor();
        this.incomingDjProcessor = djProc;

        DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(context) {
            @Nullable
            @Override
            protected AudioSink buildAudioSink(
                    Context ctx,
                    boolean enableFloatOutput,
                    boolean enableAudioTrackPlaybackParams
            ) {
                return new DefaultAudioSink.Builder(ctx)
                        .setEnableFloatOutput(enableFloatOutput)
                        .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                        .setAudioProcessors(new AudioProcessor[] { djProc })
                        .build();
            }
        };

        // Never request competing AudioFocus while secondary deck fades in, and share 160MB disk cache
        ExoPlayer secondary = new ExoPlayer.Builder(context, renderersFactory)
                .setMediaSourceFactory(LumenMediaCacheHolder.createMediaSourceFactory(context))
                .setLoadControl(loadControl)
                .setAudioAttributes(attrs, false)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build();
        secondary.setSeekParameters(SeekParameters.EXACT);
        secondary.setVolume(0f);
        return secondary;
    }

    public void prepareDeck(
            @NonNull MediaItem item,
            long entryPositionMs,
            float tempoRatio,
            boolean preservePitch
    ) {
        mainHandler.post(() -> {
            if (item.mediaId.equals(preparedTrackId) && incomingPlayer != null) {
                return;
            }
            releaseIncomingPlayerOnly();
            preparedTrackId = item.mediaId;
            preparedMediaItem = item;
            incomingPlayer = buildSecondaryPlayer();

            float clampedRatio = Math.max(0.90f, Math.min(1.10f, tempoRatio));
            incomingPlayer.setPlaybackParameters(
                    new PlaybackParameters(clampedRatio, preservePitch ? 1.0f : clampedRatio)
            );
            incomingPlayer.setMediaItem(item, Math.max(0L, entryPositionMs));
            incomingPlayer.setPlayWhenReady(false);
            incomingPlayer.prepare();
        });
    }

    public void executeTransition(
            @Nullable final ExoPlayer outgoingPlayer,
            @Nullable final LumenDjAudioProcessor outgoingDjProcessor,
            final float masterVolume,
            @NonNull final MediaItem item,
            final long entryPositionMs,
            final long durationMs,
            final float tempoRatio,
            final boolean preservePitch,
            final float gainCompensationLinear,
            final boolean enableBassSwapEq,
            @NonNull final String curveShape,
            @NonNull final Callback callback
    ) {
        final int currentGen = opGen.incrementAndGet();
        mainHandler.post(() -> {
            clearRunnables();
            releaseMixEqualizers();
            this.activeOutgoingDjProcessor = outgoingDjProcessor;
            if (outgoingDjProcessor != null) outgoingDjProcessor.resetToNeutral();

            boolean reusePrepared = incomingPlayer != null && item.mediaId.equals(preparedTrackId);
            if (!reusePrepared) {
                releaseIncomingPlayerOnly();
                preparedTrackId = item.mediaId;
                preparedMediaItem = item;
                incomingPlayer = buildSecondaryPlayer();
                incomingPlayer.setMediaItem(item, Math.max(0L, entryPositionMs));
            } else if (entryPositionMs > 0) {
                // Skip redundant seekTo if already pre-buffered near entryPositionMs
                // (prevents ExoPlayer from flushing its decoded buffer and causing a 0.5s pause!)
                try {
                    long curPos = incomingPlayer.getCurrentPosition();
                    if (Math.abs(curPos - entryPositionMs) > 350L) {
                        incomingPlayer.seekTo(entryPositionMs);
                    }
                } catch (Exception ignored) {}
            }

            final ExoPlayer deckIn = incomingPlayer;
            if (deckIn == null) {
                callback.onError("Could not allocate secondary ExoPlayer deck");
                return;
            }

            final float safeTempo = Math.max(0.90f, Math.min(1.10f, tempoRatio));
            deckIn.setPlaybackParameters(new PlaybackParameters(safeTempo, preservePitch ? 1.0f : safeTempo));
            deckIn.setVolume(0f);
            deckIn.setPlayWhenReady(false);

            final Runnable startMixEnvelope = new Runnable() {
                private boolean started = false;

                @Override
                public void run() {
                    if (started || opGen.get() != currentGen) return;
                    started = true;
                    clearTimeoutRunnable();

                    final long startTime = System.currentTimeMillis();
                    final long fadeMs = Math.max(800L, Math.min(30000L, durationMs));
                    final float safeGainTrim = Math.max(0.55f, Math.min(1.15f, gainCompensationLinear));
                    final boolean useDjSCurve = "dj_s_curve".equals(curveShape);

                    deckIn.play();

                    if (enableBassSwapEq) {
                        if (outgoingDjProcessor != null || incomingDjProcessor != null) {
                            if (incomingDjProcessor != null) {
                                incomingDjProcessor.setDjParams(-12.5f, 0f, 0f, 20f, 0f, 375);
                            }
                        } else {
                            outgoingMixEq = attachBassSwapEq(outgoingPlayer);
                            incomingMixEq = attachBassSwapEq(deckIn);
                            setLowBandAttenuation(incomingMixEq, -1050);
                        }
                    }

                    mixTickRunnable = new Runnable() {
                        @Override
                        public void run() {
                            if (opGen.get() != currentGen || incomingPlayer != deckIn) {
                                return;
                            }
                            long elapsed = System.currentTimeMillis() - startTime;
                            float p = Math.min(1.0f, Math.max(0.0f, (float) elapsed / (float) fadeMs));

                            double shaped = useDjSCurve
                                    ? 0.5 * (1.0 - Math.cos(p * Math.PI))
                                    : p;
                            double angle = shaped * Math.PI * 0.5;
                            float outVol = (float) (Math.cos(angle) * masterVolume);
                            float inVol = (float) (Math.sin(angle) * masterVolume * safeGainTrim);

                            if (outgoingPlayer != null) {
                                try {
                                    outgoingPlayer.setVolume(Math.max(0f, Math.min(1f, outVol)));
                                } catch (Exception ignored) {}
                            }
                            try {
                                deckIn.setVolume(Math.max(0f, Math.min(1f, inVol)));
                            } catch (Exception ignored) {}

                            if (enableBassSwapEq) {
                                if (outgoingDjProcessor != null || incomingDjProcessor != null) {
                                    float outLowDb = -12.5f * Math.min(1.0f, p / 0.56f);
                                    float outMidDb = -4.5f * Math.min(1.0f, p / 0.58f);
                                    float hpProgress = Math.max(0.0f, Math.min(1.0f, (p - 0.16f) / 0.72f));
                                    float outHpfHz = (float) (24.0 * Math.pow(280.0 / 24.0, hpProgress));
                                    float echoSend = "short_clean".equals(curveShape)
                                            ? (p < 0.35f ? 0.22f * (p / 0.35f) : 0.22f * Math.max(0f, 1f - (p - 0.35f) / 0.55f))
                                            : 0f;
                                    if (outgoingDjProcessor != null) {
                                        outgoingDjProcessor.setDjParams(outLowDb, outMidDb, 0f, outHpfHz, echoSend, 375);
                                    }
                                    if (incomingDjProcessor != null) {
                                        float inSweep = Math.max(0.0f, Math.min(1.0f, (p - 0.22f) / 0.42f));
                                        float inLowDb = -12.5f * (1.0f - inSweep);
                                        incomingDjProcessor.setDjParams(inLowDb, 0f, 0f, 20f, 0f, 375);
                                    }
                                } else {
                                    int outBassMb = (int) Math.round(-900.0 * Math.min(1.0f, p / 0.62f));
                                    float inSweep = Math.max(0.0f, Math.min(1.0f, (p - 0.14f) / 0.58f));
                                    int inBassMb = (int) Math.round(-1050.0 * (1.0f - inSweep));
                                    setLowBandAttenuation(outgoingMixEq, outBassMb);
                                    setLowBandAttenuation(incomingMixEq, inBassMb);
                                }
                            }

                            if (safeTempo != 1.0f && p >= 0.6f) {
                                float relax = (p - 0.6f) / 0.4f;
                                float blendedRate = safeTempo + (1.0f - safeTempo) * relax;
                                try {
                                    deckIn.setPlaybackParameters(
                                            new PlaybackParameters(blendedRate, preservePitch ? 1.0f : blendedRate)
                                    );
                                } catch (Exception ignored) {}
                            }

                            callback.onProgress(p);

                            if (p >= 1.0f) {
                                clearRunnables();
                                releaseMixEqualizers();
                                if (outgoingDjProcessor != null) outgoingDjProcessor.resetToNeutral();
                                if (incomingDjProcessor != null) incomingDjProcessor.resetToNeutral();
                                activeOutgoingDjProcessor = null;
                                try {
                                    deckIn.setVolume(Math.max(0f, Math.min(1f, masterVolume)));
                                    deckIn.setPlaybackParameters(new PlaybackParameters(1.0f, 1.0f));
                                } catch (Exception ignored) {}

                                ExoPlayer promoted = incomingPlayer;
                                incomingPlayer = null;
                                preparedTrackId = "";
                                preparedMediaItem = null;
                                callback.onCompleted(promoted, item);
                            } else {
                                mainHandler.postDelayed(this, 16);
                            }
                        }
                    };
                    mainHandler.post(mixTickRunnable);
                }
            };

            if (deckIn.getPlaybackState() == Player.STATE_READY) {
                startMixEnvelope.run();
                return;
            }

            final Player.Listener readyListener = new Player.Listener() {
                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    if (opGen.get() != currentGen) {
                        deckIn.removeListener(this);
                        return;
                    }
                    if (playbackState == Player.STATE_READY) {
                        deckIn.removeListener(this);
                        startMixEnvelope.run();
                    }
                }

                @Override
                public void onPlayerError(@NonNull PlaybackException error) {
                    deckIn.removeListener(this);
                    if (opGen.get() == currentGen) {
                        cancelInternal(false);
                        callback.onError("Incoming track buffering failed");
                    }
                }
            };
            deckIn.addListener(readyListener);
            deckIn.prepare();

            waitReadyTimeoutRunnable = () -> {
                deckIn.removeListener(readyListener);
                if (opGen.get() == currentGen) {
                    if (deckIn.getPlaybackState() == Player.STATE_READY
                            || deckIn.getPlaybackState() == Player.STATE_BUFFERING) {
                        startMixEnvelope.run();
                    } else {
                        cancelInternal(false);
                        callback.onError("Incoming track timed out while preparing");
                    }
                }
            };
            mainHandler.postDelayed(waitReadyTimeoutRunnable, 3000L);
        });
    }

    public boolean isTransitionActive() {
        return mixTickRunnable != null || waitReadyTimeoutRunnable != null;
    }

    public void cancel(@Nullable ExoPlayer outgoingPlayer, float restoreVolume) {
        opGen.incrementAndGet();
        mainHandler.post(() -> {
            cancelInternal(outgoingPlayer != null);
            if (outgoingPlayer != null) {
                try {
                    outgoingPlayer.setVolume(Math.max(0f, Math.min(1f, restoreVolume)));
                } catch (Exception ignored) {}
            }
        });
    }

    private void cancelInternal(boolean notifyIdle) {
        clearRunnables();
        releaseMixEqualizers();
        if (activeOutgoingDjProcessor != null) {
            activeOutgoingDjProcessor.resetToNeutral();
            activeOutgoingDjProcessor = null;
        }
        if (incomingDjProcessor != null) {
            incomingDjProcessor.resetToNeutral();
        }
        releaseIncomingPlayerOnly();
    }

    @Nullable
    private Equalizer attachBassSwapEq(@Nullable ExoPlayer target) {
        if (target == null) return null;
        try {
            int sessionId = target.getAudioSessionId();
            if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId == 0) return null;
            Equalizer eq = new Equalizer(0, sessionId);
            eq.setEnabled(true);
            return eq;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void setLowBandAttenuation(@Nullable Equalizer eq, int targetMillibels) {
        if (eq == null) return;
        try {
            short[] range = eq.getBandLevelRange();
            short minLevel = range != null && range.length >= 2 ? range[0] : -1500;
            short maxLevel = range != null && range.length >= 2 ? range[1] : 1500;
            short bands = eq.getNumberOfBands();
            int clampBand0 = Math.max(minLevel, Math.min(maxLevel, targetMillibels));
            int clampBand1 = Math.max(minLevel, Math.min(maxLevel, (int) Math.round(targetMillibels * 0.65)));
            if (bands >= 1) eq.setBandLevel((short) 0, (short) clampBand0);
            if (bands >= 2) eq.setBandLevel((short) 1, (short) clampBand1);
        } catch (Throwable ignored) {}
    }

    private void releaseMixEqualizers() {
        if (outgoingMixEq != null) {
            try { outgoingMixEq.release(); } catch (Throwable ignored) {}
            outgoingMixEq = null;
        }
        if (incomingMixEq != null) {
            try { incomingMixEq.release(); } catch (Throwable ignored) {}
            incomingMixEq = null;
        }
    }

    private void clearTimeoutRunnable() {
        if (waitReadyTimeoutRunnable != null) {
            mainHandler.removeCallbacks(waitReadyTimeoutRunnable);
            waitReadyTimeoutRunnable = null;
        }
    }

    private void clearRunnables() {
        clearTimeoutRunnable();
        if (mixTickRunnable != null) {
            mainHandler.removeCallbacks(mixTickRunnable);
            mixTickRunnable = null;
        }
    }

    public void release() {
        opGen.incrementAndGet();
        clearRunnables();
        releaseIncomingPlayerOnly();
    }

    private void releaseIncomingPlayerOnly() {
        preparedTrackId = "";
        preparedMediaItem = null;
        if (incomingPlayer != null) {
            try {
                incomingPlayer.stop();
                incomingPlayer.clearMediaItems();
                incomingPlayer.release();
            } catch (Exception ignored) {}
            incomingPlayer = null;
        }
    }

    /**
     * Decodes up to maxSeconds of permitted local/stream audio strictly into a bounded downsampled
     * mono float buffer (~11025 Hz) in memory for DSP BPM, beat, key, and loudness analysis.
     * Never writes audio data to disk.
     */
    @Nullable
    public static PcmAnalysisResult decodeWindowedMonoPcm(
            @NonNull Context ctx,
            @NonNull String url,
            int maxSeconds,
            int startOffsetSec
    ) {
        MediaExtractor extractor = new MediaExtractor();
        MediaCodec codec = null;
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("User-Agent", "Lumen-Android-AutoMix/1.2");
            if (url.startsWith("http://") || url.startsWith("https://")) {
                extractor.setDataSource(ctx, Uri.parse(url), headers);
            } else {
                extractor.setDataSource(url);
            }

            int audioTrackIndex = -1;
            MediaFormat audioFormat = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat fmt = extractor.getTrackFormat(i);
                String mime = fmt.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    audioTrackIndex = i;
                    audioFormat = fmt;
                    break;
                }
            }
            if (audioTrackIndex < 0 || audioFormat == null) return null;

            extractor.selectTrack(audioTrackIndex);
            if (startOffsetSec > 0) {
                extractor.seekTo(startOffsetSec * 1_000_000L, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
            }
            String mime = audioFormat.getString(MediaFormat.KEY_MIME);
            if (mime == null) return null;

            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(audioFormat, null, null, 0);
            codec.start();

            int sampleRate = audioFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                    ? audioFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 44100;
            int channels = audioFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                    ? audioFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 2;

            // Downsample cleanly to ~11025 Hz during decode extraction so memory remains tiny (<1MB)
            int targetRate = 11025;
            int decimation = Math.max(1, Math.round((float) sampleRate / (float) targetRate));
            int effectiveRate = Math.max(8000, sampleRate / decimation);
            int maxOutSamples = Math.min(240_000, effectiveRate * Math.max(8, Math.min(25, maxSeconds)));

            float[] outSamples = new float[maxOutSamples];
            int outCount = 0;
            int frameCounter = 0;

            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inputDone = false;
            boolean outputDone = false;
            long deadlineMs = System.currentTimeMillis() + 3800L;

            while (!outputDone && outCount < maxOutSamples && System.currentTimeMillis() < deadlineMs) {
                if (!inputDone) {
                    int inIdx = codec.dequeueInputBuffer(8000);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            int sampleSize = extractor.readSampleData(inBuf, 0);
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                inputDone = true;
                            } else {
                                long ptsUs = extractor.getSampleTime();
                                codec.queueInputBuffer(inIdx, 0, sampleSize, ptsUs, 0);
                                extractor.advance();
                            }
                        }
                    }
                }

                int outIdx = codec.dequeueOutputBuffer(info, 8000);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        sampleRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        decimation = Math.max(1, Math.round((float) sampleRate / (float) targetRate));
                        effectiveRate = Math.max(8000, sampleRate / decimation);
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channels = Math.max(1, outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
                    }
                } else if (outIdx >= 0) {
                    ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                    if (outBuf != null && info.size > 0) {
                        outBuf.position(info.offset);
                        outBuf.limit(info.offset + info.size);
                        outBuf.order(ByteOrder.LITTLE_ENDIAN);

                        int stride = Math.max(1, channels) * 2;
                        while (outBuf.remaining() >= stride && outCount < maxOutSamples) {
                            float sum = 0f;
                            for (int ch = 0; ch < channels; ch++) {
                                sum += outBuf.getShort() / 32768f;
                            }
                            if ((frameCounter % decimation) == 0) {
                                outSamples[outCount++] = sum / channels;
                            }
                            frameCounter++;
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        outputDone = true;
                    }
                }
            }

            if (outCount < 4096) return null;
            float[] trimmed = new float[outCount];
            System.arraycopy(outSamples, 0, trimmed, 0, outCount);
            return new PcmAnalysisResult(effectiveRate, trimmed);
        } catch (Throwable ignored) {
            return null;
        } finally {
            try {
                if (codec != null) {
                    codec.stop();
                    codec.release();
                }
            } catch (Exception ignored) {}
            try {
                extractor.release();
            } catch (Exception ignored) {}
        }
    }
}
