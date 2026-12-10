package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * Loudness the app adds to make up for the TV's own volume.
 *
 * A sound card with inputs is a "USB headset" to Android, and Android holds a headset at its
 * safe-listening limit: on the test TV 23 of 100, which is 37 dB down, with no dialog to go
 * higher. The song and the reverb then leave the TV far below the voice the card monitors
 * directly.
 *
 * The app's sound goes to Android as floating-point samples, which may be larger than full scale:
 * Android turns them down by its own volume first and only then cuts off what is still too large.
 * So the app may add as much as the TV takes away ([room]) and nothing is lost: no clipping, and
 * none of the fine detail an effect placed after the volume would drop (Android 9's loudness
 * effect works on 16-bit numbers, which leaves about 9 bits of a sound that is 37 dB down).
 */
object Boost {
    const val STEP_DB = 3
    const val MAX_DB = 36
    private const val PREFS = "mic"
    private const val KEY = "boostDb"

    /** What is added now, as a factor. Read by the audio threads. */
    @Volatile
    var gain = 1f
        private set

    /**
     * The largest sample that still fits after the TV's volume, as a factor of full scale: what
     * the app's limiters bend towards. 1 when the TV takes nothing away.
     */
    @Volatile
    var ceiling = 1f
        private set

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun audio(context: Context) = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    /** What was asked for, in decibels. */
    fun asked(context: Context) = prefs(context).getInt(KEY, 0)

    /** How far the TV's own volume holds the sound down right now, in whole decibels, 0 or more. */
    fun held(context: Context): Int {
        if (Build.VERSION.SDK_INT < 28) return 0
        val manager = audio(context)
        if (manager.isVolumeFixed) return 0
        val index = manager.getStreamVolume(AudioManager.STREAM_MUSIC)
        val db = runCatching {
            manager.getStreamVolumeDb(AudioManager.STREAM_MUSIC, index, outputType(context))
        }.getOrDefault(0f)
        return if (db.isNaN() || db >= 0f) 0 else (-db).roundToInt().coerceAtMost(100)
    }

    /** The most that may be added now: what the TV took away, in steps, so the sum never passes full level. */
    fun room(context: Context): Int = (held(context) / STEP_DB * STEP_DB).coerceAtMost(MAX_DB)

    /** What is added now, in decibels. */
    fun now(context: Context): Int = asked(context).coerceIn(0, room(context))

    /** The level the song leaves the TV at, against full level: 0 or less. */
    fun level(context: Context): Int = now(context) - held(context)

    fun set(context: Context, db: Int) {
        prefs(context).edit().putInt(KEY, db.coerceIn(0, room(context))).apply()
        apply(context)
    }

    /** Works [gain] and [ceiling] out again. Call after the TV's volume or the choice changed, and when a song starts. */
    fun apply(context: Context) {
        ceiling = factor(held(context))
        gain = factor(now(context))
    }

    private fun factor(db: Int) = 10f.pow(db / 20f)

    /** Where the song goes: the output picked in the panel, else what the TV prefers when one is plugged in. */
    private fun outputType(context: Context): Int {
        Mic.chosenOutput(context)?.let { return it.type }
        val outputs = audio(context).getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        for (type in PREFERRED) if (outputs.any { it.type == type }) return type
        return AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
    }

    private val PREFERRED = intArrayOf(
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_USB_DEVICE,
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    )
}
