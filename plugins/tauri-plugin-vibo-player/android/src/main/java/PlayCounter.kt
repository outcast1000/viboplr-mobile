package com.alex.viboplr.player

/**
 * The desktop's scrobble rule (`shouldScrobble`, ViboPLR `src/utils.ts`): a
 * track counts once played for half its length or 4 minutes, whichever comes
 * first, and only if it is 30 seconds or longer.
 */
object ScrobbleRule {
    const val MIN_DURATION_MS = 30_000L
    const val MAX_THRESHOLD_MS = 240_000L

    /** Listening time that counts a play, or null when the track never counts. */
    fun thresholdMs(durationMs: Long?): Long? {
        if (durationMs == null || durationMs < MIN_DURATION_MS) return null
        return minOf(durationMs / 2, MAX_THRESHOLD_MS)
    }
}

/** One counted play. */
data class CountedPlay(
    val mediaId: String,
    /** Wall-clock ms when the item first started playing. */
    val startedAtMs: Long,
    /** Wall-clock ms when the threshold was reached. */
    val countedAtMs: Long,
    val listenedMs: Long,
    val durationMs: Long,
)

/**
 * Counts real listening time for the item that is playing (not its position:
 * seeking ahead does not count, pausing stops the clock) and reports a play
 * once the [ScrobbleRule] threshold is reached, at most once per time the
 * item is played. No Android dependency: the service feeds it the player's
 * events and both clocks, so tests can drive it.
 */
class PlayCounter(private val onCounted: (CountedPlay) -> Unit) {
    private var mediaId: String? = null
    private var durationMs: Long? = null
    private var startedAtMs: Long? = null
    private var listenedMs = 0L
    /** Monotonic ms when the clock last started; null while not playing. */
    private var playingSince: Long? = null
    private var counted = false

    /** A new item, or the same one again (a repeat): its count starts over. */
    fun begin(mediaId: String?, durationMs: Long?, nowMs: Long, wallMs: Long) {
        val wasPlaying = playingSince != null
        this.mediaId = mediaId
        this.durationMs = durationMs
        startedAtMs = null
        listenedMs = 0
        counted = false
        playingSince = null
        if (wasPlaying && mediaId != null) playing(true, nowMs, wallMs)
    }

    /** The duration once the player knows it (the metadata's may be missing). */
    fun setDuration(durationMs: Long?) {
        if (durationMs != null && durationMs > 0) this.durationMs = durationMs
    }

    /** The player started or stopped producing sound. */
    fun playing(isPlaying: Boolean, nowMs: Long, wallMs: Long) {
        if (mediaId == null) return
        if (isPlaying) {
            if (playingSince == null) playingSince = nowMs
            if (startedAtMs == null) startedAtMs = wallMs
        } else {
            playingSince?.let { listenedMs += (nowMs - it).coerceAtLeast(0) }
            playingSince = null
        }
        check(nowMs, wallMs)
    }

    /**
     * Counts the play if the threshold has been reached. Returns how long until
     * it will be, for the caller's timer, or null when there is nothing to wait
     * for (not playing, already counted, or a track too short to count).
     */
    fun check(nowMs: Long, wallMs: Long): Long? {
        val id = mediaId ?: return null
        if (counted) return null
        val threshold = ScrobbleRule.thresholdMs(durationMs) ?: return null
        val listened = listenedMs + (playingSince?.let { (nowMs - it).coerceAtLeast(0) } ?: 0)
        if (listened >= threshold) {
            counted = true
            onCounted(CountedPlay(id, startedAtMs ?: wallMs, wallMs, listened, durationMs ?: 0))
            return null
        }
        return if (playingSince != null) threshold - listened else null
    }
}

/**
 * Whether the item playing now has counted, for Now Playing's mark. Written by
 * the service, read by the plugin's state events (same process).
 */
object PlayCountState {
    @Volatile var mediaId: String? = null
        private set
    @Volatile var counted: Boolean = false
        private set

    fun begin(mediaId: String?) {
        this.mediaId = mediaId
        counted = false
    }

    fun markCounted(mediaId: String) {
        if (this.mediaId == mediaId) counted = true
    }

    fun isCounted(mediaId: String?): Boolean = mediaId != null && mediaId == this.mediaId && counted
}
