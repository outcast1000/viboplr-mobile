package com.alex.viboplr.player

/** A stretch of text one voice says. */
data class SpeechPart(val text: String, val greek: Boolean)

/** Splits what is said between the English voice and the Greek one. */
object SpeechParts {
    /**
     * Greek words together, with the spaces, digits and marks between them;
     * what follows a stretch up to the next letter stays with it. A lone
     * Greek letter ("μ-Ziq") is part of an English name. The parts joined are
     * the text.
     */
    fun of(text: String): List<SpeechPart> {
        val raw = mutableListOf<SpeechPart>()
        var from = 0
        var greek: Boolean? = null
        for ((i, c) in text.withIndex()) {
            if (!c.isLetter()) continue
            val g = isGreek(c)
            if (greek != null && g != greek) {
                raw.add(SpeechPart(text.substring(from, i), greek))
                from = i
            }
            greek = g
        }
        if (from < text.length) raw.add(SpeechPart(text.substring(from), greek ?: false))

        val parts = mutableListOf<SpeechPart>()
        for (p in raw) {
            val part = if (p.greek && p.text.count(::isGreek) < 2) p.copy(greek = false) else p
            val last = parts.lastOrNull()
            if (last != null && last.greek == part.greek) {
                parts[parts.size - 1] = last.copy(text = last.text + part.text)
            } else {
                parts.add(part)
            }
        }
        return parts
    }

    /** Greek and its accented (polytonic) letters. */
    private fun isGreek(c: Char): Boolean = c.isLetter() && (c in '\u0370'..'\u03FF' || c in '\u1F00'..'\u1FFF')
}
