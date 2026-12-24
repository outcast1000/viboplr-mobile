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
 * The choice is pinned to one play of the song: a seek reopens the stream at
 * a byte offset, which only means something in the stream that play started
 * with. Each pin is stamped with the play (the item transition) it was made
 * in, and at the next transition only the pins made during the play that just
 * ended (the next song buffering ahead) carry over ([transition]). So a song
 * chooses again every time it plays, also after Previous or a jump.
 *
 * A server that can't make the MP3 (no transcoder, or no permission) gets the
 * original instead: the first open of a play falls back ([fallBack]), and the
 * server's other songs go straight to the original until the app restarts.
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

    private data class Pin(val address: String, val play: Long)

    /** Original URL → the transcode's template. */
    private val templates = ConcurrentHashMap<String, String>()
    /** Media id → original URL, to forget items no longer queued. */
    private val urls = ConcurrentHashMap<String, String>()
    /** Original URL → the address this play opens it at. */
    private val pins = ConcurrentHashMap<String, Pin>()
    /** Original URL → its bitrate, kbps, when known. */
    private val sources = ConcurrentHashMap<String, Int>()
    /** Servers (scheme://host:port) whose transcode failed this run. */
    private val noTranscode = ConcurrentHashMap.newKeySet<String>()
    /** Counts item transitions: each play of an item has its own number. */
    @Volatile private var play = 0L

    fun register(mediaId: String, url: String, mobileTemplate: String?, sourceKbps: Int? = null) {
        if (mobileTemplate == null) return
        urls[mediaId] = url
        templates[url] = mobileTemplate
        if (sourceKbps != null) sources[url] = sourceKbps else sources.remove(url)
    }

    /** Forget every item not in [keep] (called when the queue is replaced). */
    fun retainOnly(keep: Set<String>) {
        urls.keys.retainAll(keep)
        val live = urls.values.toSet()
        templates.keys.retainAll(live)
        sources.keys.retainAll(live)
        pins.keys.retainAll(live)
    }

    /** The player moved to another item (or repeats one): a new play begins.
     *  [window] holds the addresses of the item now playing and the next
     *  ones. Their pins made during the play that just ended (buffering
     *  ahead) carry over; every other pin goes, so an item played again
     *  chooses again. */
    @Synchronized
    fun transition(window: Set<String>) {
        val ended = play
        play = ended + 1
        pins.entries.removeIf { (url, pin) -> url !in window || pin.play != ended }
    }

    /** Whether [url] is yet to be opened in this play. */
    fun isFirstOpen(url: String): Boolean = templates.containsKey(url) && !pins.containsKey(url)

    /** The address to open for [url]: pinned if this play opened it already,
     *  otherwise chosen now (and pinned). [metered] is asked only when the
     *  choice depends on it; it answers null with no connection. A choice
     *  made then is the MP3 (it may be mobile data that comes back) and isn't
     *  pinned: the open fails, and the retry chooses again on the network
     *  that's there by then. */
    fun resolve(url: String, kbps: Int, metered: () -> Boolean?): String {
        val template = templates[url] ?: return url
        pins[url]?.let { return it.address }
        var offline = false
        val address = choose(url, template, kbps) { metered() ?: true.also { offline = true } }
        if (!offline) pins[url] = Pin(address, play)
        return address
    }

    /** The original when it's chosen, when the server can't transcode, when
     *  the original is no bigger than the MP3 would be, or on Wi-Fi. */
    fun choose(url: String, template: String, kbps: Int, metered: () -> Boolean): String =
        if (kbps <= 0 || serverOf(url) in noTranscode || (sources[url] ?: Int.MAX_VALUE) <= kbps || !metered()) url
        else template.replace("{kbps}", kbps.toString()).replace("{bps}", (kbps * 1000).toString())

    /** The transcode of [url] failed on its first open: play the original,
     *  and send the server's other songs straight to it from now on. */
    fun fallBack(url: String) {
        noTranscode.add(serverOf(url))
        pins[url] = Pin(url, play)
    }

    /** For tests: servers get another chance. */
    fun forgetFailures() = noTranscode.clear()

    private fun serverOf(url: String): String = url.substringBefore("://") + "://" + url.substringAfter("://").substringBefore('/')

    fun kbps(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(PREF_KBPS, DEFAULT_KBPS)

    fun setKbps(context: Context, kbps: Int) {
        require(kbps in CHOICES) { "no streaming quality of $kbps kbps; choose one of ${CHOICES.joinToString()}" }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(PREF_KBPS, kbps).apply()
    }

    /** Resolve for the data source: the network is read only if it matters.
     *  Each choice is logged, never the address (it carries the credential). */
    fun resolve(context: Context, url: String): String {
        val first = isFirstOpen(url)
        val kbps = kbps(context)
        val chosen = resolve(url, kbps) { Networks.state(context).let { if (it.connected) it.metered else null } }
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
