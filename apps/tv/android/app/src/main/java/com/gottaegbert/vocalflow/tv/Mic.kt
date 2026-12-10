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
 *
 * Which input is read can be picked in the panel (a USB sound card comes first when nothing is
 * picked), and so can which of a card's first two inputs carries the microphone ([MicChannel]).
 * [describe] lists what the TV offers and what is in use, for the panel and for the song server's log.
 */
object Mic {
    enum class State { OFF, NO_PERMISSION, NO_INPUT, RUNNING, FAILED }

    class Status(
        val state: State,
        /** The input the app asked for. */
        val input: String = "",
        val output: String = "",
        val sampleRate: Int = 0,
        val block: Int = 0,
        val detail: String = "",
        /** The input Android says it is reading, which may differ from [input]; empty when it does not say. */
        val routed: String = "",
        /** How many inputs arrive side by side (1 or 2) and which of them is used ([MicChannel]). */
        val channels: Int = 1,
        val channel: Int = MicChannel.ONE,
    )

    private const val TAG = "VocalFlowTV"
    private const val PREFS = "mic"
    /** Reverb steps. [FULL_AMOUNT] is where the usual range ends; the steps above it are the strong range. */
    const val MAX_AMOUNT = 15
    const val FULL_AMOUNT = 10

    private val main = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var holders = 0
    private var engine: Engine? = null

    @Volatile
    var status = Status(State.OFF)
        private set

    /** Called on the main thread when [status] or the list of devices changes. */
    var onChange: (() -> Unit)? = null

    /** Called on the main thread with [describe] whenever [status] or the list of devices changes. */
    var onReport: ((String) -> Unit)? = null

    /** The loudest recent input, 0 to 1. */
    val level: Float get() = engine?.fx?.level ?: 0f

    /** The loudest the microphone was during the run before this one; -1 before any run has ended. */
    @Volatile
    var heardLast = -1f

