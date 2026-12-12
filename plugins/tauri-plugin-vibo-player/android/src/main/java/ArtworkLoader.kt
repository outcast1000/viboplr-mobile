package com.alex.viboplr.player

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.media3.common.util.BitmapLoader
import androidx.media3.datasource.DataSourceBitmapLoader
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.ConcurrentHashMap

/**
 * Artwork URLs carry the server credential (Subsonic's getCoverArt takes the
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

/** Media3's network bitmap loader, fed the real URL behind a `vibo-art://` one. */
class ArtworkLoader(context: Context) : BitmapLoader {
    private val inner = DataSourceBitmapLoader.Builder(context).build()

    override fun supportsMimeType(mimeType: String): Boolean = inner.supportsMimeType(mimeType)

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = inner.decodeBitmap(data)

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
        val real = ArtworkUrls.resolve(uri)
            ?: return Futures.immediateFailedFuture(IllegalArgumentException("no artwork registered for $uri"))
        return inner.loadBitmap(real)
    }
}
