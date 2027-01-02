package com.alex.viboplr.player

import android.app.Activity
import android.content.ComponentName
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.Executor

@InvokeArg
class ReportArg {
    var method: String = "GET"
    lateinit var url: String
    var headers: Map<String, String> = emptyMap()
    var fallbackUrl: String? = null
    var failIfBodyContains: String? = null
}

@InvokeArg
class QueueItem {
    lateinit var id: String
    lateinit var url: String
    /** The library track: what a counted play is recorded against. */
    var trackId: Long = 0
    /** How to tell the server the play counted; none when it isn't reported. */
    var report: ReportArg? = null
    var title: String = ""
    var artist: String? = null
    var album: String? = null
    var artworkUrl: String? = null
    var durationMs: Long? = null
    /** Shown on [VideoActivity]'s surface. */
    var video: Boolean = false
    /** An internet radio station ([LiveStations]). */
    var live: Boolean = false
    /** The server's MP3 transcode, with `{kbps}` / `{bps}`, played instead
     *  on mobile data ([MobileStreams]). **Carries the credential.** */
    var mobileUrl: String? = null
    /** The original's bitrate, kbps, when known. */
    var sourceKbps: Int? = null
}

@InvokeArg
class KbpsArgs {
    var kbps: Int = MobileStreams.DEFAULT_KBPS
}

@InvokeArg
class SetQueueArgs {
    var items: Array<QueueItem> = emptyArray()
    var index: Int = 0
    var positionMs: Long = 0
    var play: Boolean = true
}

@InvokeArg
class AddItemsArgs {
    var items: Array<QueueItem> = emptyArray()
    /** Where they go; past the end appends. */
    var index: Int = Int.MAX_VALUE
}

@InvokeArg
class RangeArgs {
    /** First item, inclusive. */
    var from: Int = 0
    /** Last item, exclusive. */
    var to: Int = 0
    /** For moveItems: where the range lands. */
    var newIndex: Int = 0
}

@InvokeArg
class IndexArgs {
    var index: Int = 0
}

@InvokeArg
class RepeatArgs {
    /** "normal" | "repeat-all" | "repeat-one", the desktop's queue modes. */
    lateinit var mode: String
}

@InvokeArg
class ControlArgs {
    lateinit var action: String
    var positionMs: Long? = null
}

@InvokeArg
class EnabledArgs {
    var enabled: Boolean = false
}

@InvokeArg
class RemoveJournalArgs {
    var ids: Array<String> = emptyArray()
}

@InvokeArg
class InlineVideoArgs {
    /** The webview's rectangle for the picture, in CSS pixels; none hides it. */
    var left: Double? = null
    var top: Double? = null
    var width: Double = 0.0
    var height: Double = 0.0
}

@InvokeArg
class EventChannelArgs {
    lateinit var channel: Channel
}

/**
 * The Rust core's handle on [PlaybackService]: a MediaController that sends it
 * commands and reports its state back over a channel the core gives it. All
 * player calls run on the main looper, as Media3 requires.
 *
 * Stream URLs carry server credentials: they are never logged.
 */
@TauriPlugin
class PlayerPlugin(private val activity: Activity) : Plugin(activity) {
    private companion object {
        const val TAG = "ViboPlayer"
    }

    private val main = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { main.post(it) }
    private var controller: MediaController? = null
    private var connecting = false
    private val waiting = mutableListOf<Pair<(MediaController) -> Unit, (String) -> Unit>>()
    private var events: Channel? = null
    /** The app's activity is in front (a video may open over it). */
    private var resumed = true
    private val inline = InlineVideo(activity) { VideoActivity.start(activity) }

    /** A play counted: the core drains the journal while the app runs. */
    private val journalListener: () -> Unit = {
        val ev = JSObject()
        ev.put("type", "played")
        main.post {
            send(ev)
            // Now Playing's "counted" mark rides on the state.
            controller?.let { send(stateOf(it)) }
        }
    }

    /** A station was given up on after its retries. */
    private val stationListener: (String, String, String) -> Unit = { mediaId, station, reason ->
        val ev = JSObject()
        ev.put("type", "error")
        ev.put("live", true)
        ev.put("code", reason)
        ev.put("message", station)
        ev.put("mediaId", mediaId)
        main.post { send(ev) }
    }

