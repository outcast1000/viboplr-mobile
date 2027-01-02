package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveStationTest {
    /** [LiveNow] is one for every test, and its titles' times only go up. */
    private fun afterTitles(): Long = (LiveNow.heard().lastOrNull()?.at ?: 0) + 1_000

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
        LiveNow.begin("e1", playing = false, nowMs = 0)
        assertTrue(LiveNow.setTitle("FM", "http://fm", "  A  -  B ", 1_000_000))
        assertEquals("A - B", LiveNow.title)
        assertFalse(LiveNow.setTitle("FM", "http://fm", "A - B", 2_000_000))
        assertTrue(LiveNow.setTitle("FM", "http://fm", "C - D", 1_000_000))
        assertTrue(LiveNow.setTitle("FM", "http://fm", " - ", 3_000_000))
        assertNull(LiveNow.title)
        assertEquals(
            listOf(HeardTitle(1_000_000, "FM", "http://fm", "A - B"), HeardTitle(1_000_001, "FM", "http://fm", "C - D")),
            LiveNow.heard().takeLast(2),
        )
        LiveNow.begin("e1", playing = false, nowMs = 0)
        LiveNow.begin(null, playing = false, nowMs = 0)
        assertNull(LiveNow.mediaId)
    }

    @Test
    fun tuningInIsTheUsersPlayNeverAReconnect() {
        val start = afterTitles()
        try {
            // Queued paused: not tuned in until play.
            LiveNow.begin("t1", playing = false, nowMs = start)
            assertNull(LiveNow.tunedInAt)
            LiveNow.tuneIn(start + 100)
            assertEquals(start + 100, LiveNow.tunedInAt)
            LiveNow.setTitle("FM", "http://fm", "A - B", start + 200)
            LiveNow.setTitle("FM", "http://fm", "A - B", start + 210)
            assertNull(LiveNow.now?.againAt)
            // The same item again (a title put on it, a reconnect) starts nothing.
            LiveNow.begin("t1", playing = true, nowMs = start + 300)
            assertEquals(start + 100, LiveNow.tunedInAt)
            // Play after a pause.
            LiveNow.tuneIn(start + 400)
            assertEquals(start + 400, LiveNow.tunedInAt)
            // Its title is still on: no new one, but heard since tuning in, once.
            val at = LiveNow.now!!.at
            assertFalse(LiveNow.setTitle("FM", "http://fm", "A - B", start + 410))
            assertFalse(LiveNow.setTitle("FM", "http://fm", "A - B", start + 420))
            assertEquals(listOf(at, start + 410), listOf(LiveNow.now?.at, LiveNow.now?.againAt))
            assertEquals(LiveNow.now, LiveNow.heard().last())
            // Another station while playing; then a song.
            LiveNow.begin("t2", playing = true, nowMs = start + 500)
            assertEquals(start + 500, LiveNow.tunedInAt)
            LiveNow.begin(null, playing = true, nowMs = start + 600)
            LiveNow.tuneIn(start + 600)
            assertNull(LiveNow.tunedInAt)
        } finally {
            LiveNow.begin(null, playing = false, nowMs = 0)
        }
    }

    @Test
    fun withTheClockSetBackTitlesStillFallOnTheirSideOfTuningIn() {
        val start = afterTitles()
        try {
            LiveNow.begin("c1", playing = true, nowMs = start + 200)
            LiveNow.setTitle("FM", "http://fm", "Before - Set Back", start + 300)
            LiveNow.tuneIn(start + 100)
            val tunedIn = LiveNow.tunedInAt!!
            assertTrue(LiveNow.now!!.at < tunedIn)
            LiveNow.setTitle("FM", "http://fm", "After - Set Back", start + 101)
            assertTrue(LiveNow.now!!.at >= tunedIn)
        } finally {
            LiveNow.begin(null, playing = false, nowMs = 0)
        }
    }

    @Test
    fun aVerdictGoesToItsTitleOnceAndNeverChangesWhatIsOnTheAir() {
        val told = mutableListOf<HeardTitle>()
        val listener: (HeardTitle) -> Unit = { told.add(it) }
        LiveNow.onVerdict(listener)
        try {
            LiveNow.begin("v1", playing = false, nowMs = 0)
            LiveNow.setTitle("FM", "http://fm", "Best Hits - All Day", 50_000)
            val slogan = LiveNow.now!!
            assertEquals(TitleVerdict.Waiting, slogan.verdict)
            LiveNow.settle(slogan.at, TitleVerdict.NotSong)
            assertEquals(TitleVerdict.NotSong, LiveNow.now?.verdict)
            // The wait ran out after the answer came: the answer stands.
            LiveNow.settle(slogan.at, TitleVerdict.Local)
            assertEquals(TitleVerdict.NotSong, LiveNow.now?.verdict)

            // The next title is on the air by the time the answer comes.
            LiveNow.setTitle("FM", "http://fm", "Air ~ Run", 60_000)
            val late = LiveNow.now!!
            LiveNow.setTitle("FM", "http://fm", "C - D", 61_000)
            LiveNow.settle(late.at, TitleVerdict.Song("Air", "Run"))
            assertEquals("C - D", LiveNow.now?.title)
            assertEquals(TitleVerdict.Waiting, LiveNow.now?.verdict)
            assertEquals(
                listOf(TitleVerdict.NotSong, TitleVerdict.Song("Air", "Run"), TitleVerdict.Waiting),
                LiveNow.heard().takeLast(3).map { it.verdict },
            )
            assertEquals(listOf(slogan.at to TitleVerdict.NotSong, late.at to TitleVerdict.Song("Air", "Run")), told.map { it.at to it.verdict })

            // The same station plays on: nothing starts over. Another one does.
            LiveNow.begin("v1", playing = false, nowMs = 0)
            assertEquals("C - D", LiveNow.now?.title)
            LiveNow.begin("v2", playing = false, nowMs = 0)
            assertNull(LiveNow.now)
        } finally {
            LiveNow.offVerdict(listener)
            LiveNow.begin(null, playing = false, nowMs = 0)
        }
    }

    @Test
    fun anAnswerThatCantBeUsedLeavesItToTheTitlesLooks() {
        assertEquals(TitleVerdict.Song("Air", "Run"), TitleVerdict.of("song", "Air", "Run"))
        assertEquals(TitleVerdict.NotSong, TitleVerdict.of("not-song", "", ""))
        assertEquals(TitleVerdict.Local, TitleVerdict.of("local", "", ""))
        assertEquals(TitleVerdict.Local, TitleVerdict.of("song", "", "Run"))
        assertEquals(TitleVerdict.Local, TitleVerdict.of("waiting", "", ""))
    }

    @Test
    fun theNarratorIsGivenTheSongTheServiceNamed() {
        val p = Playing("Air ~ Run", "", "", "FM", true, null)
        val song = p.copy(verdict = TitleVerdict.Song("Air", "Run"))
        assertEquals(listOf("Run", "Air", ""), song.known().let { listOf(it.title, it.artist, it.station) })
        // No title for a station: "doesn't say which song this is".
        assertEquals(listOf("", "FM"), p.copy(verdict = TitleVerdict.NotSong).known().let { listOf(it.title, it.station) })
        assertEquals(p, p.known())
        // The verdict coming in makes no other song of it.
        assertEquals(p.key, song.key)
    }
}
