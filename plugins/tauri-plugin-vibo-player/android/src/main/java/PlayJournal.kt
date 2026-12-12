package com.alex.viboplr.player

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * What the service knows about a queue item beyond its media id: the library
 * track it plays and how to tell the server it was played. Kept in this
 * process, never in the session's metadata, because the report carries the
 * server credential and a MediaSession hands its metadata to every app that
 * connects to it (see [ArtworkUrls]).
 */
data class PlayInfo(val trackId: Long, val report: ReportSpec?)

/**
 * One HTTP request that marks a play on the server, built by the core.
 * `{startedAtMs}` and `{startedAtIso}` in the URLs are replaced with when the
 * play started. **The URLs and headers carry the credential: never log them.**
 */
data class ReportSpec(
    val method: String,
    val url: String,
    val headers: Map<String, String>,
    /** Tried when [url] answers 404 (an older server's route). */
    val fallbackUrl: String?,
    /** A 200 whose body contains this is a refusal (Subsonic answers errors with 200). */
    val failIfBodyContains: String?,
)

object PlayInfos {
    private val infos = java.util.concurrent.ConcurrentHashMap<String, PlayInfo>()

    fun register(mediaId: String, info: PlayInfo) {
        infos[mediaId] = info
    }

    fun get(mediaId: String): PlayInfo? = infos[mediaId]

    /** Forget every item not in [keep] (called when the queue is replaced). */
    fun retainOnly(keep: Set<String>) {
        infos.keys.retainAll(keep)
    }
}

/**
 * Counted plays, written by the service the moment they count and drained by
 * the core into the local history when the app next runs (design doc,
 * Playback). One JSON object per line in the app's files dir, so a play
 * survives the process being killed. The core reads, records, then removes
 * what it recorded: recording is idempotent (exact-timestamp dedup), so a
 * crash between the two only means the same plays are offered again.
 */
object PlayJournal {
    private const val TAG = "ViboPlayer"
    private const val FILE = "play-journal.jsonl"
    /** A runaway journal (the app never opened for months) keeps the newest. */
    private const val MAX_ENTRIES = 20_000

    private var file: File? = null
    private val lock = Any()
    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    fun init(context: Context) {
        synchronized(lock) {
            if (file == null) file = File(context.applicationContext.filesDir, FILE)
        }
    }

    /** Called after every append, from the service's thread. */
    fun addListener(l: () -> Unit) {
        listeners.add(l)
    }

    fun removeListener(l: () -> Unit) {
        listeners.remove(l)
    }

    fun append(play: CountedPlay, info: PlayInfo?, title: String?, artist: String?, album: String?) {
        val entry = JSONObject()
        entry.put("id", UUID.randomUUID().toString())
        entry.put("mediaId", play.mediaId)
        entry.put("trackId", info?.trackId ?: JSONObject.NULL)
        entry.put("title", title ?: "")
        entry.put("artist", artist ?: JSONObject.NULL)
        entry.put("album", album ?: JSONObject.NULL)
        entry.put("durationMs", play.durationMs)
        entry.put("listenedMs", play.listenedMs)
        entry.put("startedAt", play.startedAtMs)
        entry.put("countedAt", play.countedAtMs)
        synchronized(lock) {
            val f = file ?: run {
                Log.e(TAG, "play journal used before init; the play of \"$title\" is lost")
                return
            }
            try {
                f.appendText(entry.toString() + "\n")
            } catch (ex: Exception) {
                Log.e(TAG, "writing the play of \"$title\" to the journal failed", ex)
                return
            }
        }
        listeners.forEach {
            try {
                it()
            } catch (ex: Exception) {
                Log.e(TAG, "a play journal listener failed", ex)
            }
        }
    }

    /** Every play not yet removed, oldest first. Unreadable lines are skipped (and logged). */
    fun read(): JSONArray {
        val out = JSONArray()
        synchronized(lock) {
            val f = file ?: return out
            if (!f.exists()) return out
            val lines = try {
                f.readLines()
            } catch (ex: Exception) {
                Log.e(TAG, "reading the play journal failed", ex)
                return out
            }
            for (line in lines.takeLast(MAX_ENTRIES)) {
                if (line.isBlank()) continue
                try {
                    out.put(JSONObject(line))
                } catch (ex: Exception) {
                    Log.e(TAG, "skipping an unreadable play journal line", ex)
                }
            }
        }
        return out
    }

    /** Drop the plays with these ids (the core has recorded them). */
    fun remove(ids: Set<String>) {
        if (ids.isEmpty()) return
        synchronized(lock) {
            val f = file ?: return
            if (!f.exists()) return
            try {
                val keep = f.readLines().filter { line ->
                    if (line.isBlank()) return@filter false
                    val id = try {
                        JSONObject(line).optString("id")
                    } catch (ex: Exception) {
                        return@filter false
                    }
                    id !in ids
                }
                val tmp = File(f.parentFile, "$FILE.tmp")
                tmp.writeText(if (keep.isEmpty()) "" else keep.joinToString("\n", postfix = "\n"))
                if (!tmp.renameTo(f)) throw java.io.IOException("renaming the new journal into place failed")
            } catch (ex: Exception) {
                Log.e(TAG, "removing recorded plays from the journal failed; they will be offered again", ex)
            }
        }
    }
}
