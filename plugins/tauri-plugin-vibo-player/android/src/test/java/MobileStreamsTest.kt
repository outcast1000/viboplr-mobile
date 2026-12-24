package com.alex.viboplr.player

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class MobileStreamsTest {
    private val url = "https://music.example/rest/stream.view?id=1&t=tok"
    private val template = "https://music.example/rest/stream.view?id=1&t=tok&format=mp3&maxBitRate={kbps}"
    private var metered: Boolean? = true
    private var asked = 0
    private val network = { asked++; metered }

    @After
    fun forget() = MobileStreams.retainOnly(emptySet())

    @Test
    fun onMobileDataASongStreamsTheTranscodeAtTheChosenBitrate() {
        MobileStreams.register("a", url, template)
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun onWifiOrWithOriginalChosenItStreamsTheOriginal() {
        MobileStreams.register("a", url, template)
        metered = false
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        MobileStreams.transition(emptySet())
        metered = true
        assertEquals(url, MobileStreams.resolve(url, 0, network))
    }

    @Test
    fun theNetworkIsNotAskedWhenTheOriginalIsChosen() {
        MobileStreams.register("a", url, template)
        MobileStreams.resolve(url, 0, network)
        assertEquals(0, asked)
    }

    @Test
    fun jellyfinGetsItsBitrateInBitsPerSecond() {
        val jf = "https://jf.example/Audio/i/stream.mp3?audioCodec=mp3&audioBitRate={bps}"
        MobileStreams.register("j", "https://jf.example/Audio/i/stream?static=true", jf)
        assertEquals(
            "https://jf.example/Audio/i/stream.mp3?audioCodec=mp3&audioBitRate=128000",
            MobileStreams.resolve("https://jf.example/Audio/i/stream?static=true", 128, network),
        )
    }

    @Test
    fun aSongKeepsItsStreamWhileItPlaysThoughTheNetworkChanges() {
        MobileStreams.register("a", url, template)
        metered = false
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        metered = true
        // A seek reopens it: still the stream its bytes came from.
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        // The same play goes on: no transition.
        assertEquals(url, MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun onceItIsNoLongerPlayingItChoosesAgain() {
        MobileStreams.register("a", url, template)
        metered = false
        MobileStreams.resolve(url, 192, network)
        MobileStreams.transition(emptySet())
        metered = true
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun anAddressWithNoTranscodeIsOpenedAsItIs() {
        val file = "file:///data/downloads/1/song.flac"
        MobileStreams.register("d", file, null)
        assertEquals(file, MobileStreams.resolve(file, 192, network))
        assertEquals(0, asked)
    }

    @Test
    fun replacingTheQueueForgetsTheItemsLeftOut() {
        MobileStreams.register("a", url, template)
        MobileStreams.retainOnly(setOf("b"))
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        assertFalse(asked > 0)
    }

    @Test
    fun theChoicesAreOriginalAnd320And192And128WithA192Default() {
        assertEquals(listOf(0, 320, 192, 128), MobileStreams.CHOICES.toList())
        assertEquals(192, MobileStreams.DEFAULT_KBPS)
    }

    @Test
    fun aSongBufferedAheadKeepsItsStreamWhenItStarts() {
        MobileStreams.register("b", url, template)
        metered = false
        MobileStreams.resolve(url, 192, network) // buffered while the song before plays
        metered = true
        MobileStreams.transition(setOf(url)) // it starts
        assertEquals(url, MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun aSongPlayedAgainLaterChoosesAgain() {
        // On Wi-Fi: A, then B. Previous goes back to A; off Wi-Fi, B plays again.
        MobileStreams.register("b", url, template)
        metered = false
        MobileStreams.transition(setOf("a", url)) // A plays
        MobileStreams.resolve(url, 192, network) // B buffers ahead
        MobileStreams.transition(setOf(url)) // B plays, keeping its stream
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        MobileStreams.transition(setOf("a", url)) // Previous: A again; B's pin is from an older play
        metered = true
        MobileStreams.transition(setOf(url)) // B plays again
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun aServerThatCantTranscodePlaysTheOriginalFromThenOn() {
        val other = "https://music.example/rest/stream.view?id=2&t=tok"
        MobileStreams.register("a", url, template)
        MobileStreams.register("b", other, other + "&format=mp3&maxBitRate={kbps}")
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
        MobileStreams.fallBack(url)
        assertEquals(url, MobileStreams.resolve(url, 192, network))
        assertEquals(other, MobileStreams.resolve(other, 192, network))
        MobileStreams.forgetFailures()
    }

    @Test
    fun anOriginalNoBiggerThanTheMp3PlaysAsItIs() {
        MobileStreams.register("a", url, template, sourceKbps = 128)
        assertEquals(url, MobileStreams.resolve(url, 320, network))
        MobileStreams.transition(emptySet())
        assertEquals(url, MobileStreams.resolve(url, 128, network))
        MobileStreams.transition(emptySet())
        MobileStreams.register("a", url, template, sourceKbps = 900)
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun aSongOpenedWithNoConnectionIsNotPinnedToTheOriginal() {
        MobileStreams.register("a", url, template)
        metered = null // in a tunnel
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
        // The retry, back on mobile data, chooses again: still the MP3.
        metered = true
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
        // Pinned now: Wi-Fi coming back mid-song doesn't switch streams.
        metered = false
        assertEquals("$url&format=mp3&maxBitRate=192", MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun aSongOpenedWithNoConnectionChoosesTheOriginalOnWifiLater() {
        MobileStreams.register("a", url, template)
        metered = null
        MobileStreams.resolve(url, 192, network)
        metered = false
        assertEquals(url, MobileStreams.resolve(url, 192, network))
    }
}
