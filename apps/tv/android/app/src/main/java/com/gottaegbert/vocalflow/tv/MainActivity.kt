package com.gottaegbert.vocalflow.tv

import android.app.AlertDialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.min

/**
 * The library: every song, newest first, as a pile of records (or, from the menu, as the plain
 * list it was before). Confirm starts singing. Beside it, the
 * QR code a phone scans to ask for songs, and the songs asked for; when one becomes ready while
 * this screen is showing, the singing starts by itself.
 */
class MainActivity : BaseActivity() {
    private val io = Executors.newSingleThreadExecutor()
    private val pictures = Executors.newFixedThreadPool(2)
    private val handler = Handler(Looper.getMainLooper())
    private val prefs by lazy { getSharedPreferences("library", Context.MODE_PRIVATE) }
    private lateinit var finder: ServerFinder
    private lateinit var list: RecyclerView
    private lateinit var pile: PileView
    private lateinit var loading: TextView
    private lateinit var empty: View
    private lateinit var emptyTitle: TextView
    private lateinit var emptyDetail: TextView
    private lateinit var status: TextView
    private lateinit var roomPanel: View
    private lateinit var qr: ImageView
    private lateinit var roomCaption: TextView
    private lateinit var queueTitle: TextView
    private val adapter = SongAdapter()
    private val queueAdapter = QueueAdapter()
    private var base: String? = null
    private var watcher: RoomWatcher? = null

    private var resumed = false

    /**
     * True while the screen says the Mac was not found or did not answer. The Mac comes back by
     * itself (it restarts, its song server takes minutes to start), so the search is repeated
     * until it is found; nobody should have to press a key for that.
     */
    private var lost = false
    private var searching = false
    private val main = Handler(Looper.getMainLooper())
    private val searchAgain = Runnable { if (resumed && lost && !searching) load(quiet = true) }
    private var starting = false
    private var shownRemoteUrl: String? = null
    private var shownQueue = ""
    private var queue: List<RoomItem> = emptyList()

