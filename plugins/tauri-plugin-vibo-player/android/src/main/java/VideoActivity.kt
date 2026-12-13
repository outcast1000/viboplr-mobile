package com.alex.viboplr.player

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.Tracks as MediaTracks
import android.widget.Toast
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.media3.ui.PlayerView
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors

/**
 * The full-screen picture of a video the service is playing (design doc,
 * Playback > Video). The service keeps the one ExoPlayer; this activity only
 * lends it a surface through its own controller. Back closes it and playback
 * goes on (sound only) until the user stops it; it closes itself when the
 * queue moves on to something that isn't a video.
 */
class VideoActivity : Activity() {
    companion object {
        private const val TAG = "ViboPlayer"

        fun isVideo(item: MediaItem?): Boolean =
            item?.mediaMetadata?.mediaType == MediaMetadata.MEDIA_TYPE_VIDEO

        fun start(context: Context) {
            val intent = Intent(context, VideoActivity::class.java)
            if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        }
    }

    private lateinit var view: PlayerView
    private var future: ListenableFuture<MediaController>? = null
    private var controller: MediaController? = null

    private val listener = object : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            if (!isVideo(mediaItem)) finish()
        }

        // The picture is in front of the app's own notice: say it here too.
        override fun onTracksChanged(tracks: MediaTracks) {
            Tracks.unplayableSound(tracks)?.let { what ->
                Toast.makeText(this@VideoActivity, "This video's sound ($what) can't be played on this phone", Toast.LENGTH_LONG).show()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        view = PlayerView(this).apply {
            setBackgroundColor(Color.BLACK)
            setShowNextButton(true)
            setShowPreviousButton(true)
            controllerAutoShow = true
            setFullscreenButtonClickListener { finish() }
        }
        setContentView(view)
        hideSystemBars()
    }

    override fun onStart() {
        super.onStart()
        val token = SessionToken(this, ComponentName(this, PlaybackService::class.java))
        val f = MediaController.Builder(this, token).buildAsync()
        future = f
        f.addListener({
            try {
                val c = f.get()
                controller = c
                if (!isVideo(c.currentMediaItem)) {
                    finish()
                    return@addListener
                }
                c.addListener(listener)
                if (resumed) view.player = c
            } catch (ex: Exception) {
                Log.e(TAG, "video: connecting to the playback service failed", ex)
                finish()
            }
        }, MoreExecutors.directExecutor())
    }

    private var resumed = false

    override fun onResume() {
        super.onResume()
        resumed = true
        controller?.let { view.player = it }
    }

    // The surface goes back on pause, not stop: the app's screen resumes
    // (and takes it for Now Playing) before this one stops.
    override fun onPause() {
        resumed = false
        view.player = null
        super.onPause()
    }

    override fun onStop() {
        // The service plays on (sound only, or on Now Playing's picture).
        view.player = null
        controller?.removeListener(listener)
        future?.let { MediaController.releaseFuture(it) }
        future = null
        controller = null
        super.onStop()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }
}
