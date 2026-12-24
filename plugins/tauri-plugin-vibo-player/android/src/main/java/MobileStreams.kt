package com.alex.viboplr.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Log
import java.util.concurrent.ConcurrentHashMap

/**
 * Streaming quality on mobile data (Settings > Listening). A song from the
 * user's server may carry a second address, a server-side MP3 transcode with
 * `{kbps}` / `{bps}` for the bitrate. Which one plays is chosen when the song
 * is first opened, from the network at that moment, so a queue built on Wi-Fi
 * still saves data once the phone leaves it.
 *
 * The choice is pinned to the song while it may be playing: a seek reopens the
 * stream at a byte offset, which only means something in the stream the
 * player started with. Pins are dropped as playback moves past them
 * ([keepPins]), so the song chooses again the next time it plays.
 *
 * Downloads, videos and stations never carry the second address. No Android
 * dependency in the choice itself, so tests can drive it.
 */
object MobileStreams {
    /** Kbps choices; 0 is the original file. The default saves data. */
    val CHOICES = intArrayOf(0, 320, 192, 128)
    const val DEFAULT_KBPS = 192

    private const val PREFS = "vibo-player"
    private const val PREF_KBPS = "mobile-kbps"

    /** Original URL → the transcode's template. */
    private val templates = ConcurrentHashMap<String, String>()
    /** Media id → original URL, to forget items no longer queued. */
    private val urls = ConcurrentHashMap<String, String>()
    /** Original URL → the address it was opened at. */
    private val pins = ConcurrentHashMap<String, String>()

    fun register(mediaId: String, url: String, mobileTemplate: String?) {
        if (mobileTemplate == null) return
        urls[mediaId] = url
        templates[url] = mobileTemplate
    }

    /** Forget every item not in [keep] (called when the queue is replaced). */
    fun retainOnly(keep: Set<String>) {
        urls.keys.retainAll(keep)
        val live = urls.values.toSet()
        templates.keys.retainAll(live)
        pins.keys.retainAll(live)
    }

    /** Drop every pin but those of [urls]: the items that may be playing or
     *  buffered now. */
    fun keepPins(urls: Set<String>) {
        pins.keys.retainAll(urls)
    }

    /** The address to open for [url]: pinned if it was opened already,
     *  otherwise chosen now (and pinned). [metered] is asked only when the
     *  choice depends on it. */
    fun resolve(url: String, kbps: Int, metered: () -> Boolean): String {
        val template = templates[url] ?: return url
        return pins.getOrPut(url) { choose(url, template, kbps, metered) }
    }

    fun choose(url: String, template: String, kbps: Int, metered: () -> Boolean): String =
        if (kbps <= 0 || !metered()) url
        else template.replace("{kbps}", kbps.toString()).replace("{bps}", (kbps * 1000).toString())

    fun kbps(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(PREF_KBPS, DEFAULT_KBPS)

    fun setKbps(context: Context, kbps: Int) {
        require(kbps in CHOICES) { "no streaming quality of $kbps kbps; choose one of ${CHOICES.joinToString()}" }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(PREF_KBPS, kbps).apply()
    }

    /** Resolve for the data source: the network is read only if it matters.
     *  Each choice is logged, never the address (it carries the credential). */
    fun resolve(context: Context, url: String): String {
        val first = templates.containsKey(url) && !pins.containsKey(url)
        val kbps = kbps(context)
        val chosen = resolve(url, kbps) { Networks.state(context).metered }
        if (first) {
            if (chosen == url) Log.i(TAG, "a song opens as the original")
            else Log.i(TAG, "a song opens as MP3 at $kbps kbps (mobile data)")
        }
        return chosen
    }

    private const val TAG = "ViboPlayer"
}

/** The phone's network, as downloads and streaming quality see it. */
object Networks {
    data class State(val connected: Boolean, val metered: Boolean)

    /** Whether the phone is online, and on a metered network (mobile data)
     *  or not (Wi-Fi). A network Android calls temporarily unmetered counts
     *  as unmetered. Behind a VPN (often how a home server is reached), the
     *  VPN itself usually reports metered, so the networks under it decide. */
    fun state(context: Context): State {
        val cm = context.applicationContext.getSystemService(ConnectivityManager::class.java)
        val caps = cm?.let { m -> m.activeNetwork?.let { m.getNetworkCapabilities(it) } }
        val connected = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val unmetered = when {
            caps == null || cm == null -> false
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> {
                // The physical networks under it: Android carries the VPN
                // over Wi-Fi whenever Wi-Fi is up, even with mobile data on.
                @Suppress("DEPRECATION")
                val under = cm.allNetworks.mapNotNull { cm.getNetworkCapabilities(it) }
                    .filter { !it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }
                under.any { isUnmetered(it) }
            }
            else -> isUnmetered(caps)
        }
        return State(connected, connected && !unmetered)
    }

    private fun isUnmetered(caps: NetworkCapabilities): Boolean =
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED))
}