    /** A station's title is known to be a song or not: for the core's songs
     *  heard, and for what Now Playing shows. */
    private val verdictListener: (HeardTitle) -> Unit = { heard ->
        val ev = jsOf(heard)
        ev.put("type", "heard")
        main.post {
            send(ev)
            controller?.let { send(stateOf(it)) }
        }
    }

    private fun jsOf(verdict: TitleVerdict): JSObject {
        val o = JSObject()
        o.put("kind", verdict.kind)
        if (verdict is TitleVerdict.Song) {
            o.put("artist", verdict.artist)
            o.put("title", verdict.title)
        }
        return o
    }

    private fun jsOf(heard: HeardTitle): JSObject {
        val o = JSObject()
        o.put("at", heard.at)
        o.put("againAt", heard.againAt)
        o.put("station", heard.station)
        o.put("url", heard.url)
        o.put("title", heard.title)
        o.put("verdict", jsOf(heard.verdict))
        return o
    }

    /** "Tell me about this song" started, ended or failed. */
    private val narrationListener = object : Narration.Listener {
        override fun onNarration() {
            main.post { controller?.let { send(stateOf(it)) } }
        }

        override fun onHostChanged() = onNarration()

        override fun onNarrationFailed(message: String): Boolean {
            // Behind another app the notice wouldn't be seen: a toast is.
            if (!resumed || events == null) return false
            val w = JSObject()
            w.put("type", "warning")
            w.put("message", message)
            main.post { send(w) }
            return true
        }
    }

    init {
        Narration.init(activity)
        Narration.addListener(narrationListener)
        LiveNow.onFailure(stationListener)
        LiveNow.onVerdict(verdictListener)
        PlayJournal.init(activity)
        StationListening.init(activity)
        PlayJournal.addListener(journalListener)
        PlayReporter.init(activity)
    }

    private val listener = object : Player.Listener {
        override fun onEvents(player: Player, ev: Player.Events) {
            if (ev.containsAny(
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_IS_PLAYING_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                    Player.EVENT_POSITION_DISCONTINUITY,
                    Player.EVENT_TIMELINE_CHANGED,
                    Player.EVENT_REPEAT_MODE_CHANGED,
                )
            ) {
                send(stateOf(player))
            }
            if (ev.contains(Player.EVENT_TRACKS_CHANGED)) {
                Tracks.unplayableSound(player.currentTracks)?.let { what ->
                    val w = JSObject()
                    w.put("type", "warning")
                    w.put("message", "The sound of \"${player.currentMediaItem?.mediaMetadata?.title ?: "this video"}\" ($what) can't be played on this phone")
                    w.put("mediaId", player.currentMediaItem?.mediaId)
                    send(w)
                }
            }
            maybeOpenVideo(player, ev)
        }

        override fun onPlayerError(error: PlaybackException) {
            val c = controller ?: return
            // The service says when a station is given up on.
            if (LiveStations.isLive(c.currentMediaItem)) return
            val ev = JSObject()
            ev.put("type", "error")
            ev.put("code", error.errorCodeName)
            ev.put("message", error.message ?: error.errorCodeName)
            ev.put("index", c.currentMediaItemIndex)
            ev.put("mediaId", c.currentMediaItem?.mediaId)
            send(ev)
        }
    }

    /** A video queued but not yet playing: it opens when play starts. */
    private var videoToOpen: String? = null

    /**
     * A video that starts playing while the app is in front opens full
     * screen: when it becomes the current item playing, or when it was queued
     * paused (a restored queue) and play is then pressed. Not when Now
     * Playing already shows it.
     */
    private fun maybeOpenVideo(player: Player, ev: Player.Events) {
        val item = player.currentMediaItem
        if (ev.contains(Player.EVENT_MEDIA_ITEM_TRANSITION)) {
            videoToOpen = if (VideoActivity.isVideo(item)) item?.mediaId else null
        }
        val id = videoToOpen ?: return
        if (!player.playWhenReady || item?.mediaId != id) return
        videoToOpen = null
        if (resumed && !inline.isShown()) VideoActivity.start(activity)
    }

    private fun send(ev: JSObject) {
        try {
            events?.send(ev)
        } catch (ex: Exception) {
            Log.e(TAG, "sending a player event failed", ex)
        }
    }

