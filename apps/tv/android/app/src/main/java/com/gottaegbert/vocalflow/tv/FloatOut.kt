package com.gottaegbert.vocalflow.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessorChain
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.DefaultAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The last step of the song on its way out of the player: 16-bit samples become floating-point
 * ones, made louder by what the song's own volume asks above "as recorded" ([extra]) and by what
 * the app adds for the TV's volume ([Boost.gain]). Floating-point samples may pass full scale, so
 * nothing is cut here; a peak is bent only where it would still not fit after the TV has turned
 * the sound down ([Boost.ceiling]).
 */
@OptIn(UnstableApi::class)
class FloatOut : BaseAudioProcessor() {
    /** The part of the song's own volume above "as recorded", as a factor, 1 or more. */
    @Volatile
    var extra = 1f

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat =
        if (inputAudioFormat.encoding == C.ENCODING_PCM_16BIT) {
            AudioProcessor.AudioFormat(inputAudioFormat.sampleRate, inputAudioFormat.channelCount, C.ENCODING_PCM_FLOAT)
        } else {
            // Anything but 16-bit sound passes untouched: the processor then counts as switched off.
            AudioProcessor.AudioFormat.NOT_SET
        }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val gain = extra * Boost.gain
        val ceiling = Boost.ceiling
        val output = replaceOutputBuffer(inputBuffer.remaining() * 2).order(ByteOrder.nativeOrder())
        while (inputBuffer.remaining() >= 2) output.putFloat(Levels.fit(inputBuffer.short / 32768f * gain, ceiling))
        inputBuffer.position(inputBuffer.limit())
        output.flip()
    }
}

/** The player's own chain of sound steps (the app's, then silence skipping and the key change), with [last] after them. */
@OptIn(UnstableApi::class)
class ChainWithLast(
    private val inner: DefaultAudioSink.DefaultAudioProcessorChain,
    private val last: AudioProcessor,
) : AudioProcessorChain {
    override fun getAudioProcessors(): Array<AudioProcessor> = inner.audioProcessors + last
    override fun applyPlaybackParameters(playbackParameters: PlaybackParameters): PlaybackParameters =
        inner.applyPlaybackParameters(playbackParameters)
    override fun applySkipSilenceEnabled(skipSilenceEnabled: Boolean): Boolean = inner.applySkipSilenceEnabled(skipSilenceEnabled)
    override fun getMediaDuration(playoutDuration: Long): Long = inner.getMediaDuration(playoutDuration)
    override fun getSkippedOutputFrameCount(): Long = inner.skippedOutputFrameCount
}
