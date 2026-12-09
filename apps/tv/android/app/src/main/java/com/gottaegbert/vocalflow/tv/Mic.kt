package com.gottaegbert.vocalflow.tv

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log

/**
 * The microphone on the TV: reads it, adds the reverb ([VoiceFx]) and plays the result, for as long
 * as a screen holds it ([attach] / [detach]).
 *
 * Meant for a USB sound card whose direct monitoring already sends the voice to the speakers with
 * no delay: the app then adds only the reverb, and the few tens of milliseconds the trip through
 * the TV takes are heard as part of the room. The reverb goes out as its own stream; Android mixes
 * it with the song on the way to the speakers.
 *
 * Android's own recorder and player in their low-latency mode, not a native audio library: on a TV
 * of this age both end up on the same path, and the app stays free of the NDK.
 */
object Mic {
    enum class State { OFF, NO_PERMISSION, NO_INPUT, RUNNING, FAILED }

    class Status(
        val state: State,
        val input: String = "",
        val output: String = "",
        val sampleRate: Int = 0,
        val block: Int = 0,
        val detail: String = "",
    )

    private const val TAG = "VocalFlowTV"
    private const val PREFS = "mic"
    const val MAX_AMOUNT = 10

    private val main = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var holders = 0
    private var engine: Engine? = null

    @Volatile
    var status = Status(State.OFF)
        private set

    /** Called on the main thread when [status] or the list of devices changes. */
    var onChange: (() -> Unit)? = null

    /** The loudest recent input, 0 to 1. */
    val level: Float get() = engine?.fx?.level ?: 0f
    val howling: Boolean get() = engine?.fx?.howling ?: false
    val measuring: Boolean get() = engine?.probe != null