    private fun stateOf(p: Player): JSObject {
        val o = JSObject()
        o.put("type", "state")
        o.put(
            "status",
            when (p.playbackState) {
                Player.STATE_BUFFERING -> "buffering"
                Player.STATE_READY -> "ready"
                Player.STATE_ENDED -> "ended"
                else -> "idle"
            },
        )
        o.put("playing", p.isPlaying)
        o.put("playWhenReady", p.playWhenReady)
        o.put("index", p.currentMediaItemIndex)
        o.put("count", p.mediaItemCount)
        val item = p.currentMediaItem
        o.put("mediaId", item?.mediaId)
        o.put("title", item?.mediaMetadata?.title?.toString())
        o.put("artist", item?.mediaMetadata?.artist?.toString())
        o.put("album", item?.mediaMetadata?.albumTitle?.toString())
        o.put("positionMs", p.currentPosition)
        o.put("durationMs", if (p.duration == androidx.media3.common.C.TIME_UNSET) null else p.duration)
        o.put(
            "repeatMode",
            when (p.repeatMode) {
                Player.REPEAT_MODE_ALL -> "repeat-all"
                Player.REPEAT_MODE_ONE -> "repeat-one"
                else -> "normal"
            },
        )
        o.put("counted", PlayCountState.isCounted(item?.mediaId))
        o.put("video", VideoActivity.isVideo(item))
        o.put("narration", Narration.state.id)
        o.put("radioHost", Narration.hostEnabled)
        if (LiveStations.isLive(item)) {
            o.put("live", true)
            o.put("durationMs", null)
            val begun = LiveNow.mediaId == item?.mediaId
            val air = LiveNow.now?.takeIf { begun }
            o.put("tunedInAt", LiveNow.tunedInAt?.takeIf { begun })
            o.put("streamTitle", air?.title)
            o.put("streamVerdict", air?.let { jsOf(it.verdict) })
        }
        o.put("at", System.currentTimeMillis())
        return o
    }

    /** Runs [block] with a connected controller, connecting (once) if needed. */
    private fun withController(invoke: Invoke, block: (MediaController) -> Unit) {
        main.post {
            val run = { c: MediaController ->
                try {
                    block(c)
                } catch (ex: Exception) {
                    Log.e(TAG, "player command failed", ex)
                    invoke.reject("player command failed: ${ex.message}")
                }
            }
            val c = controller
            if (c != null && c.isConnected) {
                run(c)
                return@post
            }
            waiting.add(run to { msg: String -> invoke.reject(msg) })
            if (connecting) return@post
            connecting = true
            val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
            val future = MediaController.Builder(activity.applicationContext, token)
                .setApplicationLooper(Looper.getMainLooper())
                .buildAsync()
            future.addListener({
                connecting = false
                val queued = waiting.toList()
                waiting.clear()
                try {
                    val ready = future.get()
                    controller?.release()
                    controller = ready
                    ready.addListener(listener)
                    queued.forEach { it.first(ready) }
                } catch (ex: Exception) {
                    Log.e(TAG, "connecting to the playback service failed", ex)
                    queued.forEach { it.second("could not connect to the playback service: ${ex.message}") }
                }
            }, mainExecutor)
        }
    }

    /** The core's event channel. Sent again before every command, since this
     *  plugin is re-created with the activity while the service lives on. */
    @Command
    fun setEventChannel(invoke: Invoke) {
        val args = invoke.parseArgs(EventChannelArgs::class.java)
        main.post {
            events = args.channel
            invoke.resolve()
        }
    }

    private fun mediaItemOf(q: QueueItem): MediaItem {
        val meta = MediaMetadata.Builder()
            .setTitle(q.title)
            .setArtist(q.artist)
            .setAlbumTitle(q.album)
            .setIsPlayable(true)
            .setIsBrowsable(false)
        // Never the real URL: it carries the credential (see ArtworkUrls).
        q.artworkUrl?.let { meta.setArtworkUri(ArtworkUrls.register(q.id, it)) }
        q.durationMs?.let { meta.setDurationMs(it) }
        meta.setMediaType(
            when {
                q.live -> MediaMetadata.MEDIA_TYPE_RADIO_STATION
                q.video -> MediaMetadata.MEDIA_TYPE_VIDEO
                else -> MediaMetadata.MEDIA_TYPE_MUSIC
            },
        )
        if (q.live) {
            meta.setStation(q.title)
            LiveStations.register(q.id, q.url)
        }
        if (!q.live && !q.video) MobileStreams.register(q.id, q.url, q.mobileUrl, q.sourceKbps)
        PlayInfos.register(
            q.id,
            PlayInfo(q.trackId, q.report?.let { ReportSpec(it.method, it.url, it.headers, it.fallbackUrl, it.failIfBodyContains) }),
        )
        return MediaItem.Builder().setMediaId(q.id).setUri(q.url).setMediaMetadata(meta.build()).build()
    }

