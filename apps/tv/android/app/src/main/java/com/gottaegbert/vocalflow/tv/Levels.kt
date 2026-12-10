package com.gottaegbert.vocalflow.tv

import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.tanh

/**
 * The volume steps of the microphone panel: the song and the voice each have a level from 0 to
 * [MAX], where [UNITY] leaves the sound as it is, every step is [STEP_DB] decibels and 0 is silence.
 * Above [UNITY] the sound is made louder than it was recorded, and [scale] bends the loudest peaks
 * instead of clipping them.
 */
object Levels {
    const val MAX = 15
    const val UNITY = 10
    const val STEP_DB = 2f
    private const val KNEE = 0.7f

    /** The factor a level stands for. */
    fun gain(level: Int): Float =
        if (level <= 0) 0f else 10f.pow((level.coerceAtMost(MAX) - UNITY) * STEP_DB / 20f)

    /** What the panel shows for a level. */
    fun label(level: Int): String = when {
        level <= 0 -> "静音"
        level == UNITY -> "原始"
        else -> "${if (level > UNITY) "+" else "−"}${abs((level - UNITY) * STEP_DB).roundToInt()} dB"
    }

    /** [x] within -1..1: unchanged up to [KNEE], bent towards 1 above it. */
    fun limit(x: Float): Float {
        val size = abs(x)
        if (size <= KNEE) return x
        val bent = KNEE + (1 - KNEE) * tanh((size - KNEE) / (1 - KNEE))
        return if (x < 0) -bent else bent
    }

    /** [x] bent towards [ceiling] in the same way [limit] bends towards 1. */
    fun fit(x: Float, ceiling: Float): Float = if (abs(x) <= KNEE * ceiling) x else limit(x / ceiling) * ceiling

    /** One 16-bit sample at [gain]. */
    fun scale(sample: Short, gain: Float): Short {
        if (gain == 1f) return sample
        val x = sample / 32768f * gain
        return ((if (gain > 1f) limit(x) else x) * 32767f).toInt().toShort()
    }

    /** A peak of 0..1 as text for the panel's meters. */
    fun decibels(peak: Float): String = if (peak < 0.0005f) "无声" else "${(20 * log10(peak)).roundToInt()} dB"
}

/**
 * Which input of a sound card the microphone is on.
 *
 * A two-input card sends both inputs side by side. Which one has the microphone differs: on the
 * Scarlett Solo 4th Gen input 1 is the line and instrument socket and input 2 is the microphone
 * (the 3rd Gen has them the other way round), so that card starts on input 2. Any other card
 * starts with both inputs added together, which works wherever the microphone is plugged.
 * Inputs 3 and up (a card's loopback of what it plays) are never read: the app asks for two.
 */
object MicChannel {
    const val AUTO = 0
    const val ONE = 1
    const val TWO = 2
    const val BOTH = 3
    val CHOICES = intArrayOf(AUTO, ONE, TWO, BOTH)

    /** The input or inputs to use: [ONE], [TWO] or [BOTH]. [stereo] says whether two arrive at all. */
    fun resolve(choice: Int, productName: String, stereo: Boolean): Int = when {
        !stereo -> ONE
        choice == ONE || choice == TWO || choice == BOTH -> choice
        micOnSecondInput(productName) -> TWO
        else -> BOTH
    }

    fun micOnSecondInput(productName: String): Boolean =
        productName.contains("scarlett solo 4th", ignoreCase = true)

    fun name(channel: Int): String = when (channel) {
        ONE -> "输入 1"
        TWO -> "输入 2"
        BOTH -> "输入 1 + 2"
        else -> "自动"
    }

    /** Fills [mono] from [frames] frames of [heard], which holds [channels] samples a frame. */
    fun pick(heard: ShortArray, frames: Int, channels: Int, channel: Int, mono: FloatArray) {
        if (channels < 2) {
            for (i in 0 until frames) mono[i] = heard[i] / 32768f
            return
        }
        for (i in 0 until frames) {
            val one = heard[i * channels] / 32768f
            val two = heard[i * channels + 1] / 32768f
            mono[i] = when (channel) {
                ONE -> one
                TWO -> two
                else -> one + two
            }
        }
    }
}
