package com.lumen.music;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import java.io.File;

/**
 * Shared 160 MB LRU ExoPlayer disk cache across primary & AutoMix decks so repeated tracks,
 * queue jumps, back scrubs, and pre-warmed mixes reuse cached audio chunks at zero data cost
 * without compromising 320 kbps / Hi-Fi audio quality.
 */
@OptIn(markerClass = UnstableApi.class)
public final class LumenMediaCacheHolder {
    private static final long MAX_CACHE_BYTES = 160L * 1024L * 1024L;
    private static SimpleCache sharedCache = null;

    private LumenMediaCacheHolder() {}

    @NonNull
    public static synchronized SimpleCache getCache(@NonNull Context context) {
        if (sharedCache == null) {
            Context appCtx = context.getApplicationContext();
            File cacheDir = new File(appCtx.getCacheDir(), "lumen_audio_cache");
            if (!cacheDir.exists()) {
                cacheDir.mkdirs();
            }
            sharedCache = new SimpleCache(
                    cacheDir,
                    new LeastRecentlyUsedCacheEvictor(MAX_CACHE_BYTES),
                    new StandaloneDatabaseProvider(appCtx)
            );
        }
        return sharedCache;
    }

    @NonNull
    public static DataSource.Factory createDataSourceFactory(@NonNull Context context) {
        Context appCtx = context.getApplicationContext();
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent("Lumen-Player/1.2 (Android)")
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(8000)
                .setReadTimeoutMs(10000);

        DefaultDataSource.Factory upstreamFactory = new DefaultDataSource.Factory(appCtx, httpFactory);
        return new CacheDataSource.Factory()
                .setCache(getCache(appCtx))
                .setUpstreamDataSourceFactory(upstreamFactory)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
    }

    @NonNull
    public static MediaSource.Factory createMediaSourceFactory(@NonNull Context context) {
        return new DefaultMediaSourceFactory(context.getApplicationContext())
                .setDataSourceFactory(createDataSourceFactory(context));
    }
}