    @Command
    fun setQueue(invoke: Invoke) {
        val args = invoke.parseArgs(SetQueueArgs::class.java)
        val items = args.items.map(::mediaItemOf)
        ArtworkUrls.retainOnly(args.items.map { it.id }.toSet())
        PlayInfos.retainOnly(args.items.map { it.id }.toSet())
        LiveStations.retainOnly(args.items.map { it.id }.toSet())
        MobileStreams.retainOnly(args.items.map { it.id }.toSet())
        withController(invoke) { c ->
            if (items.isEmpty()) {
                c.stop()
                c.clearMediaItems()
            } else {
                val index = args.index.coerceIn(0, items.size - 1)
                val live = LiveStations.isLive(items[index])
                // A station starts at its live edge, not at the start of what
                // it still offers (an HLS window).
                c.setMediaItems(items, index, if (live) C.TIME_UNSET else args.positionMs)
                if (live && args.play) LiveStations.retriesOf(items[index].mediaId)?.reset()
                // A paused station stays disconnected; play connects it.
                if (args.play || !live) c.prepare()
                if (args.play) c.play()
            }
            invoke.resolve()
        }
    }

    // Queue edits. None of them interrupts the track that is playing: Media3
    // keeps the current item across insertions, removals and moves. Removing
    // the current item moves on to the one after it.

    @Command
    fun addItems(invoke: Invoke) {
        val args = invoke.parseArgs(AddItemsArgs::class.java)
        val items = args.items.map(::mediaItemOf)
        withController(invoke) { c ->
            c.addMediaItems(args.index.coerceIn(0, c.mediaItemCount), items)
            invoke.resolve()
        }
    }

    @Command
    fun removeItems(invoke: Invoke) {
        val args = invoke.parseArgs(RangeArgs::class.java)
        withController(invoke) { c ->
            if (args.from < 0 || args.to > c.mediaItemCount || args.from >= args.to) {
                invoke.reject("removeItems: range ${args.from}..${args.to} is outside the queue (${c.mediaItemCount})")
                return@withController
            }
            c.removeMediaItems(args.from, args.to)
            invoke.resolve()
        }
    }

    @Command
    fun moveItems(invoke: Invoke) {
        val args = invoke.parseArgs(RangeArgs::class.java)
        withController(invoke) { c ->
            val n = c.mediaItemCount
            if (args.from < 0 || args.to > n || args.from >= args.to || args.newIndex < 0 || args.newIndex > n - (args.to - args.from)) {
                invoke.reject("moveItems: ${args.from}..${args.to} -> ${args.newIndex} is outside the queue ($n)")
                return@withController
            }
            c.moveMediaItems(args.from, args.to, args.newIndex)
            invoke.resolve()
        }
    }

    /** Start the item at [IndexArgs.index] from its beginning. */
    @Command
    fun playAt(invoke: Invoke) {
        val args = invoke.parseArgs(IndexArgs::class.java)
        withController(invoke) { c ->
            if (args.index < 0 || args.index >= c.mediaItemCount) {
                invoke.reject("playAt: ${args.index} is outside the queue (${c.mediaItemCount})")
                return@withController
            }
            val item = c.getMediaItemAt(args.index)
            if (LiveStations.isLive(item)) {
                LiveStations.retriesOf(item.mediaId)?.reset()
                c.seekToDefaultPosition(args.index)
            } else {
                c.seekTo(args.index, 0)
            }
            // Always: the service stops a station chosen while paused. Nothing
            // happens when the player is already prepared.
            c.prepare()
            c.play()
            invoke.resolve()
        }
    }

    @Command
    fun setRepeatMode(invoke: Invoke) {
        val args = invoke.parseArgs(RepeatArgs::class.java)
        val mode = when (args.mode) {
            "normal" -> Player.REPEAT_MODE_OFF
            "repeat-all" -> Player.REPEAT_MODE_ALL
            "repeat-one" -> Player.REPEAT_MODE_ONE
            else -> {
                invoke.reject("unknown queue mode: ${args.mode}")
                return
            }
        }
        withController(invoke) { c ->
            c.repeatMode = mode
            invoke.resolve()
        }
    }

