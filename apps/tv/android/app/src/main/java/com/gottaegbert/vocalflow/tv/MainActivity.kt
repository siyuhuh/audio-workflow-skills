package com.gottaegbert.vocalflow.tv

import android.app.AlertDialog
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
import java.util.concurrent.Executors

/**
 * The song list: every song in the library, newest first. Confirm starts singing. Beside it, the
 * QR code a phone scans to ask for songs, and the songs asked for; when one becomes ready while
 * this screen is showing, the singing starts by itself.
 */
class MainActivity : BaseActivity() {
    private val io = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var finder: ServerFinder
    private lateinit var list: RecyclerView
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
    }

    override fun onPause() {
        resumed = false
        watcher?.stop()
        watcher = null
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        super.onDestroy()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU && event.repeatCount == 0) {
            AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setItems(arrayOf(getString(R.string.refresh), getString(R.string.enter_address))) { _, which ->
                    if (which == 0) load() else askAddress()
                }
                .show()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun load() {
        val hadSongs = adapter.itemCount > 0
        if (!hadSongs) show(loading)
        io.execute {
            val found = finder.find()
            val songs = found?.let { runCatching { Api.songs(it) }.getOrNull() }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (found != base) {
                    watcher?.stop()
                    watcher = null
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
                        show(list)
                        if (!hadSongs) focusFirstRow()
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
        for (candidate in arrayOf(list, loading, empty)) {
            candidate.visibility = if (candidate === view) View.VISIBLE else View.GONE
        }
        roomPanel.visibility = if (view === list) View.VISIBLE else View.GONE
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
        emptyTitle.setText(title)
        emptyDetail.text = detail
        status.text = statusText.removePrefix("http://")
        show(empty)
        findViewById<View>(R.id.retry).requestFocus()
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
            holder.video.visibility = if (song.hasVideo) View.VISIBLE else View.GONE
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

/** 83000 → "1:23". */
fun clock(ms: Long): String {
    val seconds = (ms / 1000).coerceAtLeast(0)
    return "%d:%02d".format(seconds / 60, seconds % 60)
}
