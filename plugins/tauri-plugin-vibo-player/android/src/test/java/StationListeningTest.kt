package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.GregorianCalendar
import java.util.TimeZone

class StationListeningTest {
    @get:Rule val dir = TemporaryFolder()
    private val athens = TimeZone.getTimeZone("Europe/Athens")
    private lateinit var file: File
    private lateinit var counter: ListeningCounter

    /** The forward clock, and how far the phone's clock is from it. */
    private var now = 1_000_000L
    private var offset = at(2027, 1, 15, 12, 0) - now

    private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
        GregorianCalendar(athens).apply { clear(); set(year, month - 1, day, hour, minute) }.timeInMillis

    private fun start() = ListeningCounter(file) { athens }
    private fun plays(url: String?) = counter.update(url, url.orEmpty().uppercase(), now, now + offset)
    private fun read() = counter.read(now, now + offset)
    private fun wait(secs: Int) { now += secs * 1000L }
    /** Sounding for [secs], saved every minute as the service does. */
    private fun sounds(url: String, secs: Int) {
        plays(url)
        repeat(secs / 60) { wait(60); plays(url) }
        wait(secs % 60)
    }
    private fun secs(pieces: List<ListeningPiece>) = pieces.groupBy { it.url }.mapValues { (_, p) -> p.sumOf { it.ms } / 1000 }
    private fun listens(pieces: List<ListeningPiece>) = pieces.sumOf { it.listens }

    @Before
    fun setUp() {
        file = File(dir.root, "listening")
        counter = start()
    }

    @Test
    fun onlyTheTimeAStationSoundsCounts() {
        sounds("a", 90)
        plays(null) // paused, or the connection dropped
        wait(600)
        sounds("a", 45)
        // Straight to another station, then to a song.
        sounds("b", 30)
        plays(null)
        wait(500)
        assertEquals(mapOf("a" to 135L, "b" to 30L), secs(read()))
        assertEquals("A", read()[0].station)
    }

    @Test
    fun aListenCountsOnceItLastedTwoMinutesAndCarriesOnWithinHalfAnHour() {
        sounds("a", 119)
        plays(null)
        assertEquals(0, listens(read()))
        wait(29 * 60)
        sounds("a", 1)
        plays(null)
        assertEquals(1, listens(read()))
        // The same listen still, however long it goes on.
        wait(30 * 60)
        sounds("a", 600)
        plays(null)
        assertEquals(1, listens(read()))
        // Later than that, or after another station, it is a new one.
        wait(30 * 60 + 1)
        sounds("a", 120)
        sounds("b", 10)
        sounds("a", 120)
        plays(null)
        assertEquals(3, listens(read()))
    }

    @Test
    fun timeOverAMonthsEndIsSplitByThePhonesTimeZone() {
        offset = at(2027, 1, 31, 23, 59) + 30_000 - now
        plays("a")
        wait(50)
        assertEquals(listOf("2027-01" to 30_000L, "2027-02" to 20_000L), read().map { it.month to it.ms })
        offset = at(2026, 12, 31, 23, 59) - now
        plays("b")
        wait(180)
        val b = read().filter { it.url == "b" }
        assertEquals(listOf("2026-12" to 60_000L, "2027-01" to 120_000L), b.map { it.month to it.ms })
        // One listen, not one for each month.
        assertEquals(1, listens(b))
    }

    @Test
    fun aClockChangeNeitherAddsNorLosesTime() {
        plays("a")
        wait(60)
        offset += 5 * 3600_000L
        plays("a")
        wait(60)
        offset -= 400L * 24 * 3600_000
        plays("a")
        wait(60)
        plays(null)
        assertEquals(mapOf("a" to 180L), secs(read()))
    }

    @Test
    fun aProcessEndedLosesAtMostTheLastMinuteAndNothingCountsTwice() {
        sounds("a", 150)
        // Ended 30 s after the last save.
        counter = start()
        val kept = read()
        assertEquals(mapOf("a" to 120L), secs(kept))
        // Recorded, but the core was ended before it could say so.
        counter = start()
        assertEquals(kept, read())
        // What is counted now is a piece of its own.
        sounds("a", 60)
        assertEquals(kept[0], read()[0])
        assertEquals(60_000L, read()[1].ms)
        counter.remove(setOf(kept[0].id))
        counter = start()
        assertEquals(mapOf("a" to 60L), secs(read()))
        // The listen from before went on: it isn't counted again.
        assertEquals(0, listens(read()))
    }

    @Test
    fun aPieceThatWasReadNeverGrows() {
        sounds("a", 60)
        val first = read()
        sounds("a", 60)
        assertEquals(first[0], read()[0])
        counter.remove(first.map { it.id }.toSet())
        assertEquals(mapOf("a" to 60L), secs(read()))
        counter.remove(read().map { it.id }.toSet())
        assertTrue(read().isEmpty())
        // Left alone for days, the file keeps one piece a station and month.
        sounds("a", 7200)
        sounds("b", 7200)
        sounds("a", 7200)
        plays(null)
        assertEquals(2, file.readLines().count { it.startsWith("piece") })
    }

    @Test
    fun clearForgetsWhatIsBeingCountedToo() {
        sounds("a", 150)
        counter.clear(now, now + offset)
        assertTrue(read().isEmpty())
        // The station plays on: counted from here, and a listen anew.
        wait(100)
        plays("a")
        assertEquals(mapOf("a" to 100L), secs(read()))
        assertEquals(0, listens(read()))
        wait(20)
        plays(null)
        counter = start()
        assertEquals(mapOf("a" to 120L), secs(read()))
        assertEquals(1, listens(read()))
    }

    @Test
    fun whatCantBeSavedIsSaidAndKept() {
        sounds("a", 60)
        plays(null)
        val kept = read()
        dir.root.setWritable(false)
        try {
            assertThrows(IOException::class.java) { counter.clear(now, now + offset) }
            assertThrows(IOException::class.java) { counter.remove(setOf(kept[0].id)) }
            sounds("a", 60)
            plays(null)
        } finally {
            dir.root.setWritable(true)
        }
        // Saved with the next one.
        sounds("a", 60)
        plays(null)
        counter = start()
        assertEquals(mapOf("a" to 180L), secs(read()))
    }

    @Test
    fun anUnreadableLineDoesntTakeTheOthersAlong() {
        sounds("http://radio/α?x=1\t2", 60)
        plays(null)
        file.writeText("piece\tx\n" + file.readText() + "piece\ty\t2027-01\tmany\t0\ta\ta\n")
        counter = start()
        assertEquals(listOf("http://radio/α?x=1\t2"), read().map { it.url })
    }
}
