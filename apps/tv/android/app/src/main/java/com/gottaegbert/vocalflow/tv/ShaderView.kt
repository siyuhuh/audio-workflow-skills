package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.os.SystemClock
import android.util.AttributeSet
import android.util.Log
import android.view.TextureView
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.exp
import kotlin.math.max

/**
 * The stage's moving backgrounds: one fragment shader over the whole view, played by the music.
 * The shaders are the files in assets/stage, the same ones VocalFlow Studio uses. They are drawn at
 * half the view's size and 30 frames a second, which a television's graphics chip can keep up with.
 *
 * A TextureView, not a SurfaceView, so the stage can fade over the video like any other view.
 */
class ShaderView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) :
    TextureView(context, attrs), TextureView.SurfaceTextureListener {

    /** Which of [STYLES] to draw, or null to draw nothing and rest. */
    @Volatile
    var style: String? = null

    /** How far the song has got, 0 to 1. */
    @Volatile
    var fraction = 0f

    private val target = FloatArray(BANDS)
    private var painter: Painter? = null

    init {
        surfaceTextureListener = this
        isOpaque = true
    }

    /** The levels of [Spectrum.BANDS] bands to move towards, or null when nothing is sounding. */
    fun levels(values: FloatArray?) {
        synchronized(target) {
            if (values == null) {
                target.fill(0f)
            } else {
                val each = values.size / BANDS
                for (i in 0 until BANDS) {
                    var top = 0f
                    for (k in 0 until each) top = max(top, values[i * each + k])
                    target[i] = top
                }
            }
        }
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        val w = (width / 2).coerceAtLeast(2)
        val h = (height / 2).coerceAtLeast(2)
        surface.setDefaultBufferSize(w, h)
        painter = Painter(surface, w, h).also { it.start() }
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {}

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        painter?.let {
            it.running = false
            it.interrupt()
            runCatching { it.join(800) }
        }
        painter = null
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}

    private inner class Painter(private val surface: SurfaceTexture, private val w: Int, private val h: Int) : Thread("stage-shader") {
        @Volatile
        var running = true

        private val shown = FloatArray(BANDS)
        private val programs = HashMap<String, Int>()
        private val broken = HashSet<String>()
        private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
        private var context: EGLContext = EGL14.EGL_NO_CONTEXT
        private var window: EGLSurface = EGL14.EGL_NO_SURFACE
        private var clock = 40f
        private var level = 0f

        override fun run() {
            try {
                if (!open()) return
                var last = SystemClock.uptimeMillis()
                while (running) {
                    val started = SystemClock.uptimeMillis()
                    val name = style
                    if (name != null && isShown) {
                        draw(name, ((started - last).coerceIn(1, 200)) / 1000f)
                        EGL14.eglSwapBuffers(display, window)
                    }
                    last = started
                    val spent = SystemClock.uptimeMillis() - started
                    sleep((if (name == null) IDLE_MS else FRAME_MS - spent).coerceAtLeast(4))
                }
            } catch (e: InterruptedException) {
                // The view is going away.
            } catch (e: RuntimeException) {
                Log.w(TAG, "stage shader stopped", e)
            } finally {
                close()
            }
        }

        private fun open(): Boolean {
            display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            val version = IntArray(2)
            if (!EGL14.eglInitialize(display, version, 0, version, 1)) return false
            val wanted = intArrayOf(
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
                EGL14.EGL_NONE,
            )
            val configs = arrayOfNulls<EGLConfig>(1)
            val count = IntArray(1)
            if (!EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, count, 0) || count[0] == 0) return false
            context = EGL14.eglCreateContext(
                display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0,
            )
            window = EGL14.eglCreateWindowSurface(display, configs[0], surface, intArrayOf(EGL14.EGL_NONE), 0)
            if (context == EGL14.EGL_NO_CONTEXT || window == EGL14.EGL_NO_SURFACE) return false
            if (!EGL14.eglMakeCurrent(display, window, window, context)) return false
            // One triangle that covers the view.
            val corners = ByteBuffer.allocateDirect(24).order(ByteOrder.nativeOrder()).asFloatBuffer()
            corners.put(floatArrayOf(-1f, -1f, 3f, -1f, -1f, 3f)).position(0)
            GLES20.glEnableVertexAttribArray(0)
            GLES20.glVertexAttribPointer(0, 2, GLES20.GL_FLOAT, false, 0, corners)
            GLES20.glViewport(0, 0, w, h)
            return true
        }

        private fun close() {
            if (display == EGL14.EGL_NO_DISPLAY) return
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            if (window != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, window)
            if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
            EGL14.eglTerminate(display)
            display = EGL14.EGL_NO_DISPLAY
        }

        private fun draw(name: String, seconds: Float) {
            val program = programs[name] ?: build(name) ?: run {
                GLES20.glClearColor(0.047f, 0.063f, 0.051f, 1f)
                GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
                return
            }
            // Rise fast, fall slowly, at the same pace whatever the frame rate.
            val frames = seconds * 60f
            val rise = 1f - exp(-0.9f * frames)
            val fall = 1f - exp(-0.14f * frames)
            var sum = 0f
            synchronized(target) {
                for (i in 0 until BANDS) {
                    shown[i] += (target[i] - shown[i]) * if (target[i] > shown[i]) rise else fall
                    sum += shown[i]
                }
            }
            level += (sum / BANDS - level) * (1f - exp(-0.3f * frames))
            // Louder music moves everything faster. Wrapped, so the numbers stay small enough for the chip.
            clock = (clock + seconds * (0.5f + 2.2f * level)) % 3600f
            GLES20.glUseProgram(program)
            GLES20.glUniform2f(GLES20.glGetUniformLocation(program, "u_res"), w.toFloat(), h.toFloat())
            GLES20.glUniform1f(GLES20.glGetUniformLocation(program, "u_time"), clock)
            GLES20.glUniform1fv(GLES20.glGetUniformLocation(program, "u_bands"), BANDS, shown, 0)
            GLES20.glUniform1f(GLES20.glGetUniformLocation(program, "u_bass"), max(shown[1], max(shown[2], shown[3])))
            GLES20.glUniform1f(GLES20.glGetUniformLocation(program, "u_level"), level)
            GLES20.glUniform1f(GLES20.glGetUniformLocation(program, "u_progress"), fraction.coerceIn(0f, 1f))
            GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, 3)
        }

        /** Compiles the shader called [name], or returns null (once logged) when the chip refuses it. */
        private fun build(name: String): Int? {
            if (name in broken) return null
            val source = runCatching {
                context().assets.open("stage/common.glsl").bufferedReader().use { it.readText() } +
                    context().assets.open("stage/$name.glsl").bufferedReader().use { it.readText() }
            }.getOrNull()
            val vertex = compile(GLES20.GL_VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }")
            val fragment = source?.let { compile(GLES20.GL_FRAGMENT_SHADER, it) }
            if (vertex == null || fragment == null) {
                broken += name
                return null
            }
            val program = GLES20.glCreateProgram()
            GLES20.glAttachShader(program, vertex)
            GLES20.glAttachShader(program, fragment)
            GLES20.glBindAttribLocation(program, 0, "a")
            GLES20.glLinkProgram(program)
            val linked = IntArray(1)
            GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0)
            if (linked[0] == 0) {
                Log.w(TAG, "shader $name: ${GLES20.glGetProgramInfoLog(program)}")
                broken += name
                return null
            }
            programs[name] = program
            return program
        }

        private fun compile(type: Int, source: String): Int? {
            val shader = GLES20.glCreateShader(type)
            GLES20.glShaderSource(shader, source)
            GLES20.glCompileShader(shader)
            val compiled = IntArray(1)
            GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, compiled, 0)
            if (compiled[0] != 0) return shader
            Log.w(TAG, "shader: ${GLES20.glGetShaderInfoLog(shader)}")
            return null
        }

        private fun context() = this@ShaderView.context
    }

    companion object {
        /** The shaders in assets/stage, in the order the menu offers them. */
        val STYLES = arrayOf("contour", "rings", "flow")
        private const val BANDS = 16
        private const val FRAME_MS = 33L
        private const val IDLE_MS = 250L
        private const val TAG = "VocalFlowTV"
    }
}
