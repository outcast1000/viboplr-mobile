package com.alex.viboplr.player

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.Tracks as MediaTracks

/** What the player can't play in an item's tracks. */
object Tracks {
    private const val TAG = "ViboPlayer"

    /**
     * The item has sound but no audio track this phone can decode: the format
     * of its first audio track (for example "audio/ac3"), else null. Each
     * track is logged once per call, so an item that plays silently says why.
     */
    fun unplayableSound(tracks: MediaTracks): String? {
        val audio = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (audio.isEmpty()) return null
        for (g in audio) {
            for (i in 0 until g.length) {
                val f = g.getTrackFormat(i)
                Log.i(TAG, "audio track ${f.sampleMimeType} ${f.channelCount}ch supported=${g.isTrackSupported(i)}")
            }
        }
        if (audio.any { it.isSupported }) return null
        val mime = audio.first().getTrackFormat(0).sampleMimeType
        Log.e(TAG, "no playable audio track (first: $mime)")
        return label(mime)
    }

    private fun label(mime: String?): String = when (mime) {
        MimeTypes.AUDIO_AC3 -> "Dolby Digital"
        MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> "Dolby Digital Plus"
        MimeTypes.AUDIO_TRUEHD -> "Dolby TrueHD"
        MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_DTS_EXPRESS -> "DTS"
        null -> "an unknown format"
        else -> mime.removePrefix("audio/")
    }
}
