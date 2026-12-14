package com.alex.viboplr.player

import android.app.Activity
import android.graphics.Color
import android.view.Gravity
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.ui.AspectRatioFrameLayout

/**
 * The video's picture inside Now Playing: a native surface laid over the
 * rectangle the webview keeps for it (the webview can't show the service's
 * player itself). It sits above the webview, letterboxed, and a tap on it
 * opens [VideoActivity]. All calls on the main thread.
 */
class InlineVideo(private val activity: Activity, private val onTap: () -> Unit) {
    private var frame: FrameLayout? = null
    private var ratio: AspectRatioFrameLayout? = null
    private var surface: SurfaceView? = null
    private var player: Player? = null

    private val sizeListener = object : Player.Listener {
        override fun onVideoSizeChanged(videoSize: VideoSize) {
            if (videoSize.width > 0 && videoSize.height > 0) {
                ratio?.setAspectRatio(videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height)
            }
        }
    }

    private fun findWebView(v: View): WebView? {
        if (v is WebView) return v
        if (v is ViewGroup) for (i in 0 until v.childCount) findWebView(v.getChildAt(i))?.let { return it }
        return null
    }

    /** Show it over the webview's CSS-pixel rectangle, playing [p]'s picture. */
    fun show(p: Player, left: Double, top: Double, width: Double, height: Double) {
        val web = findWebView(activity.window.decorView) ?: return
        val parent = web.parent as? ViewGroup ?: return
        val density = activity.resources.displayMetrics.density
        val f = frame ?: FrameLayout(activity).also { f ->
            f.setBackgroundColor(Color.BLACK)
            f.setOnClickListener { onTap() }
            val r = AspectRatioFrameLayout(activity)
            r.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
            val s = SurfaceView(activity)
            // Above the webview's window surface, so the picture isn't hidden behind it.
            s.setZOrderMediaOverlay(true)
            r.addView(s, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            f.addView(r, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER))
            parent.addView(f)
            frame = f
            ratio = r
            surface = s
        }
        val lp = (f.layoutParams as? FrameLayout.LayoutParams)
            ?: FrameLayout.LayoutParams(0, 0)
        lp.width = (width * density).toInt()
        lp.height = (height * density).toInt()
        lp.leftMargin = web.left + (left * density).toInt()
        lp.topMargin = web.top + (top * density).toInt()
        lp.gravity = Gravity.TOP or Gravity.START
        f.layoutParams = lp
        f.visibility = View.VISIBLE
        attach(p)
    }

    /** Take the surface again (after [VideoActivity] had it), if shown. */
    fun attach(p: Player) {
        val s = surface ?: return
        if (frame?.visibility != View.VISIBLE) return
        if (player !== p) {
            player?.removeListener(sizeListener)
            p.addListener(sizeListener)
            player = p
        }
        sizeListener.onVideoSizeChanged(p.videoSize)
        p.setVideoSurfaceView(s)
    }

    /** Now Playing is showing the picture. */
    fun isShown(): Boolean = frame?.visibility == View.VISIBLE

    fun hide() {
        val s = surface
        if (s != null) player?.clearVideoSurfaceView(s)
        player?.removeListener(sizeListener)
        player = null
        frame?.visibility = View.GONE
    }

    fun destroy() {
        hide()
        frame?.let { (it.parent as? ViewGroup)?.removeView(it) }
        frame = null
        ratio = null
        surface = null
    }
}
