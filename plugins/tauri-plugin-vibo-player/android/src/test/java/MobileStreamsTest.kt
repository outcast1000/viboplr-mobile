package com.alex.viboplr.player

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class MobileStreamsTest {
    private val url = "https://music.example/rest/stream.view?id=1&t=tok"
    private val template = "https://music.example/rest/stream.view?id=1&t=tok&format=mp3&maxBitRate={kbps}"
    private var metered = true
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
        MobileStreams.keepPins(emptySet())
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
        MobileStreams.keepPins(setOf(url))
        assertEquals(url, MobileStreams.resolve(url, 192, network))
    }

    @Test
    fun onceItIsNoLongerPlayingItChoosesAgain() {
        MobileStreams.register("a", url, template)
        metered = false
        MobileStreams.resolve(url, 192, network)
        MobileStreams.keepPins(emptySet())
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
}
