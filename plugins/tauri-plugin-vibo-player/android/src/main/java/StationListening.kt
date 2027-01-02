package com.alex.viboplr.player

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.io.IOException
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/** Time a station sounded in one month, for the core to record once (by [id]). */
data class ListeningPiece(
    val id: String,
    /** The station's address, as the queue has it. */
    val url: String,
    val station: String,
    /** "2027-01", by the phone's own time zone. */
    val month: String,
    val ms: Long,
    /** Listens that lasted long enough to count as one in this time. */
    val listens: Int,
)

/**
 * How long each station sounded (#29). It counts with the webview paused, so
 * the service feeds it: [update] with the station while it really sounds, with
 * null while nothing or something else does (paused, connecting, a song).
 *
 * What it counted waits in [file] until the core has recorded it: [read] it,
 * then [remove] it by id. Once read, a piece never grows: what is counted
 * after goes into a new one, so nothing is lost or recorded twice whenever
 * either side is ended. The length comes from a clock that only runs forward;
 * the phone's clock only says which month it was.
 *
 * No Android dependency: tests can drive it.
 */
class ListeningCounter(private val file: File, private val zone: () -> TimeZone = TimeZone::getDefault) {
    companion object {
        private const val TAG = "ViboPlayer"

        /** The Live Radio plugin's rules (`LISTEN_MIN_SECS`, `LISTEN_GAP_MS`). */
        const val LISTEN_MIN_MS = 120_000L
        const val LISTEN_GAP_MS = 30 * 60_000L

        private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
        private fun dec(s: String) = URLDecoder.decode(s, "UTF-8")
    }

    private class Running(val url: String, val station: String, var since: Long)

    /** The listen going on, or the last one: coming back to it within
     *  [LISTEN_GAP_MS] carries on the same one. */
    private data class Listen(
        val url: String,
        val ms: Long = 0,
        val counted: Boolean = false,
        val endedWall: Long,
        /** On the forward clock; null for one from an earlier process. */
        val ended: Long?,
    )

    private var pieces = listOf<ListeningPiece>()
    /** The pieces the core may have recorded. */
    private val offered = mutableSetOf<String>()
    private var running: Running? = null
    private var listen: Listen? = null

    init {
        load()
        // An earlier process may have offered them.
        offered.addAll(pieces.map { it.id })
    }

    /** What sounds now, by its address and name, or null. Called on every
     *  change, and again every minute, which saves what was counted. */
    @Synchronized
    fun update(url: String?, station: String, nowMs: Long, wallMs: Long) {
        cut(nowMs, wallMs)
        if (url == null) {
            running = null
            return
        }
        running = Running(url, station, nowMs)
        if (!carriesOn(listen, url, nowMs, wallMs)) listen = Listen(url, endedWall = wallMs, ended = nowMs)
    }

    private fun carriesOn(last: Listen?, url: String, nowMs: Long, wallMs: Long): Boolean {
        if (last?.url != url) return false
        val gap = last.ended?.let { nowMs - it } ?: (wallMs - last.endedWall)
        return gap in 0..LISTEN_GAP_MS
    }

    /** Count what sounded since the last cut, and save it. The count goes on. */
    private fun cut(nowMs: Long, wallMs: Long) {
        val r = running ?: return
        val ms = nowMs - r.since
        if (ms <= 0) return
        r.since = nowMs
        val before = listen?.takeIf { it.url == r.url }
        val total = (before?.ms ?: 0) + ms
        val counts = before?.counted != true && total >= LISTEN_MIN_MS
        listen = Listen(r.url, total, before?.counted == true || counts, wallMs, nowMs)
        val parts = byMonth(wallMs - ms, wallMs)
        parts.forEachIndexed { i, (month, partMs) -> add(r, month, partMs, if (counts && i == parts.lastIndex) 1 else 0) }
        try {
            write(pieces, listen)
        } catch (ex: Exception) {
            Log.e(TAG, "saving how long \"${r.station}\" was listened to failed; it is tried again with the next minute", ex)
        }
    }

    private fun add(r: Running, month: String, ms: Long, listens: Int) {
        val open = pieces.lastOrNull { it.url == r.url && it.month == month && it.id !in offered }
        pieces = if (open == null) {
            pieces + ListeningPiece(UUID.randomUUID().toString(), r.url, r.station, month, ms, listens)
        } else {
            pieces.map { if (it === open) it.copy(ms = it.ms + ms, listens = it.listens + listens) else it }
        }
    }

