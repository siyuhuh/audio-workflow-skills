package com.gottaegbert.vocalflow.tv

import android.app.Activity
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The menu on the stage, opened with the remote's menu key: everything about the song on screen
 * that has no key of its own. Each row has a value and reacts to the arrow keys (a step of -1 or 1)
 * or the confirm key (a step of 0).
 */
class StageMenu(private val activity: Activity, private val root: View, private val rows: List<Row>) {
    /** A row with a [remote] name is also offered to the phones, which step it by -1 or 1. */
    class Row(
        val label: String, val hint: String? = null, val value: () -> String, val remote: String? = null,
        val change: (step: Int) -> Unit,
    )

    private val hint: TextView = root.findViewById(R.id.menuHint)
    private val lines = ArrayList<View>()
    private val values = ArrayList<TextView>()
    private var selected = 0

    val open: Boolean get() = root.visibility == View.VISIBLE

    init {
        val list: LinearLayout = root.findViewById(R.id.menuRows)
        val pad = (activity.resources.displayMetrics.density * 18).toInt()
        for (row in rows) {
            val line = LinearLayout(activity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(pad, pad * 4 / 10, pad, pad * 4 / 10)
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
            lines += line
            values += value
        }
    }

    fun show() {
        root.visibility = View.VISIBLE
        render()
    }

    fun hide() {
        root.visibility = View.GONE
    }

    fun render() {
        for (i in rows.indices) {
            lines[i].setBackgroundColor(if (i == selected) activity.getColor(R.color.row_focused) else 0)
            values[i].text = rows[i].value()
        }
        hint.text = rows[selected].hint ?: "▲▼ 选择　◀▶ 调整　确认 切换　菜单键 关闭"
    }

    /** True when the key was the menu's. */
    fun key(keyCode: Int, first: Boolean): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_MENU -> if (first) hide()
            KeyEvent.KEYCODE_DPAD_UP -> selected = (selected - 1).coerceAtLeast(0)
            KeyEvent.KEYCODE_DPAD_DOWN -> selected = (selected + 1).coerceAtMost(rows.size - 1)
            KeyEvent.KEYCODE_DPAD_LEFT -> rows[selected].change(-1)
            KeyEvent.KEYCODE_DPAD_RIGHT -> rows[selected].change(1)
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER ->
                if (first) rows[selected].change(0)
            else -> return false
        }
        if (open) render()
        return true
    }
}
