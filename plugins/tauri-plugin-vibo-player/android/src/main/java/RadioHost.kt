package com.alex.viboplr.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONException
import org.json.JSONObject

/** What is playing, as [Narrator] needs it ("" for what isn't known). */
data class Playing(
    val title: String,
    val artist: String,
    val album: String,
    /** The station's name for live radio, where [title] is what it says is on the air. */
    val station: String,
    /** Really sounding: not paused, not loading. */
    val sounding: Boolean,
    val durationMs: Long?,
    /** What a station's [title] is. */
    val verdict: TitleVerdict = TitleVerdict.Local,
) {
    /** The song, for "was it introduced lately". The title as the station
     *  sent it: its verdict coming in makes no other song of it. */
    val key: String get() = "${artist.trim()}\n${title.trim()}".lowercase()

    /** As the story is looked up: the song the radio service named, or a
     *  station that names none; else the title goes by its looks. */
    fun known(): Playing = when (verdict) {
        is TitleVerdict.Song -> copy(title = verdict.title, artist = verdict.artist, station = "")
        TitleVerdict.NotSong -> copy(title = "")
        else -> this
    }
}

/** Which songs were introduced lately: song key to wall-clock ms. */
class ToldSongs(initial: Map<String, Long> = emptyMap()) {
    companion object {
        const val AGAIN_AFTER_MS = 7 * 24 * 3_600_000L
        const val KEEP = 1_000
    }

    private val told = LinkedHashMap(initial)

    fun recently(key: String, nowMs: Long): Boolean = told[key]?.let { nowMs - it < AGAIN_AFTER_MS } == true

    fun add(key: String, nowMs: Long) {
        told.remove(key) // to the end: the oldest go first
        told[key] = nowMs
        told.values.removeAll { nowMs - it >= AGAIN_AFTER_MS }
        while (told.size > KEEP) told.remove(told.keys.first())
    }

    fun all(): Map<String, Long> = told
}

/**
 * "Radio host": tells about each song by itself, a few seconds into it. A
 * song introduced in the last week is left alone. Runs in the service, on the
 * main thread, so it goes on with the screen off.
 */
class RadioHost(private val context: Context, private val narrator: Narrator, private val playing: () -> Playing?) {
    private companion object {
        const val TAG = "ViboNarrator"
        const val PREFS = "vibo-radio-host"
        const val PREF_TOLD = "told"
        /** Into the song before talking; also lets the user skip on in peace. */
        const val WAIT_MS = 5_000L
        /** While the last song's story is still being told. */
        const val BUSY_MS = 2_000L
        /** A jingle or a skit is over before the story would be. */
        const val MIN_DURATION_MS = 60_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val told = ToldSongs(load())
    /** The song already dealt with: a pause in it doesn't bring it up again. */
    private var handled: String? = null
    private val due = Runnable { introduce() }

    /** Another song, playback started, or the switch changed. */
    fun check() {
        main.removeCallbacks(due)
        val now = playing()
        // Still looking up a song that is over.
        if (narrator.introducing && (!Narration.hostEnabled || (Narration.state == Narration.State.LOOKING_UP && now?.key != handled))) {
            narrator.stop()
        }
        if (Narration.hostEnabled && now != null && now.key != handled) main.postDelayed(due, WAIT_MS)
    }

    /** The user asked about this song: don't tell it again. */
    fun asked(song: Playing) {
        handled = song.key
    }

    /** The song is being told about. */
    fun spoken(song: Playing) {
        told.add(song.key, System.currentTimeMillis())
        prefs.edit().putString(PREF_TOLD, JSONObject(told.all()).toString()).apply()
    }

    fun release() = main.removeCallbacks(due)

    private fun introduce() {
        if (!Narration.hostEnabled) return
        val song = playing() ?: return
        // Paused or loading: check() runs again when it sounds.
        if (!song.sounding || song.title.isBlank() || song.key == handled) return
        // Not known yet whether it is a song at all: it may be an ad.
        if (narrator.active || song.verdict == TitleVerdict.Waiting) {
            main.postDelayed(due, BUSY_MS)
            return
        }
        handled = song.key
        if (song.verdict == TitleVerdict.NotSong) return
        val duration = song.durationMs
        if (duration != null && duration < MIN_DURATION_MS) return
        if (told.recently(song.key, System.currentTimeMillis())) return
        narrator.tell(song, byItself = true) { spoken(song) }
    }

    private fun load(): Map<String, Long> {
        val saved = prefs.getString(PREF_TOLD, null) ?: return emptyMap()
        return try {
            val o = JSONObject(saved)
            o.keys().asSequence().map { it to o.getLong(it) }.sortedBy { it.second }.toMap()
        } catch (ex: JSONException) {
            Log.e(TAG, "the list of songs told about is unreadable; starting it over", ex)
            emptyMap()
        }
    }
}
