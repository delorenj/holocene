package sh.delo.holocene.auto

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import java.io.File

object ReplyFocus {
    enum class Act { NONE, PAUSE, RESUME, STOP }
    fun onChange(change: Int, pausedByFocus: Boolean, stopOnLoss: Boolean = false): Act = when (change) {
        AudioManager.AUDIOFOCUS_LOSS -> Act.STOP
        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> if (stopOnLoss) Act.STOP else Act.PAUSE
        AudioManager.AUDIOFOCUS_GAIN -> if (pausedByFocus) Act.RESUME else Act.NONE
        else -> Act.NONE
    }
    fun fresh(expiresAt: Long?, now: Long): Boolean = expiresAt == null || now < expiresAt
    fun ext(raw: String): String = raw.lowercase().filter { it in 'a'..'z' || it in '0'..'9' }.take(5).ifEmpty { "bin" }
}

class ReplyTracker {
    var current: String? = null
        private set
    fun begin(id: String) { current = id }
    fun owns(id: String) = current == id
    fun end(id: String): Boolean { if (current != id) return false; current = null; return true }
    fun clear() { current = null }
}

/** All calls and callbacks are serialized on the main thread. */
interface ReplyBackend {
    interface Clip { fun start(); fun pause(); fun release(): Boolean; fun durationSeconds(): Double }
    fun acquireFocus(onChange: (Int) -> Unit): Boolean
    fun abandonFocus()
    fun prepare(bytes: ByteArray, ext: String, prepared: (Clip) -> Unit,
                completed: (Clip) -> Unit, error: (Clip, String) -> Unit): Clip
}

class ReplyPlayer(private val backend: ReplyBackend, private val clock: () -> Long = { System.currentTimeMillis() }) {
    constructor(context: Context) : this(AndroidReplyBackend(context))
    private val tracker = ReplyTracker()
    private var player: ReplyBackend.Clip? = null
    // Never discard a handle merely because the backend threw or could not confirm release.
    private val unreleased = mutableSetOf<ReplyBackend.Clip>()
    private fun releaseHandle(clip: ReplyBackend.Clip): Boolean {
        val ok = try { clip.release() } catch (_: Exception) { false }
        if (ok) unreleased.remove(clip) else unreleased.add(clip)
        return ok
    }
    fun retryReleases(): Boolean {
        unreleased.toList().forEach { releaseHandle(it) }
        return unreleased.isEmpty()
    }
    private var focus = false
    private var paused = false
    private var prepared = false
    private var started = false
    private var stopOnLoss = false
    private var deadline: Long? = null
    private var admission: () -> Boolean = { false }
    private var epoch = 0L
    private var focusEpoch = 0L
    var onPhase: ((String, String, String) -> Unit)? = null
    val playing: Boolean get() = tracker.current != null

