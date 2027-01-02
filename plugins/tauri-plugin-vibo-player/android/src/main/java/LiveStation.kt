package com.alex.viboplr.player

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Live stations (internet radio). A station is not a song: it has no length,
 * it can't be seeked, and the end of its data means the connection dropped,
 * not that it finished (desktop `src/utils/liveStream.ts`).
 *
 * The addresses in the queue, by media id, and how their connections fare.
 */
object LiveStations {
    private val urls = ConcurrentHashMap<String, String>()
    private val retries = ConcurrentHashMap<String, StationRetries>()

    fun register(mediaId: String, url: String) {
        urls[mediaId] = url
        retries.putIfAbsent(url, StationRetries())
    }

    fun retainOnly(keep: Set<String>) {
        urls.keys.retainAll(keep)
        retries.keys.retainAll(urls.values.toSet())
    }

    fun urlOf(mediaId: String): String? = urls[mediaId]

    fun isStation(uri: Uri): Boolean = retries.containsKey(uri.toString())

    fun retriesOf(mediaId: String): StationRetries? = urls[mediaId]?.let { retries[it] }

    fun retriesOf(uri: Uri): StationRetries? = retries[uri.toString()]

    /** The mark travels in the item's metadata, so it survives the session. */
    fun isLive(item: MediaItem?): Boolean = item?.mediaMetadata?.mediaType == MediaMetadata.MEDIA_TYPE_RADIO_STATION
}

/** When to try a station again. No Android dependency, so tests can drive it. */
object ReconnectSchedule {
    /** The desktop's schedule, its first step one second instead of none: a
     *  server that takes connections and drops them mustn't be hammered. */
    private val DROPPED = longArrayOf(1_000, 2_000, 5_000, 10_000, 20_000, 30_000)
    /** Then every 30 s, about ten minutes in all: a phone is out of reach for
     *  longer than a desktop (a tunnel, a lift). */
    private const val DROPPED_ATTEMPTS = 24
    /** A station that never made a sound is more likely dead than dropped. */
    private val FIRST_CONNECT = longArrayOf(500, 2_000)

    /** The wait before retry number [attempt] (from 1), or null to give up. */
    fun delayMs(attempt: Int, hasPlayed: Boolean): Long? = when {
        !hasPlayed -> FIRST_CONNECT.getOrNull(attempt - 1)
        attempt > DROPPED_ATTEMPTS -> null
        else -> DROPPED.getOrElse(attempt - 1) { DROPPED.last() }
    }
}

/**
 * One station's failures in a row. Media3's own count won't do: it starts over
 * only after the delay for the next failure was asked for, so the first drop
 * after a long outage would count as one more of that outage's.
 */
class StationRetries {
    private companion object {
        /** A connection that held this long was a good one (desktop `LIVE_STABLE_SECS`). */
        const val STABLE_MS = 30_000L
    }

    private var hasPlayed = false
    private var sounding = false
    private var failures = 0
    /** When sound last began, or the last failure while it went on. */
    private var goodSince: Long? = null

    @Synchronized
    fun playing(isPlaying: Boolean, nowMs: Long) {
        sounding = isPlaying
        if (isPlaying) hasPlayed = true
        if (isPlaying && goodSince == null) goodSince = nowMs
        // A connection that held stays counted as good when the sound stops
        // before the failure is known.
        if (!isPlaying && !held(nowMs)) goodSince = null
    }

    private fun held(nowMs: Long): Boolean = goodSince?.let { nowMs - it >= STABLE_MS } == true

    /** A failure: the wait before the next try, or null to give up. */
    @Synchronized
    fun failed(nowMs: Long): Long? {
        if (held(nowMs)) failures = 0
        // Sound may go on from the buffer: what follows has to hold anew.
        goodSince = if (sounding) nowMs else null
        failures++
        return ReconnectSchedule.delayMs(failures, hasPlayed)
    }

    /** The user pressed play: every try again. */
    @Synchronized
    fun reset() {
        failures = 0
        goodSince = null
    }
}

/** Thrown when a station's stream ends: the connection dropped. */
class StationDroppedException : IOException("the station closed the connection")