    /** The service's queue order (media ids), with the state, so the core can
     *  check its copy against the authority. */
    @Command
    fun getQueue(invoke: Invoke) {
        withController(invoke) { c ->
            val ids = app.tauri.plugin.JSArray()
            for (i in 0 until c.mediaItemCount) ids.put(c.getMediaItemAt(i).mediaId)
            val o = stateOf(c)
            o.put("ids", ids)
            invoke.resolve(o)
        }
    }

    @Command
    fun control(invoke: Invoke) {
        val args = invoke.parseArgs(ControlArgs::class.java)
        withController(invoke) { c ->
            when (args.action) {
                "play" -> resume(c)
                "pause" -> c.pause()
                // playWhenReady, not isPlaying: while buffering the button shows
                // Pause and must pause.
                "toggle" -> if (c.playWhenReady && c.playbackState != Player.STATE_ENDED) c.pause() else resume(c)
                "next" -> c.seekToNextMediaItem()
                // A station has no start to go back to, and can't be seeked.
                "previous" -> if (LiveStations.isLive(c.currentMediaItem)) c.seekToPreviousMediaItem() else c.seekToPrevious()
                "seek" -> {
                    if (LiveStations.isLive(c.currentMediaItem)) {
                        invoke.reject("A live station can't be seeked")
                        return@withController
                    }
                    c.seekTo(args.positionMs ?: 0)
                }
                "stop" -> c.stop()
                // Answered by the service at once; how it goes is in the state.
                "tell" -> {
                    val sent = c.sendCustomCommand(PlaybackService.TELL, android.os.Bundle.EMPTY)
                    sent.addListener({
                        try {
                            val code = sent.get().resultCode
                            if (code == androidx.media3.session.SessionResult.RESULT_SUCCESS) invoke.resolve()
                            else invoke.reject("No song is playing to tell you about")
                        } catch (ex: Exception) {
                            Log.e(TAG, "asking about the song failed", ex)
                            invoke.reject("asking about the song failed: ${ex.message}")
                        }
                    }, mainExecutor)
                    return@withController
                }
                else -> {
                    invoke.reject("unknown player action: ${args.action}")
                    return@withController
                }
            }
            invoke.resolve()
        }
    }

    /** Play from where it is; after an error (idle) prepare again; after the
     *  queue ended, start it over. */
    private fun resume(c: MediaController) {
        when (c.playbackState) {
            Player.STATE_IDLE -> c.prepare()
            Player.STATE_ENDED -> c.seekToDefaultPosition(0)
        }
        c.play()
    }

    /** Whether counted plays are reported to the server (Settings; off by default). */
    @Command
    fun getReportPlays(invoke: Invoke) {
        val o = JSObject()
        o.put("enabled", PlayReporter.isEnabled())
        invoke.resolve(o)
    }

    @Command
    fun setReportPlays(invoke: Invoke) {
        val args = invoke.parseArgs(EnabledArgs::class.java)
        PlayReporter.setEnabled(args.enabled)
        invoke.resolve()
    }

    /** Whether each song is told about by itself ([RadioHost]); the state says which. */
    @Command
    fun setRadioHost(invoke: Invoke) {
        val args = invoke.parseArgs(EnabledArgs::class.java)
        main.post {
            Narration.setHostEnabled(activity, args.enabled)
            invoke.resolve()
        }
    }

    /** Play reports waiting to be sent, and a way to try them again now. */
    @Command
    fun getPendingReports(invoke: Invoke) {
        Thread {
            val o = JSObject()
            o.put("count", PlayReporter.pendingCount())
            invoke.resolve(o)
        }.start()
    }

    @Command
    fun flushReports(invoke: Invoke) {
        PlayReporter.flush()
        invoke.resolve()
    }

    /** Counted plays not yet recorded by the core, oldest first. */
    @Command
    fun readJournal(invoke: Invoke) {
        val o = JSObject()
        o.put("plays", PlayJournal.read())
        invoke.resolve(o)
    }

    /** The core recorded these plays: drop them from the journal. */
    @Command
    fun removeJournal(invoke: Invoke) {
        val args = invoke.parseArgs(RemoveJournalArgs::class.java)
        PlayJournal.remove(args.ids.toSet())
        invoke.resolve()
    }