    /** The loudest recent sample of the card's input 1 and input 2, 0 to 1 each. */
    val peakOne: Float get() = engine?.peakOne ?: 0f
    val peakTwo: Float get() = engine?.peakTwo ?: 0f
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
        engine?.fx?.amount = amount(context) / FULL_AMOUNT.toFloat()
    }

    fun setDry(context: Context, dry: Boolean) {
        prefs(context).edit().putBoolean("dry", dry).apply()
        engine?.fx?.dry = dry
    }

    /** The song's and the voice's own volume, as [Levels] steps. */
    fun songLevel(context: Context) = prefs(context).getInt("songLevel", Levels.UNITY)
    fun voiceLevel(context: Context) = prefs(context).getInt("voiceLevel", Levels.UNITY)

    fun setSongLevel(context: Context, level: Int) =
        prefs(context).edit().putInt("songLevel", level.coerceIn(0, Levels.MAX)).apply()

    fun setVoiceLevel(context: Context, level: Int) {
        prefs(context).edit().putInt("voiceLevel", level.coerceIn(0, Levels.MAX)).apply()
        engine?.fx?.voiceGain = Levels.gain(voiceLevel(context))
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

    // -- where the voice comes from ------------------------------------------

    private val usbTypes = setOf(
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_ACCESSORY,
    )
    private val ownTypes = listOf(
        AudioDeviceInfo.TYPE_BUILTIN_MIC, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG,
    )

    /** Inputs nobody sings into: tuners, calls, the TV's copy of its own sound, HDMI. */
    private val notMicrophones = setOf(
        AudioDeviceInfo.TYPE_FM_TUNER, AudioDeviceInfo.TYPE_TV_TUNER, AudioDeviceInfo.TYPE_TELEPHONY,
        AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_HDMI_ARC, 25, // 25: REMOTE_SUBMIX, not public before API 31
    )

    private fun allInputs(context: Context): List<AudioDeviceInfo> =
        audio(context).getDevices(AudioManager.GET_DEVICES_INPUTS).filter { it.isSource }

    /** The inputs the panel offers, sound cards first. */
    fun inputs(context: Context): List<AudioDeviceInfo> =
        allInputs(context).filter { it.type !in notMicrophones }.distinctBy { key(it) }
            .sortedBy { if (it.type in usbTypes) 0 else 1 }

    /** The input picked in the panel while it is plugged in, or null to let the app choose. */
    fun chosenInput(context: Context): AudioDeviceInfo? {
        val wanted = prefs(context).getString("input", "") ?: ""
        return if (wanted.isEmpty()) null else inputs(context).firstOrNull { key(it) == wanted }
    }

    fun setInput(context: Context, device: AudioDeviceInfo?) {
        prefs(context).edit().putString("input", device?.let(::key) ?: "").apply()
        apply()
    }

    /** Which of a card's inputs has the microphone: a [MicChannel] choice. */
    fun channelChoice(context: Context) = prefs(context).getInt("channel", MicChannel.AUTO)

    fun setChannel(context: Context, choice: Int) {
        prefs(context).edit().putInt("channel", choice).apply()
        apply()
    }

    /** The picked input; else a USB sound card when there is one; else whatever microphone the TV has. */
    private fun input(context: Context): AudioDeviceInfo? {
        chosenInput(context)?.let { return it }
        val inputs = allInputs(context)
        return inputs.firstOrNull { it.type in usbTypes }
            ?: ownTypes.firstNotNullOfOrNull { type -> inputs.firstOrNull { it.type == type } }
    }

    fun inputName(device: AudioDeviceInfo): String = when (device.type) {
        in usbTypes -> "USB 声卡 ${device.productName}".trim()
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "电视自带话筒"
        AudioDeviceInfo.TYPE_WIRED_HEADSET -> "耳机孔话筒"
        AudioDeviceInfo.TYPE_LINE_ANALOG -> "线路输入"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "蓝牙话筒 ${device.productName}（延迟大）".trim()
        else -> "输入 ${device.productName}（类型 ${device.type}）"
    }

    /**
     * Everything about the sound devices that decides what the microphone does, as lines of text:
     * what the TV offers, what was picked and what is running. The panel shows it and the song
     * server keeps it, so it can be read from the Mac.
     */
    fun describe(context: Context): String {
        fun numbers(values: IntArray) = if (values.isEmpty()) "不限" else values.joinToString("/")
        val lines = ArrayList<String>()
        lines += "${Build.MODEL}　Android ${Build.VERSION.RELEASE}"
        lines += "输入设备："
        val inputs = allInputs(context)
        if (inputs.isEmpty()) lines += "　（电视没有列出任何输入）"
        for (device in inputs) {
            lines += "　${inputName(device)}　类型 ${device.type}　声道 ${numbers(device.channelCounts)}　" +
                "采样率 ${numbers(device.sampleRates)}"
        }
        lines += "输出设备："
        for (device in audio(context).getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { it.isSink }) {
            lines += "　${outputName(device) ?: "输出 ${device.productName}"}　类型 ${device.type}　声道 ${numbers(device.channelCounts)}"
        }
        val now = status
        lines += when (now.state) {
            State.OFF -> "话筒：没开"
            State.NO_PERMISSION -> "话筒：没有使用话筒的许可"
            State.NO_INPUT -> "话筒：没找到输入"
            State.FAILED -> "话筒：没打开（${now.detail}）"
            State.RUNNING -> "话筒：要的是 ${now.input}，系统接的是 ${now.routed.ifEmpty { "没说" }}；${now.sampleRate} Hz，" +
                "收到 ${now.channels} 路，用${MicChannel.name(now.channel)}，每块 ${now.block} 帧；出声 ${now.output}"
        }
        lines += "选择：输入 ${chosenInput(context)?.let(::inputName) ?: "自动"}，声道 ${MicChannel.name(channelChoice(context))}，" +
            "${if (dry(context)) "人声和混响" else "只出混响"}，混响 ${amount(context)}，人声 ${Levels.label(voiceLevel(context))}，" +
            "伴奏 ${Levels.label(songLevel(context))}"
        val manager = audio(context)
        lines += "电视音量：${manager.getStreamVolume(AudioManager.STREAM_MUSIC)} / " +
            "${manager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)}${if (manager.isVolumeFixed) "（固定）" else ""}，" +
            "压低 ${Boost.held(context)} dB，App 补 ${Boost.now(context)} dB（想要 ${Boost.asked(context)}）"
        val heard = engine?.fx?.loudest ?: -1f
        lines += "话筒听到的最响：这次 ${if (heard < 0) "没开" else Levels.decibels(heard)}，" +
            "上一次 ${if (heardLast < 0) "没有记录" else Levels.decibels(heardLast)}"
        val delay = latency(context)
        lines += if (delay >= 0) "上次测的延迟：约 $delay 毫秒" else "延迟：还没测"
        return lines.joinToString("\n")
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
        if (!on(context)) "off"
        else "${permitted(context)}|${input(context)?.id}|${channelChoice(context)}|${chosenOutput(context)?.id}"

    /** Restarts the engine only when a device came or went that it should use, so one song runs into the next. */
    private fun follow() {
        val context = app ?: return
        if (holders > 0 && wanted(context) != setup) apply()
        main.post {
            onChange?.invoke()
            onReport?.invoke(describe(context))
        }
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
                    engine = Engine(context, input, chosenOutput(context), channelChoice(context)).also { it.start() }
                }
            }
        }
    }

    private fun stop() {
        engine?.fx?.let { heardLast = it.loudest }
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
            app?.let { onReport?.invoke(describe(it)) }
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

    private class Engine(
        val context: Context, val input: AudioDeviceInfo, val output: AudioDeviceInfo?, val channelChoice: Int,
    ) : Thread("mic") {
        @Volatile
        var running = true

        @Volatile
        var fx: VoiceFx? = null

        @Volatile
        var probe: LatencyProbe? = null
        var probeDone: ((Int?) -> Unit)? = null
        var sampleRate = 48_000

        @Volatile
        var peakOne = 0f

        @Volatile
        var peakTwo = 0f

        /** A recorder for [channels] inputs side by side, or null when the TV will not give that many. */
        private fun recorder(source: Int, channels: Int, block: Int): AudioRecord? {
            val mask = if (channels == 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
            return try {
                val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate).setChannelMask(mask).build()
                val bytes = maxOf(
                    AudioRecord.getMinBufferSize(sampleRate, mask, AudioFormat.ENCODING_PCM_16BIT),
                    block * 2 * 2 * channels,
                )
                val record = AudioRecord.Builder().setAudioSource(source).setAudioFormat(format)
                    .setBufferSizeInBytes(bytes).build()
                if (record.state == AudioRecord.STATE_INITIALIZED) record else null.also { record.release() }
            } catch (error: Exception) {
                Log.w(TAG, "mic: no recorder for $channels inputs", error)
                null
            }
        }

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
                // A sound card sends its inputs side by side; two are asked for, so that the one with
                // the microphone can be picked and a card's further inputs (its loopback) are left alone.
                val two = input.type in usbTypes && input.channelCounts.let { it.isEmpty() || it.any { n -> n >= 2 } }
                record = (if (two) recorder(source, 2, block) else null) ?: recorder(source, 1, block)
                    ?: throw IllegalStateException("电视不给这个输入")
                val channels = record.channelCount.coerceIn(1, 2)
                val channel = MicChannel.resolve(channelChoice, input.productName?.toString() ?: "", channels == 2)
                val accepted = record.setPreferredDevice(input)

                // Floating-point samples, so the voice and reverb can be made louder by what the app
                // adds for the TV's volume, like the song (see Boost).
                val outFormat = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                    .setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()
                val outBytes = maxOf(
                    AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT),
                    block * 2 * 4 * 2,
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
                voice.amount = amount(context) / FULL_AMOUNT.toFloat()
                voice.dry = dry(context)
                voice.voiceGain = Levels.gain(voiceLevel(context))
                record.startRecording()
                if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) throw IllegalStateException("话筒被别的程序占着")
                track.play()
                fx = voice
                val outName = (track.routedDevice ?: output)?.let(::outputName) ?: "跟随电视"
                val routed = record.routedDevice?.let(::inputName) ?: ""
                report(
                    Status(
                        Mic.State.RUNNING, inputName(input), outName, sampleRate, block,
                        routed = routed, channels = channels, channel = channel,
                    ),
                )
                Log.i(TAG, "mic: ${input.productName} (asked for: $accepted, reading: $routed) at $sampleRate Hz, " +
                    "$channels inputs, using ${MicChannel.name(channel)}, blocks of $block, raw source $raw, " +
                    "player buffer ${track.bufferSizeInFrames} frames, out ${track.routedDevice?.productName}")

                val peakFall = 0.9f
                val heard = ShortArray(block * channels)
                val mono = FloatArray(block)
                val stereo = FloatArray(block * 2)
                while (running) {
                    val frames = record.read(heard, 0, block * channels) / channels
                    if (frames <= 0) throw IllegalStateException("话筒断开了")
                    var one = 0
                    var two = 0
                    for (i in 0 until frames) {
                        one = maxOf(one, kotlin.math.abs(heard[i * channels].toInt()))
                        if (channels == 2) two = maxOf(two, kotlin.math.abs(heard[i * channels + 1].toInt()))
                    }
                    peakOne = maxOf(one / 32768f, peakOne * peakFall)
                    peakTwo = maxOf(two / 32768f, peakTwo * peakFall)
                    MicChannel.pick(heard, frames, channels, channel, mono)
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
                    val boost = Boost.gain
                    if (boost != 1f) for (i in 0 until frames * 2) stereo[i] *= boost
                    track.write(stereo, 0, frames * 2, AudioTrack.WRITE_BLOCKING)
                }
            } catch (error: Exception) {
                Log.w(TAG, "mic stopped", error)
                if (running) report(Status(Mic.State.FAILED, detail = error.message ?: error.javaClass.simpleName))
            } finally {
                fx?.let { heardLast = it.loudest }
                fx = null
                runCatching { record?.stop() }
                runCatching { record?.release() }
                runCatching { track?.pause() }
                runCatching { track?.release() }
            }
        }
    }
}
