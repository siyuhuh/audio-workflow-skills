package com.gottaegbert.vocalflow.tv

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/** A fast Fourier transform of 2^[bits] samples, kept small: it only ever answers "how much of each pitch". */
class Fft(bits: Int) {
    val size = 1 shl bits
    private val hann = FloatArray(size) { 0.5f - 0.5f * cos(2.0 * PI * it / (size - 1)).toFloat() }
    private val cosines = FloatArray(size / 2) { cos(2.0 * PI * it / size).toFloat() }
    private val sines = FloatArray(size / 2) { sin(2.0 * PI * it / size).toFloat() }
    private val reversed = IntArray(size) { Integer.reverse(it) ushr (32 - bits) }
    private val re = FloatArray(size)
    private val im = FloatArray(size)

    /**
     * Writes into [out], which holds size / 2 + 1 values, how strong each pitch is in the first
     * [size] of [samples]. A full-scale tone reads size / 4.
     */
    fun magnitudes(samples: FloatArray, out: FloatArray) {
        for (i in 0 until size) {
            re[reversed[i]] = samples[i] * hann[i]
            im[i] = 0f
        }
        var half = 1
        while (half < size) {
            val stride = size / (half * 2)
            var start = 0
            while (start < size) {
                for (k in 0 until half) {
                    val c = cosines[k * stride]
                    val s = -sines[k * stride]
                    val a = start + k
                    val b = a + half
                    val x = re[b] * c - im[b] * s
                    val y = re[b] * s + im[b] * c
                    re[b] = re[a] - x
                    im[b] = im[a] - y
                    re[a] += x
                    im[a] += y
                }
                start += half * 2
            }
            half *= 2
        }
        for (bin in 0 until size / 2) out[bin] = sqrt(re[bin] * re[bin] + im[bin] * im[bin])
        out[size / 2] = sqrt(re[size / 2] * re[size / 2] + im[size / 2] * im[size / 2])
    }
}
