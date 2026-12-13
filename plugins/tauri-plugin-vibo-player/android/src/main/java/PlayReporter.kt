package com.alex.viboplr.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Tells the server a play counted (Subsonic `scrobble`, Jellyfin "played"),
 * from the service, at once: the webview may be paused for hours. A report
 * that can't be sent now (no network, server down) waits in a file and is
 * tried again when the network comes back, when the service starts, and with
 * each new report; one older than [MAX_AGE_MS] is dropped. A refusal (the
 * server answers 4xx, or Subsonic's `"status":"failed"`) is not retried.
 *
 * Off until the user turns it on in Settings ([isEnabled]).
 *
 * Requests carry the credential: URLs and headers are never logged.
 */
object PlayReporter {
    private const val TAG = "ViboPlayer"
    private const val FILE = "play-reports.json"
    private const val PREFS = "vibo-player"
    private const val PREF_ENABLED = "reportPlaysToServer"
    private const val MAX_AGE_MS = 14L * 24 * 3600 * 1000
    private const val MAX_PENDING = 2_000
    private const val TIMEOUT_MS = 15_000

    private lateinit var app: Context
    private lateinit var file: File
    /** One thread for the process: file access and sends never overlap. */
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "vibo-play-reports").apply { isDaemon = true } }
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            flush()
        }
    }

    @Synchronized
    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        file = File(app.filesDir, FILE)
    }

    /**
     * Whether counted plays are reported to the server: the user's choice in
     * Settings, off until they turn it on. Read at the moment a play counts.
     */
    fun isEnabled(): Boolean = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PREF_ENABLED, false)

    /** Turning it off also drops the reports still waiting: none is sent after. */
    fun setEnabled(enabled: Boolean) {
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_ENABLED, enabled).apply()
        if (enabled) {
            flush()
        } else {
            worker.execute {
                if (file.exists() && !file.delete()) Log.e(TAG, "dropping the waiting play reports failed")
            }
        }
    }

    private fun connectivity(): ConnectivityManager? = app.getSystemService(ConnectivityManager::class.java)

    fun start() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) connectivity()?.registerDefaultNetworkCallback(networkCallback)
        } catch (ex: Exception) {
            Log.e(TAG, "watching the network for waiting play reports failed; they go with the next play", ex)
        }
        flush()
    }

    fun stop() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) connectivity()?.unregisterNetworkCallback(networkCallback)
        } catch (ex: Exception) {
            Log.e(TAG, "stopping the network watch failed", ex)
        }
    }

    /** Queue the report for a play that started at [startedAtMs], and send what is waiting. */
    fun report(spec: ReportSpec, startedAtMs: Long, title: String) {
        worker.execute {
            if (!isEnabled()) return@execute
            val pending = load()
            val o = JSONObject()
            o.put("id", UUID.randomUUID().toString())
            o.put("title", title)
            o.put("startedAt", startedAtMs)
            o.put("method", spec.method)
            o.put("url", fill(spec.url, startedAtMs))
            spec.fallbackUrl?.let { o.put("fallbackUrl", fill(it, startedAtMs)) }
            o.put("headers", JSONObject(spec.headers))
            spec.failIfBodyContains?.let { o.put("failIfBodyContains", it) }
            pending.add(o)
            save(pending.takeLast(MAX_PENDING))
            sendAll()
        }
    }

    /** How many reports wait to be sent (0 while reporting is off). */
    fun pendingCount(): Int =
        try {
            worker.submit<Int> { if (isEnabled()) load().size else 0 }.get(5, java.util.concurrent.TimeUnit.SECONDS)
        } catch (ex: Exception) {
            Log.e(TAG, "counting the waiting play reports failed", ex)
            0
        }

    /** Try every waiting report again. */
    fun flush() {
        worker.execute { if (isEnabled()) sendAll() }
    }

    private enum class Outcome { SENT, RETRY, REFUSED }

    private fun sendAll() {
        val pending = load()
        if (pending.isEmpty()) return
        val now = System.currentTimeMillis()
        val keep = mutableListOf<JSONObject>()
        var offline = false
        for (o in pending) {
            val title = o.optString("title")
            if (now - o.optLong("startedAt", now) > MAX_AGE_MS) {
                Log.e(TAG, "dropping the server play report for \"$title\": unsent for 14 days")
                continue
            }
            if (offline) {
                keep.add(o)
                continue
            }
            when (send(o)) {
                Outcome.SENT -> Log.i(TAG, "reported the play of \"$title\" to the server")
                Outcome.REFUSED -> {}
                Outcome.RETRY -> {
                    keep.add(o)
                    offline = true
                }
            }
        }
        save(keep)
    }

    private fun send(o: JSONObject): Outcome {
        val title = o.optString("title")
        val first = request(o, o.getString("url"))
        if (first == 404 && o.has("fallbackUrl")) return outcome(title, request(o, o.getString("fallbackUrl")))
        return outcome(title, first)
    }

    private fun outcome(title: String, status: Int): Outcome = when {
        status in 200..299 -> Outcome.SENT
        status == REFUSED_BODY -> {
            Log.e(TAG, "the server refused the play report for \"$title\"")
            Outcome.REFUSED
        }
        status in 400..499 -> {
            Log.e(TAG, "the server refused the play report for \"$title\" (HTTP $status)")
            Outcome.REFUSED
        }
        else -> {
            Log.e(TAG, "the play report for \"$title\" didn't go through (${if (status < 0) "no connection" else "HTTP $status"}); it will be tried again")
            Outcome.RETRY
        }
    }

    /** The HTTP status, [NO_CONNECTION] when there was none, or [REFUSED_BODY]. */
    private fun request(o: JSONObject, url: String): Int {
        var conn: HttpURLConnection? = null
        return try {
            conn = URL(url).openConnection() as HttpURLConnection
            conn.requestMethod = o.optString("method", "GET")
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            val headers = o.optJSONObject("headers")
            headers?.keys()?.forEach { k -> conn.setRequestProperty(k, headers.getString(k)) }
            if (conn.requestMethod == "POST") {
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(0)
                conn.outputStream.close()
            }
            val status = conn.responseCode
            val needle = o.optString("failIfBodyContains", "")
            if (status in 200..299 && needle.isNotEmpty()) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                if (body.contains(needle)) return REFUSED_BODY
            }
            status
        } catch (ex: IOException) {
            // The exception's message can name the URL: log only its kind.
            Log.e(TAG, "play report request failed: ${ex.javaClass.simpleName}")
            NO_CONNECTION
        } finally {
            conn?.disconnect()
        }
    }

    private fun load(): MutableList<JSONObject> {
        if (!file.exists()) return mutableListOf()
        return try {
            val arr = JSONArray(file.readText())
            MutableList(arr.length()) { arr.getJSONObject(it) }
        } catch (ex: Exception) {
            Log.e(TAG, "the waiting play reports were unreadable; dropping them", ex)
            mutableListOf()
        }
    }

    private fun save(list: List<JSONObject>) {
        try {
            if (list.isEmpty()) {
                file.delete()
                return
            }
            val tmp = File(file.parentFile, "$FILE.tmp")
            tmp.writeText(JSONArray(list).toString())
            if (!tmp.renameTo(file)) throw IOException("renaming the new report list into place failed")
        } catch (ex: Exception) {
            Log.e(TAG, "saving the waiting play reports failed", ex)
        }
    }
}

private const val NO_CONNECTION = -1
private const val REFUSED_BODY = -2

private fun fill(template: String, startedAtMs: Long): String {
    val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        .format(Date(startedAtMs))
    return template.replace("{startedAtMs}", startedAtMs.toString()).replace("{startedAtIso}", java.net.URLEncoder.encode(iso, "UTF-8"))
}
