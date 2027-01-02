package com.alex.viboplr.player

import android.app.PendingIntent
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Metadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.metadata.icy.IcyInfo
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * Owns playback, independent of the webview (Android pauses a backgrounded
 * webview's JavaScript). Media3 gives it the notification, lock-screen and
 * Bluetooth/headset controls through the MediaSession, and promotes it to a
 * foreground service while it plays.
 */
class PlaybackService : MediaSessionService() {
    companion object {
        private const val TAG = "ViboPlayer"
        private const val MAX_SKIPS_IN_A_ROW = 3

        /** "Tell me about this song", from the notification or the app; again stops it. */
        val TELL = SessionCommand("com.alex.viboplr.TELL", Bundle.EMPTY)
    }

    private var session: MediaSession? = null
    private val main = Handler(Looper.getMainLooper())
    private lateinit var narrator: Narrator
    private lateinit var host: RadioHost

    private val narrationListener = object : Narration.Listener {
        override fun onNarration() = showTellButton()
        override fun onHostChanged() = host.check()
        override fun onNarrationFailed(message: String) = false
    }

    /** The notification's own button: tell, or stop while it does. A video is no song. */
    private fun showTellButton() {
        val s = session ?: return
        val item = s.player.currentMediaItem
        if (item == null || VideoActivity.isVideo(item)) {
            s.setMediaButtonPreferences(emptyList())
            return
        }
        val active = narrator.active
        s.setMediaButtonPreferences(
            listOf(
                CommandButton.Builder(CommandButton.ICON_UNDEFINED)
                    .setCustomIconResId(if (active) R.drawable.ic_tell_stop else R.drawable.ic_tell)
                    .setDisplayName(if (active) "Stop talking" else "Tell me about this song")
                    .setSessionCommand(TELL)
                    .setSlots(CommandButton.SLOT_OVERFLOW)
                    .build(),
            ),
        )
    }

    /** Returns false when nothing that could be a song is playing. */
    private fun toggleTell(): Boolean {
        if (narrator.active) {
            narrator.stop()
            return true
        }
        val song = playing() ?: return false
        host.asked(song)
        narrator.tell(song, byItself = false) { host.spoken(song) }
        return true
    }

    /** What is playing now; null for nothing, or a video. */
    private fun playing(): Playing? {
        val player = session?.player ?: return null
        val item = player.currentMediaItem ?: return null
        if (VideoActivity.isVideo(item)) return null
        val meta = item.mediaMetadata
        if (LiveStations.isLive(item)) {
            val air = LiveNow.now
            return Playing(
                air?.title.orEmpty(),
                "",
                "",
                stationName(item).ifEmpty { "Live radio" },
                player.isPlaying,
                null,
                air?.verdict ?: TitleVerdict.Local,
            )
        }
        return Playing(
            meta.title?.toString().orEmpty(),
            meta.artist?.toString().orEmpty(),
            meta.albumTitle?.toString().orEmpty(),
            "",
            player.isPlaying,
            player.duration.takeIf { it != C.TIME_UNSET },
        )
    }

    private val sessionCallback = object : MediaSession.Callback {
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult =
            MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon().add(TELL).build())
                .build()

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle,
        ): ListenableFuture<SessionResult> {
            val code = when {
                customCommand.customAction != TELL.customAction -> SessionError.ERROR_NOT_SUPPORTED
                toggleTell() -> SessionResult.RESULT_SUCCESS
                else -> SessionError.ERROR_INVALID_STATE
            }
            return Futures.immediateFuture(SessionResult(code))
        }
    }

    /**
     * Counts plays by real listening time (design doc, Playback > Scrobbling):
     * a counted play goes into the journal and its report to the server, both
     * from here, so neither waits for the webview.
     */
    private val counter = PlayCounter { play -> onCounted(play) }
    private val countCheck = Runnable { checkCount() }

    private fun onCounted(play: CountedPlay) {
        PlayCountState.markCounted(play.mediaId)
        val item = currentItemWith(play.mediaId)
        val meta = item?.mediaMetadata
        val title = meta?.title?.toString() ?: ""
        val info = PlayInfos.get(play.mediaId)
        PlayJournal.append(play, info, title, meta?.artist?.toString(), meta?.albumTitle?.toString())
        info?.report?.let { PlayReporter.report(it, play.startedAtMs, title) }
    }

    private fun currentItemWith(mediaId: String): MediaItem? =
        session?.player?.currentMediaItem?.takeIf { it.mediaId == mediaId }

    /** Re-arm the timer for when the current play will count. */
    private fun checkCount() {
        main.removeCallbacks(countCheck)
        val player = session?.player ?: return
        // A station is never a play, whatever length its stream claims.
        if (LiveStations.isLive(player.currentMediaItem)) return
        if (player.duration != C.TIME_UNSET) counter.setDuration(player.duration)
        val wait = counter.check(SystemClock.elapsedRealtime(), System.currentTimeMillis()) ?: return
        // A little past the threshold, so the check lands on the far side of it.
        main.postDelayed(countCheck, wait + 250)
    }

    /** The item playing and the next two the player will play, in its own
     *  order: repeat-all wraps to the start, shuffle follows its order. */
    private fun upcoming(player: Player): List<Int> {
        val timeline = player.currentTimeline
        var at = player.currentMediaItemIndex
        if (timeline.isEmpty || at == C.INDEX_UNSET) return emptyList()
        val out = mutableListOf(at)
        repeat(2) {
            at = timeline.getNextWindowIndex(at, player.repeatMode, player.shuffleModeEnabled)
            if (at == C.INDEX_UNSET) return out
            out.add(at)
        }
        return out
    }

    private fun beginCount(item: MediaItem?) {
        PlayCountState.begin(item?.mediaId)
        counter.begin(item?.mediaId, item?.mediaMetadata?.durationMs, SystemClock.elapsedRealtime(), System.currentTimeMillis())
        checkCount()
    }

    private val listeningTick = Runnable { countListening() }

    /** A station's listening time (#29): it runs only while the station
     *  really sounds, and is saved every minute meanwhile. */
    private fun countListening() {
        main.removeCallbacks(listeningTick)
        val player = session?.player ?: return
        val station = player.currentMediaItem?.takeIf { player.isPlaying && LiveStations.isLive(it) }
        // The address the player plays: a queue about to be replaced is no
        // longer among `LiveStations`.
        val url = station?.let { it.localConfiguration?.uri?.toString() ?: LiveStations.urlOf(it.mediaId) }
        StationListening.update(url, station?.let(::stationName).orEmpty())
        if (url != null) main.postDelayed(listeningTick, StationListening.SAVE_EVERY_MS)
    }

    override fun onCreate() {
        super.onCreate()
        PlayJournal.init(this)
        StationListening.init(this)
        PlayReporter.init(this)
        PlayReporter.start()
        Narration.init(this)
        narrator = Narrator(this)
        host = RadioHost(this, narrator, ::playing)
        // Android's own decoders first; FFmpeg's for what they can't play
        // (a film's AC-3 or DTS sound).
        val renderers = DefaultRenderersFactory(this)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
        val sources = DefaultMediaSourceFactory(this)
            .setDataSourceFactory(StationDataSource.Factory(this))
            .setLoadErrorHandlingPolicy(StationRetryPolicy())
        val player = ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(sources)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            // Headphones unplugged / Bluetooth gone: pause, as Android expects.
            .setHandleAudioBecomingNoisy(true)
            // Holds a wake lock and a Wi-Fi lock while playing, so a stream keeps
            // loading with the screen off.
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        player.addListener(object : Player.Listener {
            /** Tracks skipped in a row without one playing; reset when one plays. */
            private var skipsInARow = 0

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) skipsInARow = 0
                if (isPlaying) host.check()
                player.currentMediaItem?.let { LiveStations.retriesOf(it.mediaId)?.playing(isPlaying, SystemClock.elapsedRealtime()) }
                counter.playing(isPlaying, SystemClock.elapsedRealtime(), System.currentTimeMillis())
                checkCount()
                countListening()
            }

            /** Each new item, and each repeat of one, is a new play. A queue
             *  edit that keeps the current item is not. */
            private var countedId: String? = null

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                // Skipped to another song: what is being said is about the last
                // one. A song that ends by itself lets it finish.
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK && narrator.active) narrator.stop()
                showTellButton()
                // A new play: each song chooses its stream again, but the ones
                // that just buffered ahead keep what they opened.
                MobileStreams.transition(upcoming(player).mapNotNull { player.getMediaItemAt(it).localConfiguration?.uri?.toString() }.toSet())
                val station = mediaItem?.takeIf(LiveStations::isLive)
                val another = LiveNow.begin(station?.mediaId, player.playWhenReady, System.currentTimeMillis())
                if (station != null) {
                    // Paused, it must not connect: it would play old sound later.
                    if (!player.playWhenReady) player.stop()
                    // The item may still name the song it played last time.
                    if (another) showStation(player, station, null)
                }
                val id = mediaItem?.mediaId
                if (id != countedId || reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) {
                    countedId = id
                    beginCount(mediaItem)
                }
                countListening()
                host.check()
            }

            // Pausing a station disconnects it: what it holds would be old by
            // the time play is pressed. Play then connects again, live.
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                // Pause means quiet, and so do headphones pulled out.
                if (!playWhenReady && narrator.active) narrator.stop()
                val item = player.currentMediaItem
                if (!LiveStations.isLive(item)) return
                if (playWhenReady) {
                    item?.let { LiveStations.retriesOf(it.mediaId)?.reset() }
                    LiveNow.tuneIn(System.currentTimeMillis())
                    return
                }
                player.stop()
                player.seekToDefaultPosition()
            }

            /** The station's own word on what is on the air. */
            override fun onMetadata(metadata: Metadata) {
                val item = player.currentMediaItem ?: return
                if (!LiveStations.isLive(item)) return
                for (i in 0 until metadata.length()) {
                    val raw = (metadata[i] as? IcyInfo)?.title ?: continue
                    onStationTitle(player, item, raw)
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                // The duration is known once the item is ready.
                if (playbackState == Player.STATE_READY) checkCount()
            }

            // A track that can't be played is skipped (design doc, Playback >
            // Errors); the webview hears why through the plugin's events. There
            // is no other source to fall back to. Losing the network is not the
            // track's fault: playback stops on that item rather than running
            // through the whole queue, and so it does after a few skips in a row.
            override fun onPlayerError(error: PlaybackException) {
                val station = player.currentMediaItem?.takeIf(LiveStations::isLive)
                if (station != null && error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                    // Held too long (a phone call): the station is fine, join it live.
                    player.seekToDefaultPosition()
                    player.prepare()
                    return
                }
                if (station != null) {
                    // Already retried (StationRetryPolicy): it is given up on,
                    // and the queue stays where it is.
                    Log.e(TAG, "a station failed: ${error.errorCodeName}", error)
                    player.pause()
                    LiveNow.failed(station.mediaId, stationName(station), error.errorCodeName)
                    return
                }
                Log.e(TAG, "playback error at item ${player.currentMediaItemIndex}: ${error.errorCodeName}", error)
                val network = error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                    error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
                if (network || skipsInARow >= MAX_SKIPS_IN_A_ROW || !player.hasNextMediaItem()) return
                skipsInARow++
                player.seekToNextMediaItem()
                player.prepare()
                player.play()
            }
        })
        val builder = MediaSession.Builder(this, player).setBitmapLoader(ArtworkLoader(this)).setCallback(sessionCallback)
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            launch.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            builder.setSessionActivity(
                PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
        }
        session = builder.build()
        Narration.addListener(narrationListener)
        showTellButton()
        // The notification's status-bar icon is Vibo's V, not Media3's note.
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this).build().apply { setSmallIcon(R.drawable.ic_stat_vibo) },
        )
    }

    /** The station's name: kept in `station` while `title` shows the song. */
    private fun stationName(item: MediaItem): String =
        (item.mediaMetadata.station ?: item.mediaMetadata.title)?.toString().orEmpty()

    /** Put what is on the air on the notification and lock screen, the station
     *  under it. Same address, so the stream plays on. */
    private fun onStationTitle(player: Player, item: MediaItem, raw: String) {
        if (!LiveNow.setTitle(stationName(item), LiveStations.urlOf(item.mediaId), LiveNow.repaired(raw), System.currentTimeMillis())) return
        LiveNow.now?.let { TitleVerdicts.ask(this, it) }
        showStation(player, item, LiveNow.title)
        host.check()
    }

    private fun showStation(player: Player, item: MediaItem, title: String?) {
        val name = stationName(item)
        val shown = item.mediaMetadata
        if (shown.title?.toString() == (title ?: name) && shown.artist?.toString() == name.takeIf { title != null }) return
        val meta = item.mediaMetadata.buildUpon()
            .setTitle(title ?: name)
            .setArtist(if (title != null) name else null)
            .build()
        player.replaceMediaItem(player.currentMediaItemIndex, item.buildUpon().setMediaMetadata(meta).build())
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /** Swiping the app away keeps music that is playing; otherwise the service goes too. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        main.removeCallbacks(countCheck)
        main.removeCallbacks(listeningTick)
        // Released, the player doesn't say that it stopped.
        StationListening.update(null)
        PlayReporter.stop()
        Narration.removeListener(narrationListener)
        host.release()
        narrator.release()
        session?.run {
            player.release()
            release()
        }
        session = null
        super.onDestroy()
    }
}
