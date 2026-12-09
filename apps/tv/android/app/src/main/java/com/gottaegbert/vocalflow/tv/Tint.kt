package com.gottaegbert.vocalflow.tv

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** The colour of a record that has no cover yet, and of one that never gets one. */
const val PLAIN_RECORD = 0xFF1C1F1D.toInt()

/**
 * The colour a record's front edge is printed in: the average of its cover's pixels (ARGB), where
 * a vivid pixel counts for more than a grey one, and near black or near white for little (those
 * are mostly bars and titles). The same rule as Studio's `coverTint.ts`; change both together.
 */
fun coverTint(pixels: IntArray): Int {
    var red = 0.0
    var green = 0.0
    var blue = 0.0
    var total = 0.0
    for (pixel in pixels) {
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        val high = max(r, max(g, b))
        val low = min(r, min(g, b))
        val vivid = if (high == 0) 0.0 else (high - low).toDouble() / high
        val usable = if (high < 28 || low > 236) 0.25 else 1.0
        val weight = (0.15 + vivid * vivid) * usable
        red += r * weight
        green += g * weight
        blue += b * weight
        total += weight
    }
    if (total == 0.0) return PLAIN_RECORD
    fun channel(sum: Double) = (sum / total).toInt().coerceIn(0, 255)
    return (0xFF shl 24) or (channel(red) shl 16) or (channel(green) shl 8) or channel(blue)
}

/** Black or white, whichever reads on [tint]. */
fun inkOn(tint: Int): Int {
    fun linear(channel: Int): Double {
        val unit = channel / 255.0
        return if (unit <= 0.03928) unit / 12.92 else ((unit + 0.055) / 1.055).pow(2.4)
    }
    val luminance = 0.2126 * linear((tint shr 16) and 0xFF) + 0.7152 * linear((tint shr 8) and 0xFF) +
        0.0722 * linear(tint and 0xFF)
    return if (luminance > 0.24) 0xFF101211.toInt() else 0xFFFFFFFF.toInt()
}
