package sh.delo.holocene.auto

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger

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

/**
 * Backend contract: [prepare] runs on the player's worker (never the main thread) and either returns a handle that
 * owns EVERYTHING it created, or throws after discarding its own partial state; no sound exists until [Clip.start].
 * [Clip.release] is idempotent, may run on any thread, and returns true only when the handle is truly gone.
 * Callbacks may arrive on any thread; the player re-posts them onto its own serial context.
 */
interface ReplyBackend {
    interface Clip { fun start(); fun pause(); fun release(): Boolean; fun durationSeconds(): Double }
    fun acquireFocus(onChange: (Int) -> Unit): Boolean
    fun abandonFocus()
    fun prepare(bytes: ByteArray, ext: String, prepared: (Clip) -> Unit,
                completed: (Clip) -> Unit, error: (Clip, String) -> Unit): Clip
}

/**
 * Serial state machine on [post]'s thread (the main thread in the app). Backend preparation and handle release run
 * on [worker], so [play], [stop] and [destroy] never wait for a blocked backend. A cancelled handle is NEVER started,
 * and a handle cancelled while its preparation is still in flight is released the moment it finally appears (the
 * late-prepare fail-safe). A lease is confirmed released only by a positive release. Failed handles stay on their
 * leases, so the controller can keep retrying them after this player or its host is gone.
 * The default worker and poster run inline: exactly the old synchronous behaviour.
 */
