package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlayCounterTest {
    private val counted = mutableListOf<CountedPlay>()
    private val counter = PlayCounter { counted.add(it) }

    @Test
    fun theThresholdIsHalfTheTrackOrFourMinutesAndNothingUnder30Seconds() {
        assertNull(ScrobbleRule.thresholdMs(null))
        assertNull(ScrobbleRule.thresholdMs(29_999))
        assertEquals(15_000L, ScrobbleRule.thresholdMs(30_000))
        assertEquals(100_000L, ScrobbleRule.thresholdMs(200_000))
        assertEquals(240_000L, ScrobbleRule.thresholdMs(600_000))
    }

    @Test
    fun countsOnceAtTheThresholdOfRealListening() {
        counter.begin("k1", 200_000, nowMs = 0, wallMs = 1_000_000)
        counter.playing(true, nowMs = 0, wallMs = 1_000_000)
        assertEquals(60_000L, counter.check(nowMs = 40_000, wallMs = 1_040_000))
        counter.playing(false, nowMs = 40_000, wallMs = 1_040_000)
        // Paused for an hour: the clock stands still.
        assertNull(counter.check(nowMs = 3_640_000, wallMs = 4_640_000))
        counter.playing(true, nowMs = 3_640_000, wallMs = 4_640_000)
        assertNull(counter.check(nowMs = 3_700_000, wallMs = 4_700_000))
        assertEquals(1, counted.size)
        val play = counted[0]
        assertEquals("k1", play.mediaId)
        assertEquals(1_000_000L, play.startedAtMs)
        assertEquals(4_700_000L, play.countedAtMs)
        assertEquals(100_000L, play.listenedMs)
        // Listening on does not count it again.
        counter.check(nowMs = 3_800_000, wallMs = 4_800_000)
        assertEquals(1, counted.size)
    }

    @Test
    fun aShortTrackNeverCountsAndANewItemStartsOver() {
        counter.begin("short", 20_000, 0, 0)
        counter.playing(true, 0, 0)
        assertNull(counter.check(20_000, 20_000))
        // Next item while playing: its clock runs from the transition.
        counter.begin("k2", 60_000, nowMs = 20_000, wallMs = 50_000)
        assertEquals(30_000L, counter.check(nowMs = 20_000, wallMs = 50_000))
        counter.check(nowMs = 50_000, wallMs = 80_000)
        assertEquals(listOf("k2"), counted.map { it.mediaId })
        assertEquals(50_000L, counted[0].startedAtMs)
    }

    @Test
    fun theDurationFromThePlayerFillsAMissingOne() {
        counter.begin("k3", null, 0, 0)
        counter.playing(true, 0, 0)
        assertNull(counter.check(10_000, 10_000))
        counter.setDuration(40_000)
        counter.check(20_000, 20_000)
        assertEquals(1, counted.size)
    }
}
