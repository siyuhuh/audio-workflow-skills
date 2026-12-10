package com.gottaegbert.vocalflow.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer

/**
 * The song's own volume, on its way out of the player: quieter or louder than the file, apart from
 * the voice and the reverb. The player's own volume can only turn a song down; a backing track that
 * is too quiet beside the voice has to be made louder, which is done here, sample by sample.
 */
@OptIn(UnstableApi::class)
class SongGain : BaseAudioProcessor() {
    @Volatile
    var gain = 1f

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat =
        // Anything but 16-bit sound passes untouched: the processor then counts as switched off.
        if (inputAudioFormat.encoding == C.ENCODING_PCM_16BIT) inputAudioFormat else AudioProcessor.AudioFormat.NOT_SET

    override fun queueInput(inputBuffer: ByteBuffer) {
        val gain = gain
        val output = replaceOutputBuffer(inputBuffer.remaining())
        while (inputBuffer.remaining() >= 2) output.putShort(Levels.scale(inputBuffer.short, gain))
        inputBuffer.position(inputBuffer.limit())
        output.flip()
    }
}
