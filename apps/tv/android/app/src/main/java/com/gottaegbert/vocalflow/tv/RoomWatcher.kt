package com.gottaegbert.vocalflow.tv

import android.os.Handler
import android.os.Looper

/**
 * Keeps one waiting request open to the server while a screen is showing, and hands over, on the
 * main thread, the queue each time it changes and each button a phone presses. The first answer
 * carries the queue as it stands and no buttons.
 */
class RoomWatcher(
    private val base: String,
    private val onRoom: (Room) -> Unit,
    private val onCommand: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var thread: Thread? = null

    fun start() {
        if (thread != null) return
        thread = Thread(::watch, "room-watcher").apply {
            isDaemon = true
            start()
        }
    }

    /** A request already waiting is left to run out; its answer is dropped. */
    fun stop() {
        thread = null
    }

    private fun watch() {
        val mine = Thread.currentThread()
        var version = 0L
        var after = -1L
        while (thread === mine) {
            try {
                val poll = Api.poll(base, version, after, WAIT_SECONDS)
                version = poll.room.version
                after = poll.seq
                main.post {
                    if (thread !== mine) return@post
                    onRoom(poll.room)
                    poll.commands.forEach(onCommand)
                }
            } catch (e: Exception) {
                // The server is away or restarting; ask again shortly.
                Thread.sleep(RETRY_MS)
            }
        }
    }

    companion object {
        /** Buttons a phone can press, as the server names them. */
        const val TOGGLE = "toggle"
        const val ROLE = "role"
        const val RESTART = "restart"
        const val NEXT = "next"
        const val LYRICS = "lyrics"
        const val REWIND = "rewind"
        const val FORWARD = "forward"
        const val KEY_UP = "keyup"
        const val KEY_DOWN = "keydown"
        const val KEY_RESET = "keyreset"
        const val SKIP_INTRO = "intro"

        /** "set:<name>:<step>": one step, -1 or 1, on a volume or a setting the TV offered. */
        const val SET = "set:"

        private const val WAIT_SECONDS = 25
        private const val RETRY_MS = 3000L
    }
}