    /**
     * Whether each request was ready when last seen; null until the queue has been read since this
     * screen came up, so that coming back to the list never starts a song by itself.
     */
    private var readiness: Map<String, Boolean>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        finder = ServerFinder(this)
        list = findViewById(R.id.list)
        loading = findViewById(R.id.loading)
        empty = findViewById(R.id.empty)
        emptyTitle = findViewById(R.id.emptyTitle)
        emptyDetail = findViewById(R.id.emptyDetail)
        status = findViewById(R.id.status)
        list.layoutManager = LinearLayoutManager(this)
        list.adapter = adapter
        list.itemAnimator = null
        pile = findViewById(R.id.pile)
        pile.onPick = { song -> base?.let { startActivity(PlayerActivity.intent(this, it, song)) } }
        pile.onWantCover = ::fetchCover
        roomPanel = findViewById(R.id.roomPanel)
        qr = findViewById(R.id.qr)
        roomCaption = findViewById(R.id.roomCaption)
        queueTitle = findViewById(R.id.queueTitle)
        findViewById<RecyclerView>(R.id.queue).apply {
            layoutManager = LinearLayoutManager(this@MainActivity)
            adapter = queueAdapter
            itemAnimator = null
        }
        findViewById<View>(R.id.retry).setOnClickListener { load() }
        findViewById<View>(R.id.setAddress).setOnClickListener { askAddress() }
        load()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        starting = false
        readiness = null
        watch()
        if (lost) main.postDelayed(searchAgain, SEARCH_AGAIN_MS)
    }

    override fun onPause() {
        resumed = false
        main.removeCallbacks(searchAgain)
        watcher?.stop()
        watcher = null
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        pictures.shutdownNow()
        super.onDestroy()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU && event.repeatCount == 0) {
            AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setItems(
                    arrayOf(
                        getString(R.string.refresh), getString(R.string.enter_address),
                        getString(if (asPile) R.string.look_list else R.string.look_pile),
                    ),
                ) { _, which ->
                    when (which) {
                        0 -> load()
                        1 -> askAddress()
                        else -> switchLook()
                    }
                }
                .show()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    /** Whether the library shows as the pile of records; the plain list is the other way. */
    private var asPile: Boolean
        get() = prefs.getBoolean("pile", true)
        set(value) = prefs.edit().putBoolean("pile", value).apply()

    private fun library(): View = if (asPile) pile else list

    private fun switchLook() {
        asPile = !asPile
        if (adapter.itemCount == 0) return
        show(library())
        if (asPile) pile.requestFocus() else focusFirstRow()
    }

    /** Reads a song's cover from the server, cut square and small enough for a pile of them. */
    private fun fetchCover(songId: String) {
        val base = base ?: return
        pictures.execute {
            val picture = runCatching { squareCover("$base/media/$songId/cover") }.getOrNull()
            val cover = if (picture == null) {
                PileCover(null, PLAIN_RECORD, inkOn(PLAIN_RECORD))
            } else {
                val small = Bitmap.createScaledBitmap(picture, 16, 16, true)
                val pixels = IntArray(256)
                small.getPixels(pixels, 0, 16, 0, 0, 16, 16)
                val tint = coverTint(pixels)
                PileCover(picture, tint, inkOn(tint))
            }
            runOnUiThread { if (!isDestroyed && base == this.base) pile.setCover(songId, cover) }
        }
    }

    private fun squareCover(url: String): Bitmap? {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 5000
        connection.readTimeout = 15000
        val bytes = try {
            if (connection.responseCode != 200) return null
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val shorter = min(bounds.outWidth, bounds.outHeight)
        if (shorter <= 0) return null
        val options = BitmapFactory.Options().apply {
            inPreferredConfig = Bitmap.Config.RGB_565
            inSampleSize = 1
            while (shorter / (inSampleSize * 2) >= COVER_SIDE) inSampleSize *= 2
        }
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
        val side = min(decoded.width, decoded.height)
        val square = Bitmap.createBitmap(decoded, (decoded.width - side) / 2, (decoded.height - side) / 2, side, side)
        return if (side > COVER_SIDE) Bitmap.createScaledBitmap(square, COVER_SIDE, COVER_SIDE, true) else square
    }

    /** `quiet` leaves the screen as it is while looking: the repeat of a search that found nothing. */
    private fun load(quiet: Boolean = false) {
        val hadSongs = adapter.itemCount > 0
        if (!hadSongs && !quiet) show(loading)
        main.removeCallbacks(searchAgain)
        searching = true
        io.execute {
            val found = finder.find()
            val songs = found?.let { runCatching { Api.songs(it) }.getOrNull() }
            runOnUiThread {
                searching = false
                if (isDestroyed) return@runOnUiThread
                lost = found == null || songs == null
                if (lost && resumed) main.postDelayed(searchAgain, SEARCH_AGAIN_MS)
                if (found != base) {
                    watcher?.stop()
                    watcher = null
                    pile.clearCovers()
                }
                base = found
                when {
                    found == null -> showEmpty(R.string.not_found_title, getString(R.string.not_found_detail), "")
                    songs == null -> showEmpty(R.string.load_failed_title, found, found)
                    songs.isEmpty() -> showEmpty(R.string.empty_title, getString(R.string.empty_detail), found)
                    else -> {
                        status.text = "${found.removePrefix("http://")}　·　${songs.size} 首"
                        adapter.songs = songs
                        adapter.notifyDataSetChanged()
                        pile.songs = songs
                        show(library())
                        if (!hadSongs) {
                            if (asPile) pile.requestFocus() else focusFirstRow()
                        }
                        watch()
                    }
                }
            }
        }
    }

    /** Puts focus on the first song once the list has laid its rows out. */
    private fun focusFirstRow() {
        list.addOnLayoutChangeListener(object : View.OnLayoutChangeListener {
            override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, oldL: Int, oldT: Int, oldR: Int, oldB: Int) {
                val first = list.getChildAt(0) ?: return
                list.removeOnLayoutChangeListener(this)
                first.requestFocus()
            }
        })
    }

    private fun show(view: View) {
        for (candidate in arrayOf(list, pile, loading, empty)) {
            candidate.visibility = if (candidate === view) View.VISIBLE else View.GONE
        }
        roomPanel.visibility = if (view === list || view === pile) View.VISIBLE else View.GONE
    }

    /** Follows the queue of the server now in use, while this screen is in front. */
    private fun watch() {
        val base = base ?: return
        if (!resumed || watcher != null) return
        // Nothing is being sung while the list is in front; phones should stop showing a song.
        io.execute { runCatching { Api.report(base, null) } }
        watcher = RoomWatcher(base, ::showRoom, ::onCommand).also { it.start() }
    }

    private fun showRoom(room: Room) {
        if (room.remoteUrl != shownRemoteUrl) {
            shownRemoteUrl = room.remoteUrl
            val code = room.remoteUrl?.let(::qrCode)
            qr.setImageBitmap(code)
            qr.visibility = if (code == null) View.GONE else View.VISIBLE
            roomCaption.setText(if (code == null) R.string.room_closed else R.string.room_scan)
        }
        queue = room.queue
        val signature = room.queue.joinToString("|") { "${it.id}:${it.status}:${it.songId}:${it.title}" }
        if (signature != shownQueue) {
            shownQueue = signature
            queueAdapter.items = room.queue
            queueAdapter.notifyDataSetChanged()
            queueTitle.visibility = if (room.queue.isEmpty()) View.GONE else View.VISIBLE
        }
        val before = readiness
        readiness = room.queue.associate { it.id to (it.songId != null) }
        if (before == null || !resumed || starting) return
        // A request that turned ready since the last look starts the singing, from the top of the
        // queue. What was already waiting when this screen came up is left for whoever holds the
        // remote, or for "start" on a phone.
        if (room.queue.any { it.songId != null && before[it.id] != true }) playFirstReady()
    }

    /** A button pressed on a phone. Only "next" means something here: start the first ready request. */
    private fun onCommand(action: String) {
        if (action == RoomWatcher.NEXT && resumed) playFirstReady()
    }

    private fun playFirstReady() {
        queue.firstOrNull { it.songId != null }?.let(::playRequest)
    }

    private fun playRequest(item: RoomItem) {
        val base = base ?: return
        val songId = item.songId
        if (songId == null) {
            Toast.makeText(this, R.string.queue_not_ready, Toast.LENGTH_SHORT).show()
            return
        }
        if (starting) return
        starting = true
        io.execute {
            // The song may be newer than the list on screen, so the list is read again.
            val songs = runCatching { Api.songs(base) }.getOrNull()
            val song = songs?.firstOrNull { it.id == songId }
            if (song != null) runCatching { Api.played(base, item.id) }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (songs != null) {
                    adapter.songs = songs
                    adapter.notifyDataSetChanged()
                    pile.songs = songs
                    status.text = "${base.removePrefix("http://")}　·　${songs.size} 首"
                }
                if (song == null) {
                    starting = false
                    Toast.makeText(this, R.string.queue_missing, Toast.LENGTH_LONG).show()
                } else {
                    startActivity(PlayerActivity.intent(this, base, song))
                }
            }
        }
    }

    private fun showEmpty(title: Int, detail: String, statusText: String) {
        adapter.songs = emptyList()
        adapter.notifyDataSetChanged()
        pile.songs = emptyList()
        emptyTitle.setText(title)
        emptyDetail.text = detail
        status.text = statusText.removePrefix("http://")
        val shown = empty.visibility == View.VISIBLE
        show(empty)
        // A repeated search keeps the focus where the viewer left it.
        if (!shown) findViewById<View>(R.id.retry).requestFocus()
    }

    private fun askAddress() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            hint = getString(R.string.address_hint)
            setText(finder.saved?.removePrefix("http://").orEmpty())
        }
        AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle(R.string.address_title)
            .setView(FrameLayout(this).apply {
                val side = (24 * resources.displayMetrics.density).toInt()
                setPadding(side, side / 2, side, 0)
                addView(input)
            })
            .setPositiveButton(R.string.ok) { _, _ ->
                val typed = input.text.toString()
                if (typed.isBlank()) return@setPositiveButton
                val candidate = finder.normalize(typed)
                io.execute {
                    val works = Api.alive(candidate)
                    if (works) finder.saved = candidate
                    runOnUiThread {
                        if (isDestroyed) return@runOnUiThread
                        if (works) load() else Toast.makeText(this, R.string.address_bad, Toast.LENGTH_LONG).show()
                    }
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private inner class SongAdapter : RecyclerView.Adapter<SongHolder>() {
        var songs: List<Song> = emptyList()

        override fun getItemCount() = songs.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            SongHolder(LayoutInflater.from(parent.context).inflate(R.layout.item_song, parent, false))

        override fun onBindViewHolder(holder: SongHolder, position: Int) {
            val song = songs[position]
            holder.index.text = "%02d".format(position + 1)
            holder.title.text = song.title
            holder.backing.setText(if (song.hasBacking) R.string.tag_backing else R.string.tag_no_backing)
            holder.backing.alpha = if (song.hasBacking) 1f else 0.5f
            holder.video.visibility = if (song.hasVideo || song.onlineVideo) View.VISIBLE else View.GONE
            holder.lyrics.visibility = if (song.hasLyrics) View.VISIBLE else View.GONE
            holder.lyrics.setText(if (song.wordTimed) R.string.tag_words else R.string.tag_lines)
            holder.duration.text = clock((song.durationSec * 1000).toLong())
            holder.itemView.setOnClickListener {
                base?.let { startActivity(PlayerActivity.intent(this@MainActivity, it, song)) }
            }
        }
    }

    private inner class QueueAdapter : RecyclerView.Adapter<QueueHolder>() {
        var items: List<RoomItem> = emptyList()

        init {
            setHasStableIds(true)
        }

        override fun getItemCount() = items.size

        override fun getItemId(position: Int) = items[position].id.hashCode().toLong()

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            QueueHolder(LayoutInflater.from(parent.context).inflate(R.layout.item_queue, parent, false))

        override fun onBindViewHolder(holder: QueueHolder, position: Int) {
            val item = items[position]
            val state = getString(
                when {
                    item.songId != null -> R.string.queue_ready
                    item.status == "queued" -> R.string.queue_queued
                    item.status == "running" -> R.string.queue_running
                    item.status == "complete" -> R.string.queue_missing
                    item.status == "canceled" -> R.string.queue_canceled
                    else -> R.string.queue_failed
                },
            )
            holder.title.text = item.title
            holder.state.text = if (item.requestedBy.isBlank()) state else "${item.requestedBy}　·　$state"
            holder.state.setTextColor(getColor(if (item.songId != null) R.color.accent else R.color.text_dim))
            holder.itemView.setOnClickListener { playRequest(item) }
        }
    }

    private class QueueHolder(view: View) : RecyclerView.ViewHolder(view) {
        val title: TextView = view.findViewById(R.id.queueItemTitle)
        val state: TextView = view.findViewById(R.id.queueItemState)
    }

    private class SongHolder(view: View) : RecyclerView.ViewHolder(view) {
        val index: TextView = view.findViewById(R.id.index)
        val title: TextView = view.findViewById(R.id.title)
        val backing: TextView = view.findViewById(R.id.tagBacking)
        val video: TextView = view.findViewById(R.id.tagVideo)
        val lyrics: TextView = view.findViewById(R.id.tagLyrics)
        val duration: TextView = view.findViewById(R.id.duration)
    }
}

/** The side of a cover as the pile keeps it, in pixels: enough for a record half the screen wide, seen at a slant. */
private const val COVER_SIDE = 384

/** How long after a search that found no Mac the next one starts. A search itself takes up to about 10 s. */
private const val SEARCH_AGAIN_MS = 12_000L

/** 83000 → "1:23". */
fun clock(ms: Long): String {
    val seconds = (ms / 1000).coerceAtLeast(0)
    return "%d:%02d".format(seconds / 60, seconds % 60)
}
