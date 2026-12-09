package com.gottaegbert.vocalflow.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Passes a copy of what the player sends to the speakers on to a [Spectrum]. Asks for no microphone. */
@OptIn(UnstableApi::class)
class SpectrumTap(private val spectrum: Spectrum) : TeeAudioProcessor.AudioBufferSink {
    private var channels = 2
    private var encoding = C.ENCODING_PCM_16BIT

    override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
        channels = channelCount.coerceAtLeast(1)
        this.encoding = encoding
        spectrum.reset(sampleRateHz)
    }

    override fun handleBuffer(buffer: ByteBuffer) {
        val data = buffer.order(ByteOrder.nativeOrder())
        when (encoding) {
            C.ENCODING_PCM_16BIT -> while (data.remaining() >= channels * 2) {
                var sum = 0f
                repeat(channels) { sum += data.short }
                spectrum.feed(sum / (channels * 32768f))
            }
            C.ENCODING_PCM_FLOAT -> while (data.remaining() >= channels * 4) {
                var sum = 0f
                repeat(channels) { sum += data.float }
                spectrum.feed(sum / channels)
            }
        }
    }
}
