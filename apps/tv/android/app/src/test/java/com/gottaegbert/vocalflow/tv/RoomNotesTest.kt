package com.gottaegbert.vocalflow.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RoomNotesTest {
    private fun item(id: String, status: String, songId: String? = null, by: String = "") =
        RoomItem(id, "song $id", by, status, songId)

    private fun kinds(notes: List<RoomNotes.Note>) = notes.map { "${it.item.id}:${it.kind}" }

    @Test
    fun `the first read announces nothing`() {
        val notes = RoomNotes()
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "running")))))
    }

    @Test
    fun `a request is announced when asked, when ready and when it fails, each once`() {
        val notes = RoomNotes()
        notes.read(emptyList())
        // From the library: ready the moment it is asked for. A new song: the Mac makes it first.
        assertEquals(
            listOf("a:ASKED_READY", "b:ASKED"),
            kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "queued")))),
        )
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "running")))))
        assertEquals(listOf("b:READY"), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "complete", "B")))))
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("b", "complete", "B")))))
        assertEquals(listOf("c:ASKED"), kinds(notes.read(listOf(item("b", "complete", "B"), item("c", "queued")))))
        assertEquals(listOf("c:FAILED"), kinds(notes.read(listOf(item("b", "complete", "B"), item("c", "failed")))))
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("b", "complete", "B"), item("c", "failed")))))
        // A retry is not a new request, but its result is said again.
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("b", "complete", "B"), item("c", "queued")))))
        assertEquals(listOf("c:READY"), kinds(notes.read(listOf(item("b", "complete", "B"), item("c", "complete", "C")))))
    }

    @Test
    fun `next is the first ready request`() {
        val queue = listOf(item("a", "running"), item("b", "complete", "B"), item("c", "complete", "C"), item("d", "failed"))
        assertEquals("b", RoomNotes.nextUp(queue)?.id)
        assertEquals(1, RoomNotes.waiting(queue))
        assertNull(RoomNotes.nextUp(listOf(item("a", "queued"))))
    }

    @Test
    fun `a long video title is cut to the song's name`() {
        assertEquals("知心爱人", RoomNotes.brief("付笛声、任静经典情歌《知心爱人》，情歌之首，经久不衰！【岭枫音乐】"))
        assertEquals("来生缘 - 刘德华 伴奏", RoomNotes.brief("来生缘 - 刘德华 伴奏"))
        assertEquals("0123456789012345678…", RoomNotes.brief("0123456789012345678901234567890", 20))
    }

    @Test
    fun `a request that stood in line is announced when the Mac begins it`() {
        val notes = RoomNotes()
        notes.read(emptyList(), 0)
        assertEquals(listOf("a:ASKED", "b:ASKED"), kinds(notes.read(listOf(item("a", "queued"), item("b", "queued")), 1_000)))
        // Begun the moment it was asked for: the request itself was just announced.
        assertEquals(emptyList<String>(), kinds(notes.read(listOf(item("a", "running"), item("b", "queued")), 1_200)))
        assertEquals(listOf("a:READY"), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "queued")), 80_000)))
        assertEquals(listOf("b:STARTED"), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "running")), 80_100)))
        assertEquals(listOf("b:READY"), kinds(notes.read(listOf(item("a", "complete", "A"), item("b", "complete", "B")), 160_000)))
    }

    @Test
    fun `how long a song being made still needs`() {
        assertEquals(2, RoomNotes.minutes(90))
        assertEquals(1, RoomNotes.minutes(20))
        assertEquals(2, RoomNotes.minutes(89))
        assertEquals(1, RoomNotes.minutes(60))
        assertEquals(2, RoomNotes.minutesLeft(90, 10))
        assertEquals(1, RoomNotes.minutesLeft(90, 35))
        assertEquals(2, RoomNotes.minutesLeft(200, 100))
        assertEquals(0, RoomNotes.minutesLeft(90, 70))
        assertEquals(0, RoomNotes.minutesLeft(90, 120))
        assertEquals(-1, RoomNotes.minutesLeft(90, 200))
        assertEquals(-1, RoomNotes.minutesLeft(0, 10))
        assertEquals(-1, RoomNotes.minutesLeft(90, -1))
        assertEquals("b", RoomNotes.making(listOf(item("a", "complete", "A"), item("b", "running"), item("c", "queued")))?.id)
    }
}