/**
 * Retries a station on [ReconnectSchedule]. The player stays "buffering"
 * meanwhile, which keeps its wake lock and the foreground service, so a
 * station comes back with the screen off. Everything else keeps Media3's own
 * rules.
 */
class StationRetryPolicy : DefaultLoadErrorHandlingPolicy() {
    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        // An HLS station's segments and playlists have addresses of their own:
        // while a station plays, every load is its.
        val station = LiveStations.retriesOf(info.loadEventInfo.dataSpec.uri)
            ?: LiveNow.mediaId?.let(LiveStations::retriesOf)
            ?: return super.getRetryDelayMsFor(info)
        // TIME_UNSET: give up, which the player then reports as an error.
        return station.failed(SystemClock.elapsedRealtime()) ?: C.TIME_UNSET
    }

    // Past this many the player reports the error even while a retry waits.
    // A station ends its tries above. This isn't told which load it is, so it
    // goes by what is playing.
    override fun getMinimumLoadableRetryCount(dataType: Int): Int =
        if (LiveNow.mediaId != null) Int.MAX_VALUE else super.getMinimumLoadableRetryCount(dataType)
}

/**
 * Opens what the player plays. A station may redirect between http and https
 * (common for radio; never allowed for the user's own servers, whose address
 * carries the credential), and its end of data is a drop. A song from the
 * user's server opens at the quality the network calls for ([MobileStreams]).
 */
class StationDataSource(
    private val context: Context,
    private val normal: DataSource,
    private val station: DataSource,
) : DataSource {
    class Factory(private val context: Context) : DataSource.Factory {
        private val normal = DefaultDataSource.Factory(context)
        private val station = DefaultDataSource.Factory(
            context,
            DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(true),
        )

        override fun createDataSource(): DataSource =
            StationDataSource(context.applicationContext, normal.createDataSource(), station.createDataSource())
    }

    private var open: DataSource? = null
    private var endless = false

    override fun addTransferListener(transferListener: TransferListener) {
        normal.addTransferListener(transferListener)
        station.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val live = LiveStations.isStation(dataSpec.uri)
        val source = if (live) station else normal
        open = source
        val url = dataSpec.uri.toString()
        val first = !live && MobileStreams.isFirstOpen(url)
        val chosen = if (live) url else MobileStreams.resolve(context, url)
        val length = if (chosen == url) {
            source.open(dataSpec)
        } else {
            try {
                openTranscode(source, dataSpec.withUri(Uri.parse(chosen)))
            } catch (e: IOException) {
                // Only a refusal falls back: a dropped connection is the
                // network's fault, not the server's. A later open of this
                // play must stay in the transcode: its byte offsets mean
                // nothing in the original.
                val refused = e is HttpDataSource.InvalidResponseCodeException || e is TranscodeRefusedException
                if (!first || !refused) throw e
                Log.w("ViboPlayer", "the server couldn't make the MP3, playing the original: ${e.javaClass.simpleName}")
                MobileStreams.fallBack(url)
                // The failed open left the source holding its stream: it
                // must be closed before it can open another.
                try {
                    source.close()
                } catch (c: IOException) {
                    Log.e("ViboPlayer", "closing the refused MP3 before the original failed", c)
                }
                source.open(dataSpec)
            }
        }
        // An HLS playlist is a small file that does end; so does one with a length.
        endless = live && length == C.LENGTH_UNSET.toLong() && !isPlaylist(source)
        return length
    }

    /** Opens a server's MP3 transcode. A Subsonic server answers a failure
     *  with 200 and an error document, which is no audio: that fails too. */
    private fun openTranscode(source: DataSource, spec: DataSpec): Long {
        val length = source.open(spec)
        val type = source.responseHeaders.entries
            .firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value?.firstOrNull().orEmpty()
        if (type.contains("json", ignoreCase = true) || type.contains("xml", ignoreCase = true) || type.startsWith("text/", ignoreCase = true)) {
            source.close()
            throw TranscodeRefusedException(type)
        }
        return length
    }

    private fun isPlaylist(source: DataSource): Boolean {
        val type = source.responseHeaders.entries
            .firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value?.firstOrNull().orEmpty()
        return type.contains("mpegurl", ignoreCase = true) || source.uri?.path?.endsWith(".m3u8", ignoreCase = true) == true
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val n = checkNotNull(open) { "read before open" }.read(buffer, offset, length)
        if (n == C.RESULT_END_OF_INPUT && endless) throw StationDroppedException()
        return n
    }

    override fun getUri(): Uri? = open?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = open?.responseHeaders ?: emptyMap()

    override fun close() {
        val source = open ?: return
        open = null
        source.close()
    }
}