    /** The months between two moments, with the time in each. */
    private fun byMonth(fromMs: Long, toMs: Long): List<Pair<String, Long>> {
        // Not Calendar.getInstance(): some phones' calendar isn't this one.
        val calendar = GregorianCalendar(zone(), Locale.US)
        val out = mutableListOf<Pair<String, Long>>()
        var from = fromMs
        while (from < toMs) {
            calendar.timeInMillis = from
            val month = String.format(Locale.US, "%04d-%02d", calendar.get(Calendar.YEAR), calendar.get(Calendar.MONTH) + 1)
            calendar.set(Calendar.DAY_OF_MONTH, 1)
            for (field in intArrayOf(Calendar.HOUR_OF_DAY, Calendar.MINUTE, Calendar.SECOND, Calendar.MILLISECOND)) calendar.set(field, 0)
            calendar.add(Calendar.MONTH, 1)
            val to = minOf(calendar.timeInMillis, toMs)
            out.add(month to to - from)
            from = to
        }
        return out
    }

    /** Everything counted until now that wasn't removed yet. */
    @Synchronized
    fun read(nowMs: Long, wallMs: Long): List<ListeningPiece> {
        cut(nowMs, wallMs)
        offered.addAll(pieces.map { it.id })
        return pieces
    }

    /** The core recorded these. Throws when that can't be saved: they are
     *  then offered again, and the core knows them by their ids. */
    @Synchronized
    fun remove(ids: Set<String>) {
        val left = pieces.filter { it.id !in ids }
        if (left.size == pieces.size) return
        write(left, listen)
        pieces = left
        offered.retainAll(left.map { it.id }.toSet())
    }

    /** Forget everything, also what is being counted now; what sounds on is
     *  counted from here. Throws, forgetting nothing, when that can't be saved. */
    @Synchronized
    fun clear(nowMs: Long, wallMs: Long) {
        val r = running
        val anew = r?.let { Listen(it.url, endedWall = wallMs, ended = nowMs) }
        write(emptyList(), anew)
        pieces = emptyList()
        offered.clear()
        listen = anew
        r?.since = nowMs
    }

    // One record a line, its fields between tabs, the texts URL-encoded.
    private fun write(pieces: List<ListeningPiece>, listen: Listen?) {
        val lines = pieces.map { listOf("piece", it.id, it.month, it.ms, it.listens, enc(it.url), enc(it.station)) } +
            listOfNotNull(listen?.let { listOf("listen", it.ms, it.counted, it.endedWall, enc(it.url)) })
        // Written beside it, then put in its place: never half a file.
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(lines.joinToString("") { it.joinToString("\t", postfix = "\n") })
        if (!tmp.renameTo(file)) throw IOException("renaming the new ${file.name} into place failed")
    }

    private fun load() {
        val lines = try {
            if (file.exists()) file.readLines() else return
        } catch (ex: Exception) {
            Log.e(TAG, "reading the listening time not yet recorded failed", ex)
            return
        }
        for (line in lines) {
            try {
                val f = line.split("\t")
                when (f[0]) {
                    "piece" -> pieces = pieces + ListeningPiece(f[1], dec(f[5]), dec(f[6]), f[2], f[3].toLong(), f[4].toInt())
                    "listen" -> listen = Listen(dec(f[4]), f[1].toLong(), f[2].toBoolean(), f[3].toLong(), null)
                }
            } catch (ex: Exception) {
                Log.e(TAG, "skipping an unreadable line of listening time", ex)
            }
        }
    }
}

/** The one counter of this process: the service feeds it, the plugin hands
 *  what it counted to the core. */
object StationListening {
    /** How often what is being counted is saved: the most that is lost when
     *  Android ends the process. */
    const val SAVE_EVERY_MS = 60_000L

    @Volatile private var counter: ListeningCounter? = null

    @Synchronized
    fun init(context: Context) {
        if (counter == null) counter = ListeningCounter(File(context.applicationContext.filesDir, "station-listening.tsv"))
    }

    private fun counter() = checkNotNull(counter) { "listening time used before init" }

    fun update(url: String?, station: String = "") =
        counter().update(url, station, SystemClock.elapsedRealtime(), System.currentTimeMillis())

    fun read(): List<ListeningPiece> = counter().read(SystemClock.elapsedRealtime(), System.currentTimeMillis())

    fun remove(ids: Set<String>) = counter().remove(ids)

    fun clear() = counter().clear(SystemClock.elapsedRealtime(), System.currentTimeMillis())
}
