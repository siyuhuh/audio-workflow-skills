package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.content.Intent
import android.media.MediaCodecList
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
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
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.mp3.Mp3Extractor
import androidx.media3.ui.PlayerView
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import kotlin.math.pow

/**
 * The stage. One player runs the backing track, the original and a video saved with the song as a
 * single timeline, so switching between original and backing keeps the position and the lyrics stay
 * with the sound. An MV played from the platform runs in a second, silent player that follows the
 * first: the song starts at once and never waits for the picture. Until a picture shows, and for
 * songs without one, the screen is the [StageView].
 * When the song ends, the next ready request from the queue follows it. Phones see what is on and
 * can pause, swap the track, start the song again or skip it.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : BaseActivity() {
    private enum class Role { BACKING, ORIGINAL }

    private lateinit var player: ExoPlayer
    private lateinit var playerView: PlayerView
    private lateinit var stage: StageView
    private lateinit var lyricView: LyricView
    private lateinit var progress: ProgressStrip
    private lateinit var clockView: TextView
    private lateinit var trackView: TextView
    private lateinit var hud: TextView
    private lateinit var hint: TextView
    private lateinit var message: TextView
    private lateinit var scan: View
    private lateinit var nextView: TextView
    private lateinit var scanCode: ImageView
    private lateinit var micPanel: MicPanel
    private lateinit var menu: StageMenu
    private lateinit var stageLayer: View
    private lateinit var stageShader: ShaderView

    /** 0 is the barcode tuner; the rest are [ShaderView.STYLES], one further on. */
    private var stageStyle = 0

    private val io = Executors.newSingleThreadExecutor()
    private val reports = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private val hideHud = Runnable { hud.visibility = View.GONE }
    private val hideHint = Runnable { hint.visibility = View.GONE }
    private val endIntro = Runnable {
        intro = false
        showScan()
        handler.postDelayed(scanTurn, SCAN_AWAY_MS)
    }

    /** During a song the code to scan comes and goes, so nobody has to pause to ask for the next one. */
    private val scanTurn = object : Runnable {
        override fun run() {
            scanUp = !scanUp
            showScan()
            handler.postDelayed(this, if (scanUp) SCAN_UP_MS else SCAN_AWAY_MS)
        }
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
    private var scanUp = false
    private var scanMode = SCAN_TURNS
    private var lyricSize = 1

    /** Semitones above the key the song was recorded in, remembered for each song. */
    private var keyShift = 0

    /** Whether the phones have been told that the intro can be skipped. */
    private var skipOffered = false

    /** The stage is kept up although there is a picture. */
    private var stageOnly = false
    private var pictureOn = false
    /** Whether this song's MV shows its own lyrics, as the server judged it; null while not known. */
    private var mvLyrics: Boolean? = null
    private var mvLyricsTold = false
    private var showing = false
    private var scanUrl: String? = null
    private var watcher: RoomWatcher? = null

    private val spectrum = Spectrum()
    private val songGain = SongGain()
    private val floatOut = FloatOut()
    private var devicesSent = ""
    private val levels = FloatArray(Spectrum.BANDS)
    private var spectrumEpoch = -1
    private var spectrumStartUs = 0L
    private var unheard = 0

    /** The silent player of an online MV, once its address is known. */
    private var picture: ExoPlayer? = null
    private var pictureSeen = false
    private var pictureRetried = false
    private var pictureLeadMs = PICTURE_LEAD_MS
    private var pictureSoughtAt = 0L
    private var pictureLoggedAt = 0L
    private var pictureLoading = false

    /** A picture is expected and has not shown yet. */
    private var awaitingPicture = false
    private var needsCopy = false

    /** The notices last shown and when, to keep them up when the next one follows at once. */
    private var noteLines: List<String> = emptyList()
    private var noteAt = 0L

    /** When [queue] arrived, on the clock that does not jump, and how long the Mac usually takes over a new song. */
    private var queueAt = 0L
    private var makeSeconds = 0
    private var studioUp = true

    /** The volumes and settings a phone may change, as the menu and the panel hold them. */
    private var remoteRows: List<StageMenu.Row> = emptyList()

    /** The values of [remoteRows] as last sent to the server, to send them again when one changes. */
    private var sentControls = ""

    /** Says what changes in the phone queue during this song. */
    private val roomNotes = RoomNotes()

    /** The phone queue as last heard, for the line that names the next song. */
    private var queue: List<RoomItem> = emptyList()

    /** The song is in its last seconds: the next one is named out loud once. */
    private var ending = false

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
        playerView = findViewById(R.id.playerView)
        stage = findViewById(R.id.stage)
        stageLayer = findViewById(R.id.stageLayer)
        stageShader = findViewById(R.id.stageShader)
        lyricView = findViewById(R.id.lyrics)
        progress = findViewById(R.id.progress)
        clockView = findViewById(R.id.clock)
        trackView = findViewById(R.id.track)
        hud = findViewById(R.id.hud)
        hint = findViewById(R.id.hint)
        message = findViewById(R.id.message)
        scan = findViewById(R.id.scan)
        nextView = findViewById(R.id.nextUp)
        scanCode = findViewById(R.id.scanCode)
        micPanel = MicPanel(
            this, findViewById(R.id.micPanel), ::routeSound, ::applySongLevel,
            pause = { player.isPlaying.also { player.pause() } },
            resume = { player.play() },
        )

        base = intent.getStringExtra(EXTRA_BASE) ?: return finish()
        val id = intent.getStringExtra(EXTRA_ID) ?: return finish()
        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        songId = id
        songTitle = title
        val hasVideo = intent.getBooleanExtra(EXTRA_HAS_VIDEO, false)
        val onlineVideo = !hasVideo && intent.getBooleanExtra(EXTRA_ONLINE_VIDEO, false)
        val hasBacking = intent.getBooleanExtra(EXTRA_HAS_BACKING, false)
        val hasOriginal = intent.getBooleanExtra(EXTRA_HAS_ORIGINAL, false)
        val videoCodec = intent.getStringExtra(EXTRA_VIDEO_CODEC)
        fallbackDurationMs = intent.getLongExtra(EXTRA_DURATION_MS, 0)
        // Song by song, like lyrics on or off: how far a song's lines are from its sound is that
        // song's own fault. A song never adjusted starts from the one value kept before 0.9.1.
        lyricOffsetMs = prefs.getLong(KEY_OFFSET_OF + id, prefs.getLong(KEY_OFFSET, 0))
        scanMode = prefs.getInt(KEY_SCAN, SCAN_TURNS)
        lyricSize = prefs.getInt(KEY_LYRIC_SIZE, 1).coerceIn(0, LYRIC_SIZES.size - 1)
        lyricView.scale = LYRIC_SIZES[lyricSize]
        lyricView.colour = prefs.getInt(KEY_LYRIC_COLOUR, 0)
        lyricView.look = prefs.getInt(KEY_LYRIC_LOOK, LyricView.OUTLINE).coerceIn(0, LyricView.LOOK_NAMES.size - 1)
        stageOnly = prefs.getBoolean(KEY_STAGE_ONLY, false)
        stageStyle = prefs.getInt(KEY_STAGE_STYLE, 0).coerceIn(0, ShaderView.STYLES.size)
        dressStage()
        // Remembered song by song once switched; until then they give way to an MV that shows its own.
        lyricView.shown = lyricsChoice() ?: true
        keyShift = prefs.getInt(KEY_SHIFT + id, 0).coerceIn(-KEY_RANGE, KEY_RANGE)
        val rows = menuRows()
        menu = StageMenu(this, findViewById(R.id.menuPanel), rows)
        remoteRows = micPanel.remoteRows() + rows.filter { it.remote != null }

        findViewById<TextView>(R.id.title).text = title
        stage.title = title
        needsCopy = hasVideo && !canDecode(videoCodec)
        awaitingPicture = hasVideo || onlineVideo
        showStage()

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

        // A copy of the sound on its way out drives the stage's display.
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
                DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessorChain(
                        ChainWithLast(
                            DefaultAudioSink.DefaultAudioProcessorChain(songGain, TeeAudioProcessor(SpectrumTap(spectrum))),
                            floatOut,
                        ),
                    )
                    .build()
        }
        player = ExoPlayer.Builder(this, renderers).build()
        Boost.apply(this)
        applySongLevel()
        applyKey()
        player.setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            /* handleAudioFocus= */ true,
        )
        if (hasVideo) playerView.player = player
        routeSound()
        player.addListener(listener)
        player.setMediaSource(MergingMediaSource(true, false, *sources.toTypedArray()))
        // Held until the right audio track is chosen, so the MV's own sound is never heard first.
        player.playWhenReady = false
        player.prepare()
        if (onlineVideo) findPicture()
        if (hasVideo || onlineVideo) {
            io.execute {
                val own = runCatching { Api.mvLyrics(base, id) }.getOrNull()
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    mvLyrics = own
                    showLyricsAsChosen()
                }
            }
        }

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
        Mic.onReport = ::sendDevices
        Mic.attach(this)
        watcher = RoomWatcher(base, ::onRoom, ::onCommand).also { it.start() }
        handler.post(heartbeat)
    }

    override fun onStop() {
        if (showing) {
            menu.hide()
            micPanel.hide()
            Mic.detach()
            Mic.onReport = null
        }
        showing = false
        Choreographer.getInstance().removeFrameCallback(frame)
        handler.removeCallbacks(heartbeat)
        watcher?.stop()
        watcher = null
        if (::player.isInitialized) player.pause()
        picture?.pause()
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        reports.shutdown()
        if (::player.isInitialized) player.release()
        picture?.release()
        picture = null
        super.onDestroy()
    }

    private val listener = object : Player.Listener {
        override fun onTracksChanged(tracks: Tracks) {
            if (tracks.groups.isEmpty()) return
            selectAudio()
            if (!started) {
                started = true
                showStage()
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

        override fun onRenderedFirstFrame() = pictureShown()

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
            awaitingPicture = false
            showStage()
            message.text = "播放出错：${error.errorCodeName}\n按返回键回到歌单"
            message.visibility = View.VISIBLE
            showScan()
            report()
        }
    }

    /** The song's own volume, set in the microphone panel. */
    private fun applySongLevel() {
        // Quieter than recorded is done on the 16-bit samples; louder is left to the last step,
        // where it has the room the TV's volume leaves.
        val gain = Levels.gain(Mic.songLevel(this))
        songGain.gain = gain.coerceAtMost(1f)
        floatOut.extra = gain.coerceAtLeast(1f)
    }

    /** Sends the TV's list of sound devices to the song server whenever it changes, so it can be read on the Mac. */
    private fun sendDevices(text: String) {
        if (text == devicesSent || base.isEmpty()) return
        devicesSent = text
        val to = base
        thread(isDaemon = true) { runCatching { Api.diag(to, text) } }
    }

    /** Sends the song out of the output picked in the microphone panel, so it and the reverb come out together. */
    private fun routeSound() {
        if (::player.isInitialized) player.setPreferredAudioDevice(Mic.chosenOutput(this))
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode != MicPanel.PERMISSION_REQUEST) return
        Mic.apply()
        if (micPanel.open) micPanel.render()
    }

    /** What the stage says while something is on the way: the song itself, then its picture. */
    private fun showStage() {
        stage.searching = !failed && (!started || awaitingPicture)
        stage.label = when {
            failed -> null
            needsCopy && awaitingPicture -> getString(R.string.preparing_video)
            !started -> getString(R.string.preparing)
            awaitingPicture -> getString(R.string.mv_loading)
            else -> null
        }
    }

    /** Asks the server for the song's online MV. The song goes on meanwhile. */
    private fun findPicture() {
        val id = songId
        thread(isDaemon = true) {
            val url = runCatching { Api.mv(base, id) }.getOrNull()
            runOnUiThread {
                if (isDestroyed || failed) return@runOnUiThread
                if (url == null) {
                    Log.i(TAG, "no online MV for $id")
                    awaitingPicture = false
                    showStage()
                } else {
                    startPicture(url)
                }
            }
        }
    }

    private fun startPicture(url: String) {
        val http = DefaultHttpDataSource.Factory().setConnectTimeoutMs(8_000).setReadTimeoutMs(20_000)
        val silent = ExoPlayer.Builder(this).build()
        silent.volume = 0f
        silent.addListener(object : Player.Listener {
            override fun onRenderedFirstFrame() {
                pictureSeen = true
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.w(TAG, "MV error ${error.errorCodeName}", error)
                pictureLost()
            }
        })
        silent.setMediaSource(ProgressiveMediaSource.Factory(http).createMediaSource(MediaItem.fromUri(url)))
        playerView.player = silent
        silent.seekTo(player.currentPosition + if (player.isPlaying) pictureLeadMs else 0)
        silent.playWhenReady = false
        silent.prepare()
        pictureSoughtAt = SystemClock.uptimeMillis()
        pictureLoading = true
        picture = silent
    }

    /** A picture is on the screen and in step: the stage gives way to it. */
    private fun pictureShown() {
        if (!awaitingPicture) return
        awaitingPicture = false
        pictureOn = true
        showStage()
        coverPicture()
    }

    /** The lyrics on or off as someone switched them for this song, or null when nobody has. */
    private fun lyricsChoice(): Boolean? =
        if (prefs.contains(KEY_LYRICS_OFF + songId)) !prefs.getBoolean(KEY_LYRICS_OFF + songId, false) else null

    /**
     * The lyrics show unless they were switched off for this song, or, never switched, the MV on
     * screen shows its own: two sets of words at once are hard to sing from. With the stage instead
     * of the MV they come back.
     */
    private fun showLyricsAsChosen() {
        val chosen = lyricsChoice()
        val shown = chosen ?: !(mvLyrics == true && pictureOn && !stageOnly)
        if (shown == lyricView.shown) return
        lyricView.shown = shown
        if (!shown && chosen == null && !mvLyricsTold) {
            mvLyricsTold = true
            showHud(getString(R.string.lyrics_mv_own))
        }
        report()
    }

    /** Puts the stage over the picture or takes it away, as [stageOnly] and [pictureOn] say. */
    private fun coverPicture() {
        showLyricsAsChosen()
        stageLayer.animate().cancel()
        if (pictureOn && !stageOnly) {
            stageLayer.animate().alpha(0f).setDuration(700).withEndAction { stageLayer.visibility = View.INVISIBLE }
        } else {
            stageLayer.visibility = View.VISIBLE
            stageLayer.animate().alpha(1f).setDuration(400)
        }
    }

    /** Shows the stage in the style chosen: the barcode tuner, or a shader with the song's name over it. */
    private fun dressStage() {
        val shader = ShaderView.STYLES.getOrNull(stageStyle - 1)
        stageShader.style = shader
        stageShader.visibility = if (shader == null) View.GONE else View.VISIBLE
        stage.bare = shader != null
        stage.invalidate()
    }

    /** What the menu's picture row shows: -1 for the MV, otherwise the stage style. */
    private fun pictureChoice(): Int = if (pictureOn && !stageOnly) -1 else stageStyle

    private fun choosePicture(step: Int) {
        val choices = (if (pictureOn) listOf(-1) else emptyList()) + (0..ShaderView.STYLES.size).toList()
        val at = choices.indexOf(pictureChoice()).coerceAtLeast(0)
        val choice = choices[(at + (if (step == 0) 1 else step) + choices.size) % choices.size]
        val edit = prefs.edit()
        if (choice >= 0) {
            stageStyle = choice
            edit.putInt(KEY_STAGE_STYLE, stageStyle)
        }
        // Without an MV there is nothing to turn away from, so the wish to see MVs is left as it was.
        if (pictureOn) {
            stageOnly = choice >= 0
            edit.putBoolean(KEY_STAGE_ONLY, stageOnly)
        }
        edit.apply()
        dressStage()
        coverPicture()
    }

    private fun restart() {
        if (!started) return
        player.seekTo(0)
        player.play()
        showHud(getString(R.string.restarted))
    }

    /** Moves the key by [step] semitones; 0 goes back to the key of the recording. */
    private fun changeKey(step: Int) {
        val next = if (step == 0) 0 else (keyShift + step).coerceIn(-KEY_RANGE, KEY_RANGE)
        if (next != keyShift) {
            keyShift = next
            prefs.edit().apply { if (next == 0) remove(KEY_SHIFT + songId) else putInt(KEY_SHIFT + songId, next) }.apply()
            applyKey()
            report()
        }
        showHud(keyName())
    }

    /** The player changes the pitch and keeps the tempo, so the lyrics and the MV stay where they are. */
    private fun applyKey() {
        player.playbackParameters = PlaybackParameters(1f, 2.0.pow(keyShift / 12.0).toFloat())
    }

    private fun keyName(): String = if (keyShift == 0) "原调" else "%+d".format(keyShift)

    /**
     * Where skipping a stretch without singing lands: a few seconds before the next line, in time
     * for its countdown. Null while a line is sung, when the stretch is short, or when it is nearly
     * over. This covers the intro and the breaks alike: lyrics often open with a stray line (a
     * credit, a misheard sound) long before the singing, so "the first line" is no use as a rule.
     */
    private fun skipTarget(position: Long): Long? {
        val lines = lyricView.lines
        val at = position - lyricOffsetMs
        val next = lines.indexOfFirst { it.startMs > at }
        if (next < 0) return null
        val quietFrom = if (next > 0) lines[next - 1].endMs else 0L
        val target = lines[next].startMs - SKIP_LEAD_MS
        val worth = at >= quietFrom && lines[next].startMs - quietFrom >= SKIP_MIN_QUIET_MS && at < target - SKIP_WORTH_MS
        return if (worth) target + lyricOffsetMs else null
    }

    private fun skipIntro() {
        if (!started) return
        val target = skipTarget(player.currentPosition)
        if (target == null) {
            showHud("现在没有可跳过的前奏或间奏")
            return
        }
        player.seekTo(target)
        player.play()
        showHud("已跳到下一句前")
    }

    private fun toggleLyrics() {
        lyricView.shown = !lyricView.shown
        prefs.edit().putBoolean(KEY_LYRICS_OFF + songId, !lyricView.shown).apply()
        showHud(getString(if (lyricView.shown) R.string.lyrics_on else R.string.lyrics_off))
        report()
    }

    private fun menuRows(): List<StageMenu.Row> = listOf(
        StageMenu.Row("声轨", value = { getString(if (role == Role.BACKING) R.string.role_backing else R.string.role_original) }) {
            toggleRole()
        },
        StageMenu.Row("升降调", "一格是半个音，每首歌分别记住。按确认回到原调。", { "◀　${keyName()}　▶" }) { step -> changeKey(step) },
        StageMenu.Row("跳过前奏／间奏", "没人唱的一段超过 12 秒时，跳到下一句歌词前几秒。", { if (skipTarget(player.currentPosition) != null) "确认" else "—" }) { step ->
            if (step == 0) {
                menu.hide()
                skipIntro()
            }
        },
        StageMenu.Row("歌词", "MV 里有歌词时会自动隐藏；在这里换了，这首歌就按你的来。", {
            when {
                lyricView.shown -> "显示"
                lyricsChoice() == null -> "隐藏（MV 自带）"
                else -> "隐藏"
            }
        }) { toggleLyrics() },
        StageMenu.Row("歌词大小", value = { LYRIC_SIZE_NAMES[lyricSize] }, remote = "size") { step ->
            lyricSize = (lyricSize + (if (step == 0) 1 else step) + LYRIC_SIZES.size) % LYRIC_SIZES.size
            lyricView.scale = LYRIC_SIZES[lyricSize]
            prefs.edit().putInt(KEY_LYRIC_SIZE, lyricSize).apply()
        },
        StageMenu.Row(
            "歌词偏移", "歌词比声音早就往后调，晚就往前调。每次 50 毫秒，只记在这首歌上。",
            { if (lyricOffsetMs == 0L) "◀　0　▶" else "◀　${if (lyricOffsetMs > 0) "延后" else "提前"} ${kotlin.math.abs(lyricOffsetMs)} 毫秒　▶" },
            remote = "offset",
        ) { step ->
            if (step != 0) {
                lyricOffsetMs = (lyricOffsetMs + step * OFFSET_STEP_MS).coerceIn(-MAX_OFFSET_MS, MAX_OFFSET_MS)
                prefs.edit().putLong(KEY_OFFSET_OF + songId, lyricOffsetMs).apply()
            }
        },
        StageMenu.Row(
            "画面", "MV，或者随音乐动的舞台：条码、等高线、表盘、流光。选了舞台，之后的歌也不放 MV。",
            { "◀　${if (pictureChoice() < 0) "MV" else STAGE_NAMES[stageStyle]}　▶" },
            remote = "picture",
        ) { step -> choosePicture(step) },
        StageMenu.Row("歌词颜色", value = { "◀　${LyricView.COLOUR_NAMES[lyricView.colour]}　▶" }, remote = "colour") { step ->
            val count = LyricView.COLOURS.size
            lyricView.colour = (lyricView.colour + (if (step == 0) 1 else step) + count) % count
            prefs.edit().putInt(KEY_LYRIC_COLOUR, lyricView.colour).apply()
        },
        StageMenu.Row("歌词样式", "唱过的部分怎么显示。", { "◀　${LyricView.LOOK_NAMES[lyricView.look]}　▶" }, "look") { step ->
            val count = LyricView.LOOK_NAMES.size
            lyricView.look = (lyricView.look + (if (step == 0) 1 else step) + count) % count
            prefs.edit().putInt(KEY_LYRIC_LOOK, lyricView.look).apply()
        },
        StageMenu.Row("点歌二维码", "演唱中二维码怎么出现。暂停时总会显示。", { SCAN_NAMES[scanMode] }, "scan") { step ->
            scanMode = (scanMode + (if (step == 0) 1 else step) + SCAN_NAMES.size) % SCAN_NAMES.size
            prefs.edit().putInt(KEY_SCAN, scanMode).apply()
        },
        StageMenu.Row("重唱", value = { "确认" }) { step ->
            if (step == 0) {
                menu.hide()
                restart()
            }
        },
        StageMenu.Row("切歌", "换到已点列表的下一首；没有下一首就回歌单。", { "确认" }) { step ->
            if (step == 0) {
                menu.hide()
                playNextOrLeave()
            }
        },
        StageMenu.Row(
            "话筒和音量", "伴奏、人声、混响的音量分开调；接了 USB 声卡时给话筒加混响。",
            { if (Mic.on(this)) "话筒开　▶" else "话筒关　▶" },
        ) { step ->
            if (step >= 0) {
                menu.hide()
                micPanel.show()
            }
        },
    )

    /** The online MV stopped coming. The stage returns, and the MV is asked for once more. */
    private fun pictureLost() {
        picture?.release()
        picture = null
        pictureSeen = false
        pictureOn = false
        playerView.player = null
        coverPicture()
        awaitingPicture = !pictureRetried
        showStage()
        if (!pictureRetried) {
            pictureRetried = true
            findPicture()
        }
    }

    /**
     * Keeps the online MV with the sound. The picture is sent a little ahead of the song and held
     * there until the song reaches it; when it falls behind it runs slightly fast, or jumps.
     */
    private fun followSound(position: Long) {
        val silent = picture ?: return
        if (silent.playbackState != Player.STATE_READY) {  // still loading, or past its last frame
            silent.playWhenReady = false
            return
        }
        val playing = player.isPlaying
        val ahead = silent.currentPosition - position
        val now = SystemClock.uptimeMillis()
        if (pictureLoading) {
            // The next jump gets the head start this one turned out to need.
            pictureLoading = false
            pictureLeadMs = ((now - pictureSoughtAt) * 5 / 4 + 300).coerceIn(PICTURE_MIN_LEAD_MS, PICTURE_MAX_LEAD_MS)
        }
        // Further ahead than any head start it was given: the song itself jumped back.
        if (ahead > pictureLeadMs + 500 || ahead < -PICTURE_FAR_BEHIND_MS) {
            if (now - pictureSoughtAt < PICTURE_SEEK_GAP_MS) return
            Log.i(TAG, "MV is ${ahead}ms from the sound, jumps with a ${pictureLeadMs}ms head start")
            silent.seekTo(position + if (playing) pictureLeadMs else 0)
            silent.playWhenReady = false
            pictureSoughtAt = now
            pictureLoading = true
            return
        }
        val hold = ahead > if (silent.playWhenReady) 60 else 20
        silent.playWhenReady = playing && !hold
        val speed = if (ahead < -60) 1.08f else 1f
        if (silent.playbackParameters.speed != speed) silent.setPlaybackSpeed(speed)
        if (pictureSeen && ahead > -150 && ahead < 150) pictureShown()
        if (now - pictureLoggedAt > 10_000) {
            pictureLoggedAt = now
            Log.i(TAG, "MV is ${ahead}ms from the sound")
        }
    }

    /** Feeds the stage what is sounding now, while it can be seen. */
    private fun drawStage(position: Long, fraction: Float) {
        if (stageLayer.visibility != View.VISIBLE) return
        if (spectrum.epoch != spectrumEpoch) {
            // The sound stream started over, as after a seek: its time zero is this position.
            spectrumEpoch = spectrum.epoch
            spectrumStartUs = position * 1000
        }
        var heard = false
        if (player.isPlaying) {
            heard = spectrum.read(position * 1000 - spectrumStartUs, levels)
            unheard = if (heard) 0 else unheard + 1
            if (unheard > 30) heard = spectrum.latest(levels)
        }
        stage.levels(if (heard) levels else null)
        stage.fraction = fraction
        stageShader.levels(if (heard) levels else null)
        stageShader.fraction = fraction
        stage.invalidate()
    }

    /** Goes on to the next ready request from the phone queue, or back to the list when there is none. */
    private fun playNextOrLeave() {
        if (leaving) return
        leaving = true
        player.pause()  // a skipped song stops at once, not when the next one has been looked up
        // What comes now, while it is looked up; nothing when the queue is empty and the list returns.
        RoomNotes.nextUp(queue)?.let { showHud(getString(R.string.next_now, RoomNotes.brief(it.title)), sticky = true) }
        showNext()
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
        queue = room.queue
        queueAt = SystemClock.elapsedRealtime()
        makeSeconds = room.makeSeconds
        studioUp = room.studio
        showNext()
        val lines = roomNotes.read(room.queue).takeLast(2).map { note ->
            val title = RoomNotes.brief(note.item.title)
            val who = note.item.requestedBy.ifBlank { getString(R.string.someone) }
            when (note.kind) {
                RoomNotes.Kind.ASKED -> {
                    val ahead = RoomNotes.waiting(room.queue) - 1
                    when {
                        !studioUp -> getString(R.string.queue_asked_studio_hud, who, title)
                        ahead > 0 -> getString(R.string.queue_asked_behind_hud, who, title, ahead)
                        makeSeconds > 0 -> getString(R.string.queue_asked_eta_hud, who, title, RoomNotes.minutes(makeSeconds))
                        else -> getString(R.string.queue_asked_hud, who, title)
                    }
                }
                RoomNotes.Kind.STARTED ->
                    if (makeSeconds > 0) getString(R.string.queue_started_eta_hud, title, RoomNotes.minutes(makeSeconds))
                    else getString(R.string.queue_started_hud, title)
                RoomNotes.Kind.ASKED_READY -> getString(R.string.queue_asked_ready_hud, who, title)
                RoomNotes.Kind.READY -> getString(R.string.queue_ready_hud, title)
                RoomNotes.Kind.FAILED -> getString(R.string.queue_failed_hud, title)
            }
        }
        if (lines.isEmpty()) return
        // Two changes that come one behind the other (a song is ready, the Mac begins the next)
        // are said together; the second would otherwise wipe the first off the screen.
        val at = SystemClock.elapsedRealtime()
        noteLines = (if (at - noteAt < NOTES_TOGETHER_MS) noteLines + lines else lines).takeLast(2)
        noteAt = at
        if (!offsetMode && !leaving) showHud(noteLines.joinToString("\n"), longer = true)
    }

    /**
     * The line in the corner that names the song after this one, or says that the Mac is still
     * making what was asked for. Brighter in the song's last seconds.
     */
    private fun showNext() {
        val next = RoomNotes.nextUp(queue)
        val making = RoomNotes.waiting(queue)
        val text = when {
            next != null && next.requestedBy.isNotBlank() ->
                getString(R.string.next_up_by, RoomNotes.brief(next.title, NEXT_TITLE), next.requestedBy)
            next != null -> getString(R.string.next_up, RoomNotes.brief(next.title, NEXT_TITLE))
            making > 0 -> makingText(making)
            else -> null
        }
        nextView.text = text
        nextView.setTextColor(getColor(if (ending && next != null) R.color.text else R.color.text_dim))
        val wanted = text != null && started && !failed && !leaving && !micPanel.open && !menu.open
        nextView.visibility = if (wanted) View.VISIBLE else View.GONE
    }

    /** What the corner says while the Mac makes a song and none is ready: which one, and about how long it still takes. */
    private fun makingText(count: Int): String {
        val item = RoomNotes.making(queue)
            ?: return getString(if (studioUp) R.string.next_making else R.string.next_making_studio, count)
        val title = RoomNotes.brief(item.title, NEXT_TITLE)
        val ran = if (item.runningFor < 0) -1 else item.runningFor + ((SystemClock.elapsedRealtime() - queueAt) / 1000).toInt()
        val line = when (val left = RoomNotes.minutesLeft(makeSeconds, ran)) {
            -1 -> getString(R.string.next_making_still, title)
            0 -> getString(R.string.next_making_soon, title)
            else -> getString(R.string.next_making_left, title, left)
        }
        return if (count > 1) line + getString(R.string.next_making_more, count - 1) else line
    }

    /** A button pressed on a phone. */
    private fun onCommand(action: String) {
        if (leaving) return
        Log.i(TAG, "phone: $action")
        when (action) {
            RoomWatcher.NEXT -> playNextOrLeave()
            RoomWatcher.TOGGLE -> if (!failed) togglePlay()
            RoomWatcher.ROLE -> if (!failed) toggleRole()
            RoomWatcher.RESTART -> if (!failed) restart()
            RoomWatcher.LYRICS -> if (!failed) toggleLyrics()
            RoomWatcher.REWIND -> if (!failed) seekBy(-SEEK_STEP_MS)
            RoomWatcher.FORWARD -> if (!failed) seekBy(SEEK_STEP_MS)
            RoomWatcher.KEY_UP -> if (!failed) changeKey(1)
            RoomWatcher.KEY_DOWN -> if (!failed) changeKey(-1)
            RoomWatcher.KEY_RESET -> if (!failed) changeKey(0)
            RoomWatcher.SKIP_INTRO -> if (!failed) skipIntro()
            else -> if (action.startsWith(RoomWatcher.SET)) setFromPhone(action)
        }
    }

    /** "set:<name>:<step>" from a phone: one step on a volume or a setting, said on screen and sent back. */
    private fun setFromPhone(action: String) {
        val parts = action.split(":")
        val row = remoteRows.firstOrNull { it.remote == parts.getOrNull(1) } ?: return
        val step = parts.getOrNull(2)?.toIntOrNull()?.coerceIn(-1, 1)?.takeIf { it != 0 } ?: return
        row.change(step)
        if (menu.open) menu.render()
        if (!offsetMode) showHud("${row.label}　${plain(row.value())}")
        report()
    }

    /** A row's value without the arrows the TV's menu draws round it. */
    private fun plain(value: String) = value.replace("◀", "").replace("▶", "").trim()

    private fun controls(): List<Api.Control> =
        remoteRows.map { Api.Control(it.remote!!, it.label, plain(it.value()), if (it.remote in VOLUME_ROWS) "音量" else "显示") }

    /** Tells the server what is on, for the phones. */
    private fun report() {
        // Once this screen is on its way out, the screen that follows says what is on.
        if (!showing || isFinishing || leaving || !::player.isInitialized || reports.isShutdown) return
        val playing = player.playWhenReady && !failed
        val original = role == Role.ORIGINAL
        val canSwap = backingSource >= 0 && originalSource >= 0
        val lyrics = lyricView.shown
        val key = keyShift
        val intro = started && skipTarget(player.currentPosition) != null
        skipOffered = intro
        val controls = controls()
        sentControls = controls.joinToString("|") { it.value }
        reports.execute { runCatching { Api.report(base, songId, songTitle, playing, original, canSwap, lyrics, key, intro, controls) } }
    }

    /** The code a phone scans to ask for songs: up as a song starts and whenever it is paused. */
    private fun showScan() {
        val turn = scanMode == SCAN_ALWAYS || (scanMode == SCAN_TURNS && scanUp)
        val wanted = scanUrl != null && started && !failed && !micPanel.open && !menu.open &&
            (intro || !player.isPlaying || turn)
        scan.visibility = if (wanted) View.VISIBLE else View.GONE
        showNext()  // the same moments decide whether the corner line may show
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
        followSound(position)
        drawStage(position, progress.fraction)
        if (micPanel.open) micPanel.tick()
        val second = position / 1000
        if (second != shownSecond) {
            shownSecond = second
            // What the phones show is sent again when it changes: a break that can be skipped, or a
            // volume or setting changed with the remote.
            if (started && ((skipTarget(position) != null) != skipOffered ||
                    remoteRows.joinToString("|") { plain(it.value()) } != sentControls)
            ) report()
            clockView.text = "${clock(position)} / ${clock(duration)}"
            // The time a song being made still needs counts down in the corner.
            if (RoomNotes.nextUp(queue) == null && RoomNotes.making(queue) != null) showNext()
            val last = started && duration > 0 && duration - position <= NEXT_WARN_MS
            if (last != ending) {
                ending = last
                showNext()
                val next = RoomNotes.nextUp(queue)
                if (last && next != null && !offsetMode && !leaving && player.isPlaying) {
                    showHud(getString(R.string.next_up, RoomNotes.brief(next.title)), longer = true)
                }
            }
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
        if (micPanel.open && micPanel.key(keyCode, first)) {
            if (!micPanel.open) showScan()
            return true
        }
        if (menu.open && menu.key(keyCode, first)) {
            showScan()
            return true
        }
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
            KeyEvent.KEYCODE_DPAD_DOWN -> if (first) setOffsetMode(!offsetMode)
            KeyEvent.KEYCODE_MENU -> if (first) {
                setOffsetMode(false)
                menu.show()
                showScan()
            }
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
        prefs.edit().putLong(KEY_OFFSET_OF + songId, lyricOffsetMs).apply()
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
        /** The rows of the phones' sheet that are volumes; the rest are about the picture and the lyrics. */
        private val VOLUME_ROWS = setOf("song", "voice", "reverb", "total", "mic")

        /** Notices that follow one another within this time are shown together. */
        private const val NOTES_TOGETHER_MS = 4_000L

        /** The song after this one is named this long before the end. */
        private const val NEXT_WARN_MS = 20_000L

        /** Characters of a title in the corner line. */
        private const val NEXT_TITLE = 26
        private const val TAG = "VocalFlowTV"
        private const val EXTRA_BASE = "base"
        private const val EXTRA_ID = "id"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_HAS_VIDEO = "hasVideo"
        private const val EXTRA_ONLINE_VIDEO = "onlineVideo"
        private const val EXTRA_HAS_BACKING = "hasBacking"
        private const val EXTRA_HAS_ORIGINAL = "hasOriginal"
        private const val EXTRA_VIDEO_CODEC = "videoCodec"
        private const val EXTRA_DURATION_MS = "durationMs"
        private const val KEY_OFFSET = "lyricOffsetMs"
        private const val KEY_OFFSET_OF = "lyricOffsetMs:"
        private const val KEY_SCAN = "scanMode"
        private const val KEY_STAGE_ONLY = "stageOnly"
        private const val KEY_STAGE_STYLE = "stageStyle"
        private const val KEY_LYRIC_COLOUR = "lyricColour"
        private const val KEY_LYRIC_LOOK = "lyricLook"
        private val STAGE_NAMES = arrayOf("条码", "等高线", "表盘", "流光")
        private const val KEY_LYRIC_SIZE = "lyricSize"
        private const val KEY_LYRICS_OFF = "lyricsOff:"
        private const val KEY_SHIFT = "key:"
        private const val KEY_RANGE = 6
        private const val SKIP_LEAD_MS = 4_000L
        private const val SKIP_MIN_QUIET_MS = 12_000L
        private const val SKIP_WORTH_MS = 3_000L
        private const val SCAN_TURNS = 0
        private const val SCAN_ALWAYS = 1
        private val SCAN_NAMES = arrayOf("隔一会儿出现", "一直显示", "只在暂停时")
        private val LYRIC_SIZES = floatArrayOf(0.82f, 1f, 1.18f)
        private val LYRIC_SIZE_NAMES = arrayOf("小", "标准", "大")
        private const val SCAN_UP_MS = 8_000L
        private const val SCAN_AWAY_MS = 20_000L
        private const val SEEK_STEP_MS = 10_000L
        private const val OFFSET_STEP_MS = 50L
        private const val MAX_OFFSET_MS = 2_000L
        private const val REPORT_EVERY_MS = 8_000L
        private const val INTRO_MS = 12_000L
        private const val PICTURE_LEAD_MS = 2_500L
        private const val PICTURE_MIN_LEAD_MS = 600L
        private const val PICTURE_MAX_LEAD_MS = 8_000L
        private const val PICTURE_FAR_BEHIND_MS = 700L
        private const val PICTURE_SEEK_GAP_MS = 1_500L

        fun intent(context: Context, base: String, song: Song): Intent =
            Intent(context, PlayerActivity::class.java)
                .putExtra(EXTRA_BASE, base)
                .putExtra(EXTRA_ID, song.id)
                .putExtra(EXTRA_TITLE, song.title)
                .putExtra(EXTRA_HAS_VIDEO, song.hasVideo)
                .putExtra(EXTRA_ONLINE_VIDEO, song.onlineVideo)
                .putExtra(EXTRA_HAS_BACKING, song.hasBacking)
                .putExtra(EXTRA_HAS_ORIGINAL, song.hasOriginal)
                .putExtra(EXTRA_VIDEO_CODEC, song.videoCodec)
                .putExtra(EXTRA_DURATION_MS, (song.durationSec * 1000).toLong())
    }
}
