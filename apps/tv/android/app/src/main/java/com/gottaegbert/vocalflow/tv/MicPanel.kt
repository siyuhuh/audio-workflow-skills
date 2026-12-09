package com.gottaegbert.vocalflow.tv

import android.Manifest
import android.app.Activity
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.sqrt

/**
 * The microphone panel on the stage, worked with the remote: reverb on or off, how much, whether
 * the TV also plays the voice itself, where the sound comes out, and a test of the delay.
 * [pause] stops the song for the test and says whether it was playing; [resume] starts it again.
 */
class MicPanel(
    private val activity: Activity,
    private val root: View,
    private val outputChanged: () -> Unit,
    private val pause: () -> Boolean,
    private val resume: () -> Unit,
) {
    private enum class Row(val label: String) {
        POWER("话筒混响"), AMOUNT("混响量"), DRY("电视输出"), OUTPUT("声音从哪里出"), LATENCY("测延迟")
    }

    private val status: TextView = root.findViewById(R.id.micStatus)
    private val level: ProgressStrip = root.findViewById(R.id.micLevel)
    private val hint: TextView = root.findViewById(R.id.micHint)
    private val rows = HashMap<Row, View>()
    private val values = HashMap<Row, TextView>()
    private var selected = Row.POWER
    private var note: String? = null

    val open: Boolean get() = root.visibility == View.VISIBLE

    init {
        val list: LinearLayout = root.findViewById(R.id.micRows)
        val pad = (activity.resources.displayMetrics.density * 18).toInt()
        for (row in Row.values()) {
            val line = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(pad, pad / 2, pad, pad / 2)
            }
            line.addView(
                TextView(activity).apply {
                    text = row.label
                    textSize = 14f
                    setTextColor(activity.getColor(R.color.text))
                },
                LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
            )
            val value = TextView(activity).apply {
                textSize = 14f
                setTextColor(activity.getColor(R.color.sage))
            }
            line.addView(value)
            list.addView(line, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            rows[row] = line
            values[row] = value
        }
    }

    fun show() {
        note = null
        root.visibility = View.VISIBLE
        Mic.onChange = ::render
        render()
    }

    fun hide() {
        root.visibility = View.GONE
        Mic.onChange = null
    }

    /** Once a frame while open: the input meter. */
    fun tick() {
        level.fraction = sqrt(Mic.level)
    }

    fun render() {
        val state = Mic.status
        status.text = when (state.state) {
            Mic.State.OFF -> "没开。打开后，电视给话筒加混响。"
            Mic.State.NO_PERMISSION -> "要先允许 VocalFlow TV 使用话筒。"
            Mic.State.NO_INPUT -> "没找到话筒。把声卡用 USB 接到电视。"
            Mic.State.FAILED -> "话筒没打开：${state.detail}"
            Mic.State.RUNNING -> "${state.input}　${state.sampleRate} Hz　每块 ${state.block} 帧\n出声：${state.output}" +
                if (Mic.howling) "\n听到啸叫，混响先压低了" else ""
        }
        for (row in Row.values()) {
            rows.getValue(row).setBackgroundColor(if (row == selected) activity.getColor(R.color.row_focused) else 0)
            values.getValue(row).text = when (row) {
                Row.POWER -> if (Mic.on(activity)) "开" else "关"
                Row.AMOUNT -> "◀　${Mic.amount(activity)} / ${Mic.MAX_AMOUNT}　▶"
                Row.DRY -> if (Mic.dry(activity)) "人声和混响" else "只出混响"
                Row.OUTPUT -> Mic.chosenOutput(activity)?.let(Mic::outputName) ?: "跟随电视"
                Row.LATENCY -> when {
                    Mic.measuring -> "正在测…"
                    Mic.latency(activity) >= 0 -> "约 ${Mic.latency(activity)} 毫秒"
                    else -> "按确认开始"
                }
            }
        }
        hint.text = note ?: when (selected) {
            Row.DRY -> "声卡开着直接监听时选「只出混响」；话筒只接电视、没有别处出人声时选「人声和混响」。"
            Row.OUTPUT -> "声卡接音箱时选声卡；音箱接电视时选电视扬声器或耳机孔。"
            Row.LATENCY -> "会暂停歌曲、放几声「嗒」。话筒离音箱近一点，测的是混响比人声晚多少。"
            else -> "▲▼ 选择　◀▶ 调整　确认 开关　菜单键 关闭"
        }
    }

    /** True when the key was the panel's. */
    fun key(keyCode: Int, first: Boolean): Boolean {
        val step = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> -1
            KeyEvent.KEYCODE_DPAD_RIGHT -> 1
            else -> 0
        }
        when (keyCode) {
            KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_MENU -> if (first) hide()
            KeyEvent.KEYCODE_DPAD_UP -> move(-1)
            KeyEvent.KEYCODE_DPAD_DOWN -> move(1)
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> change(step)
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> if (first) change(0)
            else -> return false
        }
        return true
    }

    private fun move(by: Int) {
        val all = Row.values()
        selected = all[(selected.ordinal + by).coerceIn(0, all.size - 1)]
        note = null
        render()
    }

    /** [step] is -1 or 1 for the arrow keys and 0 for the confirm key. */
    private fun change(step: Int) {
        note = null
        when (selected) {
            Row.POWER -> {
                val on = if (step == 0) !Mic.on(activity) else step > 0
                if (on && !Mic.permitted(activity)) {
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_REQUEST)
                }
                if (on != Mic.on(activity)) Mic.setOn(activity, on)
            }
            Row.AMOUNT -> if (step != 0) Mic.setAmount(activity, Mic.amount(activity) + step)
            Row.DRY -> Mic.setDry(activity, !Mic.dry(activity))
            Row.OUTPUT -> {
                val choices = listOf(null) + Mic.outputs(activity)
                val chosen = Mic.chosenOutput(activity)
                val at = choices.indexOfFirst { it?.id == chosen?.id }
                Mic.setOutput(activity, choices[(at + (if (step == 0) 1 else step) + choices.size) % choices.size])
                outputChanged()
            }
            Row.LATENCY -> if (step == 0) measure()
        }
        render()
    }

    private fun measure() {
        if (Mic.status.state != Mic.State.RUNNING) {
            note = "先打开话筒混响。"
            return
        }
        if (Mic.measuring) return
        val wasPlaying = pause()
        Mic.measure(activity) { result ->
            note = when {
                result == null -> "没听到测试声。把话筒靠近音箱、音箱开大一点再试。"
                result <= 45 -> "约 $result 毫秒：很好，混响听起来贴着人声。"
                result <= 90 -> "约 $result 毫秒：可以用，像房间大了一点。"
                else -> "约 $result 毫秒：偏大，混响会像回声。把混响量调小一些。"
            }
            if (wasPlaying) resume()
            if (open) render()
        }
    }

    companion object {
        const val PERMISSION_REQUEST = 41
    }
}
