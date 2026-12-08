package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.util.AttributeSet
import android.view.View
import kotlin.math.ceil
import kotlin.math.max

/**
 * The karaoke lines over the picture: the line being sung, large, with the next one under it.
 * The sung part fills left to right: by measured word timing where the song has it, otherwise by
 * an even spread over the line (see [Api]). Before a line that follows a long gap, dots count the
 * last three seconds down.
 */
class LyricView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var lines: List<LyricLine> = emptyList()

    /** Playback position with the user's lyric offset already applied. */
    var positionMs: Long = 0

    private val upcomingColor = 0xFFF4F6EE.toInt()
    private val nextColor = 0xB3F4F6EE.toInt()
    private val sungColor = context.getColor(R.color.accent)

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    private val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = fill.typeface
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        color = 0xE6000000.toInt()
    }
    private val scrim = Paint()
    private val topScrim = Paint()
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = sungColor }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        scrim.shader = LinearGradient(
            0f, h * 0.55f, 0f, h.toFloat(), Color.TRANSPARENT, 0xCC000000.toInt(), Shader.TileMode.CLAMP,
        )
        // Keeps the title and track label readable over a bright picture.
        topScrim.shader = LinearGradient(
            0f, 0f, 0f, h * 0.16f, 0x99000000.toInt(), Color.TRANSPARENT, Shader.TileMode.CLAMP,
        )
    }

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat()
        canvas.drawRect(0f, h * 0.55f, width.toFloat(), h, scrim)
        canvas.drawRect(0f, 0f, width.toFloat(), h * 0.16f, topScrim)
        if (lines.isEmpty()) return

        val pos = positionMs
        val index = indexAt(pos)
        val current = lines.getOrNull(index)
        val next = lines.getOrNull(index + 1)
        val mainSize = h * 0.078f
        val mainBaseline = h * 0.80f
        val subSize = h * 0.05f
        val subBaseline = h * 0.905f

        val stillSinging = current != null &&
            (pos <= current.endMs + LINGER_MS || (next != null && next.startMs - current.endMs <= SHORT_GAP_MS))
        if (current != null && stillSinging) {
            drawLine(canvas, current, mainSize, mainBaseline, pos, active = true)
            if (next != null) drawPlain(canvas, next.text, subSize, subBaseline, nextColor)
            return
        }
        if (next == null) return
        val wait = next.startMs - pos
        if (wait > LEAD_IN_MS) return
        val left = drawLine(canvas, next, mainSize, mainBaseline, pos, active = false)
        val gap = next.startMs - (current?.endMs ?: 0)
        if (gap >= COUNTDOWN_GAP_MS && wait in 1..COUNTDOWN_MS) {
            val count = ceil(wait / 1000.0).toInt()
            val radius = mainSize * 0.13f
            val y = mainBaseline - fill.textSize * 1.35f
            for (i in 0 until count) canvas.drawCircle(left + radius + i * radius * 3.4f, y, radius, dot)
        }
        lines.getOrNull(index + 2)?.let { drawPlain(canvas, it.text, subSize, subBaseline, nextColor) }
    }

    /** The last line that has started by [pos], or -1. */
    private fun indexAt(pos: Long): Int {
        var low = 0
        var high = lines.size - 1
        var found = -1
        while (low <= high) {
            val mid = (low + high) ushr 1
            if (lines[mid].startMs <= pos) {
                found = mid
                low = mid + 1
            } else {
                high = mid - 1
            }
        }
        return found
    }

    /** Sets both paints to [size], shrunk so [text] fits the width, and returns the text's left edge. */
    private fun fit(text: String, size: Float): Float {
        fill.textSize = size
        val limit = width * 0.9f
        var textWidth = fill.measureText(text)
        if (textWidth > limit) {
            fill.textSize = size * max(0.45f, limit / textWidth)
            textWidth = fill.measureText(text)
        }
        outline.textSize = fill.textSize
        outline.strokeWidth = fill.textSize * 0.14f
        return (width - textWidth) / 2f
    }

    private fun drawPlain(canvas: Canvas, text: String, size: Float, baseline: Float, color: Int) {
        val x = fit(text, size)
        canvas.drawText(text, x, baseline, outline)
        fill.color = color
        canvas.drawText(text, x, baseline, fill)
    }

    /** Draws a main line and returns its left edge. An [active] line shows how far it has been sung. */
    private fun drawLine(canvas: Canvas, line: LyricLine, size: Float, baseline: Float, pos: Long, active: Boolean): Float {
        val text = line.text
        val x = fit(text, size)
        canvas.drawText(text, x, baseline, outline)
        fill.color = upcomingColor
        canvas.drawText(text, x, baseline, fill)
        if (!active) return x
        val sung = if (line.words == null) fill.measureText(text) else sungWidth(line, line.words, pos)
        if (sung > 0f) {
            canvas.save()
            canvas.clipRect(x, baseline - fill.textSize * 1.4f, x + sung, baseline + fill.textSize * 0.6f)
            fill.color = sungColor
            canvas.drawText(text, x, baseline, fill)
            canvas.restore()
        }
        return x
    }

    private fun sungWidth(line: LyricLine, words: List<LyricWord>, pos: Long): Float {
        var sung = 0f
        for (word in words) {
            if (pos < word.startMs) break
            val end = fill.measureText(line.text, 0, word.charEnd)
            if (pos >= word.endMs) {
                sung = end
                continue
            }
            val start = fill.measureText(line.text, 0, word.charStart)
            val span = (word.endMs - word.startMs).coerceAtLeast(1)
            return start + (end - start) * (pos - word.startMs) / span
        }
        return sung
    }

    private companion object {
        const val LINGER_MS = 800L
        const val SHORT_GAP_MS = 2500L
        const val LEAD_IN_MS = 6000L
        const val COUNTDOWN_GAP_MS = 5000L
        const val COUNTDOWN_MS = 3000L
    }
}
