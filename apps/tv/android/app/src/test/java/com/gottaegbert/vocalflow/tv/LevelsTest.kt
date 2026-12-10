package com.gottaegbert.vocalflow.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class LevelsTest {
    @Test
    fun theMiddleStepLeavesTheSoundAlone() {
        assertEquals(1f, Levels.gain(Levels.UNITY), 1e-6f)
        assertEquals(1234.toShort(), Levels.scale(1234, Levels.gain(Levels.UNITY)))
        assertEquals("原始", Levels.label(Levels.UNITY))
    }

    @Test
    fun everyStepIsTwoDecibelsAndZeroIsSilence() {
        assertEquals(0f, Levels.gain(0), 0f)
        assertEquals(3.1623f, Levels.gain(Levels.MAX), 1e-3f)       // +10 dB
        assertEquals(0.5012f, Levels.gain(Levels.UNITY - 3), 1e-3f) // -6 dB
        assertEquals("+10 dB", Levels.label(Levels.MAX))
        assertEquals("−6 dB", Levels.label(Levels.UNITY - 3))
        assertEquals("静音", Levels.label(0))
    }

    @Test
    fun aLouderSongBendsInsteadOfClipping() {
        val gain = Levels.gain(Levels.MAX)
        // A quiet sample is simply three times as large.
        assertEquals(3162f, Levels.scale(1000, gain).toFloat(), 4f)
        // The loudest ones stay inside 16 bits, keep their sign and stay in order.
        val loud = Levels.scale(30_000, gain)
        val louder = Levels.scale(32_767, gain)
        assertTrue(loud in 22_000..32_767)
        assertTrue(louder >= loud)
        assertTrue(Levels.scale(-30_000, gain) < -22_000)
        assertTrue(abs(loud + Levels.scale(-30_000, gain)) <= 2)
    }

    @Test
    fun theSoloFourthGenStartsOnInputTwoAndOtherCardsOnBoth() {
        val auto = MicChannel.AUTO
        assertEquals(MicChannel.TWO, MicChannel.resolve(auto, "Scarlett Solo 4th Gen", stereo = true))
        assertEquals(MicChannel.BOTH, MicChannel.resolve(auto, "Scarlett Solo USB", stereo = true))
        assertEquals(MicChannel.BOTH, MicChannel.resolve(auto, "USB Audio Device", stereo = true))
        // A pick in the panel wins; one input side by side leaves nothing to pick.
        assertEquals(MicChannel.ONE, MicChannel.resolve(MicChannel.ONE, "Scarlett Solo 4th Gen", stereo = true))
        assertEquals(MicChannel.ONE, MicChannel.resolve(MicChannel.TWO, "Scarlett Solo 4th Gen", stereo = false))
    }

    @Test
    fun onlyThePickedInputIsHeard() {
        // Two frames of two inputs: input 1 carries 0.25, input 2 carries 0.5.
        val heard = shortArrayOf(8192, 16384, 8192, 16384)
        val mono = FloatArray(2)
        MicChannel.pick(heard, 2, 2, MicChannel.ONE, mono)
        assertEquals(0.25f, mono[1], 1e-4f)
        MicChannel.pick(heard, 2, 2, MicChannel.TWO, mono)
        assertEquals(0.5f, mono[1], 1e-4f)
        MicChannel.pick(heard, 2, 2, MicChannel.BOTH, mono)
        assertEquals(0.75f, mono[1], 1e-4f)
        MicChannel.pick(shortArrayOf(8192, 8192), 2, 1, MicChannel.TWO, mono)
        assertEquals(0.25f, mono[0], 1e-4f)
    }

    @Test
    fun `a sample is bent only where it would not fit under the ceiling`() {
        // With 30 dB of room a sample 20 dB over full scale passes as it is.
        assertEquals(10f, Levels.fit(10f, 31.6f), 1e-6f)
        // Near the ceiling it is bent and never passes it.
        assertTrue(Levels.fit(40f, 31.6f) < 31.6f)
        assertTrue(Levels.fit(-400f, 31.6f) >= -31.6f)
        // With no room it is the usual limiter.
        assertEquals(Levels.limit(0.9f), Levels.fit(0.9f, 1f), 1e-6f)
        assertEquals(0.5f, Levels.fit(0.5f, 1f), 1e-6f)
    }
}
