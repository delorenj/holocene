package sh.delo.holocene.auto

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject

/**
 * The Android side of [SpeechArbiter]: the only thing in the app that makes the car speak. Words and earcons go to
 * [DriveFeedback] (local TTS), clips (replies, progress narration) to [ReplyPlayer]. Both are driven only from
 * [play]/[halt], so the arbiter's "one at a time, never while recording" holds for every sound the app makes.
 */
class SpeechHost internal constructor(context: Context, nativeWithdrawal: AutoWithdrawalController?) : SpeechArbiter.Output {
    /**
     * The native withdrawal trust root is installed by native composition only ([NativeWithdrawal]); with none, this
     * host has no way to trust any REPLY or PROGRESS clip and denies all of them. A page snapshot never grants trust.
     */
    constructor(context: Context) : this(context, NativeWithdrawal.current())

    private val main = Handler(Looper.getMainLooper())
    // reset() clears main's audio callbacks; provider updates must survive that wipe.
    private val withdrawalMain = Handler(Looper.getMainLooper())
    private var shutDown = false
    private val withdrawalChanged: () -> Unit = {
        withdrawalMain.post { if (!shutDown) updateWithdrawal(NativeWithdrawal.current()) }
    }
    init {
        NativeWithdrawal.addListener(withdrawalChanged)
        withdrawalChanged()
    }
    val feedback = DriveFeedback(context)
    private val player = ReplyPlayer.forAndroid(context) { main.post(it) }
    val arbiter = SpeechArbiter({ SystemClock.elapsedRealtime() }, this)
    private var withdrawal = nativeWithdrawal
    private var audio = NativeAudioPath(arbiter, nativeWithdrawal, player, { main.post(it) })

    /** Main-thread only. Quiesce the old scope before accepting any grant from the new one. */
    internal fun updateWithdrawal(controller: AutoWithdrawalController?) {
        check(Looper.myLooper() == Looper.getMainLooper())
        if (withdrawal === controller) return
        reset()
        audio.destroy(destroyPlayer = false)
        withdrawal = controller
        audio = NativeAudioPath(arbiter, controller, player, { main.post(it) })
    }
    internal val governedAttempts = GovernedReplyAttempts(
        allowed = { arbiter.privateAllowed() },
        reserve = { id, bytes, ext, generation, allowed, denied -> audio.replyAttempt(id, bytes, ext, generation, allowed, denied) },
        stop = { id -> audio.noteStop(id); arbiter.cancel(id) },
        emit = { page, request, handle, phase -> onGovernedPhase?.invoke(page, request, handle, phase) },
    )
    internal val governedSummaryAttempts = GovernedReplyAttempts(
        allowed = { arbiter.privateAllowed() },
        reserve = { id, bytes, ext, generation, allowed, denied -> audio.summary(id, bytes, ext, generation, allowed, denied) },
        stop = { id -> audio.noteStop(id); arbiter.cancel(id) },
        emit = { page, request, handle, phase -> onGovernedSummaryPhase?.invoke(page, request, handle, phase) },
    )
    internal var onGovernedPhase: ((String, String, String, String) -> Unit)? = null
    internal var onGovernedSummaryPhase: ((String, String, String, String) -> Unit)? = null
    private var step = 0
    /** Seconds of the chunked reply played so far (its chunks' durations), reported with its end. */
    private var streamSeconds = 0.0
    /** A chunk of the current chunked reply actually started (all of them failing is a failure, not "played"). */
    private var streamStarted = false
    /** Which arm() is the live one: a delayed mic open or watchdog from an earlier one does nothing. */
    private var armSeq = 0
    private val privateAdmission = PrivateAdmission()
    private var admissionSeq = 0
    var onPrivatePhase: ((String, String) -> Unit)? = null
    /** The emulator's host audio path adds latency its HAL does not report (SpeechTail.micSettleMs). */
    private val emulator = Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish"

    /** Reply playback phases for the page (started | ended | error | deferred), keyed by the page's reply id. */
    var onReplyPhase: ((id: String, phase: String, detail: String) -> Unit)? = null
    var onSummaryPhase: ((String) -> Unit)? = null
    private val heardCallbacks = HashMap<String, () -> Unit>()

    /** Every arbiter decision as compact JSON (the page posts it as a client event). */
    var onDecision: ((String) -> Unit)? = null
    /** Native observer; independent of the page's JSON decision stream. */
    var onArbiterDecision: ((SpeechDecision) -> Unit)? = null

