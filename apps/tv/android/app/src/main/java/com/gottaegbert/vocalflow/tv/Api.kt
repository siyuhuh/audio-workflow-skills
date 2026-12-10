package com.gottaegbert.vocalflow.tv

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

class Song(
    val id: String,
    val title: String,
    val durationSec: Double,
    val hasOriginal: Boolean,
    val hasBacking: Boolean,
    val hasVideo: Boolean,
    /** No video in the package, but the server can play the MV from where the song came from. */
    val onlineVideo: Boolean,
    val videoCodec: String?,
    val hasLyrics: Boolean,
    val wordTimed: Boolean,
)

/** A sung unit of a line: the characters [charStart, charEnd) of the line's text. */
class LyricWord(val startMs: Long, val endMs: Long, val charStart: Int, val charEnd: Int)

/**
 * [words] drives the sweep across the line. [measured] says whether those words carry timing the
 * pipeline measured, or an even spread over the line worked out here for display only.
 */
class LyricLine(
    val startMs: Long,
    val endMs: Long,
    val text: String,
    val words: List<LyricWord>?,
    val measured: Boolean,
)

/** A song someone asked for from their phone. [songId] is set once it is ready to sing. */
class RoomItem(
    val id: String,
    val title: String,
    val requestedBy: String,
    val status: String,
    val songId: String?,
    /** Seconds the Mac has been making this one when the queue was sent; -1 when it is not being made. */
    val runningFor: Int = -1,
)

/** The song queue. [remoteUrl] is the page a phone opens to ask for songs. */
class Room(
    val version: Long, val remoteUrl: String?, val queue: List<RoomItem>,
    /** How long the Mac usually takes to make a new song, in seconds; 0 when the server does not say. */
    val makeSeconds: Int = 0,
    /** VocalFlow Studio answers on the Mac; without it no new song is made. */
    val studio: Boolean = true,
)

/** What the server hands a waiting TV: the queue, and the buttons pressed on phones since [seq] was last read. */
class TvPoll(val room: Room, val seq: Long, val commands: List<String>)