    fun play(id: String, bytes: ByteArray, ext: String, keepFocus: Boolean = false, stopOnFocusLoss: Boolean = false,
             expiresAt: Long? = null, admit: () -> Boolean = { true }) {
        if (!release(keepFocus) || !retryReleases()) {
            onPhase?.invoke(id, "error", "player_release_unconfirmed")
            return
        }
        val token = ++epoch
        admission = admit; stopOnLoss = stopOnFocusLoss; deadline = expiresAt; tracker.begin(id)
        if (!admission()) { finish(id, "error", "withdrawal_authority_unavailable"); return }
        if (!focus) {
            val focusToken = ++focusEpoch
            focus = try { backend.acquireFocus { if (focusToken == focusEpoch) onFocus(it) } } catch (_: Exception) { false }
            if (!focus) { finish(id, "error", "focus_denied"); return }
        }
        try {
            player = backend.prepare(bytes, ext, { clip ->
                if (token == epoch && player === clip && tracker.owns(id)) {
                    if (!admission()) finish(id, "error", "withdrawal_authority_unavailable")
                    else if (!ReplyFocus.fresh(expiresAt, clock())) finish(id, "error", "summary_expired")
                    else { prepared = true; if (!paused) start(id, clip) }
                }
            }, { clip -> if (token == epoch && player === clip) finish(id, "ended", clip.durationSeconds().toString()) },
                { clip, why -> if (token == epoch && player === clip) finish(id, "error", why) })
        } catch (e: Exception) { finish(id, "error", "player_${e.javaClass.simpleName}") }
    }
    private fun start(id: String, clip: ReplyBackend.Clip) {
        try { clip.start(); if (!started) { started = true; onPhase?.invoke(id, "started", "") } }
        catch (_: RuntimeException) { finish(id, "error", "player_start") }
    }
    private fun onFocus(change: Int) {
        val id = tracker.current ?: return
        when (ReplyFocus.onChange(change, paused, stopOnLoss)) {
            ReplyFocus.Act.PAUSE -> { paused = true; if (prepared) try { player?.pause() } catch (_: RuntimeException) {} }
            ReplyFocus.Act.RESUME -> {
                if (!admission()) { finish(id, "error", "withdrawal_authority_unavailable"); return }
                if (!ReplyFocus.fresh(deadline, clock())) { finish(id, "error", "summary_expired"); return }
                paused = false; if (prepared) player?.let { start(id, it) }
            }
            ReplyFocus.Act.STOP -> finish(id, "error", "focus_lost")
            ReplyFocus.Act.NONE -> {}
        }
    }
    private fun finish(id: String, phase: String, detail: String) {
        if (!tracker.end(id)) return
        release(phase == "ended")
        onPhase?.invoke(id, phase, detail)
        if (tracker.current == null) abandon()
    }
    fun stop(): Boolean { tracker.clear(); return release(false) }
    private fun release(keepFocus: Boolean): Boolean {
        epoch++
        val keep = keepFocus && !paused
        paused = false; prepared = false; started = false
        val ok = player?.let { releaseHandle(it) } ?: true
        player = null
        if (!keep) abandon()
        return ok && unreleased.isEmpty()
    }
    private fun abandon() { focusEpoch++; if (focus) backend.abandonFocus(); focus = false }
}

private class AndroidReplyBackend(context: Context) : ReplyBackend {
    private val app = context.applicationContext
    private val audio = app.getSystemService(AudioManager::class.java)
    private var focus: AudioFocusRequest? = null
    private val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    override fun acquireFocus(onChange: (Int) -> Unit): Boolean {
        // Focus and player callbacks are serialized with revocation and WebView work on main.
        val r = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attrs).setOnAudioFocusChangeListener({ onChange(it) }, android.os.Handler(android.os.Looper.getMainLooper())).build()
        if (audio.requestAudioFocus(r) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        focus = r; return true
    }
    override fun abandonFocus() { focus?.let { audio.abandonAudioFocusRequest(it) }; focus = null }
    override fun prepare(bytes: ByteArray, ext: String, prepared: (ReplyBackend.Clip) -> Unit,
                         completed: (ReplyBackend.Clip) -> Unit, error: (ReplyBackend.Clip, String) -> Unit): ReplyBackend.Clip {
        val f = File.createTempFile("reply-", "." + ReplyFocus.ext(ext), app.cacheDir)
        var p: MediaPlayer? = null
        try {
            f.writeBytes(bytes)
            val media = MediaPlayer(); p = media
            val clip = object : ReplyBackend.Clip {
                override fun start() = media.start()
                override fun pause() = media.pause()
                override fun durationSeconds() = media.duration / 1000.0
                override fun release(): Boolean {
                    return try {
                        media.setOnCompletionListener(null); media.setOnErrorListener(null); media.setOnPreparedListener(null)
                        media.release()
                        f.delete()
                        true
                    } catch (_: RuntimeException) { false }
                }
            }
            media.setAudioAttributes(attrs); media.setDataSource(f.path)
            media.setOnPreparedListener { prepared(clip) }
            media.setOnCompletionListener { completed(clip) }
            media.setOnErrorListener { _, what, extra -> error(clip, "media $what/$extra"); true }
            media.prepareAsync()
            return clip
        } catch (e: Exception) { p?.release(); f.delete(); throw e }
    }
}
