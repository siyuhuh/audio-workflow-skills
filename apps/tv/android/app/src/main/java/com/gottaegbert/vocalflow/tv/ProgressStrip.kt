package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View

/** Song progress as VocalFlow's barcode tuner: a field of ticks with a red needle at the position. */
class ProgressStrip @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var fraction: Float = 0f
        set(value) {
            val clamped = value.coerceIn(0f, 1f)
            if (clamped != field) {
                field = clamped
                invalidate()
            }
        }

    private val played = Paint().apply { color = context.getColor(R.color.sage) }
    private val ahead = Paint().apply { color = 0x40FFFFFF }
    private val needle = Paint().apply { color = context.getColor(R.color.needle) }

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat()
        val step = (h * 0.6f).coerceAtLeast(4f)
        val tick = (step / 3f).coerceAtLeast(1f)
        val needleX = width * fraction
        var x = 0f
        var n = 0
        while (x < width) {
            val top = if (n % 5 == 0) 0f else h * 0.45f
            canvas.drawRect(x, top, x + tick, h, if (x < needleX) played else ahead)
            x += step
            n++
        }
        canvas.drawRect(needleX - tick, 0f, needleX + tick, h, needle)
    }
}