class ReplyPlayer internal constructor(
    private val backend: ReplyBackend,
    private val clock: () -> Long,
    private val worker: Executor,
    private val post: (() -> Unit) -> Unit,
) {
    constructor(backend: ReplyBackend, clock: () -> Long = { System.currentTimeMillis() }) :
        this(backend, clock, Executor { it.run() }, { it() })

    private val tracker = ReplyTracker()

    /** One play() call: its lease, its (maybe still unprepared) handle, and the exactly-once release claim. */
    private class Attempt(val id: String, val lease: AudioLease?) {
        private var clip: ReplyBackend.Clip? = null
        private var cancelled = false
        private var releasing = false
        /** Main-confined: the preparation was reported back, so backend callbacks may now be applied. */
        var ready = false
        val early = ArrayList<() -> Unit>()
        /** Preparation returned [c]; true when the attempt was cancelled meanwhile (a LATE handle). */
        @Synchronized fun deliver(c: ReplyBackend.Clip): Boolean { clip = c; return cancelled }
        @Synchronized fun handle(): ReplyBackend.Clip? = clip
        @Synchronized fun cancel() { cancelled = true }
        @Synchronized fun claimRelease(): ReplyBackend.Clip? {
            val c = clip ?: return null
            if (releasing) return null
            releasing = true; return c
        }
        @Synchronized fun reopen() { releasing = false }
    }

    private var current: Attempt? = null
    private var player: ReplyBackend.Clip? = null
    // Never discard a handle merely because the backend threw or could not confirm release.
    private val failed: MutableSet<Attempt> = ConcurrentHashMap.newKeySet()
    private val inflight = AtomicInteger()
    private var destroyed = false

    private fun releaseAttempt(a: Attempt) {
        val clip = a.claimRelease() ?: return
        inflight.incrementAndGet()
        val job = Runnable {
            val ok = try { clip.release() } catch (_: Throwable) { false }
            if (ok) { failed.remove(a); a.lease?.confirmReleased() }
            else { failed.add(a); a.reopen(); a.lease?.retain() }
            inflight.decrementAndGet()
        }
        try { worker.execute(job) } catch (_: RejectedExecutionException) {
            failed.add(a); a.reopen(); a.lease?.retain(); inflight.decrementAndGet()
        }
    }
    /** Handles the controller already confirmed gone (it retries them after this player is replaced) no longer count. */
    private fun settled(): Boolean {
        failed.removeAll { it.lease?.live == false }
        return failed.isEmpty() && inflight.get() == 0
    }
    fun retryReleases(): Boolean {
        failed.toList().forEach { releaseAttempt(it) }
        return settled()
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
             expiresAt: Long? = null, admit: () -> Boolean = { true }) =
        playLeased(id, bytes, ext, keepFocus, stopOnFocusLoss, expiresAt, admit, null)

    /** [lease] (when given) is the durable output intent for [bytes]; it closes only on a confirmed release. */
    internal fun playLeased(id: String, bytes: ByteArray, ext: String, keepFocus: Boolean, stopOnFocusLoss: Boolean,
                            expiresAt: Long?, admit: () -> Boolean, lease: AudioLease?) {
        if (destroyed) { lease?.discard(); onPhase?.invoke(id, "error", "player_destroyed"); return }
        release(keepFocus)
        settled()
        if (failed.isNotEmpty()) retryReleases()
        if (failed.isNotEmpty()) {
            lease?.discard()
            onPhase?.invoke(id, "error", "player_release_unconfirmed")
            return
        }
        val token = ++epoch
        admission = admit; stopOnLoss = stopOnFocusLoss; deadline = expiresAt; tracker.begin(id)
        if (!admission()) { lease?.discard(); finish(id, "error", "withdrawal_authority_unavailable"); return }
        if (!focus) {
            val focusToken = ++focusEpoch
            focus = try { backend.acquireFocus { if (focusToken == focusEpoch) onFocus(it) } } catch (_: Exception) { false }
            if (!focus) { lease?.discard(); finish(id, "error", "focus_denied"); return }
        }
        // From here a native handle may appear at any time; only a confirmed release closes the intent.
        if (lease != null && !lease.handedOff()) { finish(id, "error", "withdrawal_lease_closed"); return }
        val attempt = Attempt(id, lease)
        current = attempt
        val job = Runnable {
            var clip: ReplyBackend.Clip? = null
            var failure: Throwable? = null
            try {
                clip = backend.prepare(bytes, ext,
                    { c -> post { onPrepared(attempt, token, c) } },
                    { c -> post { onCompleted(attempt, token, c) } },
                    { c, why -> post { onError(attempt, token, c, why) } })
            } catch (e: Throwable) { failure = e }
            if (clip == null) {
                // The backend discarded its partial state before throwing: no startable handle exists.
                lease?.confirmReleased()
                post { onPrepareFailed(attempt, token, failure ?: IllegalStateException("no handle")) }
                return@Runnable
            }
            val late = attempt.deliver(clip)
            lease?.attach { clip.release() }
            // Cancelled while preparing: this handle must never start. It is released right here, on the worker.
            if (late) releaseAttempt(attempt) else post { onPrepareReady(attempt, token) }
        }
        try { worker.execute(job) } catch (e: RejectedExecutionException) {
            current = null
            lease?.confirmReleased()
            finish(id, "error", "player_${e.javaClass.simpleName}")
        }
    }

    private fun whenReady(a: Attempt, token: Long, event: () -> Unit) {
        if (token != epoch || current !== a) return
        if (a.ready) event() else a.early.add(event)
    }
    private fun onPrepareReady(a: Attempt, token: Long) {
        if (token != epoch || current !== a) return
        player = a.handle() ?: return
        a.ready = true
        val early = a.early.toList(); a.early.clear()
        early.forEach { it() }
    }
    private fun onPrepared(a: Attempt, token: Long, c: ReplyBackend.Clip) = whenReady(a, token) {
        if (token == epoch && player === c && tracker.owns(a.id)) {
            if (!admission()) finish(a.id, "error", "withdrawal_authority_unavailable")
            else if (!ReplyFocus.fresh(deadline, clock())) finish(a.id, "error", "summary_expired")
            else if (a.lease?.live == false) finish(a.id, "error", "withdrawal_lease_closed")
            else { prepared = true; if (!paused) start(a.id, c) }
        }
    }
    private fun onCompleted(a: Attempt, token: Long, c: ReplyBackend.Clip) = whenReady(a, token) {
        if (token == epoch && player === c) finish(a.id, "ended", c.durationSeconds().toString())
    }
    private fun onError(a: Attempt, token: Long, c: ReplyBackend.Clip, why: String) = whenReady(a, token) {
        if (token == epoch && player === c) finish(a.id, "error", why)
    }
    private fun onPrepareFailed(a: Attempt, token: Long, e: Throwable) {
        if (token == epoch && current === a) finish(a.id, "error", "player_${e.javaClass.simpleName}")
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
    /** True when every handle is confirmed released (nothing failed or still in flight). */
    fun stop(): Boolean { tracker.clear(); release(false); return settled() }
    /** The owner is gone: stop now; unconfirmed handles stay with their leases for the controller to retry. */
    fun destroy() { destroyed = true; stop() }
    private fun release(keepFocus: Boolean): Boolean {
        epoch++
        val keep = keepFocus && !paused
        paused = false; prepared = false; started = false
        val a = current; current = null; player = null
        if (a != null) { a.cancel(); releaseAttempt(a) }
        if (!keep) abandon()
        return failed.isEmpty()
    }
    private fun abandon() { focusEpoch++; if (focus) backend.abandonFocus(); focus = false }

    companion object {
        /** The app's player: preparation and release off the main thread, state machine on [post] (main). */
        internal fun forAndroid(context: Context, post: (() -> Unit) -> Unit) =
            ReplyPlayer(AndroidReplyBackend(context), { System.currentTimeMillis() }, NativeWorkers.releasePool(), post)
    }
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
