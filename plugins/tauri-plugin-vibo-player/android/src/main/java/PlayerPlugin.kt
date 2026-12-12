package com.alex.viboplr.player

import android.app.Activity
import android.content.ComponentName
import android.os.Handler
import android.os.Looper
import android.util.Log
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
class QueueItem {
    lateinit var id: String
    lateinit var url: String
    var title: String = ""
    var artist: String? = null
    var album: String? = null
    var artworkUrl: String? = null
    var durationMs: Long? = null
}

@InvokeArg
class SetQueueArgs {
    var items: Array<QueueItem> = emptyArray()
    var index: Int = 0
    var positionMs: Long = 0
    var play: Boolean = true
}

@InvokeArg
class ControlArgs {
    lateinit var action: String
    var positionMs: Long? = null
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

    private val listener = object : Player.Listener {
        override fun onEvents(player: Player, ev: Player.Events) {
            if (ev.containsAny(
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_IS_PLAYING_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                    Player.EVENT_POSITION_DISCONTINUITY,
                    Player.EVENT_TIMELINE_CHANGED,
                )
            ) {
                send(stateOf(player))
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val c = controller ?: return
            val ev = JSObject()
            ev.put("type", "error")
            ev.put("code", error.errorCodeName)
            ev.put("message", error.message ?: error.errorCodeName)
            ev.put("index", c.currentMediaItemIndex)
            ev.put("mediaId", c.currentMediaItem?.mediaId)
            send(ev)
        }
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

    @Command
    fun setQueue(invoke: Invoke) {
        val args = invoke.parseArgs(SetQueueArgs::class.java)
        val items = args.items.map { q ->
            val meta = MediaMetadata.Builder()
                .setTitle(q.title)
                .setArtist(q.artist)
                .setAlbumTitle(q.album)
                .setIsPlayable(true)
                .setIsBrowsable(false)
            // Never the real URL: it carries the credential (see ArtworkUrls).
            q.artworkUrl?.let { meta.setArtworkUri(ArtworkUrls.register(q.id, it)) }
            q.durationMs?.let { meta.setDurationMs(it) }
            MediaItem.Builder().setMediaId(q.id).setUri(q.url).setMediaMetadata(meta.build()).build()
        }
        ArtworkUrls.retainOnly(args.items.map { it.id }.toSet())
        withController(invoke) { c ->
            if (items.isEmpty()) {
                c.stop()
                c.clearMediaItems()
            } else {
                c.setMediaItems(items, args.index.coerceIn(0, items.size - 1), args.positionMs)
                c.prepare()
                if (args.play) c.play()
            }
            invoke.resolve()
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
                "previous" -> c.seekToPrevious()
                "seek" -> c.seekTo(args.positionMs ?: 0)
                "stop" -> c.stop()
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

    @Command
    fun getState(invoke: Invoke) {
        withController(invoke) { c -> invoke.resolve(stateOf(c)) }
    }

    override fun onDestroy() {
        // The service keeps playing; only this activity's connection goes.
        main.post {
            controller?.removeListener(listener)
            controller?.release()
            controller = null
        }
        super.onDestroy()
    }
}
