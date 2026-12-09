package com.gottaegbert.vocalflow.tv

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ComposeShader
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Rect
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.AttributeSet
import android.util.LruCache
import android.view.KeyEvent
import android.view.View
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.min

/** A record's cover, cut square, and the colour and text colour of its front edge. */
class PileCover(val picture: Bitmap?, val tint: Int, val ink: Int) {
    /** The cover with its shade already in it, for the top and for the underside: one pass a side, not two. */
    internal var top: Paint? = null
    internal var under: Paint? = null
}

/**
 * The library as a pile of records in perspective, the same picture as Studio's Home. Every record
 * lies flat: its cover on top and underneath, its title on the front edge in the cover's colour.
 * The eye is at a fixed height, so records above it show their underside and records below it
 * their top. Up and down move through the pile; the chosen record slides out towards the viewer;
 * confirm sings it.
 *
 * Everything is drawn on this one view's canvas, a handful of textured quads, and only while the
 * pile moves. No view is rotated and nothing is clipped per frame.
 */
class PileView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    var songs: List<Song> = emptyList()
        set(value) {
            val chosen = field.getOrNull(selected)?.id
            field = value
            titles.clear()
            selected = value.indexOfFirst { it.id == chosen }.takeIf { it >= 0 } ?: selected.coerceIn(0, maxOf(0, value.lastIndex))
            animator?.cancel()
            position = selected.toFloat()
            invalidate()
        }

    var onPick: ((Song) -> Unit)? = null

    /** Called with a song's id when its record comes near the screen and has no cover; answer with [setCover]. */
    var onWantCover: ((String) -> Unit)? = null

    private val asked = HashSet<String>()
    private val covers = object : LruCache<String, PileCover>(48) {
        override fun entryRemoved(evicted: Boolean, key: String, oldValue: PileCover, newValue: PileCover?) {
            // A cover that fell out is asked for again when its record comes back.
            if (evicted) asked.remove(key)
        }
    }
    private val titles = HashMap<String, CharSequence>()
    private var titleWidth = 0f

    private var selected = 0
    private var position = 0f
    private var animator: ValueAnimator? = null

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)

    // The far part of a cover lies under the record above it; the underside is in its own shade.
    private val topGradient = LinearGradient(
        0f, 0f, 0f, 1f,
        intArrayOf(0x9E000000.toInt(), 0x2E000000, 0x00000000), floatArrayOf(0f, 0.58f, 0.84f), Shader.TileMode.CLAMP,
    )
    private val underGradient = LinearGradient(
        0f, 0f, 0f, 1f,
        intArrayOf(0x33000000, 0x57000000, 0xB3000000.toInt()), floatArrayOf(0f, 0.4f, 1f), Shader.TileMode.CLAMP,
    )
    private val topShade = Paint().apply { shader = topGradient }
    private val underShade = Paint().apply { shader = underGradient }
    private val sheen = Paint().apply {
        shader = LinearGradient(
            0f, 0f, 0f, 1f,
            intArrayOf(0x29FFFFFF, 0x00FFFFFF, 0x33000000), floatArrayOf(0f, 0.34f, 1f), Shader.TileMode.CLAMP,
        )
    }
    private val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.DEFAULT_BOLD }
    private val notePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.RIGHT }
    private val matrix = Matrix()
    private val unit = floatArrayOf(0f, 0f, 1f, 0f, 1f, 1f, 0f, 1f)
    private val quad = FloatArray(8)
    private val order = ArrayList<Int>()

    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    fun setCover(songId: String, cover: PileCover) {
        covers.put(songId, cover)
        invalidate()
    }

    /** Forgets every cover, for when the library comes from another computer. */
    fun clearCovers() {
        covers.evictAll()
        asked.clear()
        invalidate()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_DOWN -> return move(1, event.repeatCount > 0)
            KeyEvent.KEYCODE_DPAD_UP -> return move(-1, event.repeatCount > 0)
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                if (event.repeatCount == 0) songs.getOrNull(selected)?.let { onPick?.invoke(it) }
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun move(by: Int, held: Boolean): Boolean {
        val target = (selected + by).coerceIn(0, maxOf(0, songs.lastIndex))
        if (target == selected) return true
        selected = target
        animator?.cancel()
        animator = ValueAnimator.ofFloat(position, target.toFloat()).apply {
            duration = if (held) 110L else 260L
            interpolator = DecelerateInterpolator(1.6f)
            addUpdateListener {
                position = it.animatedValue as Float
                invalidate()
            }
            start()
        }
        return true
    }

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
        invalidate()
    }

    override fun onDetachedFromWindow() {
        animator?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        titles.clear()
    }

    override fun onDraw(canvas: Canvas) {
        if (songs.isEmpty() || width == 0 || height == 0) return
        val w = width.toFloat()
        val h = height.toFloat()
        val side = min(w * 0.6f, h * 0.92f)
        val edge = side * 0.064f
        val pitch = side * 0.155f
        val distance = side * 2.4f
        val centre = w / 2f
        val eye = h * 0.2f
        // Where the chosen record lies: a little below the eye, so its cover shows.
        val rest = eye + pitch * 1.7f
        val focused = hasFocus()

        val first = maxOf(0, floor(position - (rest + pitch) / pitch).toInt() - 1)
        val last = minOf(songs.lastIndex, ceil(position + (h - rest) / pitch).toInt())
        // Painted from the records farthest from the eye towards it: a record nearer the eye lies
        // over the far part of its neighbour.
        order.clear()
        for (index in first..last) order.add(index)
        order.sortByDescending { abs(rest + (it - position) * pitch - eye) }

        for (index in order) {
            val song = songs[index]
            val cover = covers.get(song.id)
            if (cover == null && asked.add(song.id)) onWantCover?.invoke(song.id)
            val tint = cover?.tint ?: PLAIN_RECORD
            val ink = cover?.ink ?: 0xFFF2F4F1.toInt()

            val away = abs(index - position)
            val pull = if (focused) (1f - away).coerceIn(0f, 1f) else 0f
            val y = rest + (index - position) * pitch
            val near = side / 2f + pull * side * 0.16f
            val far = near - side
            val nearScale = distance / (distance - near)
            val farScale = distance / (distance - far)
            val top = y - edge / 2f
            val bottom = y + edge / 2f
            val nearLeft = centre - side / 2f * nearScale
            val nearRight = centre + side / 2f * nearScale
            val farLeft = centre - side / 2f * farScale
            val farRight = centre + side / 2f * farScale

            if (top > eye) {
                // Seen from above: the cover, its lower edge towards the viewer.
                val farY = eye + (top - eye) * farScale
                val nearY = eye + (top - eye) * nearScale
                face(canvas, cover, tint, true, farLeft, farY, farRight, farY, nearRight, nearY, nearLeft, nearY)
            } else if (bottom < eye) {
                // Seen from below: the cover again, its upper edge towards the viewer.
                val farY = eye + (bottom - eye) * farScale
                val nearY = eye + (bottom - eye) * nearScale
                face(canvas, cover, tint, false, nearLeft, nearY, nearRight, nearY, farRight, farY, farLeft, farY)
            }

            val spineTop = eye + (top - eye) * nearScale
            val spineBottom = eye + (bottom - eye) * nearScale
            if (spineBottom < 0f || spineTop > h) continue
            fill.color = tint
            canvas.drawRect(nearLeft, spineTop, nearRight, spineBottom, fill)
            canvas.save()
            canvas.translate(nearLeft, spineTop)
            canvas.scale(nearRight - nearLeft, spineBottom - spineTop)
            canvas.drawRect(0f, 0f, 1f, 1f, sheen)
            canvas.restore()

            val spine = spineBottom - spineTop
            val inset = spine * 0.52f
            val alpha = if (focused) (150 + 105 * pull).toInt() else 225
            titlePaint.textSize = spine * 0.5f
            titlePaint.color = ink
            titlePaint.alpha = alpha
            notePaint.textSize = spine * 0.4f
            notePaint.color = ink
            notePaint.alpha = alpha * 7 / 10
            val note = note(song)
            val noteWidth = notePaint.measureText(note)
            val room = (nearRight - nearLeft) - inset * 3f - noteWidth
            val baseline = (spineTop + spineBottom) / 2f - (titlePaint.ascent() + titlePaint.descent()) / 2f
            // The title is cut to fit once, at the size it has in the pile; the chosen record is a
            // little larger and has the more room.
            val shown = if (pull > 0f) {
                TextUtils.ellipsize(song.title, titlePaint, room, TextUtils.TruncateAt.END)
            } else {
                if (titleWidth != room) {
                    titles.clear()
                    titleWidth = room
                }
                titles.getOrPut(song.id) { TextUtils.ellipsize(song.title, titlePaint, room, TextUtils.TruncateAt.END) }
            }
            canvas.drawText(shown, 0, shown.length, nearLeft + inset, baseline, titlePaint)
            canvas.drawText(
                note, nearRight - inset,
                (spineTop + spineBottom) / 2f - (notePaint.ascent() + notePaint.descent()) / 2f, notePaint,
            )
            if (focused && pull < 1f) {
                // The records not chosen stand back.
                fill.color = Color.argb((70 * (1f - pull)).toInt(), 0, 0, 0)
                canvas.drawRect(nearLeft, spineTop, nearRight, spineBottom, fill)
            }
        }
    }

    /**
     * One side of a record: the shaded picture (or the plain colour, then the shade) stretched over
     * four corners. The first corner is the picture's upper left, going clockwise.
     */
    private fun face(
        canvas: Canvas, cover: PileCover?, tint: Int, top: Boolean,
        x0: Float, y0: Float, x1: Float, y1: Float, x2: Float, y2: Float, x3: Float, y3: Float,
    ) {
        quad[0] = x0; quad[1] = y0; quad[2] = x1; quad[3] = y1
        quad[4] = x2; quad[5] = y2; quad[6] = x3; quad[7] = y3
        if (!matrix.setPolyToPoly(unit, 0, quad, 0, 4)) return
        canvas.save()
        canvas.concat(matrix)
        val picture = cover?.picture
        if (cover != null && picture != null) {
            canvas.drawRect(0f, 0f, 1f, 1f, shaded(cover, picture, top))
        } else {
            fill.color = tint
            canvas.drawRect(0f, 0f, 1f, 1f, fill)
            canvas.drawRect(0f, 0f, 1f, 1f, if (top) topShade else underShade)
        }
        canvas.restore()
    }

    private fun shaded(cover: PileCover, picture: Bitmap, top: Boolean): Paint {
        (if (top) cover.top else cover.under)?.let { return it }
        val stretched = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply { setScale(1f / picture.width, 1f / picture.height) })
        }
        val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG).apply {
            shader = ComposeShader(stretched, if (top) topGradient else underGradient, PorterDuff.Mode.SRC_OVER)
        }
        if (top) cover.top = paint else cover.under = paint
        return paint
    }

    private fun note(song: Song): String {
        val length = clock((song.durationSec * 1000).toLong())
        return when {
            !song.hasBacking -> "${context.getString(R.string.tag_no_backing)}　$length"
            !song.hasLyrics -> "${context.getString(R.string.tag_no_lyrics)}　$length"
            else -> length
        }
    }
}
