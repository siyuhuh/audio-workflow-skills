package com.gottaegbert.vocalflow.tv

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.tanh

// The singer's voice, from microphone samples to what the speakers get. Nothing here touches
// Android, so all of it runs in plain unit tests.

/**
 * Freeverb, Jezar's public-domain reverb: eight comb filters side by side, then four all-pass
 * filters in a row, once for each ear with slightly different lengths. One voice in, a stereo
 * tail out in [left] and [right]. The first of it arrives some 25 ms after the voice.
 */
class Reverb(sampleRate: Int) {
    private class Line(length: Int) {
        val buffer = FloatArray(length.coerceAtLeast(1))
        var at = 0
        var store = 0f
    }

    private val scale = sampleRate / 44_100.0
    private val combs = Array(2) { ear -> Array(COMBS.size) { Line(((COMBS[it] + ear * SPREAD) * scale).toInt()) } }
    private val passes = Array(2) { ear -> Array(PASSES.size) { Line(((PASSES[it] + ear * SPREAD) * scale).toInt()) } }

    /** How much of each echo returns, which sets how long the tail lasts: 0.7 is a small room, 0.92 a hall. */
    var feedback = 0.86f

    /** How fast the tail loses its treble, 0 to 1. */
    var damp = 0.3f
    var left = 0f
        private set
    var right = 0f
        private set

    fun process(input: Float) {
        val x = input * INPUT_GAIN
        left = ear(0, x)
        right = ear(1, x)
    }

    private fun ear(ear: Int, x: Float): Float {
        var sum = 0f
        for (line in combs[ear]) {
            val out = line.buffer[line.at]
            // The tiny constant keeps a dying tail from sinking into numbers the processor is slow with.
            line.store = out * (1 - damp) + line.store * damp + 1e-18f
            line.buffer[line.at] = x + line.store * feedback
            if (++line.at == line.buffer.size) line.at = 0
            sum += out
        }
        for (line in passes[ear]) {
            val held = line.buffer[line.at]
            line.buffer[line.at] = sum + held * 0.5f
            if (++line.at == line.buffer.size) line.at = 0
            sum = held - sum
        }
        return sum
    }

    private companion object {
        val COMBS = intArrayOf(1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617)
        val PASSES = intArrayOf(556, 441, 341, 225)
        const val SPREAD = 23
        const val INPUT_GAIN = 0.015f
    }
}

/**
 * Hears feedback: the whistle that builds when the speakers are loud enough for the microphone to
 * pick itself up. A whistle is one pure pitch that holds still; a sung note has overtones and
 * wavers. [feed] every sample; [howling] turns true while a whistle is on and for a while after.
 */
class HowlGuard(private val sampleRate: Int) {
    private val fft = Fft(BITS)
    private val block = FloatArray(fft.size)
    private val magnitude = FloatArray(fft.size / 2 + 1)
    private var fill = 0
    private var lastPeak = -1
    private var steady = 0
    private var hold = 0

    @Volatile
    var howling = false
        private set

    /** How many whistles have been caught. */
    @Volatile
    var caught = 0
        private set

    fun feed(sample: Float) {
        block[fill++] = sample
        if (fill < fft.size) return
        fill = 0
        fft.magnitudes(block, magnitude)
        val lowest = (LOW_HZ * fft.size / sampleRate).toInt().coerceAtLeast(2)
        var peak = lowest
        var total = 0f
        for (bin in lowest until fft.size / 2) {
            total += magnitude[bin]
            if (magnitude[bin] > magnitude[peak]) peak = bin
        }
        val strength = magnitude[peak]
        val rest = (total - strength) / (fft.size / 2 - lowest - 1)
        val loud = strength > fft.size / 4 * LOUD
        val pure = strength > rest * PURITY && near(peak * 2) < strength * OVERTONE &&
            near(peak * 3) < strength * OVERTONE && near(peak / 2) < strength * OVERTONE
        steady = if (loud && pure && abs(peak - lastPeak) <= 1) steady + 1 else 0
        lastPeak = peak
        if (steady >= STEADY_BLOCKS) {
            if (hold == 0) caught++
            hold = HOLD_SECONDS * sampleRate / fft.size
        } else if (hold > 0) {
            hold--
        }
        howling = hold > 0
    }

