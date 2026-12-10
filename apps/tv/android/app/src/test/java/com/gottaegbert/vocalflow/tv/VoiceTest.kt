package com.gottaegbert.vocalflow.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt

class VoiceTest {
    private val rate = 48_000
    private val block = 256

    /** Runs [seconds] of [signal] through [fx] and returns the left channel. */
    private fun run(fx: VoiceFx, seconds: Double, signal: (Int) -> Float): FloatArray {
        val total = (seconds * rate).toInt() / block * block
        val input = FloatArray(block)
        val output = FloatArray(block * 2)
        val left = FloatArray(total)
        var at = 0
        while (at < total) {
            for (i in 0 until block) input[i] = signal(at + i)
            fx.process(input, block, output)
            for (i in 0 until block) left[at + i] = output[i * 2]
            at += block
        }
        return left
    }

    private fun rms(samples: FloatArray, from: Double, to: Double): Double {
        var sum = 0.0
        val a = (from * rate).toInt()
        val b = (to * rate).toInt().coerceAtMost(samples.size)
        for (i in a until b) sum += samples[i] * samples[i]
        return sqrt(sum / (b - a))
    }

    private fun db(ratio: Double) = 20 * log10(ratio)

    private fun tone(hz: Double, size: Float) = { i: Int -> size * sin(2 * PI * hz * i / rate).toFloat() }

    /** A sung note: a pitch with overtones, and the slow waver of a real voice. */
    private fun sung(i: Int, waver: Double): Float {
        val t = i.toDouble() / rate
        val phase = 2 * PI * 220 * t + waver * sin(2 * PI * 5.5 * t)
        var sum = 0.0
        for (k in 1..8) sum += sin(k * phase) / k
        return (0.2 * sum).toFloat()
    }

    @Test
    fun `the tail of the reverb rings on and then dies`() {
        val reverb = Reverb(rate)
        val out = FloatArray(rate * 8)
        for (i in out.indices) {
            reverb.process(if (i == 0) 1f else 0f)
            out[i] = reverb.left
        }
        assertEquals(0.0, rms(out, 0.0, 0.02), 0.0)  // nothing before the first echo
        val early = rms(out, 0.05, 0.5)
        assertTrue(early > 0)
        val later = db(rms(out, 1.0, 1.5) / early)
        assertTrue("an echo a second later, $later dB down", later in -60.0..-10.0)
        assertTrue("silence after eight seconds", db(rms(out, 7.0, 8.0) / early) < -90)
        assertTrue(out.all { it.isFinite() })
    }

    @Test
    fun `without dry the voice itself is left out`() {
        val wetOnly = run(VoiceFx(rate), 0.5, tone(440.0, 0.3f))
        assertEquals(0.0, rms(wetOnly, 0.0, 0.02), 1e-6)
        assertTrue(rms(wetOnly, 0.1, 0.5) > 0.001)
        val withDry = run(VoiceFx(rate).apply { dry = true }, 0.5, tone(440.0, 0.3f))
        assertTrue(rms(withDry, 0.005, 0.02) > 0.1)
    }

    @Test
    fun `more reverb is louder and stays under the voice`() {
        val noise = Random(7)
        val voice = FloatArray(rate * 3) { (noise.nextGaussian() * 0.1).toFloat() }
        val dry = rms(voice, 1.0, 3.0)
        val half = db(rms(run(VoiceFx(rate).apply { amount = 0.5f }, 3.0) { voice[it] }, 1.0, 3.0) / dry)
        val full = db(rms(run(VoiceFx(rate).apply { amount = 1f }, 3.0) { voice[it] }, 1.0, 3.0) / dry)
        println("reverb against the voice: ${"%.1f".format(half)} dB at half, ${"%.1f".format(full)} dB at full")
        assertTrue(half in -20.0..-8.0)
        assertTrue(full in -8.0..0.0)
    }

