package com.gottaegbert.vocalflow.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TintTest {
    private fun rgb(r: Int, g: Int, b: Int) = (0xFF shl 24) or (r shl 16) or (g shl 8) or b

    @Test
    fun aVividSubjectOutweighsAGreyGround() {
        // Three quarters grey, one quarter red: the plain average would be a dull pink-grey.
        val pixels = IntArray(256) { if (it < 192) rgb(120, 120, 120) else rgb(220, 30, 30) }
        val tint = coverTint(pixels)
        val red = (tint shr 16) and 0xFF
        val green = (tint shr 8) and 0xFF
        assertTrue("red $red should lead green $green clearly", red - green > 60)
    }

    @Test
    fun blackBarsCountForLittle() {
        val pixels = IntArray(256) { if (it < 128) rgb(0, 0, 0) else rgb(40, 90, 200) }
        val blue = coverTint(pixels) and 0xFF
        assertTrue("blue $blue", blue > 150)
    }

    @Test
    fun inkReadsOnItsColour() {
        assertEquals(0xFFFFFFFF.toInt(), inkOn(rgb(20, 30, 90)))
        assertEquals(0xFF101211.toInt(), inkOn(rgb(230, 225, 210)))
        assertEquals(0xFFFFFFFF.toInt(), inkOn(PLAIN_RECORD))
    }
}
