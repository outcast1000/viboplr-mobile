package com.alex.viboplr.player

import android.app.PendingIntent
import android.content.Intent
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * Owns playback, independent of the webview (Android pauses a backgrounded
 * webview's JavaScript). Media3 gives it the notification, lock-screen and
 * Bluetooth/headset controls through the MediaSession, and promotes it to a
 * foreground service while it plays.
 */
class PlaybackService : MediaSessionService() {
    private companion object {
        const val TAG = "ViboPlayer"
        const val MAX_SKIPS_IN_A_ROW = 3
    }

    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val player = ExoPlayer.Builder(this)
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
            }

            // A track that can't be played is skipped (design doc, Playback >
            // Errors); the webview hears why through the plugin's events. There
            // is no other source to fall back to. Losing the network is not the
            // track's fault: playback stops on that item rather than running
            // through the whole queue, and so it does after a few skips in a row.
            override fun onPlayerError(error: PlaybackException) {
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
        val builder = MediaSession.Builder(this, player).setBitmapLoader(ArtworkLoader(this))
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            launch.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            builder.setSessionActivity(
                PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
        }
        session = builder.build()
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
        session?.run {
            player.release()
            release()
        }
        session = null
        super.onDestroy()
    }
}