/** A server answered a transcode with no audio (Subsonic's error document). */
class TranscodeRefusedException(type: String) : IOException("the transcode answered $type, not audio")

/** The Rust core's `stream_titles.rs`: a garbled title repaired (a local
 *  codepage or UTF-8 read as Latin-1, `&#920;`). Quick, and asks nothing of
 *  the network: fine on the main thread. */
object StreamTitleCore {
    init {
        System.loadLibrary("viboplr_mobile_lib")
    }

    @JvmStatic external fun repair(raw: String): String
}

/** The Rust core's `live_radio/classify.rs`: is a stream title a song? */
object TitleVerdictCore {
    init {
        System.loadLibrary("viboplr_mobile_lib")
    }

    /** The verdict as JSON. Asks the radio service: never on the main thread. */
    @JvmStatic external fun classify(context: Context, dataDir: String, title: String, stationUrl: String): String
}

/** What a stream title is (`Verdict` in the core's `live_radio/classify.rs`). */
sealed class TitleVerdict(val kind: String) {
    /** The radio service is being asked. */
    object Waiting : TitleVerdict("waiting")

    /** Not asked, or no answer: what the title looks like decides. */
    object Local : TitleVerdict("local")

    data class Song(val artist: String, val title: String) : TitleVerdict("song")

    /** An ad, a jingle, a show's name. */
    object NotSong : TitleVerdict("not-song")

    companion object {
        /** An answer that can't be read leaves it to the title's looks. */
        fun of(kind: String, artist: String, title: String): TitleVerdict = when {
            kind == NotSong.kind -> NotSong
            kind == "song" && artist.isNotBlank() && title.isNotBlank() -> Song(artist, title)
            else -> Local
        }
    }
}

/** A title a station sent: when it started, and what it is. [url] is the station's address.
 *  [againAt]: still on when the user tuned in again, when the station said so. */
data class HeardTitle(
    val at: Long,
    val station: String,
    val url: String?,
    val title: String,
    val verdict: TitleVerdict = TitleVerdict.Waiting,
    val againAt: Long? = null,
)

/**
 * Asks the core what each new title is, off the main thread, and tells
 * [LiveNow]. With no answer in time the title's looks decide. Not the
 * service's own: an answer still counts after it has gone.
 */
object TitleVerdicts {
    private const val TAG = "ViboPlayer"
    /** A little more than the core waits for the radio service. */
    private const val GIVE_UP_MS = 10_000L
    private val main = Handler(Looper.getMainLooper())

    fun ask(context: Context, heard: HeardTitle) {
        val app = context.applicationContext
        main.postDelayed({ LiveNow.settle(heard.at, TitleVerdict.Local) }, GIVE_UP_MS)
        Thread {
            val verdict = try {
                val o = JSONObject(TitleVerdictCore.classify(app, app.applicationInfo.dataDir, heard.title, heard.url.orEmpty()))
                TitleVerdict.of(o.getString("kind"), o.optString("artist"), o.optString("title"))
            } catch (e: Throwable) {
                // A missing library is an Error, not an Exception.
                Log.e(TAG, "asking whether a station's title is a song failed, going by its looks", e)
                TitleVerdict.Local
            }
            main.post { LiveNow.settle(heard.at, verdict) }
        }.start()
    }
}

/**
 * What the playing station says is on the air (the ICY stream title), written
 * by the service and read by the plugin in the same process. The latest titles
 * are kept for the webview, which Android pauses with the screen off: it
 * catches up from here.
 */
object LiveNow {
    private const val KEEP = 200