    @Test
    fun `the strong range is louder than full and does not clip`() {
        val noise = Random(7)
        val voice = FloatArray(rate * 3) { (noise.nextGaussian() * 0.1).toFloat() }
        val full = rms(run(VoiceFx(rate).apply { amount = 1f }, 3.0) { voice[it] }, 1.0, 3.0)
        val top = run(VoiceFx(rate).apply { amount = VoiceFx.MAX_AMOUNT }, 3.0) { voice[it] }
        val more = db(rms(top, 1.0, 3.0) / full)
        println("reverb at the top of the strong range: ${"%.1f".format(more)} dB over full")
        assertTrue(more in 5.0..12.0)
        assertTrue(top.all { abs(it) <= 1f })
        val past = run(VoiceFx(rate).apply { amount = 9f }, 3.0) { voice[it] }
        assertEquals(rms(top, 1.0, 3.0), rms(past, 1.0, 3.0), 1e-6)
    }

    @Test
    fun `room noise does not open the gate`() {
        val noise = Random(1)
        val out = run(VoiceFx(rate).apply { dry = true }, 1.0) { (noise.nextGaussian() * 0.0006).toFloat() }
        assertTrue(rms(out, 0.0, 1.0) < 1e-5)
    }

    @Test
    fun `the output never clips`() {
        val noise = Random(2)
        val fx = VoiceFx(rate).apply { dry = true; amount = 1f }
        val out = run(fx, 2.0) { (noise.nextGaussian() * 0.8).toFloat().coerceIn(-1f, 1f) }
        assertTrue(out.all { abs(it) <= 1f })
        assertTrue(fx.level > 0.5f)
    }

    @Test
    fun `a whistle of feedback is caught and the reverb turned down`() {
        val fx = VoiceFx(rate)
        val out = run(fx, 2.0, tone(2_000.0, 0.2f))
        assertTrue(fx.howling)
        assertEquals(1, fx.howlsCaught)
        assertTrue("turned down", db(rms(out, 1.5, 2.0) / rms(out, 0.15, 0.3)) < -8)
    }

    @Test
    fun `a held sung note is not taken for feedback`() {
        val wavering = VoiceFx(rate)
        run(wavering, 3.0) { sung(it, 0.5) }
        assertFalse(wavering.howling)
        val straight = VoiceFx(rate)
        run(straight, 3.0) { sung(it, 0.0) }
        assertFalse(straight.howling)
        assertEquals(0, straight.howlsCaught)
    }

    /** A room: what the probe plays comes back [delay] samples later, quieter, over some noise. */
    private fun measure(delay: Int, heard: Float): Int? {
        val probe = LatencyProbe(rate)
        val noise = Random(3)
        val line = FloatArray(delay + block * 2)
        val input = FloatArray(block)
        val output = FloatArray(block * 2)
        var written = 0L
        repeat(rate * 10 / block) {
            if (probe.done) return probe.resultMs
            for (i in 0 until block) {
                val back = written + i - delay
                input[i] = (if (back >= 0) line[(back % line.size).toInt()] * heard else 0f) + (noise.nextGaussian() * 0.002).toFloat()
            }
            probe.process(input, block, output)
            // What is written now starts to play once the block just read has ended.
            for (i in 0 until block) line[((written + block + i) % line.size).toInt()] = output[i * 2]
            written += block
        }
        return probe.resultMs
    }

    @Test
    fun `the probe times the way out and back`() {
        assertEquals(42.0, measure(2_000, 0.3f)!!.toDouble(), 2.0)
        assertEquals(125.0, measure(6_000, 0.1f)!!.toDouble(), 2.0)
        assertNull("nothing came back", measure(2_000, 0f))
    }

    @Test
    fun `the display shows the pitch that is sounding now`() {
        val spectrum = Spectrum()
        spectrum.reset(rate)
        val levels = FloatArray(Spectrum.BANDS)
        assertFalse(spectrum.read(0, levels))
        // A second of a low note, then a second of a high one.
        for (i in 0 until rate) spectrum.feed(0.5f * sin(2 * PI * 110 * i / rate).toFloat())
        for (i in 0 until rate) spectrum.feed(0.5f * sin(2 * PI * 5_000 * i / rate).toFloat())
        assertTrue(spectrum.read(500_000, levels))
        val low = levels.indices.maxByOrNull { levels[it] }!!
        assertTrue(spectrum.read(1_500_000, levels))
        val high = levels.indices.maxByOrNull { levels[it] }!!
        assertTrue("low $low, high $high", low < Spectrum.BANDS / 3 && high > Spectrum.BANDS * 2 / 3)
        assertTrue(levels[high] > 0.8f && levels[low] < 0.2f)
        assertFalse("nothing that late", spectrum.read(3_000_000, levels))
    }
}
