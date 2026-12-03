package com.lumen.music;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;
import androidx.media3.common.util.UnstableApi;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Real-time Media3 BaseAudioProcessor providing studio DJ club-mixer DSP on Android:
 * - Zero-latency bit-exact passthrough when idle (zero sound coloration during normal playback!)
 * - 24 dB/oct 3-band Linkwitz-Riley (LR4) EQ isolator (hard bass swap + mid vocal carve)
 * - Swept 2nd-order Butterworth High-Pass Filter (20 Hz -> 380 Hz)
 * - Beat-synced stereo dub-echo feedback bus with warm lowpass damping
 * - Soft-knee true-peak safety limiter above 0.92
 */
@OptIn(markerClass = UnstableApi.class)
public class LumenDjAudioProcessor extends BaseAudioProcessor {

    private static final class Biquad {
        double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
        double x1L = 0, x2L = 0, y1L = 0, y2L = 0;
        double x1R = 0, x2R = 0, y1R = 0, y2R = 0;

        void reset() {
            x1L = x2L = y1L = y2L = 0;
            x1R = x2R = y1R = y2R = 0;
        }

        void setLowpass(double fc, double sr) {
            double clamped = Math.max(20.0, Math.min(sr * 0.45, fc));
            double w0 = 2.0 * Math.PI * clamped / sr;
            double cosW = Math.cos(w0);
            double alpha = Math.sin(w0) / (2.0 * 0.70710678);
            double a0 = 1.0 + alpha;
            b0 = ((1.0 - cosW) * 0.5) / a0;
            b1 = (1.0 - cosW) / a0;
            b2 = b0;
            a1 = (-2.0 * cosW) / a0;
            a2 = (1.0 - alpha) / a0;
        }

        void setHighpass(double fc, double sr) {
            double clamped = Math.max(20.0, Math.min(sr * 0.45, fc));
            double w0 = 2.0 * Math.PI * clamped / sr;
            double cosW = Math.cos(w0);
            double alpha = Math.sin(w0) / (2.0 * 0.70710678);
            double a0 = 1.0 + alpha;
            b0 = ((1.0 + cosW) * 0.5) / a0;
            b1 = -(1.0 + cosW) / a0;
            b2 = b0;
            a1 = (-2.0 * cosW) / a0;
            a2 = (1.0 - alpha) / a0;
        }

        double processL(double x) {
            double y = b0 * x + b1 * x1L + b2 * x2L - a1 * y1L - a2 * y2L;
            x2L = x1L; x1L = x; y2L = y1L; y1L = y;
            return y;
        }

        double processR(double x) {
            double y = b0 * x + b1 * x1R + b2 * x2R - a1 * y1R - a2 * y2R;
            x2R = x1R; x1R = x; y2R = y1R; y1R = y;
            return y;
        }
    }

    // Volatile DJ parameters updated lock-free from main thread during transitions
    private volatile boolean dspActive = false;
    private volatile float lowGainLinear = 1.0f;
    private volatile float midGainLinear = 1.0f;
    private volatile float highGainLinear = 1.0f;
    private volatile float hpfCutoffHz = 20.0f;
    private volatile float echoWetGain = 0.0f;
    private volatile int echoDelayMs = 375;

    private int sampleRate = 44100;
    private int channelCount = 2;
    private float appliedHpfHz = 20.0f;

    // 24 dB/oct Linkwitz-Riley 3-band crossover filters (240 Hz & 2600 Hz)
    private final Biquad lpLow1 = new Biquad();
    private final Biquad lpLow2 = new Biquad();
    private final Biquad hpLow1 = new Biquad();
    private final Biquad hpLow2 = new Biquad();
    private final Biquad lpMid1 = new Biquad();
    private final Biquad lpMid2 = new Biquad();
    private final Biquad hpMid1 = new Biquad();
    private final Biquad hpMid2 = new Biquad();
    private final Biquad sweepHpf = new Biquad();

    // Stereo dub-echo ring buffer (up to 1.25s)
    private float[] echoBufL = new float[0];
    private float[] echoBufR = new float[0];
    private int echoWrite = 0;
    private float echoLpL = 0f;
    private float echoLpR = 0f;

    public void setDjParams(
            float lowDb,
            float midDb,
            float highDb,
            float hpfHz,
            float echoWet,
            int delayMs
    ) {
        this.lowGainLinear = (float) Math.pow(10.0, Math.max(-24.0, Math.min(6.0, lowDb)) / 20.0);
        this.midGainLinear = (float) Math.pow(10.0, Math.max(-18.0, Math.min(6.0, midDb)) / 20.0);
        this.highGainLinear = (float) Math.pow(10.0, Math.max(-18.0, Math.min(6.0, highDb)) / 20.0);
        this.hpfCutoffHz = Math.max(20.0f, Math.min(480.0f, hpfHz));
        this.echoWetGain = Math.max(0.0f, Math.min(0.45f, echoWet));
        this.echoDelayMs = Math.max(120, Math.min(900, delayMs));
        this.dspActive =
                Math.abs(lowDb) > 0.25f
                || Math.abs(midDb) > 0.25f
                || Math.abs(highDb) > 0.25f
                || hpfHz > 32.0f
                || echoWet > 0.01f;
    }

    public void resetToNeutral() {
        this.dspActive = false;
        this.lowGainLinear = 1.0f;
        this.midGainLinear = 1.0f;
        this.highGainLinear = 1.0f;
        this.hpfCutoffHz = 20.0f;
        this.echoWetGain = 0.0f;
        this.echoLpL = 0f;
        this.echoLpR = 0f;
    }

