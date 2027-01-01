package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveStationTest {
    @Test
    fun aStationThatNeverPlayedIsGivenUpOnSoon() {
        val r = StationRetries()
        assertEquals(listOf(500L, 2_000L, null), (1..3).map { r.failed(it * 1_000L) })
        r.reset()
        assertEquals(500L, r.failed(9_000))
    }

    @Test
    fun aDroppedStationIsRetriedForAboutTenMinutes() {
        val r = StationRetries()
        r.playing(true, 0)
        var now = 40_000L
        r.playing(false, now)
        val waits = generateSequence { r.failed(now)?.also { now += it } }.toList()
        assertEquals(listOf(1_000L, 2_000L, 5_000L, 10_000L, 20_000L, 30_000L, 30_000L), waits.take(7))
        assertTrue(waits.sum() in 500_000L..700_000L)
    }

    @Test
    fun theFirstDropAfterAnOutageStartsTheScheduleOver() {
        val r = StationRetries()
        r.playing(true, 0)
        r.playing(false, 60_000)
        repeat(6) { r.failed(60_000L + it) }
        r.playing(true, 100_000)
        assertEquals(1_000L, r.failed(140_000))
        // It went on from the buffer, and the new connection didn't hold.
        assertEquals(2_000L, r.failed(142_000))
        assertEquals(5_000L, r.failed(145_000))
    }

    /** There is no core library here, as when it can't be loaded on a phone. */
    @Test
    fun aTitleThatCantBeRepairedIsKeptAsItCame() {
        // The first call fails to load the library, the next finds its class unusable.
        repeat(2) { assertEquals("X - Áèçíá", LiveNow.repaired("X - Áèçíá")) }
    }

    @Test
    fun titlesAreCleanedKeptOnceAndHaveTheirOwnTimes() {
        LiveNow.begin("e1")
        assertTrue(LiveNow.setTitle("FM", "  A  -  B ", 1_000))
        assertEquals("A - B", LiveNow.title)
        assertFalse(LiveNow.setTitle("FM", "A - B", 2_000))
        assertTrue(LiveNow.setTitle("FM", "C - D", 1_000))
        assertTrue(LiveNow.setTitle("FM", " - ", 3_000))
        assertNull(LiveNow.title)
        assertEquals(listOf(HeardTitle(1_000, "FM", "A - B"), HeardTitle(1_001, "FM", "C - D")), LiveNow.heard())
        LiveNow.begin("e1")
        LiveNow.begin(null)
        assertNull(LiveNow.mediaId)
    }
}
