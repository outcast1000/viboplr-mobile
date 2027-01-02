package com.alex.viboplr.player

import android.content.Context
import android.icu.text.Transliterator
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.widget.Toast
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.CopyOnWriteArraySet

/** The Rust core's `narration.rs`: what to say about a song, as JSON (its `Told`). */
object StoryCore {
    init {
        System.loadLibrary("viboplr_mobile_lib")
    }

    /** "" stands for "not known"; [station] is set for live radio, where
     *  [title] is what the station says is on the air. Asks Genius and Last.fm: never on
     *  the main thread. */
    @JvmStatic external fun story(
        context: Context,
        dataDir: String,
        title: String,
        artist: String,
        album: String,
        station: String,
    ): String
}

/** What the narrator is doing, for the plugin in the same process ([PlayerPlugin]). */
object Narration {
    enum class State(val id: String) { OFF("off"), LOOKING_UP("looking-up"), SPEAKING("speaking") }

    interface Listener {
        fun onNarration()

        /** The radio host was switched on or off. */
        fun onHostChanged()

        /** Returns whether it was shown to the user. */
        fun onNarrationFailed(message: String): Boolean
    }

    private const val PREFS = "vibo-narration"
    private const val PREF_HOST = "radioHost"

    /** Tell about each song by itself ([RadioHost]); off by default. */
    @Volatile var hostEnabled = false
        private set

    fun init(context: Context) {
        hostEnabled = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PREF_HOST, false)
    }

    /** On the main thread. */
    fun setHostEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_HOST, enabled).apply()
        hostEnabled = enabled
        listeners.forEach { it.onHostChanged() }
    }

    @Volatile var state = State.OFF
        private set
    private val listeners = CopyOnWriteArraySet<Listener>()

    fun addListener(l: Listener) {
        listeners.add(l)
    }

    fun removeListener(l: Listener) {
        listeners.remove(l)
    }

    fun set(next: State) {
        if (next == state) return
        state = next
        listeners.forEach { it.onNarration() }
    }

    fun failed(message: String): Boolean = listeners.map { it.onNarrationFailed(message) }.any { it }
}

/**
 * "Tell me about this song": looks the song up and says it over the music,
 * with the phone's own text-to-speech. In the service, so it works with the
 * screen off. All calls on the main thread.
 *
 * The music goes quieter through audio focus: asking for it "may duck" makes
 * the player (which handles its own focus) lower itself, and giving it back
 * restores it. A call or another player takes the focus from both, and the
 * talking stops.
 */
class Narrator(private val context: Context) {
    private companion object {
        const val TAG = "ViboNarrator"
        val GREEK: Locale = Locale.forLanguageTag("el-GR")
        const val NO_ENGINE = "This phone has no text-to-speech voice. Install one in Android's settings, under Text-to-speech output"
        const val NO_ENGLISH = "The phone's text-to-speech has no English voice. Install one in Android's settings, under Text-to-speech output"
    }

    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    /** The English voice's locale, once the engine has started. */
    private var english = Locale.US
    /** What is being said, a voice at a time. */
    private var parts: List<SpeechPart> = emptyList()
    /** The Greek voice couldn't say its part of this one. */
    private var greekFailed = false
    /** Said once the engine has started. */
    private var pending: String? = null
    /** Which request is current: a late answer to an older one is dropped. */
    private var request = 0
    private var focused = false
    /** The radio host started this one; nobody asked. */
    private var byItself = false
    private var onSpeak: () -> Unit = {}
    /** Trouble the radio host already told of: not again for every song. */
    private var toldTrouble: String? = null

    private val onFocus = AudioManager.OnAudioFocusChangeListener { change ->
        // A navigation prompt only ducks us; anything more ends it.
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop()
    }

    val active: Boolean get() = Narration.state != Narration.State.OFF

    /** The radio host is telling about a song by itself. */
    val introducing: Boolean get() = active && byItself

    /** Look the song up and speak; [onSpeak] runs when it knows what to say. */
    fun tell(song: Playing, byItself: Boolean, onSpeak: () -> Unit) {
        stop()
        this.byItself = byItself
        this.onSpeak = onSpeak
        val mine = request
        Narration.set(Narration.State.LOOKING_UP)
        // The engine takes a moment to start: meanwhile the song is looked up.
        if (tts == null) startEngine()
        val known = song.known()
        Thread {
            val told = try {
                JSONObject(StoryCore.story(context, context.dataDirPath(), known.title, known.artist, known.album, known.station))
            } catch (ex: Throwable) {
                Log.e(TAG, "looking the song up failed", ex)
                null
            }
            main.post {
                if (mine != request) return@post
                if (told == null) return@post fail("Looking the song up failed")
                val text = if (byItself) hostText(told) else told.getString("speech")
                when {
                    text == null -> finish()
                    ttsReady -> speak(text)
                    else -> pending = text
                }
            }
        }.start()
    }

    /** What the radio host says: the story, or just the song's name; that
     *  the lookup failed only the first time; nothing for a jingle. */
    private fun hostText(told: JSONObject): String? {
        val brief = if (told.isNull("brief")) return null else told.getString("brief")
        if (!told.getBoolean("failed")) toldTrouble = null
        if (told.getBoolean("story")) return told.getString("speech")
        if (told.getBoolean("failed") && toldTrouble == null) {
            toldTrouble = "lookup"
            return told.getString("speech")
        }
        return brief
    }