    /** Held from arm() until the mic closes: the car pauses other media (the phone's Bluetooth audio, the radio). */
    private val recordingFocus = RecordingFocus(context, main)

    init {
        arbiter.privateAllowed = { privateAdmission.allows(System.currentTimeMillis()) }
        player.onPhase = { id, phase, detail -> onClip(id, phase, detail) }
        // A call (or the car's own assistant) took the focus a phrase was spoken under: that utterance ends now, through
        // the queue, instead of talking over it. A heard echo comes back once if the focus returns within
        // SpeechArbiter.FOCUS_RETURN_MS and nothing newer was said about its memo; an ack or a cue is dropped.
        feedback.onFocusLost = { change ->
            val c = arbiter.current
            if (c != null && c.kind != SpeechKind.ARMING && c.chunks == 0 && c.parts.none { it is SpeechPart.Clip }) {
                arbiter.focusLost(c.id, "focus_lost:$change", transient = change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
            }
            // The loss's focus request is kept only for an echo that waits for the GAIN. Any other utterance (an ack, a cue,
            // a reply, an echo already cut once) is not coming back: the request is given up now, not left registered
            // until the next sound.
            if (!arbiter.waitingForFocus) feedback.dropRegain()
        }
        // The focus a call took came back (or was taken for good after all): a heard echo it cut is said again now.
        feedback.onFocusBack = { gained -> arbiter.focusReturned(gained) }
        // A new host after a replaced one: retry any handle release and receipt the old host could not finish.
        audio.maintain()
    }

    private fun onClip(id: String, phase: String, detail: String) {
        val u = arbiter.current
        if (u != null && u.chunks > 0) {
            // A chunk's player id is "<reply id>#<index>": only the chunk that is playing now counts.
            val cut = id.lastIndexOf('#')
            val index = id.substring(cut + 1).toIntOrNull() ?: return
            if (cut <= 0 || id.substring(0, cut) != u.id) return
            when (phase) {
                "started" -> if (!streamStarted) { streamStarted = true; onReplyPhase?.invoke(u.id, "started", "") }
                "ended" -> { streamSeconds += detail.toDoubleOrNull() ?: 0.0; arbiter.chunkEnded(u.id, index) }
                // No audio focus (another app took it for good, or a call refused it): the whole reply fails, and the page's
                // retry limit decides what next. Any other error skips that one chunk.
                "error" -> if (detail.startsWith("focus_") || detail == "withdrawal_authority_unavailable") arbiter.abandon(u.id, detail) else arbiter.chunkEnded(u.id, index, "error:$detail")
            }
            return
        }
        if (u == null || u.id != id) return
        val governed = u.governedAttempt
        if (governed) {
            if (u.kind == SpeechKind.SUMMARY) governedSummaryAttempts.phase(id, phase) else governedAttempts.phase(id, phase)
        }
        if (u.kind == SpeechKind.REPLY && !governed) onReplyPhase?.invoke(id, phase, detail)
        if (u.kind == SpeechKind.SUMMARY && !governed && phase == "error") onSummaryPhase?.invoke("unavailable")
        if (phase == "ended" || phase == "error") arbiter.finished(id, if (phase == "error") "error:${if (governed) "unavailable" else detail}" else "")
    }

    override fun play(u: Utterance) {
        val token = ++step
        val channel = audio.channelOf(u)
        if (channel == null) { runParts(u, token, 0); return }
        // REPLY and PROGRESS audio plays only on a live durable lease; a clip that already ran once gets a new one.
        audio.start(u, channel, { token == step && arbiter.current?.id == u.id }) { id, phase, detail -> onClip(id, phase, detail) }
    }

    private fun runParts(u: Utterance, token: Int, i: Int) {
        if (token != step || arbiter.current?.id != u.id) return
        if (u.privateReadback && !arbiter.privateAllowed()) { arbiter.privacyChanged(); return }
        if (i >= u.parts.size) {
            if (u.privateReadback) onPrivatePhase?.invoke(u.id, "ended")
            heardCallbacks.remove(u.id)?.invoke()
            arbiter.finished(u.id); return
        }
        // The arming prompt plays under the recording's own exclusive focus (taken in arm()); everything else asks for
        // its own transient focus, and is not said at all when that is refused (a call, the car's assistant listening).
        val own = u.kind != SpeechKind.ARMING || !recordingFocus.held
        // Only ARMING may deliberately fall back when the engine cannot confirm completion: the existing readiness
        // contract must not strand capture. Every private or multi-part readback requires Done; a short cue does not
        // (SpeechTail.confirmedCompletion), so a lost end callback never turns a heard cue into "Readback incomplete".
        val confirmed = SpeechTail.confirmedCompletion(u.kind == SpeechKind.ARMING, u.privateReadback, u.parts.count { it is SpeechPart.Say }, u.readback)
        val next: (Boolean) -> Unit = { ok ->
            main.post {
                if (token == step && arbiter.current?.id == u.id) {
                    if (ok) runParts(u, token, i + 1)
                    else {
                        if (u.privateReadback) onPrivatePhase?.invoke(u.id, "incomplete")
                        arbiter.finished(u.id, if (confirmed) "error:readback_incomplete" else "error:focus_denied")
                        if (confirmed && !u.id.startsWith("incomplete:") && (!u.privateReadback || arbiter.privateAllowed())) cue("incomplete:${u.id}", SpeechKind.CUE,
                            listOf(SpeechPart.Say("Readback incomplete. Retry to hear it again.")), 5000L, deferrable = false)
                    }
                }
            }
        }
        when (val p = u.parts[i]) {
            is SpeechPart.Say -> {
                val valid = u.stillValid
                val admit = valid?.let { { token == step && arbiter.current?.id == u.id &&
                    SystemClock.elapsedRealtime() - u.admittedAt <= u.maxWaitMs && it() } }
                val remaining = if (valid == null) DriveFeedback.INIT_MAX_MS else
                    maxOf(1L, u.maxWaitMs - (SystemClock.elapsedRealtime() - u.admittedAt) + 1L)
                feedback.say(p.text, own, next, strict = confirmed, admit = admit, initWaitMs = remaining)
            }
            is SpeechPart.Tone -> feedback.tone(p.tone, own, next)
            // A clip is always the last part: the player's phase callback ends the utterance.
            is SpeechPart.Clip ->
                // REPLY and PROGRESS clips never get here (NativeAudioPath.start owns them); this is the summary only.
                if (audio.channelOf(u) != null) onClip(u.id, "error", NativeAudioPath.UNAVAILABLE)
                else player.play(u.id, p.bytes, p.ext, stopOnFocusLoss = u.kind == SpeechKind.SUMMARY,
                    expiresAt = if (u.kind == SpeechKind.SUMMARY) u.expiresAt else null)
        }
    }

    override fun playChunk(u: Utterance, index: Int, clip: SpeechPart.Clip) {
        step++
        if (index == 1) { streamStarted = false; streamSeconds = 0.0 }
        audio.startChunk(u, index, clip) { id, phase, detail -> onClip(id, phase, detail) }
    }

    override fun streamDone(u: Utterance, reason: String) {
        player.stop()
        when {
            reason.isNotEmpty() -> onReplyPhase?.invoke(u.id, "error", reason)
            !streamStarted -> onReplyPhase?.invoke(u.id, "error", "no_chunk_played")
            else -> onReplyPhase?.invoke(u.id, "ended", streamSeconds.toString())
        }
    }

    override fun waitChunk(u: Utterance, index: Int) {
        main.postDelayed({ arbiter.tick() }, SpeechArbiter.CHUNK_WAIT_MS + 100)
    }

    override fun wakeAfter(ms: Long) {
        main.postDelayed({ arbiter.tick() }, ms + 5)
    }

    override fun halt(u: Utterance, reason: String) {
        step++
        if (u.chunks > 0 || u.parts.any { it is SpeechPart.Clip }) player.stop() else feedback.stop()
        if (u.kind == SpeechKind.REPLY && !u.governedAttempt) onReplyPhase?.invoke(u.id, "deferred", reason)
        if (u.privateReadback) onPrivatePhase?.invoke(u.id, if (reason == "privacy_hold") "held" else "cancelled")
    }

    override fun decision(d: SpeechDecision) {
        governedAttempts.decision(d)
        governedSummaryAttempts.decision(d)
        if (d.action == "drop" || d.action == "halt" || (d.action == "end" && d.reason.isNotEmpty())) heardCallbacks.remove(d.id)
        val wall = System.currentTimeMillis()
        Log.i(TAG, "${d.action} ${d.kind} id=${d.id} memo=${d.memoId ?: "-"} seq=${d.seq} mic=${d.mic} reason=${d.reason} at=$wall")
        val o = JSONObject()
            .put("action", d.action).put("kind", d.kind).put("id", d.id.take(200)).put("seq", d.seq)
            .put("reason", d.reason.take(80)).put("mic", d.mic).put("at", wall).put("mono_ms", d.at)
        d.memoId?.let { o.put("memo_id", it) }
        onArbiterDecision?.invoke(d)
        onDecision?.invoke(o.toString())
        audio.noteDecision()
    }

    // ---- what the rest of the app asks for ----

    /**
     * [heard] runs once, when every part of this cue has been played to its end. A cue that is dropped, replaced, cut or never
     * started never runs it, so a caller that must not lose what it said (the mapping repair notice) can say it again later.
     */
    fun cue(id: String, kind: SpeechKind, parts: List<SpeechPart>, maxWaitMs: Long, group: String? = null, deferrable: Boolean = true, note: String? = null, replaceCurrentGroup: Boolean = false, readback: Boolean = false, stillValid: (() -> Boolean)? = null, heard: (() -> Unit)? = null) {
        if (parts.isEmpty()) return
        if (heard != null) heardCallbacks[id] = heard
        val u = Utterance(id, kind, parts, group = group, maxWaitMs = maxWaitMs, deferrable = deferrable, note = note, readback = readback, stillValid = stillValid)
        if (replaceCurrentGroup) arbiter.offerReplacingCue(u) else arbiter.offer(u)
    }

    fun updatePrivateAdmission(ready: Boolean, allowed: Boolean, transitions: List<PrivateAdmission.Transition>) {
        privateAdmission.update(ready, allowed, transitions)
        privacyEdge()
        val seq = ++admissionSeq
        transitions.filter { it.at > System.currentTimeMillis() }.forEach { edge ->
            main.postDelayed({ if (seq == admissionSeq) privacyEdge() }, edge.at - System.currentTimeMillis())
        }
    }

    /**
     * The gate may have changed: the arbiter cuts or starts private speech, and every private readback still waiting in the
     * queue while the gate is closed is reported as "held". It resumes by itself when the gate opens, so the page must not
     * send it again (that would cut a resumed start and say its beginning twice: HOLOC-95 F-Q8).
     */
    private fun privacyEdge() {
        if (!arbiter.privateAllowed()) { governedAttempts.cancelAll(); governedSummaryAttempts.cancelAll() }
        arbiter.privacyChanged()
        if (!arbiter.privateAllowed()) arbiter.queued.filter { it.privateReadback }.forEach { onPrivatePhase?.invoke(it.id, "held") }
    }

    /**
     * A private readback the arbiter does not take (the gate is closed at this instant, or a note is being recorded and it is
     * not deferrable) used to vanish without a word. The page is told ("dropped") so it can send it again once or surface an
     * incomplete readback (HOLOC-95 F-Q8). Older pages ignore the phase.
     */
    fun privateReadback(id: String, text: String) {
        val taken = arbiter.privateAllowed() && arbiter.offer(Utterance(id, SpeechKind.CUE, UiReadback.parts(text), group = "private-ui",
            privateReadback = true, deferrable = false))
        if (!taken) onPrivatePhase?.invoke(id, "dropped")
    }
    fun cancelPrivate(id: String) = arbiter.cancel(id)
    fun clearPrivate() {
        // Queued ones first, each reported "cancelled": removing a queued item halts nothing, so no phase would ever tell the
        // page, which would believe the readback is still native's and send it again at the next admission edge (HOLOC-95
        // R2Q). The current one is cancelled last, so finishing it cannot start a queued one on the way (its halt reports).
        arbiter.queued.filter { it.privateReadback }.forEach { arbiter.cancel(it.id); onPrivatePhase?.invoke(it.id, "cancelled") }
        arbiter.current?.takeIf { it.privateReadback }?.let { arbiter.cancel(it.id) }
        updatePrivateAdmission(false, false, emptyList())
    }

    /** Short, non-deferrable selected-session summary in the same queue as replies and recording. */
    fun summary(id: String, bytes: ByteArray, ext: String, expiresAt: Long): Boolean =
        arbiter.offer(Utterance(id, SpeechKind.SUMMARY, listOf(SpeechPart.Clip(bytes, ext)),
            maxWaitMs = SpeechArbiter.SELECT_WAIT_MS, deferrable = false, expiresAt = expiresAt))

    fun stopSummary() {
        governedSummaryAttempts.cancelAll()
        arbiter.current?.takeIf { it.kind == SpeechKind.SUMMARY }?.let { arbiter.cancel(it.id) }
        arbiter.queued.filter { it.kind == SpeechKind.SUMMARY }.forEach { arbiter.cancel(it.id) }
    }

    fun permitsAudio(bytes: ByteArray, generation: AudioGeneration?, channel: String) = audio.permits(bytes, generation, channel)

    /** The page says something changed: that triggers native work, it never installs trust (see [NativeAudioPath]). */
    fun withdrawalSnapshot(raw: String) = audio.withdrawalSignal(raw)
    fun invalidateWithdrawalAuthority() = audio.fence.invalidate()
    fun revokeGenerations(raw: String) = audio.fence.revoke(raw)

    /**
     * Durable output intent first, queue second: the clip is queued only after the controller has committed a fresh
     * snapshot and a token for this exact generation. [beforeOffer] runs just before it is queued and [denied] says
     * why it never will be (both on the main thread); with no native trust root every call is denied.
     */
    fun reply(id: String, bytes: ByteArray, ext: String, generation: AudioGeneration? = null,
              beforeOffer: (() -> Unit)? = null, denied: ((String) -> Unit)? = null) =
        audio.reply(id, bytes, ext, generation, beforeOffer, denied)

    /** Chunk [index] of [total] of the reply [id] (the page sends them in order as they arrive). */
    fun replyChunk(id: String, index: Int, total: Int, bytes: ByteArray, ext: String, generation: AudioGeneration? = null,
                   beforeOffer: (() -> Unit)? = null, denied: ((String) -> Unit)? = null) =
        audio.replyChunk(id, index, total, bytes, ext, generation, beforeOffer, denied)

    fun stopReply(id: String?) {
        // Retire reservations too: noteStop suppresses their late grants and denials.
        if (id == null) governedAttempts.cancelAll() else governedAttempts.cancelHandle(id)
        audio.noteStop(id)
        val c = arbiter.current
        if (id == null) {
            if (c != null && c.kind == SpeechKind.REPLY) arbiter.cancel(c.id)
            arbiter.queued.filter { it.kind == SpeechKind.REPLY }.forEach { arbiter.cancel(it.id) }
        } else arbiter.cancel(id)
    }

    fun progress(memoId: String, seq: Int, bytes: ByteArray, ext: String, generation: AudioGeneration? = null) =
        audio.progress(memoId, seq, bytes, ext, generation)

    fun echo(memoId: String, text: String) {
        arbiter.offer(Utterance("echo:$memoId", SpeechKind.ECHO, listOf(SpeechPart.Say(text)), memoId = memoId,
            maxWaitMs = SpeechArbiter.ECHO_WAIT_MS))
    }

    fun memoFinal(memoId: String) = arbiter.memoFinal(memoId, "memo_final")

    /** Stop what plays, say [prompt] (if any), then [ready]: the mic opens once the speakers are quiet (SpeechTail). */
    fun arm(prompt: List<SpeechPart>?, ready: () -> Unit) {
        governedAttempts.cancelAll()
        governedSummaryAttempts.cancelAll()
        val id = "arm:${SystemClock.elapsedRealtime()}"
        val seq = ++armSeq
        // Exclusive focus first, before anything of ours plays: the car pauses or mutes whatever else is playing (the
        // phone's Bluetooth audio - Earshot speaks the agents' replies there -, the radio) for the length of the note.
        // The queue below only knows the app's own sounds; this is what keeps everyone else's out of the memo.
        val media = recordingFocus.acquire()
        // What ended or was halted is still on its way to the speakers (~0.3 s on the sim), and must not be in the note.
        // After the prompt: its START beep was reported presented, so only the part the platform does not report is
        // left (micSettleMs). With no prompt: until nothing has sounded for DRAIN_MS, a clip just halted or just ended,
        // and, when other media was playing, until the car has had a moment to pause it.
        val go: () -> Unit = {
            val wait = if (prompt == null) maxOf(arbiter.quietLeftMs(SpeechTail.DRAIN_MS), if (media) SpeechTail.MEDIA_PAUSE_MS else 0L)
                else SpeechTail.micSettleMs(emulator)
            if (wait <= 0) ready()
            else main.postDelayed({ if (seq == armSeq && arbiter.mic == SpeechArbiter.Mic.ARMING) ready() }, wait)
        }
        arbiter.arm(prompt?.let { Utterance(id, SpeechKind.ARMING, it) }, go)
        // A prompt that never reports its end must not leave the queue frozen in "arming" forever.
        main.postDelayed({ if (seq == armSeq && arbiter.mic == SpeechArbiter.Mic.ARMING && (arbiter.current == null || arbiter.current?.id == id)) {
            Log.w(TAG, "arming never finished; releasing the queue")
            recordingEnded()
        } }, ARM_MAX_MS)
    }

    fun recordingStarted() {
        governedAttempts.cancelAll()
        stopSummary()
        recordingFocus.acquire() // a no-op after arm(); the page's getUserMedia fallback opens a mic without arming
        arbiter.recordingStarted()
    }

    fun recordingEnded() {
        // The queue resumes first (an ack takes its own focus), then the recording's focus goes back: the paused media
        // comes back after what the car says next, not under it.
        arbiter.recordingEnded()
        recordingFocus.release()
    }

    /** The activity left the screen: cues and acks are dropped. A private readback is a cue, so each one waiting is reported "cancelled" (HOLOC-95 R2Q). */
    fun dropFeedback() {
        val waiting = arbiter.queued.filter { it.privateReadback }
        arbiter.queued.forEach { heardCallbacks.remove(it.id) } // a dropped cue was not heard
        arbiter.dropFeedback()
        waiting.forEach { onPrivatePhase?.invoke(it.id, "cancelled") }
    }

    fun reset() {
        arbiter.reset()
        governedAttempts.cancelAll()
        governedSummaryAttempts.cancelAll()
        recordingFocus.release()
        main.removeCallbacksAndMessages(null)
        // After the wipe, never before: it also deleted this path's coalesced posts (reconcile, adopt, a grant's drain),
        // so everything they would have done is redone, and every latch they would have cleared is cleared, here.
        audio.afterReset()
    }

    fun shutdown() {
        shutDown = true
        NativeWithdrawal.removeListener(withdrawalChanged)
        withdrawalMain.removeCallbacksAndMessages(null)
        reset()
        audio.destroy()
        feedback.shutdown()
    }

    private companion object {
        const val TAG = "HoloceneSpeech"
        const val ARM_MAX_MS = 15_000L
    }
}

/**
 * The audio focus a note holds while it is armed and recorded: AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE as assistant usage.
 * Media that holds focus (the phone's Bluetooth stream, which is where Earshot plays a reply when the phone is paired;
 * the radio) loses it transiently, so the head unit pauses or mutes it until the note is done (Earshot keeps a paused
 * item and replays it later). Nothing plays under it but the app's own arming prompt.
 */
private class RecordingFocus(context: Context, private val main: Handler) {
    private val audio = context.applicationContext.getSystemService(AudioManager::class.java)
    private var request: AudioFocusRequest? = null

    /** Granted and not given back yet: the arming prompt may play under it. */
    val held: Boolean get() = request != null

    /**
     * Take the focus (once per note). True when other media was playing as it was taken (the mic gives it a moment).
     * Refused (a call, the car's assistant listening): nothing is held, so the prompt asks for its own focus and is not
     * said if that is refused too; the driver can still record.
     */
    fun acquire(): Boolean {
        if (request != null) return false
        val media = try { audio.isMusicActive } catch (e: RuntimeException) { false }
        val r = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setOnAudioFocusChangeListener({ change -> Log.i(TAG, "recording focus change=$change") }, main)
            .build()
        val result = try { audio.requestAudioFocus(r) } catch (e: RuntimeException) { AudioManager.AUDIOFOCUS_REQUEST_FAILED }
        Log.i(TAG, "recording focus request gain=TRANSIENT_EXCLUSIVE usage=ASSISTANT result=$result media_active=$media")
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        request = r
        return media
    }

    fun release() {
        val r = request ?: return
        request = null
        try { audio.abandonAudioFocusRequest(r) } catch (_: RuntimeException) {}
        Log.i(TAG, "recording focus released")
    }

    private companion object { const val TAG = "HoloceneSpeech" }
}