    private fun near(bin: Int): Float {
        if (bin < 2 || bin >= fft.size / 2 - 2) return 0f
        return max(max(magnitude[bin - 2], magnitude[bin - 1]), max(magnitude[bin], max(magnitude[bin + 1], magnitude[bin + 2])))
    }

    private companion object {
        const val BITS = 10
        const val LOW_HZ = 150
        const val LOUD = 0.02f        // about -34 dB of full scale
        const val PURITY = 60f        // the pitch against the average of everything else
        const val OVERTONE = 0.06f    // overtones at least 24 dB under the pitch
        const val STEADY_BLOCKS = 14  // about 0.3 s at 48 kHz
        const val HOLD_SECONDS = 3
    }
}

/**
 * What the app adds to a voice. The microphone goes in; out comes the reverb alone, for a sound
 * card that already sends the voice itself to the speakers with no delay (direct monitoring), or
 * the voice with its reverb when [dry] is set.
 *
 * On the way: rumble below the voice is cut, a gate keeps the room's noise out of the reverb while
 * nobody sings, the reverb is turned down while [HowlGuard] hears feedback, and a limiter keeps the
 * sum from clipping.
 */
class VoiceFx(sampleRate: Int) {
    private val reverb = Reverb(sampleRate)
    private val guard = HowlGuard(sampleRate)

    /**
     * Reverb amount, 0 to [MAX_AMOUNT]. Up to 1 it grows louder and longer together. Above 1 is
     * the strong range: [BOOST_DB] decibels louder at the top and a hall-length tail, for a room
     * where the song is loud. The louder it is, the sooner the speakers whistle into the microphone.
     */
    @Volatile
    var amount = 0.5f

    /** Whether the voice itself is sent out too. */
    @Volatile
    var dry = false

    /** How loud the voice itself is sent out, as a factor; 1 leaves it as the microphone gave it. */
    @Volatile
    var voiceGain = 1f

    /** The loudest recent input, 0 to 1, for a meter. */
    @Volatile
    var level = 0f
        private set

    /** The loudest input since this effect was made, 0 to 1: whether the microphone was heard at all. */
    @Volatile
    var loudest = 0f
        private set

    val howling: Boolean get() = guard.howling
    val howlsCaught: Int get() = guard.caught

    private val rumble = pole(sampleRate, 90.0)
    private val sendCut = pole(sampleRate, 180.0)
    private val levelFall = fall(sampleRate, 0.3)
    private val envelopeFall = fall(sampleRate, 0.02)
    private val gateOpen = 1 - fall(sampleRate, 0.003)
    private val gateClose = 1 - fall(sampleRate, 0.15)
    private val duckMove = 1 - fall(sampleRate, 0.05)
    private val holdSamples = sampleRate / 4

    private var x1 = 0f
    private var y1 = 0f
    private var x2 = 0f
    private var y2 = 0f
    private var sendX = 0f
    private var sendY = 0f
    private var envelope = 0f
    private var held = 0
    private var gate = 0f
    private var duck = 1f
    private var peak = 0f

    /** Turns [frames] microphone samples from [input] into [frames] left-right pairs in [output]. */
    fun process(input: FloatArray, frames: Int, output: FloatArray) {
        val amount = amount.coerceIn(0f, MAX_AMOUNT)
        val usual = min(amount, 1f)
        val strong = (amount - usual) / (MAX_AMOUNT - 1f)  // 0 to 1 across the strong range
        // More reverb is both louder and longer: a tail of about 1.2 s at the bottom, 2.6 s at 1,
        // and longer still in the strong range.
        reverb.feedback = 0.84f + 0.08f * usual + 0.02f * strong
        val wet = WET_GAIN * usual.pow(1.1f) * 10f.pow(strong * BOOST_DB / 20f)
        val dry = dry
        val voiceGain = voiceGain
        for (i in 0 until frames) {
            val x = input[i]
            peak = max(abs(x), peak * levelFall)
            // Two gentle high-pass stages: handling noise and hum stay out of everything that follows.
            y1 = rumble * (y1 + x - x1)
            x1 = x
            y2 = rumble * (y2 + y1 - x2)
            x2 = y1
            envelope = max(abs(y2), envelope * envelopeFall)
            if (envelope > GATE_OPEN) held = holdSamples else if (held > 0) held--
            val wanted = if (held > 0) 1f else 0f
            gate += (wanted - gate) * if (wanted > gate) gateOpen else gateClose
            val voice = y2 * gate
            guard.feed(voice)
            duck += ((if (guard.howling) DUCKED else 1f) - duck) * duckMove
            sendY = sendCut * (sendY + voice - sendX)
            sendX = voice
            reverb.process(sendY)
            val direct = if (dry) voice * voiceGain else 0f
            output[i * 2] = limit(direct + reverb.left * wet * duck)
            output[i * 2 + 1] = limit(direct + reverb.right * wet * duck)
        }
        level = peak
        if (peak > loudest) loudest = peak
    }