    fun stop() {
        request++
        pending = null
        try {
            tts?.stop()
        } catch (ex: Exception) {
            Log.e(TAG, "stopping the voice failed", ex)
        }
        finish()
    }

    fun release() {
        stop()
        closeEngine()
    }

    private fun startEngine() {
        // The answer may come before the constructor returns: posted, so
        // `tts` is set by then.
        var engine: TextToSpeech? = null
        engine = TextToSpeech(context) { status ->
            main.post { if (engine === tts) onEngine(status) }
        }
        tts = engine
    }

    private fun onEngine(status: Int) {
        val engine = tts ?: return
        if (status != TextToSpeech.SUCCESS) {
            Log.e(TAG, "the text-to-speech engine didn't start: $status")
            closeEngine()
            if (active) fail(NO_ENGINE)
            return
        }
        // The texts are in English (the core drops other languages; Greek has its own voice): the phone's own English, else US.
        val voice = listOfNotNull(Locale.getDefault().takeIf { it.language == "en" }, Locale.US)
            .firstOrNull { engine.isLanguageAvailable(it) >= TextToSpeech.LANG_AVAILABLE }
        if (voice == null) {
            Log.e(TAG, "the text-to-speech engine has no English voice")
            // Not kept: the user may install a voice and ask again.
            closeEngine()
            if (active) fail(NO_ENGLISH)
            return
        }
        english = voice
        engine.setAudioAttributes(
            android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) = Unit
            override fun onDone(id: String?) = ended(id, null)

            @Deprecated("The engine calls the one with a code", ReplaceWith("onError(id, code)"))
            override fun onError(id: String?) = ended(id, "unknown")
            override fun onError(id: String?, code: Int) = ended(id, code.toString())
        })
        ttsReady = true
        pending?.let {
            pending = null
            speak(it)
        }
    }

    private fun closeEngine() {
        tts?.shutdown()
        tts = null
        ttsReady = false
    }

    private fun speak(text: String) {
        val engine = tts ?: return fail(NO_ENGINE)
        @Suppress("DEPRECATION") // AudioFocusRequest needs API 26
        val granted = audio.requestAudioFocus(onFocus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return fail("Another app is using the sound")
        focused = true
        parts = SpeechParts.of(text)
        greekFailed = engine.isLanguageAvailable(GREEK) < TextToSpeech.LANG_AVAILABLE
        if (!say(engine, 0)) {
            // The engine may have gone (updated, killed): start it anew next time.
            closeEngine()
            return fail("The phone's text-to-speech failed")
        }
        Narration.set(Narration.State.SPEAKING)
        onSpeak()
    }

    /** Queue the parts from [first] on, each with its own voice. */
    private fun say(engine: TextToSpeech, first: Int): Boolean {
        if (parts.any { it.greek }) Log.i(TAG, "speaking Greek names with ${if (greekFailed) "the English voice, in Latin letters" else "the Greek voice"}")
        for (i in first until parts.size) {
            val part = parts[i]
            val greek = part.greek && !greekFailed
            // It holds for the parts queued after it, not for those before.
            engine.setLanguage(if (greek) GREEK else english)
            val text = if (part.greek && !greek) inLatinLetters(part.text) else part.text
            val mode = if (i == first) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            if (engine.speak(text, mode, Bundle(), "$request:$i") != TextToSpeech.SUCCESS) return false
        }
        return true
    }

    /** Greek as an English voice can read it; Android 9 and older can't tell. */
    private fun inLatinLetters(text: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return text
        return try {
            Transliterator.getInstance("Greek-Latin/UNGEGN; Latin-ASCII").transliterate(text)
        } catch (ex: Exception) {
            Log.e(TAG, "writing Greek in Latin letters failed", ex)
            text
        }
    }

    /** One part ended. From the engine's own thread. */
    private fun ended(id: String?, error: String?) {
        main.post {
            val part = id?.substringAfter(':')?.toIntOrNull() ?: return@post
            if (id != "$request:$part" || part >= parts.size) return@post
            if (error == null) {
                if (part == parts.size - 1) finish()
                return@post
            }
            // A Greek voice Android still has to download, say: go on from
            // here without it.
            val engine = tts
            if (parts[part].greek && !greekFailed && engine != null) {
                Log.e(TAG, "the Greek voice failed: $error")
                greekFailed = true
                if (say(engine, part)) return@post
            }
            Log.e(TAG, "speaking failed: $error")
            fail("The phone's text-to-speech failed")
        }
    }

    /** The music back up, and the button back to "Tell me". */
    private fun finish() {
        if (focused) {
            focused = false
            @Suppress("DEPRECATION")
            audio.abandonAudioFocus(onFocus)
        }
        Narration.set(Narration.State.OFF)
    }

    private fun fail(message: String) {
        Log.e(TAG, message)
        request++
        finish()
        if (byItself) {
            if (toldTrouble == message) return
            toldTrouble = message
        }
        // The app in front shows it itself.
        if (!Narration.failed(message)) Toast.makeText(context, message, Toast.LENGTH_LONG).show()
    }

    private fun Context.dataDirPath(): String = applicationInfo.dataDir
}
