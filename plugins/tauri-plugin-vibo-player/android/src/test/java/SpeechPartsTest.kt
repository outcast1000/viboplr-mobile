package com.alex.viboplr.player

import org.junit.Assert.assertEquals
import org.junit.Test

class SpeechPartsTest {
    /** The parts, Greek ones in brackets. */
    private fun split(text: String): String {
        val parts = SpeechParts.of(text)
        assertEquals("nothing is lost", text, parts.joinToString("") { it.text })
        return parts.joinToString("") { if (it.greek) "[${it.text}]" else it.text }
    }

    @Test
    fun greekNamesGoToTheGreekVoice() {
        assertEquals(
            "This is [Γαμάτε γιατί χανόμαστε, ]by [Τζίμης Πανούσης, ]from the 1986 album [Αν η γιαγιά μου. ]Last.fm says: a song.",
            split("This is Γαμάτε γιατί χανόμαστε, by Τζίμης Πανούσης, from the 1986 album Αν η γιαγιά μου. Last.fm says: a song."),
        )
    }

    @Test
    fun marksAndNumbersInsideAGreekNameStayInIt() {
        assertEquals("[Τρύπες - 9 πληρωμένα τραγούδια (1993)]", split("Τρύπες - 9 πληρωμένα τραγούδια (1993)"))
        assertEquals("[ᾠδὴ ἄλλη]", split("ᾠδὴ ἄλλη"))
    }

    @Test
    fun aLoneGreekLetterIsEnglish() {
        assertEquals("This is Hasty Boom Alert, by μ-Ziq.", split("This is Hasty Boom Alert, by μ-Ziq."))
    }

    @Test
    fun plainTextIsOnePart() {
        assertEquals(1, SpeechParts.of("This is Roads, by Portishead.").size)
        assertEquals("1979", split("1979"))
        assertEquals(emptyList<SpeechPart>(), SpeechParts.of(""))
    }
}
