package com.alex.viboplr.player

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.media3.common.util.BitmapLoader
import androidx.media3.datasource.DataSourceBitmapLoader
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListeningExecutorService
import com.google.common.util.concurrent.MoreExecutors
import java.io.File
import java.util.concurrent.Executors
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.ConcurrentHashMap

/**
 * Artwork is a file in the core's cover cache (`art.rs`): the cover the app
 * shows, with server placeholders already refused. Older items may still hold
 * a server URL, which carries the credential (Subsonic's getCoverArt takes the
 * auth in its query), and a MediaSession hands its metadata, artworkUri
 * included, to every app that connects to it. So the metadata only ever holds
 * an opaque `vibo-art://<mediaId>`; the real URL stays in this process and is
 * looked up here when the notification needs the picture.
 */
object ArtworkUrls {
    const val SCHEME = "vibo-art"
    private val urls = ConcurrentHashMap<String, String>()

    /** Remember [url] for [mediaId] and return the opaque URI to put in metadata. */
    fun register(mediaId: String, url: String): Uri {
        urls[mediaId] = url
        return Uri.Builder().scheme(SCHEME).authority(mediaId).build()
    }

    fun resolve(uri: Uri): Uri? =
        if (uri.scheme == SCHEME) uri.authority?.let { urls[it] }?.let(Uri::parse) else uri

    /** Forget every URL not in [keep] (called when the queue is replaced). */
    fun retainOnly(keep: Set<String>) {
        urls.keys.retainAll(keep)
    }
}

/**
 * Media3's bitmap loader, fed the real location behind a `vibo-art://` one. A
 * cache file the core is still fetching is waited for (up to [WAIT_MS]); a
 * `track-<id>.none` beside it means the track has no cover.
 */
class ArtworkLoader(context: Context) : BitmapLoader {
    private companion object {
        const val WAIT_MS = 20_000L
        const val POLL_MS = 250L
    }

    private val inner = DataSourceBitmapLoader.Builder(context).build()
    private val waiter: ListeningExecutorService =
        MoreExecutors.listeningDecorator(Executors.newSingleThreadExecutor { r -> Thread(r, "vibo-artwork") })

    /** `track-12-512.img` to `track-12.none`. */
    private fun noneFile(f: File): File = File(f.parentFile, f.name.replace(Regex("-\\d+\\.img$"), ".none"))

    override fun supportsMimeType(mimeType: String): Boolean = inner.supportsMimeType(mimeType)

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = inner.decodeBitmap(data)

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
        val real = ArtworkUrls.resolve(uri)
            ?: return Futures.immediateFailedFuture(IllegalArgumentException("no artwork registered for $uri"))
        if (real.scheme != "file") return inner.loadBitmap(real)
        val file = File(real.path ?: return Futures.immediateFailedFuture(IllegalArgumentException("no path in $real")))
        if (file.exists()) return inner.loadBitmap(real)
        val ready: ListenableFuture<Uri> = waiter.submit<Uri> {
            val until = System.currentTimeMillis() + WAIT_MS
            while (!file.exists()) {
                if (noneFile(file).exists()) throw IllegalStateException("the track has no cover")
                if (System.currentTimeMillis() > until) throw IllegalStateException("the cover didn't arrive in time")
                Thread.sleep(POLL_MS)
            }
            real
        }
        return Futures.transformAsync(ready, { inner.loadBitmap(it) }, MoreExecutors.directExecutor())
    }
}
