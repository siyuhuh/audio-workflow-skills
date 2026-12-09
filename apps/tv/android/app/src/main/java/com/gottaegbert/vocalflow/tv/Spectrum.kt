package com.gottaegbert.vocalflow.tv

import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * What the music looks like: the level of [BANDS] bands from bass to treble, worked out from the
 * sound on its way to the speakers and kept with the time it belongs to.
 *
 * The player hands sound over a good part of a second before it is heard, so each set of levels is
 * stamped with its place in the stream and [read] gives back the set for the moment now audible.
 * [feed] runs on the playback thread and [read] on the main thread.
 */
class Spectrum {
    private val window = FloatArray(SIZE)
    private val fft = Fft(BITS)
    private val magnitude = FloatArray(SIZE / 2 + 1)
    private val levels = FloatArray(BANDS)

    /** Each band's edges as places in the transform, and the lift that evens out bass and treble. */
    private val edges = FloatArray(BANDS + 1)
    private val lift = FloatArray(BANDS)

    private val stamps = LongArray(KEEP)
    private val kept = Array(KEEP) { FloatArray(BANDS) }
    private var next = 0
    private var count = 0
    private var fill = 0
    private var seen = 0L
    private var sampleRate = 44_100

    /** Goes up each time the stream starts over (a seek, a change of track); stamps start from zero again. */
    @Volatile
    var epoch = 0
        private set

    init {
        reset(sampleRate)
    }

    @Synchronized
    fun reset(sampleRate: Int) {
        this.sampleRate = sampleRate.coerceAtLeast(8_000)
        fill = 0
        seen = 0
        next = 0
        count = 0
        val top = min(HIGH_HZ, this.sampleRate * 0.45)
        for (band in 0..BANDS) {
            val hz = LOW_HZ * (top / LOW_HZ).pow(band.toDouble() / BANDS)
            edges[band] = (hz * SIZE / this.sampleRate).toFloat()
        }
        for (band in 0 until BANDS) {
            val hz = (edges[band] + edges[band + 1]) / 2 * this.sampleRate / SIZE
            // Music carries less the higher it goes; without this the right half of the display sleeps.
            lift[band] = (TILT_DB * ln(hz / 1000.0) / ln(2.0)).toFloat().coerceIn(-6f, 14f)
        }
        epoch++
    }

    /** One sample of the sound, already mixed to mono, from -1 to 1. */
    fun feed(sample: Float) {
        window[fill++] = sample
        seen++
        if (fill < SIZE) return
        analyse()
        System.arraycopy(window, HOP, window, 0, SIZE - HOP)
        fill = SIZE - HOP
    }

    private fun analyse() {
        fft.magnitudes(window, magnitude)
        for (band in 0 until BANDS) {
            val low = edges[band]
            val high = edges[band + 1]
            var peak = max(at(low), max(at((low + high) / 2), at(high)))
            var bin = floor(low).toInt() + 1
            while (bin < high) peak = max(peak, magnitude[bin++])
            // A full-scale tone reads SIZE / 4 through this window.
            val db = 20f * log10(peak / (SIZE / 4f) + 1e-9f) + lift[band]
            levels[band] = ((db + FLOOR_DB) / RANGE_DB).coerceIn(0f, 1f)
        }
        synchronized(this) {
            stamps[next] = seen * 1_000_000 / sampleRate
            System.arraycopy(levels, 0, kept[next], 0, BANDS)
            next = (next + 1) % KEEP
            if (count < KEEP) count++
        }
    }

    /** The transform's size at a place between two of its bins. */
    private fun at(place: Float): Float {
        val bin = floor(place).toInt().coerceIn(0, SIZE / 2 - 1)
        val part = (place - bin).coerceIn(0f, 1f)
        return magnitude[bin] * (1 - part) + magnitude[bin + 1] * part
    }

    /**
     * Copies into [out] the levels of the sound [streamUs] microseconds into the stream. False when
     * the stream has nothing that recent, as when playback has stopped.
     */
    @Synchronized
    fun read(streamUs: Long, out: FloatArray): Boolean {
        if (count == 0) return false
        val newest = (next - 1 + KEEP) % KEEP
        if (streamUs > stamps[newest] + STALE_US) return false
        var index = newest
        repeat(count) {
            if (stamps[index] <= streamUs) {
                System.arraycopy(kept[index], 0, out, 0, BANDS)
                return true
            }
            index = (index - 1 + KEEP) % KEEP
        }
        // Everything kept is still ahead of the listener.
        val oldest = (next - count + KEEP) % KEEP
        if (stamps[oldest] - streamUs > STALE_US * 4) return false
        System.arraycopy(kept[oldest], 0, out, 0, BANDS)
        return true
    }

    /** The newest levels, whatever moment they belong to. */
    @Synchronized
    fun latest(out: FloatArray): Boolean {
        if (count == 0) return false
        System.arraycopy(kept[(next - 1 + KEEP) % KEEP], 0, out, 0, BANDS)
        return true
    }

    companion object {
        const val BANDS = 48
        private const val BITS = 10
        private const val SIZE = 1 shl BITS
        private const val HOP = SIZE / 2
        private const val KEEP = 256  // about three seconds
        private const val LOW_HZ = 45.0
        private const val HIGH_HZ = 13_000.0
        private const val TILT_DB = 3.5
        private const val FLOOR_DB = 62f
        private const val RANGE_DB = 50f
        private const val STALE_US = 300_000L
    }
}