    /** How long stations sounded, until this moment: what the core hasn't
     *  recorded yet. */
    @Command
    fun readListening(invoke: Invoke) {
        val pieces = app.tauri.plugin.JSArray()
        StationListening.read().forEach {
            val p = JSObject()
            p.put("id", it.id)
            p.put("url", it.url)
            p.put("station", it.station)
            p.put("month", it.month)
            p.put("ms", it.ms)
            p.put("listens", it.listens)
            pieces.put(p)
        }
        val o = JSObject()
        o.put("pieces", pieces)
        invoke.resolve(o)
    }

    /** The core recorded these. */
    @Command
    fun removeListening(invoke: Invoke) {
        val args = invoke.parseArgs(RemoveJournalArgs::class.java)
        try {
            StationListening.remove(args.ids.toSet())
            invoke.resolve()
        } catch (ex: Exception) {
            Log.e(TAG, "removing recorded listening time failed; it will be offered again", ex)
            invoke.reject("removing recorded listening time failed: ${ex.message}")
        }
    }

    /** Forget it all, also what is being counted now. */
    @Command
    fun clearListening(invoke: Invoke) {
        try {
            StationListening.clear()
            invoke.resolve()
        } catch (ex: Exception) {
            Log.e(TAG, "clearing the listening time failed", ex)
            invoke.reject("clearing the listening time failed: ${ex.message}")
        }
    }

    /** Show the video's picture over a rectangle of the webview (Now
     *  Playing), or hide it when no rectangle is given. */
    @Command
    fun setInlineVideo(invoke: Invoke) {
        val args = invoke.parseArgs(InlineVideoArgs::class.java)
        val left = args.left
        val top = args.top
        if (left == null || top == null || args.width <= 0 || args.height <= 0) {
            main.post {
                inline.hide()
                invoke.resolve()
            }
            return
        }
        withController(invoke) { c ->
            inline.show(c, left, top, args.width, args.height)
            invoke.resolve()
        }
    }

    /** Open the picture of the video playing now. */
    @Command
    fun showVideo(invoke: Invoke) {
        withController(invoke) { c ->
            if (!VideoActivity.isVideo(c.currentMediaItem)) {
                invoke.reject("What is playing is not a video")
                return@withController
            }
            VideoActivity.start(activity)
            invoke.resolve()
        }
    }

    // The no-argument hooks: the AppCompatActivity ones need appcompat, which
    // this library doesn't depend on (onDestroy below is the same).
    @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
    override fun onResume() {
        resumed = true
        // Back from full screen: the picture comes back to Now Playing.
        main.post { controller?.let { inline.attach(it) } }
        super.onResume()
    }

    @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
    override fun onPause() {
        resumed = false
        super.onPause()
    }

    /** Whether the phone is online, and on a metered network (mobile data)
     *  or not (Wi-Fi): downloads run on Wi-Fi only unless the user allows
     *  mobile data ([Networks]). */
    @Command
    fun getNetwork(invoke: Invoke) {
        val n = Networks.state(activity.applicationContext)
        val o = JSObject()
        o.put("connected", n.connected)
        o.put("metered", n.metered)
        invoke.resolve(o)
    }

    /** Streaming quality on mobile data, kbps (0: the original). Read by the
     *  service as each song opens, so a change applies from the next song. */
    @Command
    fun getMobileKbps(invoke: Invoke) {
        val o = JSObject()
        o.put("kbps", MobileStreams.kbps(activity.applicationContext))
        invoke.resolve(o)
    }

    @Command
    fun setMobileKbps(invoke: Invoke) {
        val args = invoke.parseArgs(KbpsArgs::class.java)
        try {
            MobileStreams.setKbps(activity.applicationContext, args.kbps)
            invoke.resolve()
        } catch (e: IllegalArgumentException) {
            Log.e(TAG, "setMobileKbps(${args.kbps}) refused", e)
            invoke.reject(e.message)
        }
    }

    @Command
    fun getState(invoke: Invoke) {
        withController(invoke) { c ->
            val o = stateOf(c)
            // What stations played, for a webview that was paused meanwhile.
            val heard = app.tauri.plugin.JSArray()
            LiveNow.heard().forEach { heard.put(jsOf(it)) }
            o.put("heard", heard)
            invoke.resolve(o)
        }
    }

    override fun onDestroy() {
        PlayJournal.removeListener(journalListener)
        LiveNow.offFailure(stationListener)
        LiveNow.offVerdict(verdictListener)
        Narration.removeListener(narrationListener)
        // The service keeps playing; only this activity's connection goes.
        main.post {
            inline.destroy()
            controller?.removeListener(listener)
            controller?.release()
            controller = null
        }
        super.onDestroy()
    }
}