    @NonNull
    @Override
    protected AudioFormat onConfigure(@NonNull AudioFormat inputAudioFormat) throws UnhandledAudioFormatException {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT) {
            throw new UnhandledAudioFormatException(inputAudioFormat);
        }
        this.sampleRate = inputAudioFormat.sampleRate > 0 ? inputAudioFormat.sampleRate : 44100;
        this.channelCount = Math.max(1, inputAudioFormat.channelCount);

        lpLow1.setLowpass(240.0, sampleRate);
        lpLow2.setLowpass(240.0, sampleRate);
        hpLow1.setHighpass(240.0, sampleRate);
        hpLow2.setHighpass(240.0, sampleRate);
        lpMid1.setLowpass(2600.0, sampleRate);
        lpMid2.setLowpass(2600.0, sampleRate);
        hpMid1.setHighpass(2600.0, sampleRate);
        hpMid2.setHighpass(2600.0, sampleRate);
        sweepHpf.setHighpass(20.0, sampleRate);
        appliedHpfHz = 20.0f;

        int maxEchoLen = (int) Math.ceil(sampleRate * 1.25);
        if (echoBufL.length != maxEchoLen) {
            echoBufL = new float[maxEchoLen];
            echoBufR = new float[maxEchoLen];
        }
        echoWrite = 0;
        return inputAudioFormat;
    }

    @Override
    public void queueInput(@NonNull ByteBuffer inputBuffer) {
        int remaining = inputBuffer.remaining();
        if (remaining <= 0) return;

        ByteBuffer out = replaceOutputBuffer(remaining).order(ByteOrder.nativeOrder());

        // Bit-exact zero-overhead passthrough when no DJ transition is active!
        if (!dspActive || channelCount > 2) {
            out.put(inputBuffer);
            out.flip();
            return;
        }

        float targetHpf = hpfCutoffHz;
        if (Math.abs(targetHpf - appliedHpfHz) > 2.5f) {
            sweepHpf.setHighpass(targetHpf, sampleRate);
            appliedHpfHz = targetHpf;
        }

        final float gLow = lowGainLinear;
        final float gMid = midGainLinear;
        final float gHigh = highGainLinear;
        final boolean useHpf = targetHpf > 32.0f;
        final float eWet = echoWetGain;
        final int echoLen = echoBufL.length;
        final int delaySamples = echoLen > 128
                ? Math.max(64, Math.min(echoLen - 2, (int) Math.round((echoDelayMs / 1000.0) * sampleRate)))
                : 0;
        final float inv32768 = 1.0f / 32768.0f;

        int bytesPerFrame = channelCount * 2;
        int frames = remaining / bytesPerFrame;

        for (int i = 0; i < frames; i++) {
            double inL = inputBuffer.getShort() * inv32768;
            double inR = (channelCount == 2) ? (inputBuffer.getShort() * inv32768) : inL;

            // 3-band Linkwitz-Riley (24 dB/oct) isolator
            double lowL = lpLow2.processL(lpLow1.processL(inL));
            double lowR = lpLow2.processR(lpLow1.processR(inR));
            double restL = hpLow2.processL(hpLow1.processL(inL));
            double restR = hpLow2.processR(hpLow1.processR(inR));
            double midL = lpMid2.processL(lpMid1.processL(restL));
            double midR = lpMid2.processR(lpMid1.processR(restR));
            double highL = hpMid2.processL(hpMid1.processL(restL));
            double highR = hpMid2.processR(hpMid1.processR(restR));

            double sigL = lowL * gLow + midL * gMid + highL * gHigh;
            double sigR = lowR * gLow + midR * gMid + highR * gHigh;

            if (useHpf) {
                sigL = sweepHpf.processL(sigL);
                sigR = sweepHpf.processR(sigR);
            }

            if (eWet > 0.01f && delaySamples > 0) {
                int readIdx = (echoWrite - delaySamples + echoLen) % echoLen;
                float dL = echoBufL[readIdx];
                float dR = echoBufR[readIdx];
                echoLpL += 0.28f * (dL - echoLpL);
                echoLpR += 0.28f * (dR - echoLpR);
                echoBufL[echoWrite] = (float) (sigL * eWet + echoLpL * 0.36f);
                echoBufR[echoWrite] = (float) (sigR * eWet + echoLpR * 0.36f);
                echoWrite = (echoWrite + 1) % echoLen;
                sigL += echoLpL;
                sigR += echoLpR;
            }

            // Soft-knee true-peak safety limiter above 0.92
            if (Math.abs(sigL) > 0.92) {
                sigL = Math.signum(sigL) * (0.92 + 0.08 * Math.tanh((Math.abs(sigL) - 0.92) / 0.08));
            }
            if (Math.abs(sigR) > 0.92) {
                sigR = Math.signum(sigR) * (0.92 + 0.08 * Math.tanh((Math.abs(sigR) - 0.92) / 0.08));
            }

            short sL = (short) Math.max(-32768, Math.min(32767, Math.round(sigL * 32767.0)));
            out.putShort(sL);
            if (channelCount == 2) {
                short sR = (short) Math.max(-32768, Math.min(32767, Math.round(sigR * 32767.0)));
                out.putShort(sR);
            }
        }

        out.flip();
    }

    @Override
    protected void onFlush() {
        lpLow1.reset(); lpLow2.reset();
        hpLow1.reset(); hpLow2.reset();
        lpMid1.reset(); lpMid2.reset();
        hpMid1.reset(); hpMid2.reset();
        sweepHpf.reset();
        if (echoBufL.length > 0) {
            java.util.Arrays.fill(echoBufL, 0f);
            java.util.Arrays.fill(echoBufR, 0f);
        }
        echoLpL = 0f;
        echoLpR = 0f;
        echoWrite = 0;
    }
}
