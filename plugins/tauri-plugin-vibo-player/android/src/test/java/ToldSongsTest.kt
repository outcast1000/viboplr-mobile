package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ToldSongsTest {
    private val week = ToldSongs.AGAIN_AFTER_MS

    @Test
    fun aSongIsToldAgainAfterAWeek() {
        val t = ToldSongs()
        assertFalse(t.recently("a", 0))
        t.add("a", 1_000)
        assertTrue(t.recently("a", 1_000 + week - 1))
        assertFalse(t.recently("a", 1_000 + week))
    }

    @Test
    fun itForgetsTheOldestAndTheExpired() {
        val t = ToldSongs(mapOf("old" to 0L))
        t.add("a", week + 1)
        assertEquals(setOf("a"), t.all().keys)
        for (i in 0 until ToldSongs.KEEP) t.add("s$i", week + 2)
        assertEquals(ToldSongs.KEEP, t.all().size)
        assertFalse(t.recently("a", week + 3))
    }

    @Test
    fun theSameSongHasOneKey() {
        fun p(title: String, album: String) = Playing(title, "Portishead", album, "", true, null)
        assertEquals(p("Roads", "Dummy").key, p("roads ", "Roseland").key)
    }
}