/** The VocalFlow TV server on the computer. All calls block; use them off the main thread. */
object Api {
    fun get(url: String, timeoutMs: Int = 5000): String {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = timeoutMs
        connection.readTimeout = timeoutMs
        try {
            if (connection.responseCode !in 200..299) throw IOException("HTTP ${connection.responseCode}")
            return connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    private fun post(url: String, body: JSONObject, timeoutMs: Int = 5000) {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = timeoutMs
        connection.readTimeout = timeoutMs
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        try {
            connection.outputStream.use { it.write(body.toString().toByteArray()) }
            if (connection.responseCode !in 200..299) throw IOException("HTTP ${connection.responseCode}")
        } finally {
            connection.disconnect()
        }
    }

    fun room(base: String): Room = room(JSONObject(get("$base/api/room", 6000)))

    /**
     * Waits on the server for up to [waitSec] seconds: it answers as soon as the queue is no longer
     * at [version] or a phone has pressed a button after [after]. An [after] of -1 asks only for
     * where the buttons stand now.
     */
    fun poll(base: String, version: Long, after: Long, waitSec: Int): TvPoll {
        val o = JSONObject(get("$base/api/tv/poll?version=$version&after=$after&wait=$waitSec", (waitSec + 10) * 1000))
        val commands = o.optJSONArray("commands")
        return TvPoll(
            room = room(o.getJSONObject("room")),
            seq = o.getLong("seq"),
            commands = (0 until (commands?.length() ?: 0)).map { commands!!.getString(it) },
        )
    }

    private fun room(o: JSONObject): Room {
        val array = o.optJSONArray("queue")
        val queue = (0 until (array?.length() ?: 0)).map { i ->
            val item = array!!.getJSONObject(i)
            RoomItem(
                id = item.getString("id"),
                title = item.optString("title"),
                requestedBy = item.optString("requestedBy"),
                status = item.optString("status"),
                songId = if (item.isNull("songId")) null else item.getString("songId"),
                runningFor = if (item.isNull("runningFor")) -1 else item.optInt("runningFor", -1),
            )
        }
        return Room(
            o.optLong("version"), if (o.isNull("remoteUrl")) null else o.getString("remoteUrl"), queue,
            o.optInt("makeSeconds", 0),
            o.optBoolean("studio", true),
        )
    }

    /** Tells the server this request is being sung, so it leaves the queue. */
    fun played(base: String, itemId: String) = post("$base/api/room/played", JSONObject().put("itemId", itemId))

    /** Tells the server what is on, for the phones to show. A null [songId] means nothing is. */
    fun report(
        base: String, songId: String?, title: String = "", playing: Boolean = false, original: Boolean = false,
        canSwap: Boolean = false, lyrics: Boolean = true, key: Int = 0, intro: Boolean = false,
        controls: List<Control> = emptyList(),
    ) =
        post(
            "$base/api/tv/state",
            if (songId == null) JSONObject() else JSONObject()
                .put("songId", songId)
                .put("title", title)
                .put("playing", playing)
                .put("role", if (original) "original" else "backing")
                .put("canSwap", canSwap)
                .put("lyrics", lyrics)
                .put("key", key)
                .put("intro", intro)
                .put(
                    "controls",
                    JSONArray().also { list ->
                        for (control in controls) {
                            list.put(
                                JSONObject().put("id", control.id).put("label", control.label)
                                    .put("value", control.value).put("group", control.group),
                            )
                        }
                    },
                ),
        )

    /** A volume or a setting of the stage that a phone may step up or down. */
    class Control(val id: String, val label: String, val value: String, val group: String)

    /** Hands the server the TV's list of sound devices and what the microphone is doing, to keep and to log. */
    fun diag(base: String, text: String) = post("$base/api/tv/diag", JSONObject().put("text", text))

    /**
     * The address of a song's online MV, or null when it has none. The server may need some seconds
     * to find it, so this waits, up to about a minute.
     */
    fun mv(base: String, songId: String): String? {
        repeat(3) {
            val o = JSONObject(get("$base/api/songs/$songId/mv?wait=20", 30_000))
            when (o.optString("status")) {
                "ready" -> return base + o.getString("url")
                "pending" -> Unit
                else -> return null
            }
        }
        return null
    }

    /**
     * Whether the song's MV shows its own lyrics: true, false, or null when the server cannot tell.
     * The first time a song is asked about, the server reads some pictures of its MV, which can take
     * a minute when the MV still has to be found.
     */
    fun mvLyrics(base: String, songId: String): Boolean? {
        repeat(3) {
            val o = JSONObject(get("$base/api/songs/$songId/mv-lyrics?wait=25", 35_000))
            if (!o.isNull("captions")) return o.getBoolean("captions")
            if (!o.optBoolean("checking")) return null
        }
        return null
    }

    fun alive(base: String): Boolean = try {
        JSONObject(get("$base/api/health", 2500)).optBoolean("ok")
    } catch (e: Exception) {
        false
    }

    fun songs(base: String): List<Song> {
        val array = JSONObject(get("$base/api/songs", 20000)).getJSONArray("songs")
        return (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            Song(
                id = o.getString("id"),
                title = o.getString("title"),
                durationSec = o.optDouble("duration", 0.0).takeUnless { it.isNaN() } ?: 0.0,
                hasOriginal = o.optBoolean("hasOriginal"),
                hasBacking = o.optBoolean("hasBacking"),
                hasVideo = o.optBoolean("hasVideo"),
                onlineVideo = o.optBoolean("onlineVideo"),
                videoCodec = if (o.isNull("videoCodec")) null else o.getString("videoCodec"),
                hasLyrics = o.optBoolean("hasLyrics"),
                wordTimed = o.optBoolean("wordTimed"),
            )
        }
    }

    fun lyrics(base: String, id: String): List<LyricLine> {
        val array = JSONObject(get("$base/api/songs/$id/lyrics", 10000)).getJSONArray("lines")
        return (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            val text = o.getString("text")
            val startMs = (o.getDouble("start") * 1000).toLong()
            val endMs = (o.getDouble("end") * 1000).toLong()
            val measured = o.optJSONArray("words")?.let { words ->
                place(text, (0 until words.length()).map { words.getJSONObject(it) })
            }
            LyricLine(
                startMs = startMs,
                endMs = endMs,
                text = text,
                words = measured ?: spread(text, startMs, endMs),
                measured = measured != null,
            )
        }
    }

    /**
     * Finds each timed word in the line's text, in order. A line whose words cannot all be found
     * falls back to line timing rather than sweeping over the wrong characters.
     */
    private fun place(text: String, words: List<JSONObject>): List<LyricWord>? {
        val placed = ArrayList<LyricWord>(words.size)
        var cursor = 0
        for (word in words) {
            val piece = word.optString("text").trim()
            if (piece.isEmpty()) continue
            val at = text.indexOf(piece, cursor)
            if (at < 0) return null
            cursor = at + piece.length
            placed += LyricWord(
                startMs = (word.getDouble("start") * 1000).toLong(),
                endMs = (word.getDouble("end") * 1000).toLong(),
                charStart = at,
                charEnd = cursor,
            )
        }
        return placed.takeIf { it.isNotEmpty() }
    }

    /**
     * Spreads a line's time over its characters for display, the way VocalFlow Studio does for a
     * line without word timing: one share per CJK character, more for a longer Latin word, little
     * for punctuation. A line followed by a long gap is not stretched over the gap.
     */
    private fun spread(text: String, startMs: Long, endMs: Long): List<LyricWord>? {
        class Token(val start: Int, val end: Int, val weight: Double)

        val tokens = ArrayList<Token>()
        var i = 0
        while (i < text.length) {
            val c = text[i]
            when {
                c.isWhitespace() -> i++
                isCjk(c) -> {
                    tokens += Token(i, i + 1, 1.0)
                    i++
                }
                c.isLetterOrDigit() -> {
                    var j = i + 1
                    while (j < text.length && !isCjk(text[j]) &&
                        (text[j].isLetterOrDigit() ||
                            ((text[j] == '\'' || text[j] == '’') && j + 1 < text.length && text[j + 1].isLetterOrDigit()))
                    ) j++
                    tokens += Token(i, j, ((j - i) / 3.0).coerceIn(0.8, 3.6))
                    i = j
                }
                else -> {
                    tokens += Token(i, i + 1, 0.35)
                    i++
                }
            }
        }
        if (tokens.isEmpty()) return null
        val total = tokens.sumOf { it.weight }
        val duration = (endMs - startMs).coerceIn(50L, (total * SLOWEST_MS_PER_SHARE).toLong() + 800L)
        var cursor = startMs.toDouble()
        return tokens.map { token ->
            val from = cursor
            cursor += duration * token.weight / total
            LyricWord(from.toLong(), cursor.toLong(), token.start, token.end)
        }
    }

    private fun isCjk(c: Char): Boolean = c.code.let {
        it in 0x4E00..0x9FFF || it in 0x3400..0x4DBF || it in 0xF900..0xFAFF ||
            it in 0x3040..0x30FF || it in 0xAC00..0xD7AF || it in 0x1100..0x11FF
    }

    /** No one sings slower than this per character for a whole line. */
    private const val SLOWEST_MS_PER_SHARE = 900.0
}
