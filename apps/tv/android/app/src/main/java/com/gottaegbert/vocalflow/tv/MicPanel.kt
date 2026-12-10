package com.gottaegbert.vocalflow.tv

import android.Manifest
import android.app.Activity
import android.content.Context
import android.media.AudioManager
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.sqrt

/**
 * The microphone and volume panel on the stage, worked with the remote.
 *
 * Volumes first, each on its own: the song, the voice, the reverb and the TV's own volume. Then what
 * the microphone does (off, reverb only, voice and reverb), which input it is read from and which
 * of a sound card's inputs it is on, where the sound comes out, a test of the delay, and a list of
 * every sound device the TV offers.
 * [pause] stops the song for the test and says whether it was playing; [resume] starts it again.
 */
class MicPanel(
    private val activity: Activity,
    private val root: View,
    private val outputChanged: () -> Unit,
    private val songLevelChanged: () -> Unit,
    private val pause: () -> Boolean,
    private val resume: () -> Unit,
) {
    private enum class Row(val label: String) {
        SONG("伴奏音量"), VOICE("人声音量"), AMOUNT("混响量"), TOTAL("总音量"),
        MODE("话筒"), INPUT("话筒输入"), CHANNEL("话筒在声卡的"), OUTPUT("声音从哪里出"),
        LATENCY("测延迟"), DEVICES("设备清单")
    }

    private val status: TextView = root.findViewById(R.id.micStatus)
    private val level: ProgressStrip = root.findViewById(R.id.micLevel)
    private val hint: TextView = root.findViewById(R.id.micHint)
    private val list: LinearLayout = root.findViewById(R.id.micRows)
    private val devices: TextView = root.findViewById(R.id.micDevices)
    private val rows = HashMap<Row, View>()
    private val values = HashMap<Row, TextView>()
    private val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var selected = Row.SONG
    private var note: String? = null
    private var listing = false
    private var ticks = 0

    val open: Boolean get() = root.visibility == View.VISIBLE

    init {
        val pad = (activity.resources.displayMetrics.density * 18).toInt()
        for (row in Row.values()) {
            val line = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(pad, pad / 3, pad, pad / 3)
            }
            line.addView(
                TextView(activity).apply {
                    text = row.label
                    textSize = 13f
                    setTextColor(activity.getColor(R.color.text))
                },
                LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
            )
            val value = TextView(activity).apply {
                textSize = 13f
                maxLines = 1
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
        listing = false
        root.visibility = View.VISIBLE
        Mic.onChange = ::render
        render()
    }

    fun hide() {
        root.visibility = View.GONE
        Mic.onChange = null
    }

    /** Once a frame while open: the input meter, and a few times a second the words under it. */
    fun tick() {
        level.fraction = sqrt(Mic.level)
        if (++ticks % 12 == 0 && Mic.status.state == Mic.State.RUNNING) status.text = statusText()
    }

    /** Off, reverb only, or voice and reverb. */
    private fun mode(): Int = if (!Mic.on(activity)) 0 else if (Mic.dry(activity)) 2 else 1

    private fun statusText(): String {
        val state = Mic.status
        return when (state.state) {
            Mic.State.OFF -> "话筒没开。伴奏音量和总音量不用开话筒也能调。"
            Mic.State.NO_PERMISSION -> "要先允许 VocalFlow TV 使用话筒。"
            Mic.State.NO_INPUT -> "没找到话筒。把声卡用 USB 接到电视。"
            Mic.State.FAILED -> "话筒没打开：${state.detail}"
            Mic.State.RUNNING -> {
                val reading = if (state.routed.isNotEmpty() && state.routed != state.input) "\n系统实际接的是：${state.routed}" else ""
                val inputs = if (state.channels == 2) {
                    "输入 1：${Levels.decibels(Mic.peakOne)}　输入 2：${Levels.decibels(Mic.peakTwo)}　在用${MicChannel.name(state.channel)}"
                } else {
                    "只收到 1 路：${Levels.decibels(Mic.peakOne)}"
                }
                "${state.input}　${state.sampleRate} Hz$reading\n$inputs\n出声：${state.output}" +
                    if (Mic.howling) "\n听到啸叫，混响先压低了" else ""
            }
        }
    }

    fun render() {
        status.text = statusText()
        list.visibility = if (listing) View.GONE else View.VISIBLE
        devices.visibility = if (listing) View.VISIBLE else View.GONE
        if (listing) {
            devices.text = Mic.describe(activity)
            hint.text = "这份清单也发给了 Mac 上的歌曲服务。按确认或返回收起。"
            return
        }
        for (row in Row.values()) {
            rows.getValue(row).setBackgroundColor(if (row == selected) activity.getColor(R.color.row_focused) else 0)
            values.getValue(row).text = valueOf(row)
        }
        hint.text = note ?: hintOf(selected)
    }

    private fun valueOf(row: Row): String = when (row) {
                Row.SONG -> "◀　${Levels.label(Mic.songLevel(activity))}　▶"
                Row.VOICE -> if (mode() == 2) "◀　${Levels.label(Mic.voiceLevel(activity))}　▶" else "声卡旋钮"
                Row.AMOUNT -> "◀　${Mic.amount(activity)} / ${Mic.MAX_AMOUNT}　▶"
                Row.TOTAL -> if (audio.isVolumeFixed) "电视或音箱旋钮" else
                    "◀　${audio.getStreamVolume(AudioManager.STREAM_MUSIC)} / ${audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)}" +
                        "${if (Boost.now(activity) > 0) "　+${Boost.now(activity)} dB" else ""}　▶"
                Row.MODE -> "◀　${MODES[mode()]}　▶"
                Row.INPUT -> Mic.chosenInput(activity)?.let(Mic::inputName) ?: "自动"
                Row.CHANNEL -> MicChannel.name(Mic.channelChoice(activity))
                Row.OUTPUT -> Mic.chosenOutput(activity)?.let(Mic::outputName) ?: "跟随电视"
                Row.LATENCY -> when {
                    Mic.measuring -> "正在测…"
                    Mic.latency(activity) >= 0 -> "约 ${Mic.latency(activity)} 毫秒"
                    else -> "按确认开始"
                }
                Row.DEVICES -> "查看　▶"
    }

    private fun hintOf(row: Row): String = when (row) {
            Row.SONG -> when {
                totalIsLow() -> "伴奏小多半是因为电视把声音压低了 ${-Boost.level(activity)} dB。先把「总音量」往右调，这里留在「原始」。"
                Mic.songLevel(activity) > Levels.UNITY && Boost.level(activity) > -(Mic.songLevel(activity) - Levels.UNITY) * 2 ->
                    "电视音量已经开足，再放大歌曲，响的地方会被压扁、发糊。"
                else -> "只调歌曲本身。伴奏比人声小，先调大「总音量」；还不够再往右加，最多放大 10 dB。"
            }
            Row.VOICE -> if (mode() == 2) "电视放出来的人声有多响。" else
                "现在人声由声卡直接送到音箱，用声卡的旋钮调。选「人声和混响」后这里才管用。"
            Row.AMOUNT -> if (Mic.amount(activity) > Mic.FULL_AMOUNT)
                "加强档：混响更响、尾巴更长。音箱开得大时容易啸叫，听到尖叫声就调回 10 以下。"
            else "混响的多少。越大越响、尾巴越长。10 以上是加强档。"
            Row.TOTAL -> when {
                Boost.now(activity) > 0 ->
                    "电视把声音压低了 ${Boost.held(activity)} dB（接 USB 声卡时电视只让开到这里），App 补回 ${Boost.now(activity)} dB，" +
                        "补在压低之后，不会把歌压扁。现在比满音量低 ${-Boost.level(activity)} dB。"
                totalIsLow() ->
                    "电视现在把声音压低了 ${Boost.held(activity)} dB，伴奏和混响都很小。先把声卡或音箱的旋钮拧小，再往右调：电视不让再高时，App 接着补。"
                else -> "电视的音量：伴奏、人声、混响一起变。"
            }
            Row.MODE -> "声卡开着 Direct（直接监听）时选「只出混响」；话筒只接电视、没有别处出人声时选「人声和混响」。"
            Row.INPUT -> "自动：接了 USB 声卡就用它，否则用电视自己的话筒。"
            Row.CHANNEL -> "话筒插在声卡的第几个输入。自动：Scarlett Solo 4 代用输入 2，别的声卡两个输入一起收。上面能看到每个输入的响度。"
            Row.OUTPUT -> "声卡接音箱时选声卡；音箱接电视时选电视扬声器或耳机孔。"
            Row.LATENCY -> "会暂停歌曲、放几声「嗒」。话筒离音箱近一点，测的是混响比人声晚多少。"
            Row.DEVICES -> "电视认到的全部输入和输出设备，和现在在用的那个。"
    }

    /**
     * The rows a phone may change as well: the four volumes and what the microphone does. Which
     * input, which channel and where the sound comes out are set up at the TV.
     */
    fun remoteRows(): List<StageMenu.Row> = REMOTE.map { (row, name) ->
        StageMenu.Row(row.label, value = { valueOf(row) }, remote = name) { step ->
            change(row, step)
            if (open) render()
        }
    }

    /** True when the key was the panel's. */
    fun key(keyCode: Int, first: Boolean): Boolean {
        if (listing) {
            if (first && keyCode in CLOSE_KEYS + CONFIRM_KEYS) {
                listing = false
                render()
            }
            return true
        }
        val step = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> -1
            KeyEvent.KEYCODE_DPAD_RIGHT -> 1
            else -> 0
        }
        when (keyCode) {
            in CLOSE_KEYS -> if (first) hide()
            KeyEvent.KEYCODE_DPAD_UP -> move(-1)
            KeyEvent.KEYCODE_DPAD_DOWN -> move(1)
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> change(step)
            in CONFIRM_KEYS -> if (first) change(0)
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

    /** The TV's own volume, after what the app adds, is low enough to be why the song and the reverb are quiet. */
    private fun totalIsLow() = !audio.isVolumeFixed && Boost.level(activity) < -20

    /** The next of [count] choices after [at], wrapping round; the confirm key goes forward. */
    private fun next(at: Int, step: Int, count: Int) = (at + (if (step == 0) 1 else step) + count) % count

    /** [step] is -1 or 1 for the arrow keys and 0 for the confirm key. */
    private fun change(step: Int) {
        note = null
        change(selected, step)
        render()
    }

    private fun change(row: Row, step: Int) {
        when (row) {
            Row.SONG -> if (step != 0) {
                Mic.setSongLevel(activity, Mic.songLevel(activity) + step)
                songLevelChanged()
            }
            Row.VOICE -> if (step != 0 && mode() == 2) Mic.setVoiceLevel(activity, Mic.voiceLevel(activity) + step)
            Row.AMOUNT -> if (step != 0) Mic.setAmount(activity, Mic.amount(activity) + step)
            Row.TOTAL -> if (step != 0 && !audio.isVolumeFixed) {
                // A twentieth of the range a press: on this TV the range is 0 to 100, and one at a
                // time nobody gets from 16 to 80.
                val top = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                val stride = (top / 20).coerceAtLeast(1)
                val before = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                if (step < 0 && Boost.now(activity) > 0) {
                    // Down: what the app added goes first.
                    Boost.set(activity, Boost.now(activity) - Boost.STEP_DB)
                } else {
                    val wanted = (before + step * stride).coerceIn(0, top)
                    audio.setStreamVolume(AudioManager.STREAM_MUSIC, wanted, 0)
                    var reached = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                    // The TV refuses a step that passes its limit for a sound card: go as far as it lets.
                    while (step > 0 && reached < wanted) {
                        audio.setStreamVolume(AudioManager.STREAM_MUSIC, reached + 1, 0)
                        val next = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                        if (next <= reached) break
                        reached = next
                    }
                    // Up, and the TV did not move: the app adds the next step itself.
                    if (step > 0 && reached == before && before < top) {
                        Boost.set(activity, Boost.now(activity) + Boost.STEP_DB)
                    } else {
                        Boost.apply(activity)
                    }
                }
            }
            Row.MODE -> {
                val wanted = if (step == 0) next(mode(), 0, MODES.size) else (mode() + step).coerceIn(0, MODES.size - 1)
                if (wanted > 0 && !Mic.permitted(activity)) {
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_REQUEST)
                }
                if (wanted > 0) Mic.setDry(activity, wanted == 2)
                if ((wanted > 0) != Mic.on(activity)) Mic.setOn(activity, wanted > 0)
            }
            Row.INPUT -> {
                val choices = listOf(null) + Mic.inputs(activity)
                val chosen = Mic.chosenInput(activity)
                Mic.setInput(activity, choices[next(choices.indexOfFirst { it?.id == chosen?.id }, step, choices.size)])
            }
            Row.CHANNEL -> {
                val choices = MicChannel.CHOICES
                Mic.setChannel(activity, choices[next(choices.indexOf(Mic.channelChoice(activity)).coerceAtLeast(0), step, choices.size)])
            }
            Row.OUTPUT -> {
                val choices = listOf(null) + Mic.outputs(activity)
                val chosen = Mic.chosenOutput(activity)
                Mic.setOutput(activity, choices[next(choices.indexOfFirst { it?.id == chosen?.id }, step, choices.size)])
                outputChanged()
            }
            Row.LATENCY -> if (step == 0) measure()
            Row.DEVICES -> if (step >= 0) listing = true
        }
    }

    private fun measure() {
        if (Mic.status.state != Mic.State.RUNNING) {
            note = "先把话筒打开。"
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
        private val MODES = arrayOf("关", "只出混响", "人声和混响")
        private val REMOTE = listOf(
            Row.SONG to "song", Row.VOICE to "voice", Row.AMOUNT to "reverb", Row.TOTAL to "total", Row.MODE to "mic",
        )
        private val CLOSE_KEYS = setOf(KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_MENU)
        private val CONFIRM_KEYS = setOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER)
    }
}