    /** What the engine was last set up for: the settings and devices that decide how it runs. */
    private var setup = ""

    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = follow()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = follow()
    }

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun audio(context: Context) = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun on(context: Context) = prefs(context).getBoolean("on", false)
    fun amount(context: Context) = prefs(context).getInt("amount", 5)
    fun dry(context: Context) = prefs(context).getBoolean("dry", false)

    /** The delay last measured, in milliseconds, or -1. */
    fun latency(context: Context) = prefs(context).getInt("latencyMs", -1)

    fun setOn(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean("on", on).apply()
        apply()
    }

    fun setAmount(context: Context, amount: Int) {
        prefs(context).edit().putInt("amount", amount.coerceIn(0, MAX_AMOUNT)).apply()
        engine?.fx?.amount = amount(context) / MAX_AMOUNT.toFloat()
    }

    fun setDry(context: Context, dry: Boolean) {
        prefs(context).edit().putBoolean("dry", dry).apply()
        engine?.fx?.dry = dry
    }

    fun permitted(context: Context) =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    // -- where the sound goes ------------------------------------------------

    /** The places sound can come out, as the TV lists them now. */
    fun outputs(context: Context): List<AudioDeviceInfo> =
        audio(context).getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { it.isSink && outputName(it) != null }
            .distinctBy { key(it) }

    /** The output picked in the panel, or null to leave the choice to the TV. */
    fun chosenOutput(context: Context): AudioDeviceInfo? {
        val wanted = prefs(context).getString("output", "") ?: ""
        return if (wanted.isEmpty()) null else outputs(context).firstOrNull { key(it) == wanted }
    }

    fun setOutput(context: Context, device: AudioDeviceInfo?) {
        prefs(context).edit().putString("output", device?.let(::key) ?: "").apply()
        apply()
    }

    private fun key(device: AudioDeviceInfo) = "${device.type}:${device.productName}"

    fun outputName(device: AudioDeviceInfo): String? = when (device.type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "电视扬声器"
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG,
        AudioDeviceInfo.TYPE_AUX_LINE -> "耳机孔"
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_ACCESSORY ->
            "USB 声卡 ${device.productName}".trim()
        AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC -> "HDMI"
        AudioDeviceInfo.TYPE_LINE_DIGITAL -> "数字输出"
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "蓝牙 ${device.productName}（延迟大）".trim()
        else -> null
    }

    /** A USB sound card when there is one, otherwise whatever microphone the TV has. */
    private fun input(context: Context): AudioDeviceInfo? {
        val inputs = audio(context).getDevices(AudioManager.GET_DEVICES_INPUTS).filter { it.isSource }
        val usb = setOf(AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET)
        val other = setOf(AudioDeviceInfo.TYPE_BUILTIN_MIC, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG)
        return inputs.firstOrNull { it.type in usb } ?: inputs.firstOrNull { it.type in other }
    }

    private fun inputName(device: AudioDeviceInfo) = when (device.type) {
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "USB 声卡 ${device.productName}".trim()
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "电视自带话筒"
        else -> "话筒 ${device.productName}".trim()
    }

    // -- running -------------------------------------------------------------

    /** A screen that wants the microphone while it shows. */
    fun attach(context: Context) {
        app = context.applicationContext
        if (holders++ == 0) audio(context).registerAudioDeviceCallback(devices, main)
        follow()
    }

    fun detach() {
        val context = app ?: return
        if (--holders > 0) return
        holders = 0
        audio(context).unregisterAudioDeviceCallback(devices)
        stop()
        setup = ""
        report(Status(State.OFF))
    }

    private fun wanted(context: Context): String =
        if (!on(context)) "off" else "${permitted(context)}|${input(context)?.id}|${chosenOutput(context)?.id}"

    /** Restarts the engine only when a device came or went that it should use, so one song runs into the next. */
    private fun follow() {
        val context = app ?: return
        if (holders > 0 && wanted(context) != setup) apply()
        main.post { onChange?.invoke() }
    }

    /** Starts, restarts or stops the engine to match the settings and the devices there are now. */
    fun apply() {
        val context = app ?: return
        stop()
        if (holders == 0) return
        setup = wanted(context)
        when {
            !on(context) -> report(Status(State.OFF))
            !permitted(context) -> report(Status(State.NO_PERMISSION))
            else -> {
                val input = input(context)
                if (input == null) {
                    report(Status(State.NO_INPUT))
                } else {
                    engine = Engine(context, input, chosenOutput(context)).also { it.start() }
                }
            }
        }
    }

    private fun stop() {
        engine?.let {
            it.running = false
            it.join(600)
        }
        engine = null
    }

    private fun report(next: Status) {
        main.post {
            status = next
            onChange?.invoke()
        }
    }

    /**
     * Plays a few clicks and times their way back into the microphone. [done] gets the delay in
     * milliseconds, or null when the clicks were not heard. The reverb is silent meanwhile.
     */
    fun measure(context: Context, done: (Int?) -> Unit) {
        val running = engine
        if (running == null || status.state != State.RUNNING || running.probe != null) {
            done(null)
            return
        }
        running.probeDone = { result ->
            if (result != null) prefs(context).edit().putInt("latencyMs", result).apply()
            done(result)
        }
        running.probe = LatencyProbe(running.sampleRate)
    }

    private class Engine(val context: Context, val input: AudioDeviceInfo, val output: AudioDeviceInfo?) : Thread("mic") {
        @Volatile
        var running = true

        @Volatile
        var fx: VoiceFx? = null

        @Volatile
        var probe: LatencyProbe? = null
        var probeDone: ((Int?) -> Unit)? = null
        var sampleRate = 48_000

        override fun run() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val manager = audio(context)
            // The TV's own rate and block size are the ones its fast path takes without resampling.
            sampleRate = manager.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48_000
            val block = (manager.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 256)
                .coerceIn(96, 1024)
            var record: AudioRecord? = null
            var track: AudioTrack? = null
            try {
                // A source without the phone-call treatment (gain riding, noise removal), where the TV has one.
                val raw = manager.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"
                val source = if (raw) MediaRecorder.AudioSource.UNPROCESSED else MediaRecorder.AudioSource.VOICE_RECOGNITION
                val inFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
                val inBytes = maxOf(
                    AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT),
                    block * 2 * 2,
                )
                record = AudioRecord.Builder().setAudioSource(source).setAudioFormat(inFormat)
                    .setBufferSizeInBytes(inBytes).build()
                record.preferredDevice = input

                val outFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()
                val outBytes = maxOf(
                    AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT),
                    block * 2 * 4,
                )
                val builder = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
                    )
                    .setAudioFormat(outFormat).setBufferSizeInBytes(outBytes).setTransferMode(AudioTrack.MODE_STREAM)
                if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                track = builder.build()
                if (output != null) track.preferredDevice = output
                // As little waiting in the player as it will accept.
                track.setBufferSizeInFrames(block * 2)

                val voice = VoiceFx(sampleRate)
                voice.amount = amount(context) / MAX_AMOUNT.toFloat()
                voice.dry = dry(context)
                record.startRecording()
                if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IllegalStateException("话筒被别的程序占着")
                track.play()
                fx = voice
                val outName = (track.routedDevice ?: output)?.let(::outputName) ?: "跟随电视"
                report(Status(Mic.State.RUNNING, inputName(input), outName, sampleRate, block))
                Log.i(TAG, "mic: ${input.productName} at $sampleRate Hz, blocks of $block, raw source $raw, " +
                    "player buffer ${track.bufferSizeInFrames} frames, out ${track.routedDevice?.productName}")

                val heard = ShortArray(block)
                val mono = FloatArray(block)
                val stereo = FloatArray(block * 2)
                val played = ShortArray(block * 2)
                while (running) {
                    val frames = record.read(heard, 0, block)
                    if (frames <= 0) throw IllegalStateException("话筒断开了")
                    for (i in 0 until frames) mono[i] = heard[i] / 32768f
                    val timing = probe
                    if (timing == null) {
                        voice.process(mono, frames, stereo)
                    } else {
                        timing.process(mono, frames, stereo)
                        if (timing.done) {
                            probe = null
                            val result = timing.resultMs
                            Log.i(TAG, "mic: the way out and back takes $result ms")
                            main.post { probeDone?.invoke(result) }
                        }
                    }
                    for (i in 0 until frames * 2) played[i] = (stereo[i] * 32767f).toInt().toShort()
                    track.write(played, 0, frames * 2)
                }
            } catch (error: Exception) {
                Log.w(TAG, "mic stopped", error)
                if (running) report(Status(Mic.State.FAILED, detail = error.message ?: error.javaClass.simpleName))
            } finally {
                fx = null
                runCatching { record?.stop() }
                runCatching { record?.release() }
                runCatching { track?.pause() }
                runCatching { track?.release() }
            }
        }
    }
}