    @Volatile var mediaId: String? = null
        private set
    /** The title on the air, with its verdict. */
    @Volatile var now: HeardTitle? = null
        private set
    val title: String? get() = now?.title
    /** When the user last started the playing station (unix ms, on the clock
     *  the titles have): a reconnect by itself is no new start. Null until it plays. */
    @Volatile var tunedInAt: Long? = null
        private set
    private val heard = ArrayDeque<HeardTitle>()
    private val verdictListeners = CopyOnWriteArraySet<(HeardTitle) -> Unit>()
    private val failureListeners = CopyOnWriteArraySet<(String, String, String) -> Unit>()

    /** The item playing changed: [mediaId] is null when it is no station. The
     *  title stays across one station's reconnects. Returns whether it changed.
     *  With [playing], the change tunes in. */
    fun begin(mediaId: String?, playing: Boolean, nowMs: Long): Boolean {
        if (mediaId == this.mediaId) return false
        this.mediaId = mediaId
        now = null
        tunedInAt = null
        if (playing) tuneIn(nowMs)
        return true
    }

    /** Play was pressed on the station: pausing it had disconnected it. */
    fun tuneIn(nowMs: Long) {
        if (mediaId == null) return
        // After every title so far, also when the phone's clock was set back.
        tunedInAt = synchronized(heard) { maxOf(nowMs, (heard.lastOrNull()?.at ?: 0) + 1) }
    }

    /** Returns whether it is news. A title (not null) waits for its verdict ([settle]). */
    fun setTitle(station: String, url: String?, raw: String, nowMs: Long): Boolean {
        val clean = cleanTitle(raw)
        if (clean == title) {
            stillOn(nowMs)
            return false
        }
        now = clean?.let {
            synchronized(heard) {
                // Each has its own time: it is known by it, here and in the core.
                val at = maxOf(nowMs, (heard.lastOrNull()?.at ?: 0) + 1, tunedInAt ?: 0)
                HeardTitle(at, station, url, it).also { h ->
                    heard.addLast(h)
                    while (heard.size > KEEP) heard.removeFirst()
                }
            }
        }
        return true
    }

    /** The title on the air was sent again: after a pause, it is heard since tuning in too. */
    private fun stillOn(nowMs: Long) {
        val on = now ?: return
        val tunedIn = tunedInAt ?: return
        if ((on.againAt ?: on.at) >= tunedIn) return
        synchronized(heard) {
            val i = heard.indexOfLast { it.at == on.at }
            if (i < 0) return
            now = heard[i].copy(againAt = maxOf(nowMs, tunedIn)).also { heard[i] = it }
        }
    }

    /** What the title heard [at] is, once: a later word doesn't change it. It
     *  may be off the air by now, and then nothing on the air changes. */
    fun settle(at: Long, verdict: TitleVerdict) {
        val settled = synchronized(heard) {
            val i = heard.indexOfLast { it.at == at }
            if (i < 0 || heard[i].verdict != TitleVerdict.Waiting) return
            heard[i].copy(verdict = verdict).also { heard[i] = it }
        }
        if (now?.at == at) now = settled
        verdictListeners.forEach { it(settled) }
    }

    /** A title's verdict is in; called once for each title. */
    fun onVerdict(fn: (HeardTitle) -> Unit) {
        verdictListeners.add(fn)
    }

    fun offVerdict(fn: (HeardTitle) -> Unit) {
        verdictListeners.remove(fn)
    }

    fun heard(): List<HeardTitle> = synchronized(heard) { heard.toList() }

    /** The title repaired ([StreamTitleCore]), or as it came when that fails:
     *  a title is never lost. A missing library is an Error, not an Exception. */
    fun repaired(raw: String): String = try {
        StreamTitleCore.repair(raw)
    } catch (e: Throwable) {
        Log.e("ViboPlayer", "repairing a station's title failed, using it as it came", e)
        raw
    }

    /** One line, or null when there is nothing to read in it ("-"). */
    fun cleanTitle(raw: String): String? =
        raw.replace(Regex("\\s+"), " ").trim().takeIf { t -> t.any(Char::isLetterOrDigit) }

    /** A station was given up on: (mediaId, station, reason). */
    fun onFailure(fn: (String, String, String) -> Unit) {
        failureListeners.add(fn)
    }

    fun offFailure(fn: (String, String, String) -> Unit) {
        failureListeners.remove(fn)
    }

    fun failed(mediaId: String, station: String, reason: String) {
        failureListeners.forEach { it(mediaId, station, reason) }
    }
}
