package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.SystemClock
import android.text.TextPaint
import android.text.TextUtils
import android.util.AttributeSet
import android.view.View
import kotlin.math.exp
import kotlin.math.max

/**
 * The stage when there is no picture: the song's name over VocalFlow's barcode tuner, played by the
 * music. Each tick is a band of the sound, bass in the middle and treble towards the edges, and the
 * red needle is the place in the song. While the song or its MV is still on the way, a pulse runs
 * along the ticks ([searching]). The view sits over the video and is faded away once a picture shows.
 */
class StageView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var title: String = ""
        set(value) {
            field = value
            fitted = null
        }

    /** A short line under the tuner saying what is being waited for, or null. */
    var label: String? = null
    var searching = false

    /** Set while a [ShaderView] behind this view draws the stage: only the words are drawn here. */
    var bare = false
        set(value) {
            field = value
            fitted = null
        }

    /** How far the song has got, 0 to 1. */
    var fraction = 0f

    private val bands = Spectrum.BANDS
    private val target = FloatArray(bands)
    private val shown = FloatArray(bands)
    private var lastFrame = 0L
    private var fitted: CharSequence? = null

    private val ink = context.getColor(R.color.ink)
    private val sage = context.getColor(R.color.sage)
    private val accent = context.getColor(R.color.accent)
    private val dim = context.getColor(R.color.text_dim)
    private val bar = Paint()
    private val rule = Paint().apply { color = context.getColor(R.color.rule) }
    private val needle = Paint().apply { color = context.getColor(R.color.needle) }
    private val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = sage
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = dim
        textAlign = Paint.Align.CENTER
    }

    /** The levels to move towards, or null when nothing is sounding. */
    fun levels(values: FloatArray?) {
        if (values == null) target.fill(0f) else System.arraycopy(values, 0, target, 0, bands)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        fitted = null
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        if (bare) {
            // Higher than over the tuner, to leave the middle to the shader.
            drawTitle(canvas, w, h * 0.72f)
            label?.let {
                labelPaint.textSize = h * 0.03f
                canvas.drawText(it, w / 2, h * 0.205f, labelPaint)
            }
            return
        }
        canvas.drawColor(ink)
        val now = SystemClock.uptimeMillis()
        // Rise fast, fall slowly, at the same pace whatever the frame rate.
        val frames = ((now - lastFrame).coerceIn(1, 100)) / 16.7f
        lastFrame = now
        val rise = 1f - exp(-0.9f * frames)
        val fall = 1f - exp(-0.16f * frames)
        for (i in 0 until bands) {
            shown[i] += (target[i] - shown[i]) * if (target[i] > shown[i]) rise else fall
        }

        drawTitle(canvas, w, h)

        val left = w * FIELD_LEFT
        val fieldWidth = w * (1 - 2 * FIELD_LEFT)
        val middle = h * FIELD_MIDDLE
        val count = bands * 2
        val step = fieldWidth / count
        val tick = max(step * 0.3f, 1f)
        val needleX = left + fieldWidth * fraction.coerceIn(0f, 1f)
        val pulseX = if (searching) left + fieldWidth * glide((now % PULSE_MS) / PULSE_MS.toFloat()) else Float.NaN
        val pulseWidth = fieldWidth * 0.055f
        canvas.drawRect(left, middle - 0.5f, left + fieldWidth, middle + 0.5f, rule)
        for (i in 0 until count) {
            val band = if (i < bands) bands - 1 - i else i - bands
            val x = left + i * step + (step - tick) / 2
            val level = shown[band]
            val rest = h * if ((i - bands) % 5 == 0) 0.024f else 0.012f
            var reach = rest + h * FIELD_REACH * level
            // Sung so far in sage, still to come in grey, as on the strip along the bottom.
            val sung = x < needleX
            var colour = if (sung) sage else dim
            var alpha = (if (sung) 0.6f else 0.38f) + 0.4f * level
            if (searching) {
                val near = (x - pulseX) / pulseWidth
                val lift = exp(-near * near)
                reach += h * 0.07f * lift
                colour = blend(colour, accent, lift)
                alpha = max(alpha, lift)
            }
            bar.color = colour
            bar.alpha = (alpha * 255).toInt()
            canvas.drawRect(x, middle - reach, x + tick, middle + reach, bar)
        }
        val needleReach = h * (FIELD_REACH + 0.045f)
        canvas.drawRect(needleX - tick * 0.5f, middle - needleReach, needleX + tick * 0.5f, middle + needleReach, needle)

        label?.let {
            labelPaint.textSize = h * 0.03f
            canvas.drawText(it, w / 2, middle + needleReach + h * 0.07f, labelPaint)
        }
    }

    private fun drawTitle(canvas: Canvas, w: Float, h: Float) {
        if (title.isEmpty()) return
        val room = w * 0.72f
        val line = fitted ?: run {
            titlePaint.textSize = h * 0.062f
            val wide = titlePaint.measureText(title)
            if (wide > room) titlePaint.textSize *= max(0.62f, room / wide)
            TextUtils.ellipsize(title, titlePaint, room, TextUtils.TruncateAt.END).also { fitted = it }
        }
        canvas.drawText(line, 0, line.length, w / 2, h * 0.215f, titlePaint)
    }

    /** Eases in and out, so the pulse slows at both ends of its run. */
    private fun glide(t: Float): Float = t * t * (3 - 2 * t)

    private fun blend(from: Int, to: Int, amount: Float): Int {
        val a = amount.coerceIn(0f, 1f)
        return Color.rgb(
            (Color.red(from) + (Color.red(to) - Color.red(from)) * a).toInt(),
            (Color.green(from) + (Color.green(to) - Color.green(from)) * a).toInt(),
            (Color.blue(from) + (Color.blue(to) - Color.blue(from)) * a).toInt(),
        )
    }

    private companion object {
        const val FIELD_LEFT = 0.14f
        const val FIELD_MIDDLE = 0.44f
        const val FIELD_REACH = 0.135f
        const val PULSE_MS = 1900L
    }
}