    private fun limit(x: Float): Float {
        val size = abs(x)
        if (size <= KNEE) return x
        val bent = KNEE + (1 - KNEE) * tanh((size - KNEE) / (1 - KNEE))
        return if (x < 0) -bent else bent
    }

    companion object {
        /** The top of [amount]. */
        const val MAX_AMOUNT = 1.5f

        /** How much louder the reverb is at [MAX_AMOUNT] than at 1, in decibels. */
        const val BOOST_DB = 8f

        private const val WET_GAIN = 1.7f
        private const val GATE_OPEN = 0.004f  // about -48 dB of full scale
        private const val DUCKED = 0.15f
        private const val KNEE = 0.7f

        /** The coefficient of a one-pole high-pass at [hz]. */
        fun pole(sampleRate: Int, hz: Double): Float = (1.0 / (1.0 + 2.0 * PI * hz / sampleRate)).toFloat()

        /** The per-sample factor that lets a value fall to about a third in [seconds]. */
        fun fall(sampleRate: Int, seconds: Double): Float = exp(-1.0 / (sampleRate * seconds)).toFloat()
    }
}

/**
 * Measures how long sound takes from the app, out of the speakers, into the microphone and back to
 * the app: the delay the reverb arrives with. It plays a few clicks and times each one's return.
 * Call [process] in place of [VoiceFx.process] until [done].
 */
class LatencyProbe(private val sampleRate: Int) {
    private val hits = ArrayList<Int>()
    private var seen = 0L
    private var floor = 0f
    private var round = 0
    private var sentAt = -1L
    private var nextAt = (SETTLE_SECONDS * sampleRate).toLong()
    private var clickLeft = 0

    var done = false
        private set

    /** The delay in milliseconds, or null when too few clicks came back. */
    var resultMs: Int? = null
        private set

    fun process(input: FloatArray, frames: Int, output: FloatArray) {
        output.fill(0f, 0, frames * 2)
        if (done) return
        for (i in 0 until frames) {
            val size = abs(input[i])
            val at = seen + i
            if (sentAt < 0) {
                if (round == 0) floor = max(floor, size)  // the room, before the first click
            } else if (at - sentAt > CLICK_SAMPLES && size > max(floor * 5, 0.02f)) {
                hits += (at - sentAt).toInt()
                finishRound(at)
            } else if (at - sentAt > LISTEN_SECONDS * sampleRate) {
                finishRound(at)
            }
        }
        seen += frames
        if (sentAt < 0 && !done && seen >= nextAt) {
            sentAt = seen
            clickLeft = CLICK_SAMPLES
        }
        var i = 0
        while (clickLeft > 0 && i < frames) {
            // A short burst that swings both ways, easy to tell from room noise.
            val swing = if ((clickLeft / 6) % 2 == 0) 0.8f else -0.8f
            output[i * 2] = swing
            output[i * 2 + 1] = swing
            clickLeft--
            i++
        }
    }

    private fun finishRound(at: Long) {
        sentAt = -1
        round++
        nextAt = at + (GAP_SECONDS * sampleRate).toLong()
        if (round < ROUNDS) return
        done = true
        if (hits.size >= ROUNDS / 2 + 1) resultMs = (hits.sorted()[hits.size / 2] * 1000L / sampleRate).toInt()
    }

    private companion object {
        const val ROUNDS = 5
        const val CLICK_SAMPLES = 48
        const val SETTLE_SECONDS = 0.4
        const val LISTEN_SECONDS = 0.8
        const val GAP_SECONDS = 0.35
    }
}
