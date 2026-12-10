package com.gottaegbert.vocalflow.tv

/**
 * What changed in the phone queue since it was last read, for the notices the stage shows during
 * a song: someone asked for a song, the Mac began to make one that had been waiting its turn, a
 * song the Mac was making is ready, or it failed. The first read only remembers the queue, so a
 * screen that has just opened announces nothing old.
 */
class RoomNotes {
    enum class Kind { ASKED, ASKED_READY, STARTED, READY, FAILED }

    class Note(val kind: Kind, val item: RoomItem)

    private var known: Map<String, State>? = null

    /** When each request was first seen, to tell one that waited its turn from one begun at once. */
    private var seen: Map<String, Long> = emptyMap()

    fun read(queue: List<RoomItem>, nowMs: Long = System.currentTimeMillis()): List<Note> {
        val before = known
        val first = seen
        val now = queue.associate { it.id to stateOf(it) }
        known = now  // a request that has left the queue is forgotten
        seen = queue.associate { it.id to (first[it.id] ?: nowMs) }
        if (before == null) return emptyList()
        return queue.mapNotNull { item ->
            val was = before[item.id]
            val state = now.getValue(item.id)
            val waiting = state == State.QUEUED || state == State.RUNNING
            when {
                was == null && state == State.READY -> Note(Kind.ASKED_READY, item)
                was == null && waiting -> Note(Kind.ASKED, item)
                // Said only for a request that stood in line: one begun the moment it was asked
                // for has just been announced.
                was == State.QUEUED && state == State.RUNNING && nowMs - (first[item.id] ?: nowMs) >= STOOD_IN_LINE_MS ->
                    Note(Kind.STARTED, item)
                (was == State.QUEUED || was == State.RUNNING) && state == State.READY -> Note(Kind.READY, item)
                was != null && was != State.FAILED && state == State.FAILED -> Note(Kind.FAILED, item)
                else -> null
            }
        }
    }

    private enum class State { QUEUED, RUNNING, READY, FAILED }

    private fun stateOf(item: RoomItem) = when {
        item.songId != null -> State.READY
        item.status == "queued" -> State.QUEUED
        item.status == "running" -> State.RUNNING
        else -> State.FAILED  // failed, cancelled, or made but not found in the library
    }

    companion object {
        private const val STOOD_IN_LINE_MS = 5_000L

        /** The request the Mac is making now. */
        fun making(queue: List<RoomItem>): RoomItem? = queue.firstOrNull { it.songId == null && it.status == "running" }

        /** [seconds] as the minutes a notice names, rounded up: a promise is better kept early than late. */
        fun minutes(seconds: Int): Int = ((seconds + 59) / 60).coerceAtLeast(1)

        /**
         * How much longer a song that has been made for [ran] seconds should take when one usually
         * takes [usual]: minutes when it is more than half a minute, 0 for "any moment now", and -1
         * when it is well past the usual time and nothing can be promised (or nothing is known).
         */
        fun minutesLeft(usual: Int, ran: Int): Int {
            if (usual <= 0 || ran < 0) return -1
            val left = usual - ran
            return when {
                left > 30 -> minutes(left)
                left > -60 -> 0
                else -> -1
            }
        }

        /** The request the TV sings after this song: the first one that is ready. */
        fun nextUp(queue: List<RoomItem>): RoomItem? = queue.firstOrNull { it.songId != null }

        /** How many requests the Mac is still making. */
        fun waiting(queue: List<RoomItem>): Int = queue.count { it.songId == null && (it.status == "queued" || it.status == "running") }

        /**
         * A title short enough for one line of a notice. Video titles run long; the name inside
         * 《》 or 「」 is the song, and without one the title is cut.
         */
        fun brief(title: String, most: Int = 22): String {
            val named = Regex("[《「]([^》」]{1,$most})[》」]").find(title)?.groupValues?.get(1)?.trim()
            if (!named.isNullOrEmpty()) return named
            val plain = title.trim()
            return if (plain.length <= most) plain else plain.take(most - 1).trimEnd() + "…"
        }
    }
}
