package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.content.Intent
import android.media.MediaCodecList
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.mp3.Mp3Extractor
import androidx.media3.ui.PlayerView
import java.util.concurrent.Executors

/**
 * The stage. One player runs the MV, the backing track and the original as a single timeline, so
 * switching between original and backing keeps the position and the lyrics stay with the sound.
 * When the song ends, the next ready request from the queue follows it. Phones see what is on and
 * can pause, swap the track, start the song again or skip it.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : BaseActivity() {
    private enum class Role { BACKING, ORIGINAL }

    private lateinit var player: ExoPlayer
    private lateinit var lyricView: LyricView
    private lateinit var progress: ProgressStrip
    private lateinit var clockView: TextView
    private lateinit var trackView: TextView
    private lateinit var hud: TextView
    private lateinit var hint: TextView
    private lateinit var message: TextView
    private lateinit var scan: View
    private lateinit var scanCode: ImageView

    private val io = Executors.newSingleThreadExecutor()
    private val reports = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private val hideHud = Runnable { hud.visibility = View.GONE }
    private val hideHint = Runnable { hint.visibility = View.GONE }
    private val endIntro = Runnable {
        intro = false
        showScan()
    }
    private val prefs by lazy { getSharedPreferences("player", Context.MODE_PRIVATE) }

    /** Position of each audio source inside the merged source, or -1 when the song lacks it. */
    private var backingSource = -1
    private var originalSource = -1
    private var role = Role.BACKING
    private var started = false
    private var failed = false
    private var offsetMode = false
    private var lyricOffsetMs = 0L
    private var fallbackDurationMs = 0L
    private var shownSecond = -1L
    private var handledKey = KeyEvent.KEYCODE_UNKNOWN
    private var base = ""
    private var songId = ""
    private var songTitle = ""
    private var leaving = false
    private var retried = false
    private var intro = false
    private var showing = false
    private var scanUrl: String? = null
    private var watcher: RoomWatcher? = null

    /** Requests already known to be ready, so each is announced once; null until first read. */
    private var announced: MutableSet<String>? = null

    /** Repeats the report of what is on, so the server can tell a TV that went away from one singing. */
    private val heartbeat = object : Runnable {
        override fun run() {
            report()
            handler.postDelayed(this, REPORT_EVERY_MS)
        }
    }

    private val frame = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            tick()
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)
        lyricView = findViewById(R.id.lyrics)
        progress = findViewById(R.id.progress)
        clockView = findViewById(R.id.clock)
        trackView = findViewById(R.id.track)
        hud = findViewById(R.id.hud)
        hint = findViewById(R.id.hint)
        message = findViewById(R.id.message)
        scan = findViewById(R.id.scan)
        scanCode = findViewById(R.id.scanCode)

        base = intent.getStringExtra(EXTRA_BASE) ?: return finish()
        val id = intent.getStringExtra(EXTRA_ID) ?: return finish()
        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        songId = id
        songTitle = title
        val hasVideo = intent.getBooleanExtra(EXTRA_HAS_VIDEO, false)
        val hasBacking = intent.getBooleanExtra(EXTRA_HAS_BACKING, false)
        val hasOriginal = intent.getBooleanExtra(EXTRA_HAS_ORIGINAL, false)
        val videoCodec = intent.getStringExtra(EXTRA_VIDEO_CODEC)
        fallbackDurationMs = intent.getLongExtra(EXTRA_DURATION_MS, 0)
        lyricOffsetMs = prefs.getLong(KEY_OFFSET, 0)

        findViewById<TextView>(R.id.title).text = title
        if (!hasVideo) {
            findViewById<TextView>(R.id.stageTitle).apply {
                text = title
                visibility = View.VISIBLE
            }
        }

        val needsCopy = hasVideo && !canDecode(videoCodec)
        if (needsCopy) message.setText(R.string.preparing_video)

        // The H.264 copy is made on first request, so the first read of a video can take a while.
        val http = DefaultHttpDataSource.Factory().setConnectTimeoutMs(8_000).setReadTimeoutMs(240_000)
        // Index seeking keeps an MP3 backing track exactly on the lyric timeline after a seek.
        val extractors = DefaultExtractorsFactory().setMp3ExtractorFlags(Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING)
        val factory = ProgressiveMediaSource.Factory(http, extractors)
        val sources = ArrayList<MediaSource>()
        if (hasVideo) {
            val url = "$base/media/$id/video" + if (needsCopy) "?codec=h264" else ""
            sources += factory.createMediaSource(MediaItem.fromUri(url))
        }
        if (hasBacking) {
            backingSource = sources.size
            sources += factory.createMediaSource(MediaItem.fromUri("$base/media/$id/backing"))
        }
        if (hasOriginal) {
            originalSource = sources.size
            sources += factory.createMediaSource(MediaItem.fromUri("$base/media/$id/original"))
        }
        role = if (hasBacking) Role.BACKING else Role.ORIGINAL
        showRole()

        player = ExoPlayer.Builder(this).build()
        player.setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            /* handleAudioFocus= */ true,
        )
        findViewById<PlayerView>(R.id.playerView).player = player
        player.addListener(listener)
        player.setMediaSource(MergingMediaSource(true, false, *sources.toTypedArray()))
        // Held until the right audio track is chosen, so the MV's own sound is never heard first.
        player.playWhenReady = false
        player.prepare()

        io.execute {
            val lines = runCatching { Api.lyrics(base, id) }.getOrDefault(emptyList())
            runOnUiThread { if (!isDestroyed) lyricView.lines = lines }
        }
    }

    override fun onStart() {
        super.onStart()
        Choreographer.getInstance().postFrameCallback(frame)
        if (base.isEmpty()) return
        showing = true
        watcher = RoomWatcher(base, ::onRoom, ::onCommand).also { it.start() }
        handler.post(heartbeat)
    }

    override fun onStop() {
        showing = false
        Choreographer.getInstance().removeFrameCallback(frame)
        handler.removeCallbacks(heartbeat)
        watcher?.stop()
        watcher = null
        if (::player.isInitialized) player.pause()
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        reports.shutdown()
        if (::player.isInitialized) player.release()
        super.onDestroy()
    }

    private val listener = object : Player.Listener {
        override fun onTracksChanged(tracks: Tracks) {
            if (tracks.groups.isEmpty()) return
            selectAudio()
            if (!started) {
                started = true
                message.visibility = View.GONE
                player.playWhenReady = true
                hint.visibility = View.VISIBLE
                handler.postDelayed(hideHint, 7000)
                // The code to scan shows as each song starts, for whoever has just walked in.
                intro = true
                showScan()
                handler.postDelayed(endIntro, INTRO_MS)
            }
        }

        override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_ENDED) playNextOrLeave()
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            showScan()
            report()
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w(TAG, "player error ${error.errorCodeName}", error)
            // A decoder that trips once usually works on a second start, so try again before giving up.
            val decoder = error.errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED ||
                error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
            if (decoder && !retried) {
                retried = true
                player.prepare()
                return
            }
            failed = true
            message.text = "播放出错：${error.errorCodeName}\n按返回键回到歌单"
            message.visibility = View.VISIBLE
            showScan()
            report()
        }
    }

    /** Goes on to the next ready request from the phone queue, or back to the list when there is none. */
    private fun playNextOrLeave() {
        if (leaving) return
        leaving = true
        player.pause()  // a skipped song stops at once, not when the next one has been looked up
        io.execute {
            val next = runCatching {
                val item = Api.room(base).queue.firstOrNull { it.songId != null } ?: return@runCatching null
                val song = Api.songs(base).firstOrNull { it.id == item.songId } ?: return@runCatching null
                Api.played(base, item.id)
                song
            }.getOrNull()
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (next != null) startActivity(intent(this, base, next))
                finish()
            }
        }
    }

    /** The queue as it changes: says so once when a requested song becomes ready during this one. */
    private fun onRoom(room: Room) {
        if (room.remoteUrl != scanUrl) {
            scanUrl = room.remoteUrl
            scanCode.setImageBitmap(room.remoteUrl?.let(::qrCode))
            showScan()
        }
        val ready = room.queue.filter { it.songId != null }
        val known = announced
        if (known == null) {
            announced = ready.mapTo(HashSet()) { it.id }
            return
        }
        val fresh = ready.firstOrNull { known.add(it.id) } ?: return
        if (!offsetMode && !leaving) showHud(getString(R.string.queue_ready_hud, fresh.title), longer = true)
    }

    /** A button pressed on a phone. */
    private fun onCommand(action: String) {
        if (leaving) return
        Log.i(TAG, "phone: $action")
        when (action) {
            RoomWatcher.NEXT -> playNextOrLeave()
            RoomWatcher.TOGGLE -> if (!failed) togglePlay()
            RoomWatcher.ROLE -> if (!failed) toggleRole()
            RoomWatcher.RESTART -> if (!failed && started) {
                player.seekTo(0)
                player.play()
                showHud(getString(R.string.restarted))
            }
        }
    }

    /** Tells the server what is on, for the phones. */
    private fun report() {
        // Once this screen is on its way out, the screen that follows says what is on.
        if (!showing || isFinishing || leaving || !::player.isInitialized || reports.isShutdown) return
        val playing = player.playWhenReady && !failed
        val original = role == Role.ORIGINAL
        val canSwap = backingSource >= 0 && originalSource >= 0
        reports.execute { runCatching { Api.report(base, songId, songTitle, playing, original, canSwap) } }
    }

    /** The code a phone scans to ask for songs: up as a song starts and whenever it is paused. */
    private fun showScan() {
        val wanted = scanUrl != null && started && !failed && (intro || !player.isPlaying)
        scan.visibility = if (wanted) View.VISIBLE else View.GONE
    }

    /** Points the player at the audio track of the current [role]. */
    private fun selectAudio() {
        val wanted = if (role == Role.BACKING) backingSource else originalSource
        if (wanted < 0) return
        val audio = player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        // A merged source names each track group "<source index>:<id>".
        val group = audio.firstOrNull { it.mediaTrackGroup.id.substringBefore(':').toIntOrNull() == wanted }
            ?: run {
                // Fallback: the song's own audio sources are the last audio groups, in source order.
                val own = listOf(backingSource, originalSource).filter { it >= 0 }
                audio.getOrNull(audio.size - own.size + own.indexOf(wanted))
            }
            ?: return
        if (group.isSelected && audio.count { it.isSelected } == 1) return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .addOverride(TrackSelectionOverride(group.mediaTrackGroup, 0))
            .build()
    }

    private fun tick() {
        if (!::player.isInitialized) return
        val position = player.currentPosition
        lyricView.positionMs = position - lyricOffsetMs
        lyricView.invalidate()
        val duration = player.duration.takeIf { it > 0 } ?: fallbackDurationMs
        progress.fraction = if (duration > 0) position.toFloat() / duration else 0f
        val second = position / 1000
        if (second != shownSecond) {
            shownSecond = second
            clockView.text = "${clock(position)} / ${clock(duration)}"
        }
    }

    /**
     * Keys are taken here, before any view sees them: on the TV a focused child must never be able
     * to swallow the remote. Each key is logged so a remote that sends something unexpected shows up.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (!::player.isInitialized || failed) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN) {
            Log.i(TAG, "key ${KeyEvent.keyCodeToString(event.keyCode)} repeat=${event.repeatCount}")
            if (handleKey(event.keyCode, event.repeatCount == 0)) {
                handledKey = event.keyCode
                return true
            }
        } else if (event.action == KeyEvent.ACTION_UP && event.keyCode == handledKey) {
            handledKey = KeyEvent.KEYCODE_UNKNOWN
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun handleKey(keyCode: Int, first: Boolean): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE -> if (first) togglePlay()
            KeyEvent.KEYCODE_MEDIA_PLAY -> player.play()
            KeyEvent.KEYCODE_MEDIA_PAUSE -> player.pause()
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND ->
                if (offsetMode) nudgeOffset(-OFFSET_STEP_MS) else seekBy(-SEEK_STEP_MS)
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD ->
                if (offsetMode) nudgeOffset(OFFSET_STEP_MS) else seekBy(SEEK_STEP_MS)
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_CHANNEL_DOWN,
            KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK -> if (first) toggleRole()
            KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> if (first) setOffsetMode(!offsetMode)
            KeyEvent.KEYCODE_BACK -> if (offsetMode) setOffsetMode(false) else return false
            else -> return false
        }
        return true
    }

    private fun togglePlay() {
        if (!started) return
        if (player.isPlaying) {
            player.pause()
            showHud(getString(R.string.paused), sticky = true)
        } else {
            player.play()
            if (!offsetMode) hud.visibility = View.GONE
        }
    }

    private fun seekBy(deltaMs: Long) {
        if (!started) return
        val duration = player.duration.takeIf { it > 0 } ?: Long.MAX_VALUE
        val target = (player.currentPosition + deltaMs).coerceIn(0, duration)
        player.seekTo(target)
        showHud("${if (deltaMs < 0) "◀" else "▶"}　${clock(target)}")
    }

    private fun toggleRole() {
        if (backingSource < 0 || originalSource < 0) {
            showHud(getString(if (backingSource < 0) R.string.only_original else R.string.only_backing))
            return
        }
        role = if (role == Role.BACKING) Role.ORIGINAL else Role.BACKING
        showRole()
        selectAudio()
        report()
        showHud(getString(if (role == Role.BACKING) R.string.role_backing else R.string.role_original))
        val groups = player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
            .joinToString { "${it.mediaTrackGroup.id}${if (it.isSelected) "*" else ""}" }
        Log.i(TAG, "role=$role backing=$backingSource original=$originalSource audio groups: $groups")
    }

    /** The label names the track playing and, when the song has both, the key that swaps it. */
    private fun showRole() {
        val both = backingSource >= 0 && originalSource >= 0
        trackView.setText(
            when {
                !both -> if (role == Role.BACKING) R.string.role_backing else R.string.role_original
                role == Role.BACKING -> R.string.role_backing_swap
                else -> R.string.role_original_swap
            },
        )
    }

    private fun setOffsetMode(on: Boolean) {
        offsetMode = on
        if (on) showOffset() else hud.visibility = View.GONE
    }

    private fun nudgeOffset(deltaMs: Long) {
        lyricOffsetMs = (lyricOffsetMs + deltaMs).coerceIn(-MAX_OFFSET_MS, MAX_OFFSET_MS)
        prefs.edit().putLong(KEY_OFFSET, lyricOffsetMs).apply()
        showOffset()
    }

    private fun showOffset() {
        val label = when {
            lyricOffsetMs > 0 -> "歌词延后 $lyricOffsetMs 毫秒"
            lyricOffsetMs < 0 -> "歌词提前 ${-lyricOffsetMs} 毫秒"
            else -> "歌词偏移 0 毫秒"
        }
        showHud("$label\n${getString(R.string.offset_hint)}", sticky = true)
    }

    private fun showHud(text: String, sticky: Boolean = false, longer: Boolean = false) {
        handler.removeCallbacks(hideHud)
        hud.text = text
        hud.visibility = View.VISIBLE
        if (!sticky && !offsetMode) handler.postDelayed(hideHud, if (longer) 4500 else 1800)
    }

    /** Whether this TV has a hardware decoder for the video; if not, the server sends an H.264 copy. */
    private fun canDecode(codec: String?): Boolean {
        val mime = when (codec) {
            "h264" -> return true
            "hevc", "h265" -> "video/hevc"
            "av1" -> "video/av01"
            "vp9" -> "video/x-vnd.on2.vp9"
            "vp8" -> "video/x-vnd.on2.vp8"
            else -> return false
        }
        return MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
            !info.isEncoder && info.supportedTypes.any { it.equals(mime, ignoreCase = true) } &&
                if (Build.VERSION.SDK_INT >= 29) {
                    info.isHardwareAccelerated
                } else {
                    !info.name.startsWith("OMX.google.") && !info.name.startsWith("c2.android.")
                }
        }
    }

    companion object {
        private const val TAG = "VocalFlowTV"
        private const val EXTRA_BASE = "base"
        private const val EXTRA_ID = "id"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_HAS_VIDEO = "hasVideo"
        private const val EXTRA_HAS_BACKING = "hasBacking"
        private const val EXTRA_HAS_ORIGINAL = "hasOriginal"
        private const val EXTRA_VIDEO_CODEC = "videoCodec"
        private const val EXTRA_DURATION_MS = "durationMs"
        private const val KEY_OFFSET = "lyricOffsetMs"
        private const val SEEK_STEP_MS = 10_000L
        private const val OFFSET_STEP_MS = 50L
        private const val MAX_OFFSET_MS = 2_000L
        private const val REPORT_EVERY_MS = 8_000L
        private const val INTRO_MS = 12_000L

        fun intent(context: Context, base: String, song: Song): Intent =
            Intent(context, PlayerActivity::class.java)
                .putExtra(EXTRA_BASE, base)
                .putExtra(EXTRA_ID, song.id)
                .putExtra(EXTRA_TITLE, song.title)
                .putExtra(EXTRA_HAS_VIDEO, song.hasVideo)
                .putExtra(EXTRA_HAS_BACKING, song.hasBacking)
                .putExtra(EXTRA_HAS_ORIGINAL, song.hasOriginal)
                .putExtra(EXTRA_VIDEO_CODEC, song.videoCodec)
                .putExtra(EXTRA_DURATION_MS, (song.durationSec * 1000).toLong())
    }
}
