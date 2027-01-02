package com.alex.viboplr.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import kotlin.concurrent.thread

/**
 * A radio station opened from outside the app: a `viboplr://station` link or a
 * `.pls` / `.m3u` file (#30). [MainActivity] asks here first, and what is taken
 * never reaches the deep-link plugin, which would hand it to the plugins and
 * hold on to it: the core keeps it for the webview, once
 * (`src-tauri/src/live_radio/opened.rs`). Every other link goes on as it came.
 */
object OpenedStations {
    private const val TAG = "ViboStations"

    /** One byte more than the core accepts (`MAX_STATION_FILE_BYTES`): it then says so. */
    private const val MAX_BYTES = 1024 * 1024 + 1

    init {
        System.loadLibrary("viboplr_mobile_lib")
    }

    /** Whether the link is a station's; kept for the webview when `fresh`. */
    @JvmStatic private external fun link(link: String, fresh: Boolean): Boolean

    /** A file arrived: the ticket [read] gives back with it. */
    @JvmStatic private external fun reading(): Long

    /** The file's name, type and bytes; null where unknown or unreadable. */
    @JvmStatic private external fun read(ticket: Long, name: String?, type: String?, bytes: ByteArray?)

    /**
     * Takes the intent when it opens a station. `fresh`: it just arrived, and
     * isn't one Android hands over again with a recreated activity or from
     * Recents; that one is taken too, and dropped.
     */
    fun take(context: Context, intent: Intent, fresh: Boolean): Boolean {
        val uri = intent.data ?: return false
        if (intent.action != Intent.ACTION_VIEW && intent.action != "org.chromium.arc.intent.action.VIEW") return false
        return when (uri.scheme?.lowercase()) {
            // Never logged: a link that isn't ours can carry a sign-in code.
            "viboplr" -> link(uri.toString(), fresh)
            "content", "file" -> {
                if (fresh) readFile(context.applicationContext, uri, intent.type)
                true
            }
            else -> false
        }
    }

    /** Read at once: the permission to lasts only as long as the activity that got it. */
    private fun readFile(context: Context, uri: Uri, type: String?) {
        val ticket = reading()
        thread(name = "station-file") {
            var name: String? = null
            var bytes: ByteArray? = null
            try {
                // A file:// address, or one of the app's own, would have the app
                // open its private files for whoever sent it.
                if (uri.scheme?.lowercase() != "content" || uri.host.orEmpty().startsWith(context.packageName)) {
                    Log.e(TAG, "refused to open a station file at a ${uri.scheme} address of ${uri.host}")
                } else {
                    name = nameOf(context, uri)
                    bytes = context.contentResolver.openInputStream(uri)?.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buffer = ByteArray(16 * 1024)
                        while (out.size() < MAX_BYTES) {
                            val n = input.read(buffer, 0, minOf(buffer.size, MAX_BYTES - out.size()))
                            if (n < 0) break
                            out.write(buffer, 0, n)
                        }
                        out.toByteArray()
                    }
                    if (bytes == null) Log.e(TAG, "the station file's app gave no file")
                }
            } catch (ex: Exception) {
                // Whatever the other app's provider throws: the webview tells the user.
                Log.e(TAG, "reading a station file failed", ex)
            }
            read(ticket, name, type, bytes)
        }
    }

    private fun nameOf(context: Context, uri: Uri): String? = try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null
        }
    } catch (ex: Exception) {
        // The type and the text say what it is too.
        Log.e(TAG, "reading a station file's name failed", ex)
        null
    } ?: uri.lastPathSegment?.substringAfterLast('/')
}
